-- =============================================================================
-- 030_quote_portal.sql
-- Link de cotação para os fornecedores do mapa (dinâmica do portal do Cadastro de Fornecedores).
--
--   * quote_invites: um link por fornecedor do QC. O token do link e o código de 6 dígitos
--     enviado por e-mail só ficam como hash (sha256). Vale até a data limite da cotação
--     (deadline); um link novo para o mesmo fornecedor cancela o anterior (revoked_at).
--     O convite aponta para o QC e o fornecedor do cadastro, não para a revisão: o fornecedor
--     cota sempre a revisão corrente, e só enquanto ela está em rascunho.
--   * supplier_proposal_items.unavailable: o fornecedor marcou "Não possuo" o item (sem preço,
--     fica fora da comparação). A nova revisão copia a marcação.
--   * O portal grava pelo servidor com a chave de serviço; a equipe lê os convites com
--     competition.read e cria/cancela com proposal.edit.
-- Idempotente.
-- =============================================================================

alter table public.supplier_proposal_items add column if not exists unavailable boolean not null default false;
alter table public.supplier_proposal_items drop constraint if exists proposal_item_unavailable_no_price;
alter table public.supplier_proposal_items add constraint proposal_item_unavailable_no_price
  check (not unavailable or unit_price is null);

create table if not exists public.quote_invites (
  id               uuid primary key default gen_random_uuid(),
  competition_id   uuid not null references public.competitions (id) on delete cascade,
  supplier_id      uuid not null references public.suppliers (id),
  email            text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  token_hash       text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  deadline         date not null,
  code_hash        text,
  code_expires_at  timestamptz,
  code_attempts    integer not null default 0,
  verified_at      timestamptz,
  last_access_at   timestamptz,
  submitted_at     timestamptz,
  submit_count     integer not null default 0,
  sent_at          timestamptz,
  revoked_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  created_by       uuid references auth.users (id)
);
create index if not exists quote_invites_competition_idx on public.quote_invites (competition_id, supplier_id);
-- Só um link ativo por fornecedor em cada QC
create unique index if not exists quote_invites_one_active
  on public.quote_invites (competition_id, supplier_id) where revoked_at is null;

drop trigger if exists quote_invites_set_updated_at on public.quote_invites;
create trigger quote_invites_set_updated_at before update on public.quote_invites
  for each row execute function public.set_updated_at();

alter table public.quote_invites enable row level security;
drop policy if exists quote_invites_select on public.quote_invites;
create policy quote_invites_select on public.quote_invites for select to authenticated
  using (public.auth_has_permission('competition.read', public.competition_work_id(competition_id)));
drop policy if exists quote_invites_write on public.quote_invites;
create policy quote_invites_write on public.quote_invites for all to authenticated
  using (public.auth_has_permission('proposal.edit', public.competition_work_id(competition_id)))
  with check (public.auth_has_permission('proposal.edit', public.competition_work_id(competition_id)));
grant select, insert, update, delete on public.quote_invites to authenticated;

-- Nova revisão copia também o "Não possuo" de cada preço
create or replace function public.qc_clone_revision(p_revision_id uuid, p_reason text)
returns uuid
language plpgsql security invoker set search_path = public
as $$
declare
  v_src  public.competition_revisions;
  v_new  uuid := gen_random_uuid();
  v_next integer;
