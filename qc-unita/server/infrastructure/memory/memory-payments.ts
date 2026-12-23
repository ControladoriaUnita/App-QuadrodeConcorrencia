/**
 * Processos do Gerador de Processos em memória (modo demonstração). Mesmo formato da tabela
 * payment_requests (migration 039): itens, parcelas e plano de aprovação em JSON na própria linha.
 */
import type { PaymentRecord, PaymentRepository } from '../../application/ports'
import type { AuditCtx, MemoryDb, Row } from './memory-db'

const TABLE = 'payment_requests'

export function createMemoryPayments(db: MemoryDb, audit: AuditCtx): PaymentRepository {
  const toRecord = (r: Row): PaymentRecord => ({
    id: r.id,
    competitionId: (r.competitionId as string) ?? null,
    competitionCode: r.competitionId ? ((db.get('competitions', r.competitionId as string)?.code as string) ?? null) : null,
    agreementId: (r.agreementId as string) ?? null,
    workId: r.workId as string,
    number: r.number as number,
    kind: r.kind as PaymentRecord['kind'],
    status: r.status as PaymentRecord['status'],
    supplierId: (r.supplierId as string) ?? null,
    controlStock: !!r.controlStock,
    trackDelivery: !!r.trackDelivery,
    deliveryOn: (r.deliveryOn as string) ?? null,
    notes: (r.notes as string) ?? null,
    items: (r.items as PaymentRecord['items']) ?? [],
    installments: (r.installments as PaymentRecord['installments']) ?? [],
    approvals: (r.approvals as PaymentRecord['approvals']) ?? [],
    total: r.total as string,
    erpNumber: (r.erpNumber as number) ?? null,
    sentAt: (r.sentAt as string) ?? null,
    submittedAt: (r.submittedAt as string) ?? null,
    cancelReason: (r.cancelReason as string) ?? null,
    createdAt: r.createdAt as string,
    createdBy: (r.createdBy as string) ?? null,
  })
  return {
    async list(filter) {
      return db
        .find(TABLE, (r) => (!filter.workId || r.workId === filter.workId) && (!filter.status || r.status === filter.status) && (!filter.competitionId || r.competitionId === filter.competitionId))
        .sort((a, b) => String(a.workId).localeCompare(String(b.workId)) || (a.number as number) - (b.number as number))
        .map(toRecord)
    },
    async get(id) {
      const r = db.get(TABLE, id)
      return r ? toRecord(r) : null
    },
    async create(workId, data, actorId) {
      const number = db.find(TABLE, (r) => r.workId === workId).reduce((m, r) => Math.max(m, r.number as number), 0) + 1
      const row = { workId, number, status: 'draft', approvals: [], erpNumber: null, sentAt: null, submittedAt: null, cancelReason: null, ...data, createdBy: actorId, updatedBy: actorId }
      return { id: db.insert(TABLE, row, audit, { workId }).id, number }
    },
    async update(id, patch, actorId) {
      const r = db.get(TABLE, id)
      if (r) db.update(TABLE, id, { ...patch, updatedBy: actorId }, audit, { workId: r.workId as string })
    },
    async delete(id) {
      const r = db.get(TABLE, id)
      if (r) db.remove(TABLE, id, audit, { workId: r.workId as string })
    },
  }
}
