/** Links de cotação em memória (modo demonstração), mesmas regras da migration 030. */
import type { QuoteInviteRecord, QuoteRepository } from '../../application/ports'
import type { AuditCtx, MemoryDb } from './memory-db'

const TABLE = 'quote_invites'

export function createMemoryQuotes(db: MemoryDb, audit: AuditCtx): QuoteRepository {
  const all = () => db.all<QuoteInviteRecord>(TABLE)
  return {
    async listActive(competitionId) {
      return all()
        .filter((i) => i.competitionId === competitionId && !i.revokedAt)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    },
    async get(id) {
      return db.get<QuoteInviteRecord>(TABLE, id) ?? null
    },
    async getByTokenHash(tokenHash) {
      return all().find((i) => i.tokenHash === tokenHash) ?? null
    },
    async create(d, actorId) {
      const now = new Date().toISOString()
      for (const old of all().filter((i) => i.competitionId === d.competitionId && i.supplierId === d.supplierId && !i.revokedAt)) {
        db.update(TABLE, old.id, { revokedAt: now }, audit)
      }
      return db.insert(TABLE, {
        ...d,
        codeHash: null, codeExpiresAt: null, codeAttempts: 0, verifiedAt: null, lastAccessAt: null,
        submittedAt: null, submitCount: 0, sentAt: null, revokedAt: null, createdBy: actorId,
      }, audit).id
    },
    async update(id, patch) {
      db.update(TABLE, id, patch, audit)
    },
    async setDeadline(competitionId, deadline) {
      for (const i of all().filter((x) => x.competitionId === competitionId && !x.revokedAt)) db.update(TABLE, i.id, { deadline }, audit)
    },
  }
}
