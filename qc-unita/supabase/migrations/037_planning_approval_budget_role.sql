-- =============================================================================
-- 037_planning_approval_budget_role.sql
-- 1. Aprovação do Planejamento nos vínculos de planejamento da solicitação de contrato.
--    É à parte do fluxo de aprovação do QC (não trava etapa nenhuma) e pode ser dada a qualquer
--    momento; o servidor só exige que ela exista para criar o contrato no UAU. Uma linha por
--    solicitação; o servidor apaga a linha quando os vínculos ou os itens mudam.
-- 2. Cargo novo "Orçamentos" (budget): consulta e aprova etapas, como a Gerência.
-- Idempotente.
-- =============================================================================

create table if not exists public.contract_planning_approvals (
  contract_request_id uuid primary key references public.contract_requests (id) on delete cascade,
  approved_by         uuid not null references public.profiles (id),
  approved_at         timestamptz not null default now()
);

alter table public.contract_planning_approvals enable row level security;

drop policy if exists contract_planning_approvals_select on public.contract_planning_approvals;
create policy contract_planning_approvals_select on public.contract_planning_approvals for select to authenticated
  using (public.auth_has_permission('contract.read', public.contract_request_work_id(contract_request_id)));

-- Grava quem aprova (Planejamento); apagar também quem troca os itens pelo mapa (Suprimentos)
drop policy if exists contract_planning_approvals_write on public.contract_planning_approvals;
create policy contract_planning_approvals_write on public.contract_planning_approvals for all to authenticated
  using (
    public.auth_has_permission('contract.planning', public.contract_request_work_id(contract_request_id))
    or public.auth_has_permission('contract.manage', public.contract_request_work_id(contract_request_id)))
  with check (public.auth_has_permission('contract.planning', public.contract_request_work_id(contract_request_id)));

grant select, insert, update, delete on public.contract_planning_approvals to authenticated;

-- Cargo Orçamentos ------------------------------------------------------------------
insert into public.roles (key, name, description) values
  ('budget', 'Orçamentos', 'Consulta obras, orçamentos, QCs e contratos e aprova as etapas dos fluxos em que entra')
on conflict (key) do update set name = excluded.name, description = excluded.description;

with matrix(perm_key) as (
  values ('work.read'),('budget.read'),('supplier.read'),('competition.read'),('approval.decide'),('contract.read'),('audit.read')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from matrix m
  join public.roles r on r.key = 'budget'
  join public.permissions p on p.key = m.perm_key
on conflict do nothing;
