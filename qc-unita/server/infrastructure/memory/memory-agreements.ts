/** Verbas amarradas aos acordos corporativos, em memória (mesmo formato de work_agreements, migration 045). */
import type { AgreementRepository, WorkAgreementRecord } from '../../application/ports'
import type { AuditCtx, MemoryDb, Row } from './memory-db'

const TABLE = 'work_agreements'
const toRecord = (r: Row) => ({ id: r.id, workId: r.workId, number: r.number, object: r.object, supplierCode: r.supplierCode, items: r.items }) as WorkAgreementRecord

export function createMemoryAgreements(db: MemoryDb, audit: AuditCtx): AgreementRepository {
  return {
    async list(workId) {
      return db.find(TABLE, (r) => r.workId === workId).map(toRecord)
    },
    async get(id) {
      const r = db.get(TABLE, id)
      return r ? toRecord(r) : null
    },
    async save(workId, data, actorId) {
      const old = db.find(TABLE, (r) => r.workId === workId && r.number === data.number)[0]
      if (old) db.update(TABLE, old.id, { ...data, updatedBy: actorId }, audit, { workId })
      return old?.id ?? db.insert(TABLE, { workId, ...data, createdBy: actorId, updatedBy: actorId }, audit, { workId }).id
    },
  }
}
