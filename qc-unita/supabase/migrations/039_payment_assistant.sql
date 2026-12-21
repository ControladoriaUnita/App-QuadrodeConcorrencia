-- =============================================================================
-- 039_payment_assistant.sql
-- Assistente de Pagamentos: processo de pagamento da obra, ligado a linhas do orçamento vigente e
-- enviado ao UAU (ProcessoPagamento/GerarProcesso) depois da aprovação.
--
--   * payment_requests: um processo por linha. Itens (linha do orçamento, IP, quantidade, valor) e
--     parcelas (vencimento, valor, nota fiscal) em JSON na própria linha; o plano de aprovação
--     também (etapas do fluxo "payment", com papel de cada etapa). Número sequencial por obra (AP-001…).
--   * O valor de cada item consome a verba da linha do orçamento (4ª categoria, "Assistente de
--     pagamento"); estourar o saldo é permitido e sinalizado na tela.
--   * Permissões novas: payment.read (quem vê contratos) e payment.manage (quem mantém o orçamento:
--     budget.import). O administrador ajusta em Usuários e permissões.
--   * Aprovação: fluxo novo do tipo "payment" em Fluxos de aprovação (etapas por cargo e alçada).
--     Quem decide precisa de approval.decide e do papel da etapa (conferido pela API).
--   * Anexos do processo: attachments com entity_type 'payment_request'.
-- Idempotente. Não altera dados existentes.
-- =============================================================================

create table if not exists public.payment_requests (
  id             uuid primary key default gen_random_uuid(),
  work_id        uuid not null references public.works (id) on delete cascade,
  number         integer not null,
  kind           text not null check (kind in ('general', 'planned', 'asset', 'site_cash')),
  status         text not null default 'draft' check (status in ('draft', 'submitted', 'approved', 'rejected', 'cancelled')),
  supplier_id    uuid references public.suppliers (id),
  control_stock  boolean not null default false,
  track_delivery boolean not null default false,
  delivery_on    date,
  notes          text check (notes is null or length(notes) <= 2000),
  items          jsonb not null default '[]'::jsonb,
  installments   jsonb not null default '[]'::jsonb,
  approvals      jsonb not null default '[]'::jsonb,
  total          public.money4 not null default 0 check (total >= 0),
  erp_number     integer,
  sent_at        timestamptz,
  submitted_at   timestamptz,
  submitted_by   uuid references auth.users (id),
  cancel_reason  text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  created_by     uuid references auth.users (id),
  updated_by     uuid references auth.users (id),
  unique (work_id, number)
);
create index if not exists payment_requests_work_idx on public.payment_requests (work_id, number);

-- Número sequencial por obra (o maior + 1), como nos custos fora de escopo
create or replace function public.payment_requests_next_number()
returns trigger language plpgsql
as $$
begin
  if new.number is null or new.number <= 0 then
    perform pg_advisory_xact_lock(hashtext('payment_requests:' || new.work_id::text));
    select coalesce(max(number), 0) + 1 into new.number from public.payment_requests where work_id = new.work_id;
  end if;
  return new;
end;
$$;

drop trigger if exists payment_requests_number on public.payment_requests;
create trigger payment_requests_number before insert on public.payment_requests
  for each row execute function public.payment_requests_next_number();
drop trigger if exists payment_requests_set_updated_at on public.payment_requests;
create trigger payment_requests_set_updated_at before update on public.payment_requests
  for each row execute function public.set_updated_at();
drop trigger if exists payment_requests_audit on public.payment_requests;
create trigger payment_requests_audit after insert or update or delete on public.payment_requests
  for each row execute function public.audit_row_changes();

-- Permissões ------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('payment.read', 'Ver o Assistente de Pagamentos'),
  ('payment.manage', 'Lançar processos no Assistente de Pagamentos')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_id)
select rp.role_id, p.id
  from public.role_permissions rp
  join public.permissions b on b.id = rp.permission_id and b.key = 'contract.read'
  cross join public.permissions p
 where p.key = 'payment.read'
on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select rp.role_id, p.id
  from public.role_permissions rp
  join public.permissions b on b.id = rp.permission_id and b.key = 'budget.import'
  cross join public.permissions p
 where p.key in ('payment.read', 'payment.manage')
on conflict do nothing;

-- Fluxo de aprovação do tipo "payment" ---------------------------------------------
alter table public.approval_flows drop constraint if exists approval_flows_kind_check;
alter table public.approval_flows add constraint approval_flows_kind_check
  check (kind in ('competition', 'deviation', 'addendum', 'deadline', 'payment'));

-- Fluxo inicial (uma etapa: Gerente / Coordenador de Obra); o administrador troca cargos e alçadas
do $$
declare v_flow uuid;
begin
  if exists (select 1 from public.approval_flows where kind = 'payment') then
    return;
  end if;
  insert into public.approval_flows (kind, name) values ('payment', 'Assistente de pagamento (padrão)') returning id into v_flow;
  insert into public.approval_flow_steps (flow_id, step_order, name, role_id)
  select v_flow, 1, 'Gerente / Coordenador de Obra', id from public.roles where key = 'manager';
  -- Sem o cargo de gerente, o fluxo fica sem etapas: desativado até o administrador configurar
  if not exists (select 1 from public.approval_flow_steps where flow_id = v_flow) then
    update public.approval_flows set active = false where id = v_flow;
  end if;
end $$;

-- Anexos do processo -----------------------------------------------------------------
alter table public.attachments drop constraint if exists attachments_entity_type_check;
alter table public.attachments add constraint attachments_entity_type_check check (entity_type in (
  'work', 'budget', 'competition', 'competition_revision', 'supplier_proposal', 'supplier',
  'contract_request', 'contract_addendum', 'payment_request'));

-- RLS --------------------------------------------------------------------------------
alter table public.payment_requests enable row level security;
drop policy if exists payment_requests_select on public.payment_requests;
create policy payment_requests_select on public.payment_requests for select to authenticated
  using (public.auth_has_permission('payment.read', work_id));
drop policy if exists payment_requests_insert on public.payment_requests;
create policy payment_requests_insert on public.payment_requests for insert to authenticated
  with check (public.auth_has_permission('payment.manage', work_id));
-- Quem lança edita e envia; quem aprova grava a decisão no plano (a etapa e o papel são conferidos pela API)
drop policy if exists payment_requests_update on public.payment_requests;
create policy payment_requests_update on public.payment_requests for update to authenticated
  using (public.auth_has_permission('payment.manage', work_id) or public.auth_has_permission('approval.decide', work_id))
  with check (public.auth_has_permission('payment.manage', work_id) or public.auth_has_permission('approval.decide', work_id));
drop policy if exists payment_requests_delete on public.payment_requests;
create policy payment_requests_delete on public.payment_requests for delete to authenticated
  using (status = 'draft' and public.auth_has_permission('payment.manage', work_id));

grant select, insert, update, delete on public.payment_requests to authenticated;
