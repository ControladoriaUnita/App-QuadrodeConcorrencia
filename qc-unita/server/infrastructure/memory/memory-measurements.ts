/**
 * Medições de contratos do UAU em memória (modo demonstração). Mesmo formato da tabela
 * contract_measurements (migration 040): linhas e plano de aprovação em JSON na própria linha.
 */
import type { MeasurementRecord, MeasurementRepository } from '../../application/ports'
import type { AuditCtx, MemoryDb, Row } from './memory-db'

const TABLE = 'contract_measurements'

export function createMemoryMeasurements(db: MemoryDb, audit: AuditCtx): MeasurementRepository {
  const toRecord = (r: Row): MeasurementRecord => ({
    id: r.id,
    workId: r.workId as string,
    contractNumber: r.contractNumber as number,
    number: r.number as number,
    status: r.status as MeasurementRecord['status'],
    periodStart: r.periodStart as string,
    periodEnd: r.periodEnd as string,
    supplierId: (r.supplierId as string) ?? null,
    notes: (r.notes as string) ?? null,
    lines: (r.lines as MeasurementRecord['lines']) ?? [],
    total: r.total as string,
    approvals: (r.approvals as MeasurementRecord['approvals']) ?? [],
    erpNumber: (r.erpNumber as number) ?? null,
    sentAt: (r.sentAt as string) ?? null,
    submittedAt: (r.submittedAt as string) ?? null,
    createdAt: r.createdAt as string,
    createdBy: (r.createdBy as string) ?? null,
  })
  return {
    async list(filter) {
      return db
        .find(TABLE, (r) => (!filter.workId || r.workId === filter.workId) && (!filter.contractNumber || r.contractNumber === filter.contractNumber) && (!filter.status || r.status === filter.status))
        .sort((a, b) => String(a.workId).localeCompare(String(b.workId)) || (a.contractNumber as number) - (b.contractNumber as number) || (a.number as number) - (b.number as number))
        .map(toRecord)
    },
    async get(id) {
      const r = db.get(TABLE, id)
      return r ? toRecord(r) : null
    },
    async create(workId, contractNumber, data, actorId) {
      const number = db.find(TABLE, (r) => r.workId === workId && r.contractNumber === contractNumber).reduce((m, r) => Math.max(m, r.number as number), 0) + 1
      const row = { workId, contractNumber, number, status: 'draft', approvals: [], erpNumber: null, sentAt: null, submittedAt: null, ...data, createdBy: actorId, updatedBy: actorId }
      return db.insert(TABLE, row, audit, { workId }).id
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
