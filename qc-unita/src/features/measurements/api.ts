/** Hooks de dados (TanStack Query) das estruturas da obra e das medições de contrato. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MeasurementDTO, SaveMeasurementInput, SaveStructureInput, WorkStructureDTO } from '@shared/contracts'
import { api } from '@/lib/api'

export const useStructures = (workId: string) =>
  useQuery({ queryKey: ['structures', workId], queryFn: () => api<WorkStructureDTO[]>(`/works/${workId}/structures`), enabled: !!workId })

export function useStructureMutations(workId: string) {
  const qc = useQueryClient()
  const onSuccess = () => qc.invalidateQueries({ queryKey: ['structures', workId] })
  return {
    create: useMutation({ mutationFn: (b: SaveStructureInput) => api<{ id: string }>(`/works/${workId}/structures`, { method: 'POST', body: b }), onSuccess }),
    update: useMutation({ mutationFn: ({ id, ...b }: SaveStructureInput & { id: string }) => api(`/structures/${id}`, { method: 'PUT', body: b }), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => api(`/structures/${id}`, { method: 'DELETE' }), onSuccess }),
    // Envio que falha no meio também grava o que foi feito: recarrega nos dois casos
    send: useMutation({ mutationFn: (id: string) => api<{ erpCode: number }>(`/structures/${id}/erp`, { method: 'POST' }), onSettled: onSuccess }),
  }
}

export const useMeasurements = (contractId: string) =>
  useQuery({ queryKey: ['measurements', contractId], queryFn: () => api<MeasurementDTO[]>(`/contracts/${contractId}/measurements`), enabled: !!contractId })

export function useMeasurementMutations(contractId: string) {
  const qc = useQueryClient()
  const onSuccess = () => qc.invalidateQueries({ queryKey: ['measurements', contractId] })
  return {
    setStructure: useMutation({
      mutationFn: (structureId: string | null) => api(`/contracts/${contractId}/structure`, { method: 'PUT', body: { structureId } }),
      onSuccess: () => qc.invalidateQueries({ queryKey: ['contract', contractId] }),
    }),
    create: useMutation({ mutationFn: (b: SaveMeasurementInput) => api<{ id: string }>(`/contracts/${contractId}/measurements`, { method: 'POST', body: b }), onSuccess }),
    update: useMutation({ mutationFn: ({ id, ...b }: SaveMeasurementInput & { id: string }) => api(`/measurements/${id}`, { method: 'PUT', body: b }), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => api(`/measurements/${id}`, { method: 'DELETE' }), onSuccess }),
    send: useMutation({ mutationFn: (id: string) => api<{ erpNumber: number }>(`/measurements/${id}/erp`, { method: 'POST' }), onSettled: onSuccess }),
  }
}

/**
 * Vincula (ou desvincula) uma estrutura a vários contratos, um por vez. Para no primeiro recusado
 * (ex.: contrato já medido) e diz qual; os anteriores ficam gravados.
 */
export function useLinkStructure(workId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (changes: { contractId: string; structureId: string | null }[]) => {
      for (const ch of changes) await api(`/contracts/${ch.contractId}/structure`, { method: 'PUT', body: { structureId: ch.structureId } })
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['contracts', workId] })
      void qc.invalidateQueries({ queryKey: ['contract'] })
    },
  })
}
