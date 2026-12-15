-- =============================================================================
-- 032_contract_structure.sql
-- Estrutura (torres e pavimentos) amarrada ao contrato: as medições do contrato usam essa estrutura,
-- e cada serviço é medido por pavimento. A estrutura é escolhida depois de concluída a solicitação
-- (na tela de medições), então structure_id também pode mudar fora do rascunho.
-- Idempotente.
-- =============================================================================

alter table public.contract_requests add column if not exists structure_id uuid references public.work_structures (id) on delete set null;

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
     (to_jsonb(new) - 'status' - 'erp_contract_id' - 'erp_advance_orders' - 'structure_id' - 'submitted_at' - 'submitted_by' - 'sent_to_erp_at'
                    - 'signed_on' - 'cancel_reason' - 'updated_at' - 'updated_by')
     is distinct from
     (to_jsonb(old) - 'status' - 'erp_contract_id' - 'erp_advance_orders' - 'structure_id' - 'submitted_at' - 'submitted_by' - 'sent_to_erp_at'
                    - 'signed_on' - 'cancel_reason' - 'updated_at' - 'updated_by') then
    raise exception 'CONTRACT_LOCKED: solicitação % não está em rascunho', old.code using errcode = 'P0001';
  end if;
  if old.status in ('cancelled', 'signed') and new.status is distinct from old.status then
    raise exception 'CONTRACT_LOCKED: solicitação % encerrada', old.code using errcode = 'P0001';
  end if;
  return new;
end;
$$;
