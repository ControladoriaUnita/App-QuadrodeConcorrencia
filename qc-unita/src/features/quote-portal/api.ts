/**
 * Cliente do link de cotação (fornecedor, sem login). A sessão é um cookie HttpOnly que o servidor
 * grava depois do código de 6 dígitos; o navegador o manda sozinho nas chamadas a /api/cotacao.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiErrorBody, QuotePortalDataDTO, QuotePortalStateDTO, QuoteSubmitInput } from '@shared/contracts'
import { mimeOf } from '@/features/attachments/api'
import { ApiError } from '@/lib/api'

async function portalApi<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/cotacao/${encodeURIComponent(token)}${path}`, {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) {
    const e = (data as ApiErrorBody | null)?.error
    throw new ApiError(res.status, e?.code ?? 'HTTP', e?.message ?? `Erro ${res.status}`)
  }
  return data as T
}

const keys = {
  state: (t: string) => ['quote-portal', t, 'state'] as const,
  data: (t: string) => ['quote-portal', t, 'data'] as const,
}

export const usePortalState = (token: string) =>
  useQuery({ queryKey: keys.state(token), queryFn: () => portalApi<QuotePortalStateDTO>(token, ''), retry: false })

export const usePortalData = (token: string, enabled: boolean) =>
  useQuery({ queryKey: keys.data(token), queryFn: () => portalApi<QuotePortalDataDTO>(token, '/dados'), enabled, retry: false })

export function usePortalMutations(token: string) {
  const qc = useQueryClient()
  const setData = (d: QuotePortalDataDTO) => qc.setQueryData(keys.data(token), d)
  return {
    sendCode: useMutation({ mutationFn: () => portalApi<{ emailHint: string }>(token, '/codigo', { method: 'POST' }) }),
    verify: useMutation({
      mutationFn: (code: string) => portalApi(token, '/entrar', { method: 'POST', body: { code } }),
      onSuccess: () => qc.invalidateQueries({ queryKey: keys.state(token) }),
    }),
    submit: useMutation({
      mutationFn: (b: QuoteSubmitInput) => portalApi<QuotePortalDataDTO>(token, '/proposta', { method: 'PUT', body: b }),
      onSuccess: setData,
    }),
    upload: useMutation({
      mutationFn: async (file: File) => {
        const meta = { fileName: file.name, mimeType: mimeOf(file) ?? 'application/octet-stream', sizeBytes: file.size }
        const ticket = await portalApi<{ storagePath: string; uploadUrl: string; headers: Record<string, string> }>(token, '/anexos/envio', { method: 'POST', body: meta })
        const put = await fetch(ticket.uploadUrl, { method: 'PUT', headers: ticket.headers, body: file })
        if (!put.ok) throw new Error('Não foi possível enviar o arquivo. Tente de novo.')
        return portalApi<QuotePortalDataDTO>(token, '/anexos', { method: 'POST', body: { ...meta, storagePath: ticket.storagePath } })
      },
      onSuccess: setData,
    }),
  }
}
