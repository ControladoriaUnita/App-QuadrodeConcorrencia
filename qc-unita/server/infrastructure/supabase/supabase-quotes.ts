/**
 * Links de cotação no Supabase (migration 030). Com o client do usuário o RLS reaplica
 * competition.read (leitura) e proposal.edit (gravação); o portal do fornecedor usa o client
 * de serviço (não há usuário logado).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { QuoteInvitePatch, QuoteInviteRecord, QuoteRepository } from '../../application/ports'

function must<T = unknown>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

const COLS = `id, competitionId:competition_id, supplierId:supplier_id, email, tokenHash:token_hash, deadline,
  codeHash:code_hash, codeExpiresAt:code_expires_at, codeAttempts:code_attempts, verifiedAt:verified_at,
  lastAccessAt:last_access_at, submittedAt:submitted_at, submitCount:submit_count, sentAt:sent_at,
  revokedAt:revoked_at, createdAt:created_at, createdBy:created_by`

const SNAKE: Record<keyof QuoteInvitePatch, string> = {
  codeHash: 'code_hash',
  codeExpiresAt: 'code_expires_at',
  codeAttempts: 'code_attempts',
  verifiedAt: 'verified_at',
  lastAccessAt: 'last_access_at',
  submittedAt: 'submitted_at',
  submitCount: 'submit_count',
  sentAt: 'sent_at',
  revokedAt: 'revoked_at',
  deadline: 'deadline',
}

export function createSupabaseQuotes(db: SupabaseClient): QuoteRepository {
  return {
    async listActive(competitionId) {
      return must<QuoteInviteRecord[]>(
        await db.from('quote_invites').select(COLS).eq('competition_id', competitionId).is('revoked_at', null).order('created_at'),
      )
    },
    async get(id) {
      return must<QuoteInviteRecord | null>(await db.from('quote_invites').select(COLS).eq('id', id).maybeSingle())
    },
    async getByTokenHash(tokenHash) {
      return must<QuoteInviteRecord | null>(await db.from('quote_invites').select(COLS).eq('token_hash', tokenHash).maybeSingle())
    },
    async create(d, actorId) {
      must(
        await db
          .from('quote_invites')
          .update({ revoked_at: new Date().toISOString() })
          .eq('competition_id', d.competitionId)
          .eq('supplier_id', d.supplierId)
          .is('revoked_at', null),
      )
      const row = must<{ id: string }>(
        await db
          .from('quote_invites')
          .insert({ competition_id: d.competitionId, supplier_id: d.supplierId, email: d.email, token_hash: d.tokenHash, deadline: d.deadline, created_by: actorId })
          .select('id')
          .single(),
      )
      return row.id
    },
    async update(id, patch) {
      const row = Object.fromEntries(Object.entries(patch).map(([k, v]) => [SNAKE[k as keyof QuoteInvitePatch], v]))
      if (Object.keys(row).length) must(await db.from('quote_invites').update(row).eq('id', id))
    },
    async setDeadline(competitionId, deadline) {
      must(await db.from('quote_invites').update({ deadline }).eq('competition_id', competitionId).is('revoked_at', null))
    },
  }
}
