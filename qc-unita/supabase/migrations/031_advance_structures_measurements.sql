-- =============================================================================
-- 031_advance_structures_measurements.sql
-- Adiantamento de contrato, estruturas (torres e pavimentos) e medições, todos enviados ao UAU.
--
--   * contract_requests: adiantamento definido na solicitação (valor, data e CAP). No envio ao UAU
--     vira pedido de compra de adiantamento; erp_advance_orders guarda os pedidos gerados
--     ("material:123,servico:456") e pode mudar depois de concluída, como erp_contract_id.
--   * work_structures: estrutura da obra (descrição + linhas em JSON (entries): sequência, nível/item, código
--     e descrição do item de estrutura). erp_code = código da estrutura no UAU.
--   * contract_measurements: medição de um contrato já gravado no UAU (linhas em JSON: item do
--     contrato, quantidade, %, sequência da estrutura e código do acompanhamento no UAU).
--   * Leitura com contract.read; gravação com contract.manage (permissão própria de medição depois).
-- Idempotente.
-- =============================================================================

alter table public.contract_requests add column if not exists advance_amount numeric(18,2);
alter table public.contract_requests add column if not exists advance_on date;
alter table public.contract_requests add column if not exists advance_cap text;
alter table public.contract_requests add column if not exists erp_advance_orders text;
alter table public.contract_requests drop constraint if exists contract_requests_advance_positive;
alter table public.contract_requests add constraint contract_requests_advance_positive
  check (advance_amount is null or advance_amount > 0);

-- Os pedidos de adiantamento gravados no UAU também mudam depois de concluída
create or replace function public.guard_contract_request()
returns trigger language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'CONTRACT_LOCKED: solicitação % não está em rascunho', old.code using errcode = 'P0001';
    end if;
    return old;
  end if;
  if old.status <> 'draft' and
     (to_jsonb(new) - 'status' - 'erp_contract_id' - 'erp_advance_orders' - 'submitted_at' - 'submitted_by' - 'sent_to_erp_at'
                    - 'signed_on' - 'cancel_reason' - 'updated_at' - 'updated_by')
     is distinct from
     (to_jsonb(old) - 'status' - 'erp_contract_id' - 'erp_advance_orders' - 'submitted_at' - 'submitted_by' - 'sent_to_erp_at'
                    - 'signed_on' - 'cancel_reason' - 'updated_at' - 'updated_by') then
    raise exception 'CONTRACT_LOCKED: solicitação % não está em rascunho', old.code using errcode = 'P0001';
  end if;
  if old.status in ('cancelled', 'signed') and new.status is distinct from old.status then
    raise exception 'CONTRACT_LOCKED: solicitação % encerrada', old.code using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create table if not exists public.work_structures (
  id           uuid primary key default gen_random_uuid(),
  work_id      uuid not null references public.works (id) on delete cascade,
  description  text not null check (length(trim(description)) between 1 and 120),
  entries      jsonb not null default '[]'::jsonb check (jsonb_typeof(entries) = 'array'),
  erp_code     integer,
  sent_at      timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid references auth.users (id),
  updated_by   uuid references auth.users (id)
);
create index if not exists work_structures_work_idx on public.work_structures (work_id);

drop trigger if exists work_structures_set_updated_at on public.work_structures;
create trigger work_structures_set_updated_at before update on public.work_structures
  for each row execute function public.set_updated_at();

alter table public.work_structures enable row level security;
drop policy if exists work_structures_select on public.work_structures;
create policy work_structures_select on public.work_structures for select to authenticated
  using (public.auth_has_permission('contract.read', work_id));
drop policy if exists work_structures_write on public.work_structures;
create policy work_structures_write on public.work_structures for all to authenticated
  using (public.auth_has_permission('contract.manage', work_id))
  with check (public.auth_has_permission('contract.manage', work_id));
grant select, insert, update, delete on public.work_structures to authenticated;

create table if not exists public.contract_measurements (
  id                   uuid primary key default gen_random_uuid(),
  contract_request_id  uuid not null references public.contract_requests (id) on delete cascade,
  number               integer not null,
  period_start         date not null,
  period_end           date not null check (period_end >= period_start),
  structure_id         uuid references public.work_structures (id),
  notes                text,
  lines                jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  erp_number           integer,
  sent_at              timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  created_by           uuid references auth.users (id),
  updated_by           uuid references auth.users (id),
  unique (contract_request_id, number)
);

drop trigger if exists contract_measurements_set_updated_at on public.contract_measurements;
create trigger contract_measurements_set_updated_at before update on public.contract_measurements
  for each row execute function public.set_updated_at();

alter table public.contract_measurements enable row level security;
drop policy if exists contract_measurements_select on public.contract_measurements;
create policy contract_measurements_select on public.contract_measurements for select to authenticated
  using (public.auth_has_permission('contract.read', public.contract_request_work_id(contract_request_id)));
drop policy if exists contract_measurements_write on public.contract_measurements;
create policy contract_measurements_write on public.contract_measurements for all to authenticated
  using (public.auth_has_permission('contract.manage', public.contract_request_work_id(contract_request_id)))
  with check (public.auth_has_permission('contract.manage', public.contract_request_work_id(contract_request_id)));
grant select, insert, update, delete on public.contract_measurements to authenticated;