begin
  select * into v_src from public.competition_revisions where id = p_revision_id;
  if not found then
    raise exception 'QC_REVISION_NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(max(number), -1) + 1 into v_next
    from public.competition_revisions where competition_id = v_src.competition_id;

  insert into public.competition_revisions (
    id, competition_id, number, status, based_on_revision_id, reason,
    service_start_on, service_end_on, budget_amount, budget_used_amount, budget_adjustment_amount,
    engineering_notes, procurement_notes, contract_type_id, created_by)
  values (
    v_new, v_src.competition_id, v_next, 'draft', v_src.id, p_reason,
    v_src.service_start_on, v_src.service_end_on, v_src.budget_amount, v_src.budget_used_amount,
    v_src.budget_adjustment_amount, v_src.engineering_notes, v_src.procurement_notes,
    v_src.contract_type_id, auth.uid());

  create temporary table _item_map (old_id uuid, new_id uuid) on commit drop;
  insert into _item_map select id, gen_random_uuid() from public.competition_items where revision_id = v_src.id;

  insert into public.competition_items (
    id, revision_id, material_id, sort_order, code, description, unit, budget_quantity, budget_unit_cost,
    quantity, scope_description, contract_notes, pct_material, pct_equipment, pct_retention,
    origin, planning_code, planning_description, out_of_scope_quantity)
  select m.new_id, v_new, i.material_id, i.sort_order, i.code, i.description, i.unit, i.budget_quantity,
         i.budget_unit_cost, i.quantity, i.scope_description, i.contract_notes, i.pct_material,
         i.pct_equipment, i.pct_retention, i.origin, i.planning_code, i.planning_description, i.out_of_scope_quantity
    from public.competition_items i join _item_map m on m.old_id = i.id;

  create temporary table _ref_map (old_id uuid, new_id uuid) on commit drop;
  insert into _ref_map select id, gen_random_uuid() from public.competition_references where revision_id = v_src.id;

  insert into public.competition_references (id, revision_id, material_id, sort_order, code, description, unit)
  select m.new_id, v_new, r.material_id, r.sort_order, r.code, r.description, r.unit
    from public.competition_references r join _ref_map m on m.old_id = r.id;

  insert into public.competition_item_references (revision_id, competition_item_id, reference_id)
  select v_new, im.new_id, rm.new_id
    from public.competition_item_references x
    join _item_map im on im.old_id = x.competition_item_id
    join _ref_map rm on rm.old_id = x.reference_id;

  create temporary table _sup_map (old_id uuid, new_id uuid) on commit drop;
  insert into _sup_map select id, gen_random_uuid() from public.competition_suppliers where revision_id = v_src.id;

  insert into public.competition_suppliers (
    id, revision_id, supplier_id, sort_order, status, legal_name, trade_name, tax_id, contact_name, phone,
    email, cnd_valid_until, delivery_terms, payment_terms, readjustment_terms, notes, strengths, weaknesses)
  select m.new_id, v_new, s.supplier_id, s.sort_order, s.status, s.legal_name, s.trade_name, s.tax_id,
         s.contact_name, s.phone, s.email, s.cnd_valid_until, s.delivery_terms, s.payment_terms,
         s.readjustment_terms, s.notes, s.strengths, s.weaknesses
    from public.competition_suppliers s join _sup_map m on m.old_id = s.id;

  update public.competition_items ni
     set chosen_supplier_id = sm.new_id
    from _item_map im
    join public.competition_items oi on oi.id = im.old_id
    join _sup_map sm on sm.old_id = oi.chosen_supplier_id
   where ni.id = im.new_id;

  create temporary table _prop_map (old_id uuid, new_id uuid) on commit drop;
  insert into _prop_map select id, gen_random_uuid() from public.supplier_proposals where revision_id = v_src.id;

  insert into public.supplier_proposals (
    id, revision_id, competition_supplier_id, proposal_ref, received_on, valid_until, total_amount, notes, created_by)
  select pm.new_id, v_new, sm.new_id, p.proposal_ref, p.received_on, p.valid_until, p.total_amount, p.notes, auth.uid()
    from public.supplier_proposals p
    join _prop_map pm on pm.old_id = p.id
    join _sup_map sm on sm.old_id = p.competition_supplier_id;

  insert into public.supplier_proposal_items (proposal_id, competition_item_id, unit_price, total_price, notes, unavailable)
  select pm.new_id, im.new_id, pi.unit_price, pi.total_price, pi.notes, pi.unavailable
    from public.supplier_proposal_items pi
    join _prop_map pm on pm.old_id = pi.proposal_id
    join _item_map im on im.old_id = pi.competition_item_id;

  -- Linhas do orçamento acompanham as referências
  insert into public.competition_item_links (
    revision_id, reference_id, material_id, package_code, package_description, quantity, budget_unit_cost,
    awarded_unit_price, awarded_total, sort_order, activity_item_id, line_key, budget_share, budget_value)
  select v_new, rm.new_id, l.material_id, l.package_code, l.package_description, l.quantity, l.budget_unit_cost,
         l.awarded_unit_price, l.awarded_total, l.sort_order, l.activity_item_id, l.line_key, l.budget_share, l.budget_value
    from public.competition_item_links l
    join _ref_map rm on rm.old_id = l.reference_id;

  update public.competition_revisions
     set awarded_total = (select awarded_total from public.competition_revisions where id = v_src.id)
   where id = v_new;

  update public.competitions set current_revision_id = v_new, status = 'open' where id = v_src.competition_id;

  return v_new;
end;
$$;
