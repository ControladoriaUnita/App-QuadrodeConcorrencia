-- =============================================================================
-- 033_contract_suppliers.sql
-- Contrato com múltiplos fornecedores: definido no QC e levado para a solicitação e para o UAU.
--
--   * competitions.contract_supplier_ids: fornecedores do contrato. Vazio = um só (a vencedora).
--     A vencedora é sempre o contratado principal; os demais entram na medição.
--   * contract_measurements.supplier_id: fornecedor da medição (null = o contratado principal).
-- Idempotente.
-- =============================================================================

alter table public.competitions add column if not exists contract_supplier_ids uuid[] not null default '{}';
alter table public.contract_measurements add column if not exists supplier_id uuid references public.suppliers (id);
