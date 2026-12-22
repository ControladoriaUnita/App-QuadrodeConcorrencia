-- =============================================================================
-- 042_payment_from_qc.sql
-- QC de material gera processos de pagamento (AP) em vez de contrato: o AP guarda o QC de origem.
--   * O saldo (aprovado no QC menos os APs) é calculado pela API; o insumo do QC vai no JSON do item.
--   * QC excluído: o AP fica, sem o vínculo.
-- Idempotente. Não altera dados existentes. Rodar ANTES de publicar a versão que usa a coluna.
-- =============================================================================

alter table public.payment_requests
  add column if not exists competition_id uuid references public.competitions (id) on delete set null;
create index if not exists payment_requests_competition_idx on public.payment_requests (competition_id);

notify pgrst, 'reload schema';
