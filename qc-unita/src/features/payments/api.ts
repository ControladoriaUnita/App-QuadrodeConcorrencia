/** Hooks de dados (TanStack Query) do Gerador de Processos da obra. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { PaymentListDTO, PaymentOrderDTO, QcPaymentsDTO, SavePaymentInput } from '@shared/contracts'
import { api } from '@/lib/api'

const key = (workId: string) => ['payments', workId] as const

export const usePayments = (workId: string) =>
  useQuery({ queryKey: key(workId), queryFn: () => api<PaymentListDTO>(`/works/${workId}/payments`), enabled: !!workId })

/** OC e entrega dos GPs no UAU: leitura demorada (segundos), à parte da lista */
export const usePaymentOrders = (workId: string, enabled: boolean) =>
  useQuery({ queryKey: ['payment-orders', workId], queryFn: () => api<Record<string, PaymentOrderDTO>>(`/works/${workId}/payments/erp`), enabled, staleTime: 60_000, retry: false })

export const usePaymentOrder = (id: string) =>
  useQuery({ queryKey: ['payment-orders', 'one', id], queryFn: () => api<PaymentOrderDTO | null>(`/payments/${id}/erp`), staleTime: 60_000, retry: false })

/** Saldo do QC de material; `except` tira da conta o GP em edição */
export const useQcPayments = (competitionId: string, except?: string) =>
  useQuery({
    queryKey: ['payments', 'qc', competitionId, except ?? ''],
    queryFn: () => api<QcPaymentsDTO>(`/competitions/${competitionId}/payments${except ? `?except=${except}` : ''}`),
    enabled: !!competitionId,
  })

export function useCreateQcPayment(competitionId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (supplierId: string) => api<{ id: string; number: number }>(`/competitions/${competitionId}/payments`, { method: 'POST', body: { supplierId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['payments'] }),
  })
}

export function usePaymentMutations(workId: string) {
  const qc = useQueryClient()
  // O processo consome a verba das linhas e entra na fila de aprovações
  const onSuccess = () => Promise.all(['payments', 'agreements', 'budget-lines', 'competitions', 'competition'].map((k) => qc.invalidateQueries({ queryKey: [k] })))
  const post = (path: string, body?: unknown) => api(path, { method: 'POST', ...(body !== undefined && { body }) })
  return {
    create: useMutation({ mutationFn: (b: SavePaymentInput) => api<{ id: string; number: number }>(`/works/${workId}/payments`, { method: 'POST', body: b }), onSuccess }),
    update: useMutation({ mutationFn: ({ id, ...b }: SavePaymentInput & { id: string }) => api(`/payments/${id}`, { method: 'PUT', body: b }), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => api(`/payments/${id}`, { method: 'DELETE' }), onSuccess }),
    submit: useMutation({ mutationFn: (id: string) => post(`/payments/${id}/submit`), onSuccess }),
    decide: useMutation({
      mutationFn: ({ id, ...b }: { id: string; decision: 'approved' | 'rejected' | 'returned'; comment: string | null }) => post(`/payments/${id}/decide`, b),
      onSuccess,
    }),
    cancel: useMutation({ mutationFn: ({ id, reason }: { id: string; reason: string }) => post(`/payments/${id}/cancel`, { reason }), onSuccess }),
    send: useMutation({
      mutationFn: ({ id, deliveryOn }: { id: string; deliveryOn: string | null }) => api<{ erpNumber: number }>(`/payments/${id}/erp`, { method: 'POST', body: { deliveryOn } }),
      onSuccess: () => Promise.all([onSuccess(), qc.invalidateQueries({ queryKey: ['payment-orders'] })]),
    }),
  }
}
