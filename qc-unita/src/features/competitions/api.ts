/**
 * Hooks de dados (TanStack Query) das concorrências.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AuditLogDTO,
  BudgetPackageDTO,
  CompetitionDetailDTO,
  CreateCompetitionInput,
  DecideApprovalInput,
  AddQcItemInput,
  SetReferenceLinesInput,
  SupplierDTO,
  UpdateItemInput,
  UpdateRevisionInput,
  UpdateSupplierTermsInput,
  UpsertPricesInput,
  WorkDTO,
} from '@shared/contracts'
import { api } from '@/lib/api'

export const keys = {
  detail: (id: string, revisionId?: string) => ['competition', id, revisionId ?? 'current'] as const,
  audit: (id: string) => ['competition-audit', id] as const,
}

export const useWorks = () => useQuery({ queryKey: ['works'], queryFn: () => api<WorkDTO[]>('/works') })
export const usePackages = (workId: string | undefined) =>
  useQuery({ queryKey: ['packages', workId], queryFn: () => api<BudgetPackageDTO[]>(`/works/${workId}/packages`), enabled: !!workId })
export const useSuppliers = (search = '') =>
  useQuery({
    queryKey: ['suppliers', search],
    queryFn: () => api<SupplierDTO[]>(`/suppliers${search ? `?search=${encodeURIComponent(search)}` : ''}`),
    placeholderData: (prev) => prev,
  })

export const useCompetition = (id: string, revisionId?: string) =>
  useQuery({
    queryKey: keys.detail(id, revisionId),
    queryFn: () => api<CompetitionDetailDTO>(`/competitions/${id}${revisionId ? `?revisionId=${revisionId}` : ''}`),
  })

export const useAudit = (id: string, enabled: boolean) =>
  useQuery({ queryKey: keys.audit(id), queryFn: () => api<AuditLogDTO[]>(`/competitions/${id}/audit`), enabled })

function useInvalidate(competitionId: string) {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['competition', competitionId] })
    qc.invalidateQueries({ queryKey: keys.audit(competitionId) })
    // Aprovação libera o saldo do QC de material; trocar o tipo do pedido cancela o contrato em rascunho
    qc.invalidateQueries({ queryKey: ['payments', 'qc', competitionId] })
    qc.invalidateQueries({ queryKey: ['contracts', '', competitionId] })
    // Listas e resumo da obra não estão na tela do QC: ficam marcadas como velhas e recarregam ao
    // serem abertas (antes, cada valor digitado no mapa recarregava também a lista de obras)
    qc.invalidateQueries({ queryKey: ['competitions'], refetchType: 'none' })
    qc.invalidateQueries({ queryKey: ['work-overview'], refetchType: 'none' })
    qc.invalidateQueries({ queryKey: ['works'], refetchType: 'none' })
  }
}

export function useCreateCompetition() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateCompetitionInput) => api<{ competitionId: string; revisionId: string }>('/competitions', { method: 'POST', body: input }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['competitions'] })
      qc.invalidateQueries({ queryKey: ['work-overview'] })
      qc.invalidateQueries({ queryKey: ['works'] })
    },
  })
}

export function useQcMutations(competitionId: string, revisionId: string) {
  const qc = useQueryClient()
  const invalidate = useInvalidate(competitionId)
  const base = `/revisions/${revisionId}`
  const opts = { onSuccess: invalidate }
  /** Mudanças nas linhas puxadas também mudam o comprometido do orçamento */
  const withBudget = {
    onSuccess: () => {
      invalidate()
      qc.invalidateQueries({ queryKey: ['budget-lines'] })
    },
  }

  return {
    updateRevision: useMutation({ mutationFn: (b: UpdateRevisionInput) => api(base, { method: 'PATCH', body: b }), ...opts }),
    updateItem: useMutation({
      mutationFn: ({ itemId, ...b }: UpdateItemInput & { itemId: string }) => api(`${base}/items/${itemId}`, { method: 'PATCH', body: b }),
      // Atualização otimista (mesmo padrão dos preços): quantidade, %, cotação escolhida etc. entram
      // na hora e o domínio recalcula os totais no cliente, sem esperar o servidor
      onMutate: async ({ itemId, ...patch }) => {
        const key = ['competition', competitionId]
        await qc.cancelQueries({ queryKey: key })
        const snapshots = qc.getQueriesData<CompetitionDetailDTO>({ queryKey: key })
        for (const [k, d] of snapshots) {
          if (!d || d.revision.id !== revisionId) continue
          qc.setQueryData(k, { ...d, items: d.items.map((i) => (i.id === itemId ? { ...i, ...patch } : i)) })
        }
        return { snapshots }
      },
      onError: (_e, _b, ctx) => ctx?.snapshots.forEach(([k, d]) => qc.setQueryData(k, d)),
      onSettled: invalidate,
    }),
    addSupplier: useMutation({ mutationFn: (supplierId: string) => api(`${base}/suppliers`, { method: 'POST', body: { supplierId } }), ...opts }),
    updateSupplier: useMutation({
      mutationFn: ({ id, ...b }: UpdateSupplierTermsInput & { id: string }) => api(`${base}/suppliers/${id}`, { method: 'PATCH', body: b }),
      ...opts,
    }),
    addExternalSupplier: useMutation({
      mutationFn: (b: { taxId: string; email: string }) => api(`${base}/suppliers/external`, { method: 'POST', body: b }),
      ...opts,
    }),
    removeSupplier: useMutation({ mutationFn: (id: string) => api(`${base}/suppliers/${id}`, { method: 'DELETE' }), ...opts }),
    upsertPrices: useMutation({
      mutationFn: (b: UpsertPricesInput) => api(`${base}/prices`, { method: 'PUT', body: b }),
      // Atualização otimista: o domínio recalcula a melhor condição no cliente imediatamente
      onMutate: async (b) => {
        const key = ['competition', competitionId]
        await qc.cancelQueries({ queryKey: key })
        const snapshots = qc.getQueriesData<CompetitionDetailDTO>({ queryKey: key })
        for (const [k, d] of snapshots) {
          if (!d || d.revision.id !== revisionId) continue
          const prices = [...d.prices]
          for (const p of b.prices) {
            const i = prices.findIndex((x) => x.itemId === p.itemId && x.competitionSupplierId === p.competitionSupplierId)
            // Preço digitado tira o "Não possuo" (o servidor faz o mesmo)
            const row = { competitionSupplierId: p.competitionSupplierId, itemId: p.itemId, unitPrice: p.unitPrice, notes: p.notes ?? prices[i]?.notes ?? null, unavailable: p.unitPrice === null ? prices[i]?.unavailable : false }
            if (i >= 0) prices[i] = row
            else prices.push(row)
          }
          qc.setQueryData(k, { ...d, prices })
        }
        return { snapshots }
      },
      onError: (_e, _b, ctx) => ctx?.snapshots.forEach(([k, d]) => qc.setQueryData(k, d)),
      onSettled: invalidate,
    }),
    setOverride: useMutation({
      mutationFn: (b: { itemId: string; competitionSupplierId: string | null; reason?: string }) => api(`${base}/overrides`, { method: 'PUT', body: b }),
      ...opts,
    }),
    submit: useMutation({ mutationFn: (flowId: string) => api<{ steps: number }>(`${base}/submit`, { method: 'POST', body: { flowId } }), ...opts }),
    setReferenceLines: useMutation({
      mutationFn: ({ referenceId, links }: { referenceId: string } & SetReferenceLinesInput) =>
        api(`${base}/references/${referenceId}/lines`, { method: 'PUT', body: { links } }),
      ...withBudget,
    }),
    addLines: useMutation({
      mutationFn: ({ selection, fillMap }: { selection: Map<string, string>; fillMap: boolean }) =>
        api<{ createdReferences: number; mergedReferences: number }>(`${base}/lines`, {
          method: 'POST',
          body: { lineIds: [...selection.keys()], shares: Object.fromEntries(selection), fillMap },
        }),
      ...withBudget,
    }),
    removeReference: useMutation({
      mutationFn: (referenceId: string) => api(`${base}/references/${referenceId}`, { method: 'DELETE' }),
      ...withBudget,
    }),
    addItem: useMutation({ mutationFn: (b: AddQcItemInput) => api<{ id: string }>(`${base}/items`, { method: 'POST', body: b }), ...opts }),
    fillFromReferences: useMutation({ mutationFn: () => api<{ created: number }>(`${base}/items/fill-from-references`, { method: 'POST' }), ...opts }),
    setItemReferences: useMutation({
      mutationFn: ({ itemId, referenceIds }: { itemId: string; referenceIds: string[] }) => api(`${base}/items/${itemId}/references`, { method: 'PUT', body: { referenceIds } }),
      ...opts,
    }),
    removeItem: useMutation({ mutationFn: (itemId: string) => api(`${base}/items/${itemId}`, { method: 'DELETE' }), ...opts }),
    decide: useMutation({ mutationFn: (b: DecideApprovalInput) => api<{ outcome: string }>(`${base}/approvals`, { method: 'POST', body: b }), ...opts }),
  }
}

export function useCreateRevision(competitionId: string) {
  const invalidate = useInvalidate(competitionId)
  return useMutation({
    mutationFn: (reason: string) => api<{ revisionId: string }>(`/competitions/${competitionId}/revisions`, { method: 'POST', body: { reason } }),
    onSuccess: invalidate,
  })
}
