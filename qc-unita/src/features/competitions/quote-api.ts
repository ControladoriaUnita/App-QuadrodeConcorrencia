/** Hooks do link de cotação (lado da equipe Unità). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateQuoteInviteInput, QuoteInviteCreatedDTO, QuoteInvitesDTO } from '@shared/contracts'
import { api } from '@/lib/api'

const key = (competitionId: string) => ['quote-invites', competitionId] as const

export const useQuoteInvites = (competitionId: string) =>
  useQuery({ queryKey: key(competitionId), queryFn: () => api<QuoteInvitesDTO>(`/competitions/${competitionId}/quote-invites`) })

export function useQuoteMutations(competitionId: string) {
  const qc = useQueryClient()
  const invalidate = () => qc.invalidateQueries({ queryKey: key(competitionId) })
  return {
    create: useMutation({
      mutationFn: (b: CreateQuoteInviteInput) => api<QuoteInviteCreatedDTO>(`/competitions/${competitionId}/quote-invites`, { method: 'POST', body: b }),
      onSettled: invalidate,
    }),
    revoke: useMutation({ mutationFn: (id: string) => api(`/quote-invites/${id}`, { method: 'DELETE' }), onSettled: invalidate }),
    setDeadline: useMutation({
      mutationFn: (deadline: string) => api(`/competitions/${competitionId}/quote-deadline`, { method: 'PUT', body: { deadline } }),
      onSettled: invalidate,
    }),
  }
}
