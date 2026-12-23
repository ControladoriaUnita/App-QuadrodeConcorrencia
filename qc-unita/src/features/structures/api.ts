/** Hooks de dados das Estruturas de contrato da obra. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SaveStructureInput, WorkStructureDTO } from '@shared/contracts'
import { api } from '@/lib/api'

export const useStructures = (workId: string) =>
  useQuery({ queryKey: ['structures', workId], queryFn: () => api<WorkStructureDTO[]>(`/works/${workId}/structures`), enabled: !!workId })

export function useStructureMutations(workId: string) {
  const qc = useQueryClient()
  const refresh = () => qc.invalidateQueries({ queryKey: ['structures', workId] })
  return {
    save: useMutation({
      mutationFn: ({ id, ...b }: SaveStructureInput & { id: string | null }) => (id ? api(`/structures/${id}`, { method: 'PUT', body: b }) : api(`/works/${workId}/structures`, { method: 'POST', body: b })),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (id: string) => api(`/structures/${id}`, { method: 'DELETE' }), onSuccess: refresh }),
    // Estrutura grande vai em várias chamadas; cada uma continua de onde a anterior parou
    send: useMutation({
      mutationFn: async (id: string) => {
        for (;;) {
          const r = await api<{ done: boolean }>(`/structures/${id}/erp`, { method: 'POST' })
          await refresh()
          if (r.done) return
        }
      },
      onSettled: refresh,
    }),
  }
}
