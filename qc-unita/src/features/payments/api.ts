/** Hooks de dados (TanStack Query) do Assistente de Pagamentos da obra. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { PaymentListDTO, SavePaymentInput } from '@shared/contracts'
import { api } from '@/lib/api'

const key = (workId: string) => ['payments', workId] as const

export const usePayments = (workId: string) =>
  useQuery({ queryKey: key(workId), queryFn: () => api<PaymentListDTO>(`/works/${workId}/payments`), enabled: !!workId })

export function usePaymentMutations(workId: string) {
  const qc = useQueryClient()
  // O processo consome a verba das linhas e entra na fila de aprovações
  const onSuccess = () => Promise.all(['payments', 'budget-lines', 'competitions'].map((k) => qc.invalidateQueries({ queryKey: [k] })))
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
      onSuccess,
    }),
  }
}
