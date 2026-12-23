-- =============================================================================
-- 045_corporate_agreements.sql
-- Acordos corporativos na obra: a verba das linhas do orçamento amarrada a cada acordo do UAU.
--   * work_agreements: uma linha por obra e acordo; as linhas do orçamento, com a verba reservada e o
--     preço do acordo, vão em JSON (como em payment_requests). O acordo em si é lido do UAU.
--   * payment_requests.agreement_id: acordo que gerou o GP; o valor dele abate da verba reservada.
--   * Permissões: as do Gerador de processos (payment.read e payment.manage).
-- Idempotente. Não altera dados existentes. Rodar ANTES de publicar a versão que usa a tabela.
-- =============================================================================

create table if not exists public.work_agreements (
  id            uuid primary key default gen_random_uuid(),
  work_id       uuid not null references public.works (id) on delete cascade,
  number        integer not null,
  object        text not null default '',
  supplier_code text not null,
  items         jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid references auth.users (id),
  updated_by    uuid references auth.users (id),
  unique (work_id, number)
);

drop trigger if exists work_agreements_set_updated_at on public.work_agreements;
create trigger work_agreements_set_updated_at before update on public.work_agreements
  for each row execute function public.set_updated_at();
drop trigger if exists work_agreements_audit on public.work_agreements;
create trigger work_agreements_audit after insert or update or delete on public.work_agreements
  for each row execute function public.audit_row_changes();

alter table public.payment_requests
  add column if not exists agreement_id uuid references public.work_agreements (id) on delete set null;
create index if not exists payment_requests_agreement_idx on public.payment_requests (agreement_id);

alter table public.work_agreements enable row level security;
drop policy if exists work_agreements_select on public.work_agreements;
create policy work_agreements_select on public.work_agreements for select to authenticated
  using (public.auth_has_permission('payment.read', work_id));
drop policy if exists work_agreements_insert on public.work_agreements;
create policy work_agreements_insert on public.work_agreements for insert to authenticated
  with check (public.auth_has_permission('payment.manage', work_id));
drop policy if exists work_agreements_update on public.work_agreements;
create policy work_agreements_update on public.work_agreements for update to authenticated
  using (public.auth_has_permission('payment.manage', work_id))
  with check (public.auth_has_permission('payment.manage', work_id));

grant select, insert, update on public.work_agreements to authenticated;

notify pgrst, 'reload schema';
