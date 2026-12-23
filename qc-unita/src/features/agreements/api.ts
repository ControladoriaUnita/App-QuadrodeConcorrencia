/** Hooks de dados dos Acordos corporativos da obra. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AgreementListDTO, SaveAgreementInput } from '@shared/contracts'
import { api } from '@/lib/api'

export const useAgreements = (workId: string) =>
  useQuery({ queryKey: ['agreements', workId], queryFn: () => api<AgreementListDTO>(`/works/${workId}/agreements`), enabled: !!workId })

export function useAgreementMutations(workId: string) {
  const qc = useQueryClient()
  // A verba amarrada muda o saldo das linhas do orçamento
  const onSuccess = () => Promise.all(['agreements', 'payments', 'budget-lines'].map((k) => qc.invalidateQueries({ queryKey: [k] })))
  return {
    save: useMutation({ mutationFn: ({ number, ...b }: SaveAgreementInput & { number: number }) => api(`/works/${workId}/agreements/${number}`, { method: 'PUT', body: b }), onSuccess }),
    createPayment: useMutation({ mutationFn: (number: number) => api<{ id: string }>(`/works/${workId}/agreements/${number}/payments`, { method: 'POST' }), onSuccess }),
  }
}
