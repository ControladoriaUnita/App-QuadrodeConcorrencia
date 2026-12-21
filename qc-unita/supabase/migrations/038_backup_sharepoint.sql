-- =============================================================================
-- 038_backup_sharepoint.sql
-- Backup de cada concorrência numa pasta do SharePoint, independente deste banco.
--   * backup_settings: a pasta escolhida (uma só, linha id = 1).
--   * backup_queue: QCs alterados desde o último envio. Os gatilhos abaixo marcam o QC em toda
--     gravação ligada a ele (mapa, preços, aprovações, contrato, aditivos, anexos...), sem depender
--     do código da API. A API envia logo depois da gravação; a rotina diária reenvia o que falhou.
--   * backup_state: o que já está no SharePoint (pasta do QC, hash do conteúdo, arquivos enviados).
--     Sem chave estrangeira de propósito: o registro sobrevive à exclusão do QC no app.
--   * qc_backup_audit: histórico completo de alterações do QC (sem o teto de 1.000 da tela).
-- Só a API (service_role) lê e grava estas tabelas. Idempotente.
-- =============================================================================

create table if not exists public.backup_settings (
  id          smallint primary key default 1 check (id = 1),
  drive_id    text not null,
  folder_id   text not null,
  folder_url  text not null,
  folder_name text not null,
  enabled     boolean not null default true,
  updated_by  uuid references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now()
);

create table if not exists public.backup_queue (
  competition_id uuid primary key,
  dirty_at       timestamptz not null default now(),
  -- Quem apagou o QC (para a marca "APAGADO NO APP" na pasta)
  deleted_by     uuid
);

create table if not exists public.backup_state (
  competition_id uuid primary key,
  folder_path    text not null,
  content_hash   text,
  -- Anexos já enviados: { "<attachment id>": { "path": "...", "removed": false } }
  files          jsonb not null default '{}'::jsonb,
  backed_up_at   timestamptz,
  deleted_at     timestamptz,
  last_error     text,
  last_error_at  timestamptz,
  attempts       integer not null default 0
);

alter table public.backup_settings enable row level security;
alter table public.backup_queue enable row level security;
alter table public.backup_state enable row level security;

-- -----------------------------------------------------------------------------
-- Gatilho: marca o QC da linha gravada como pendente de backup
-- -----------------------------------------------------------------------------
create or replace function public.backup_mark_dirty()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  r   jsonb := to_jsonb(coalesce(new, old));
  cid uuid;
begin
  case tg_table_name
    when 'competitions' then
      cid := (r ->> 'id')::uuid;
    when 'supplier_proposal_items' then
      select v.competition_id into cid from competition_items i join competition_revisions v on v.id = i.revision_id
       where i.id = (r ->> 'competition_item_id')::uuid;
    when 'contract_item_allocations' then
      select c.competition_id into cid from contract_request_items i join contract_requests c on c.id = i.contract_request_id
       where i.id = (r ->> 'contract_request_item_id')::uuid;
    when 'contract_addendum_item_allocations' then
      select c.competition_id into cid from contract_addendum_items i join contract_addenda a on a.id = i.addendum_id
        join contract_requests c on c.id = a.contract_request_id
       where i.id = (r ->> 'addendum_item_id')::uuid;
    when 'attachments' then
      cid := case r ->> 'entity_type'
        when 'competition' then (r ->> 'entity_id')::uuid
        when 'competition_revision' then (select competition_id from competition_revisions where id = (r ->> 'entity_id')::uuid)
        when 'supplier_proposal' then (
          select v.competition_id from competition_suppliers s join competition_revisions v on v.id = s.revision_id
           where s.id = coalesce((r ->> 'competition_supplier_id')::uuid, (r ->> 'entity_id')::uuid))
        when 'contract_request' then (select competition_id from contract_requests where id = (r ->> 'entity_id')::uuid)
        when 'contract_addendum' then (
          select c.competition_id from contract_addenda a join contract_requests c on c.id = a.contract_request_id
           where a.id = (r ->> 'entity_id')::uuid)
      end;
    else
      if r ? 'competition_id' then
        cid := (r ->> 'competition_id')::uuid;
      elsif r ? 'revision_id' then
        select competition_id into cid from competition_revisions where id = (r ->> 'revision_id')::uuid;
      elsif r ? 'contract_request_id' then
        select competition_id into cid from contract_requests where id = (r ->> 'contract_request_id')::uuid;
      elsif r ? 'addendum_id' then
        select c.competition_id into cid from contract_addenda a join contract_requests c on c.id = a.contract_request_id
         where a.id = (r ->> 'addendum_id')::uuid;
      end if;
  end case;

  -- Linha filha apagada junto com o QC: o pai já não existe e o QC foi marcado pela linha dele
  if cid is not null then
    insert into backup_queue (competition_id, dirty_at, deleted_by)
    values (cid, now(), case when tg_op = 'DELETE' and tg_table_name = 'competitions' then public.audit_actor_id() end)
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
    'competitions', 'competition_revisions', 'competition_items', 'competition_suppliers', 'supplier_proposals',
    'supplier_proposal_items', 'best_conditions', 'approvals', 'competition_item_links', 'competition_references',
    'competition_item_references', 'contract_requests', 'contract_request_items', 'contract_item_allocations',
    'contract_addenda', 'contract_addendum_items', 'contract_addendum_item_allocations', 'addendum_approvals',
    'contract_planning_approvals', 'contract_measurements', 'attachments', 'quote_invites', 'out_of_scope_costs'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists %1$s_backup on public.%1$s', t);
      execute format('create trigger %1$s_backup after insert or update or delete on public.%1$s for each row execute function public.backup_mark_dirty()', t);
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Histórico completo do QC (a API lê em páginas de 1.000)
-- -----------------------------------------------------------------------------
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
   where l.entity_id = p_competition_id
      or l.revision_id in (select r.id from public.competition_revisions r where r.competition_id = p_competition_id)
   order by l.id
$$;

revoke all on function public.qc_backup_audit(uuid) from public, anon, authenticated;

-- Os QCs que já existem entram na fila: o primeiro envio grava todos
insert into public.backup_queue (competition_id) select id from public.competitions on conflict do nothing;
