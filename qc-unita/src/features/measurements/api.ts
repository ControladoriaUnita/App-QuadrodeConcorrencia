/** Hooks de dados (TanStack Query) das medições de contratos do UAU. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MeasurementContractDetailDTO, MeasurementContractSummaryDTO, SaveMeasurementInput, SendMeasurementInput } from '@shared/contracts'
import { api } from '@/lib/api'

export const useMeasurementContracts = (workId: string) =>
  useQuery({ queryKey: ['measurement-contracts', workId], queryFn: () => api<MeasurementContractSummaryDTO[]>(`/works/${workId}/measurement-contracts`), enabled: !!workId })

export const useMeasurementContract = (workId: string, number: number) =>
  useQuery({
    queryKey: ['measurement-contract', workId, number],
    queryFn: () => api<MeasurementContractDetailDTO>(`/works/${workId}/measurement-contracts/${number}`),
    enabled: !!workId && number > 0,
  })

export function useMeasurementMutations(workId: string, number: number) {
  const qc = useQueryClient()
  // A medição entra (ou sai) da fila de aprovações
  const onSettled = () => Promise.all([qc.invalidateQueries({ queryKey: ['measurement-contract', workId, number] }), qc.invalidateQueries({ queryKey: ['competitions'] })])
  const post = (path: string, body?: unknown) => api(path, { method: 'POST', ...(body !== undefined && { body }) })
  return {
    create: useMutation({ mutationFn: (b: SaveMeasurementInput) => api<{ id: string }>(`/works/${workId}/measurement-contracts/${number}/measurements`, { method: 'POST', body: b }), onSettled }),
    update: useMutation({ mutationFn: ({ id, ...b }: SaveMeasurementInput & { id: string }) => api(`/measurements/${id}`, { method: 'PUT', body: b }), onSettled }),
    remove: useMutation({ mutationFn: (id: string) => api(`/measurements/${id}`, { method: 'DELETE' }), onSettled }),
    submit: useMutation({ mutationFn: (id: string) => post(`/measurements/${id}/submit`), onSettled }),
    decide: useMutation({
      mutationFn: ({ id, ...b }: { id: string; decision: 'approved' | 'rejected' | 'returned'; comment: string | null }) => post(`/measurements/${id}/decide`, b),
      onSettled,
    }),
    // Envio que falha no meio também grava o que foi feito: recarrega nos dois casos
    send: useMutation({ mutationFn: ({ id, ...b }: SendMeasurementInput & { id: string }) => api<{ erpNumber: number }>(`/measurements/${id}/erp`, { method: 'POST', body: b }), onSettled }),
  }
}
