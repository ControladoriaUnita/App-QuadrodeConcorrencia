-- =============================================================================
-- 043_process_generator_names.sql
-- O Assistente de Pagamentos passa a se chamar Gerador de Processos (GP): nome das permissões e do
-- fluxo de aprovação padrão. Só textos; fluxo que já foi renomeado no app fica como está.
-- Idempotente. Pode rodar antes ou depois de publicar.
-- =============================================================================

update public.permissions set description = 'Ver o Gerador de Processos' where key = 'payment.read';
update public.permissions set description = 'Lançar processos no Gerador de Processos' where key = 'payment.manage';
update public.approval_flows set name = 'Gerador de processos (padrão)'
 where kind = 'payment' and name = 'Assistente de pagamento (padrão)';
