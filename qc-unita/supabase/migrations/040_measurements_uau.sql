-- =============================================================================
-- 040_measurements_uau.sql
-- Medições de contratos lidos do UAU (não só dos criados pelo app), com alçada no app.
--
--   * contract_measurements passa a ser da obra + número do contrato no UAU (erp_contract). As linhas
--     (JSON) guardam o nº do item do contrato no UAU, o código IS, o preço, a quantidade e o pavimento.
--     Medições antigas (do módulo escondido, ligadas a contract_request_id) ficam sem obra e saem das
--     telas; nada é apagado.
--   * Situação: rascunho → em aprovação → aprovada / reprovada; aprovada vai ao UAU (erp_number).
--     Plano de aprovação em JSON (etapas do fluxo "measurement"); total em R$ para a alçada.
--   * Estrutura: lida do UAU (Consulta Geral); work_structures e contract_requests.structure_id ficam
--     sem uso (não são apagados).
--   * Permissão nova measurement.manage (lançar, editar, enviar à aprovação e ao UAU): administrador,
--     suprimentos e engenharia. Leitura com contract.read; decidir com approval.decide.
--   * Anexos da medição: attachments com entity_type 'contract_measurement'.
-- Idempotente. Não altera dados existentes.
-- =============================================================================

alter table public.contract_measurements alter column contract_request_id drop not null;
alter table public.contract_measurements add column if not exists work_id uuid references public.works (id) on delete cascade;
alter table public.contract_measurements add column if not exists erp_contract integer;
alter table public.contract_measurements add column if not exists status text not null default 'draft';
alter table public.contract_measurements add column if not exists total public.money4 not null default 0;
alter table public.contract_measurements add column if not exists approvals jsonb not null default '[]'::jsonb;
alter table public.contract_measurements add column if not exists submitted_at timestamptz;
alter table public.contract_measurements add column if not exists submitted_by uuid references auth.users (id);
alter table public.contract_measurements drop constraint if exists contract_measurements_status_check;
alter table public.contract_measurements add constraint contract_measurements_status_check
  check (status in ('draft', 'submitted', 'approved', 'rejected'));
alter table public.contract_measurements drop constraint if exists contract_measurements_uau_key;
alter table public.contract_measurements add constraint contract_measurements_uau_key
  check (contract_request_id is not null or (work_id is not null and erp_contract > 0));
create unique index if not exists contract_measurements_work_contract_number
  on public.contract_measurements (work_id, erp_contract, number) where work_id is not null;

-- Número sequencial por contrato (o maior + 1)
create or replace function public.contract_measurements_next_number()
returns trigger language plpgsql
as $$
begin
  if new.work_id is not null and (new.number is null or new.number <= 0) then
    perform pg_advisory_xact_lock(hashtext('contract_measurements:' || new.work_id::text || ':' || new.erp_contract::text));
    select coalesce(max(number), 0) + 1 into new.number
      from public.contract_measurements where work_id = new.work_id and erp_contract = new.erp_contract;
  end if;
  return new;
end;
$$;

drop trigger if exists contract_measurements_number on public.contract_measurements;
create trigger contract_measurements_number before insert on public.contract_measurements
  for each row execute function public.contract_measurements_next_number();
drop trigger if exists contract_measurements_audit on public.contract_measurements;
create trigger contract_measurements_audit after insert or update or delete on public.contract_measurements
  for each row execute function public.audit_row_changes();

-- Permissão --------------------------------------------------------------------------
insert into public.permissions (key, description) values ('measurement.manage', 'Lançar medições de contrato')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r cross join public.permissions p
 where r.key in ('admin', 'procurement', 'engineering') and p.key = 'measurement.manage'
on conflict do nothing;

-- Fluxo de aprovação do tipo "measurement" -------------------------------------------
alter table public.approval_flows drop constraint if exists approval_flows_kind_check;
alter table public.approval_flows add constraint approval_flows_kind_check
  check (kind in ('competition', 'deviation', 'addendum', 'deadline', 'payment', 'measurement'));

-- Fluxo inicial (uma etapa: Gerente / Coordenador de Obra); o administrador troca cargos e alçadas
do $$
declare v_flow uuid;
begin
  if exists (select 1 from public.approval_flows where kind = 'measurement') then
    return;
  end if;
  insert into public.approval_flows (kind, name) values ('measurement', 'Medição de contrato (padrão)') returning id into v_flow;
  insert into public.approval_flow_steps (flow_id, step_order, name, role_id)
  select v_flow, 1, 'Gerente / Coordenador de Obra', id from public.roles where key = 'manager';
  if not exists (select 1 from public.approval_flow_steps where flow_id = v_flow) then
    update public.approval_flows set active = false where id = v_flow;
  end if;
end $$;

-- Anexos da medição ------------------------------------------------------------------
alter table public.attachments drop constraint if exists attachments_entity_type_check;
alter table public.attachments add constraint attachments_entity_type_check check (entity_type in (
  'work', 'budget', 'competition', 'competition_revision', 'supplier_proposal', 'supplier',
  'contract_request', 'contract_addendum', 'payment_request', 'contract_measurement'));

-- RLS (pela obra) --------------------------------------------------------------------
drop policy if exists contract_measurements_select on public.contract_measurements;
create policy contract_measurements_select on public.contract_measurements for select to authenticated
  using (public.auth_has_permission('contract.read', work_id));
drop policy if exists contract_measurements_write on public.contract_measurements;
drop policy if exists contract_measurements_insert on public.contract_measurements;
create policy contract_measurements_insert on public.contract_measurements for insert to authenticated
  with check (public.auth_has_permission('measurement.manage', work_id));
-- Quem lança edita e envia; quem aprova grava a decisão no plano (a etapa e o papel são conferidos pela API)
drop policy if exists contract_measurements_update on public.contract_measurements;
create policy contract_measurements_update on public.contract_measurements for update to authenticated
  using (public.auth_has_permission('measurement.manage', work_id) or public.auth_has_permission('approval.decide', work_id))
  with check (public.auth_has_permission('measurement.manage', work_id) or public.auth_has_permission('approval.decide', work_id));
drop policy if exists contract_measurements_delete on public.contract_measurements;
create policy contract_measurements_delete on public.contract_measurements for delete to authenticated
  using (erp_number is null and public.auth_has_permission('measurement.manage', work_id));
