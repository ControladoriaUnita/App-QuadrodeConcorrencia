-- =============================================================================
-- 041_backup_modules.sql
-- Backup no SharePoint também dos outros módulos: medições, Assistente de Pagamentos, aditivos,
-- distratos e custos fora de escopo, cada um na sua pasta dentro da obra (a 038 cobre os QCs).
--   * backup_queue / backup_state ganham o tipo do registro (kind). A coluna competition_id passa a
--     guardar o id de qualquer tipo; o nome fica para a versão publicada seguir funcionando.
--   * Gatilho novo põe o registro na fila a cada gravação nele ou nos itens, aprovações e anexos dele.
--   * qc_backup_audit traz também os anexos incluídos/removidos e os itens do aditivo.
-- Só a API (service_role) lê e grava estas tabelas. Idempotente. Não altera dados existentes.
-- =============================================================================

alter table public.backup_queue add column if not exists kind text not null default 'competition';
alter table public.backup_state add column if not exists kind text not null default 'competition';

create or replace function public.backup_mark_module_dirty()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  r      jsonb := to_jsonb(coalesce(new, old));
  v_id   uuid;
  v_kind text;
begin
  case tg_table_name
    when 'payment_requests' then
      v_kind := 'payment'; v_id := (r ->> 'id')::uuid;
    when 'contract_measurements' then
      -- Medições antigas, sem obra, estão fora das telas (migration 040)
      if r ->> 'work_id' is not null then
        v_kind := 'measurement'; v_id := (r ->> 'id')::uuid;
      end if;
    when 'out_of_scope_costs' then
      v_kind := 'out_of_scope'; v_id := (r ->> 'id')::uuid;
    when 'contract_addenda' then
      v_kind := 'addendum'; v_id := (r ->> 'id')::uuid;
    when 'contract_addendum_items', 'addendum_approvals' then
      v_kind := 'addendum'; v_id := (r ->> 'addendum_id')::uuid;
    when 'contract_addendum_item_allocations' then
      v_kind := 'addendum';
      select addendum_id into v_id from contract_addendum_items where id = (r ->> 'addendum_item_id')::uuid;
    when 'attachments' then
      v_kind := case r ->> 'entity_type'
        when 'payment_request' then 'payment'
        when 'contract_measurement' then 'measurement'
        when 'contract_addendum' then 'addendum'
      end;
      v_id := (r ->> 'entity_id')::uuid;
  end case;

  if v_kind is not null and v_id is not null then
    insert into backup_queue (competition_id, kind, dirty_at, deleted_by)
    values (v_id, v_kind, now(), case when tg_op = 'DELETE' and (r ->> 'id')::uuid = v_id then public.audit_actor_id() end)
    on conflict (competition_id) do update
      set dirty_at = excluded.dirty_at,
          deleted_by = coalesce(excluded.deleted_by, backup_queue.deleted_by);
  end if;
  return null;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'payment_requests', 'contract_measurements', 'out_of_scope_costs', 'contract_addenda',
    'contract_addendum_items', 'contract_addendum_item_allocations', 'addendum_approvals', 'attachments'
  ] loop
    execute format('drop trigger if exists %1$s_backup_module on public.%1$s', t);
    execute format('create trigger %1$s_backup_module after insert or update or delete on public.%1$s for each row execute function public.backup_mark_module_dirty()', t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Histórico do registro (QC, processo, medição, aditivo ou fora de escopo)
-- -----------------------------------------------------------------------------
create index if not exists audit_logs_entity_id_idx on public.audit_logs (entity_id);

create or replace function public.qc_backup_audit(p_competition_id uuid)
returns table (
  id bigint, occurred_at timestamptz, user_id uuid, user_name text, entity text, entity_id uuid,
  action public.audit_action, field text, old_value jsonb, new_value jsonb, revision_id uuid,
  origin text, correlation_id text)
language sql stable security invoker set search_path = public
as $$
  select l.id, l.occurred_at, l.user_id, p.full_name, l.entity, l.entity_id, l.action, l.field,
         l.old_value, l.new_value, l.revision_id, l.origin, l.correlation_id
    from public.audit_logs l
    left join public.profiles p on p.id = l.user_id
   where l.id in (
     select a.id from public.audit_logs a where a.entity_id = p_competition_id
     union
     select a.id from public.audit_logs a join public.competition_revisions r on r.id = a.revision_id
      where r.competition_id = p_competition_id
     union
     -- Inclusão e exclusão guardam a linha inteira: é por ela que se acha o dono, mesmo já apagado
     select a.id from public.audit_logs a
      where a.entity = 'attachments' and coalesce(a.new_value, a.old_value) ->> 'entity_id' = p_competition_id::text
     union
     select a.id from public.audit_logs a
      where a.entity = 'contract_addendum_items' and coalesce(a.new_value, a.old_value) ->> 'addendum_id' = p_competition_id::text
   )
   order by l.id
$$;

revoke all on function public.qc_backup_audit(uuid) from public, anon, authenticated;

-- Os registros que já existem entram na fila: o primeiro envio grava todos
insert into public.backup_queue (competition_id, kind)
select id, 'payment' from public.payment_requests
union all select id, 'measurement' from public.contract_measurements where work_id is not null
union all select id, 'addendum' from public.contract_addenda
union all select id, 'out_of_scope' from public.out_of_scope_costs
on conflict do nothing;
