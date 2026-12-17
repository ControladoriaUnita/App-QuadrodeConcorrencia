-- =============================================================================
-- 036_dev_actions.sql
-- Correções do dev em qualquer situação: reabrir (volta a rascunho) ou excluir concorrência,
-- solicitação de contrato, aditivo/distrato e medição.
--
--   * As travas (revisão congelada, contrato enviado, aditivo decidido) continuam valendo para o uso
--     normal; aqui são suspensas só dentro desta transação, como em qc_purge_work (024). As chaves
--     estrangeiras e os cascades continuam valendo.
--   * Fica um registro único em audit_logs, com o motivo e o que foi desfeito (aprovações incluídas).
--   * Só o servidor chama (service_role), depois de conferir que o usuário é o dev e que a operação cabe.
--   * Nada muda no UAU: contrato e medição já gravados lá continuam lá.
-- Devolve os caminhos dos anexos apagados, para o servidor remover os arquivos.
-- =============================================================================

create or replace function public.qc_dev_action(p_entity text, p_id uuid, p_action text, p_actor uuid, p_reason text)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_table       text;
  v_old         jsonb;
  v_competition uuid;
  v_revision    uuid;
  v_work        uuid;
  v_approvals   jsonb;
  v_contracts   uuid[] := '{}';
  v_entities    uuid[] := '{}';
  v_paths       text[];
  v_tables text[] := array[
    'competitions', 'competition_revisions', 'competition_items', 'competition_suppliers',
    'supplier_proposals', 'supplier_proposal_items', 'best_conditions', 'approvals',
    'competition_item_links', 'competition_references', 'competition_item_references',
    'contract_requests', 'contract_request_items', 'contract_item_allocations',
    'contract_addenda', 'contract_addendum_items', 'contract_addendum_item_allocations',
    'addendum_approvals', 'contract_measurements', 'quote_invites', 'out_of_scope_costs', 'attachments'];
  t text;
begin
  if p_action not in ('reopen', 'delete') or (p_entity = 'measurement' and p_action = 'reopen') then
    raise exception 'QC_DEV_ACTION: ação inválida';
  end if;

  if p_entity = 'competition' then
    v_table := 'competitions';
    v_competition := p_id;
    select to_jsonb(c) into v_old from public.competitions c where c.id = p_id;
    -- Reabre a última revisão
    select r.id into v_revision from public.competition_revisions r where r.competition_id = p_id order by r.number desc limit 1;
    select jsonb_agg(to_jsonb(a) order by a.step_order) into v_approvals from public.approvals a where a.revision_id = v_revision;
    if p_action = 'reopen' then
      select v_old || jsonb_build_object('revision_status', r.status, 'snapshot_hash', r.snapshot_hash) into v_old
        from public.competition_revisions r where r.id = v_revision;
    else
      select coalesce(array_agg(id), '{}') into v_contracts from public.contract_requests where competition_id = p_id;
    end if;
  elsif p_entity = 'contract' then
    v_table := 'contract_requests';
    select to_jsonb(c), c.competition_id, c.revision_id into v_old, v_competition, v_revision from public.contract_requests c where c.id = p_id;
    if p_action = 'delete' then v_contracts := array[p_id]; end if;
  elsif p_entity = 'addendum' then
    v_table := 'contract_addenda';
    select to_jsonb(a), c.competition_id, c.revision_id into v_old, v_competition, v_revision
      from public.contract_addenda a join public.contract_requests c on c.id = a.contract_request_id where a.id = p_id;
    select jsonb_agg(to_jsonb(a) order by a.step_order) into v_approvals from public.addendum_approvals a where a.addendum_id = p_id;
  elsif p_entity = 'measurement' then
    v_table := 'contract_measurements';
    select to_jsonb(m), c.competition_id, c.revision_id into v_old, v_competition, v_revision
      from public.contract_measurements m join public.contract_requests c on c.id = m.contract_request_id where m.id = p_id;
  end if;
  if v_old is null then
    raise exception 'QC_DEV_ACTION: registro % não encontrado', p_id;
  end if;
  select work_id into v_work from public.competitions where id = v_competition;

  insert into public.audit_logs (user_id, entity, entity_id, action, field, old_value, new_value, revision_id, work_id, origin)
  values (p_actor, v_table, p_id, case when p_action = 'delete' then 'delete' else 'update' end::public.audit_action, 'dev_' || p_action,
          v_old || jsonb_build_object('approvals', coalesce(v_approvals, '[]'::jsonb)), to_jsonb(p_reason), v_revision, v_work, 'ui');

  foreach t in array v_tables loop
    execute format('alter table public.%I disable trigger user', t);
  end loop;

  if p_action = 'reopen' then
    if p_entity = 'competition' then
      delete from public.approvals where revision_id = v_revision;
      update public.competition_revisions
         set status = 'draft', submitted_at = null, submitted_by = null, decided_at = null,
             snapshot = null, snapshot_hash = null, frozen_at = null, updated_at = now(), updated_by = p_actor
       where id = v_revision;
      update public.competitions set current_revision_id = v_revision where id = p_id;
    elsif p_entity = 'contract' then
      -- O número no UAU fica: sem ele, concluir de novo criaria um segundo contrato lá
      update public.contract_requests
         set status = 'draft', submitted_at = null, submitted_by = null, cancel_reason = null, updated_at = now(), updated_by = p_actor
       where id = p_id;
    else
      delete from public.addendum_approvals where addendum_id = p_id;
      update public.contract_addenda
         set status = 'draft', submitted_at = null, submitted_by = null, decided_at = null, decided_by = null, decision_comment = null,
             updated_at = now(), updated_by = p_actor
       where id = p_id;
    end if;
  else
    -- Anexos do que sai
    v_entities := array[p_id] || v_contracts
      || coalesce((select array_agg(id) from public.contract_addenda where contract_request_id = any (v_contracts)), '{}');
    if p_entity = 'competition' then
      v_entities := v_entities
        || coalesce((select array_agg(id) from public.competition_revisions where competition_id = p_id), '{}')
        || coalesce((select array_agg(p.id) from public.supplier_proposals p join public.competition_revisions r on r.id = p.revision_id where r.competition_id = p_id), '{}');
    end if;
    with gone as (delete from public.attachments where entity_id = any (v_entities) returning storage_path)
    select array_agg(storage_path) into v_paths from gone;

    -- Aditivos seguram o contrato e o contrato segura a concorrência (on delete restrict)
    delete from public.contract_addenda where contract_request_id = any (v_contracts) or id = p_id;
    delete from public.contract_measurements where id = p_id;
    delete from public.contract_requests where id = any (v_contracts);
    delete from public.competitions where id = p_id;
  end if;

  -- Sem contrato concluído, a concorrência volta a refletir a revisão corrente
  update public.competitions c
     set status = case r.status when 'approved' then 'approved' when 'in_approval' then 'in_approval' else 'open' end::public.competition_status
    from public.competition_revisions r
   where c.id = v_competition and r.id = c.current_revision_id and p_entity in ('competition', 'contract')
     and not exists (select 1 from public.contract_requests x where x.competition_id = c.id and x.status not in ('draft', 'cancelled'));

  -- Checagens adiadas agora: pendentes, impediriam reativar as travas (ver 024)
  set constraints all immediate;
  foreach t in array v_tables loop
    execute format('alter table public.%I enable trigger user', t);
  end loop;

  return coalesce(v_paths, '{}');
end;
$$;

revoke all on function public.qc_dev_action(text, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.qc_dev_action(text, uuid, text, uuid, text) to service_role;
