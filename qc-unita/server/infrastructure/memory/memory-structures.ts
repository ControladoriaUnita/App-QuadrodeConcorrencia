/** Estruturas de contrato da obra em memória (mesmo formato de work_structures, migration 031). */
import type { WorkStructureDTO } from '../../../shared/contracts'
import type { StructureRepository } from '../../application/ports'
import type { AuditCtx, MemoryDb, Row } from './memory-db'

const TABLE = 'work_structures'
const toDto = (r: Row): WorkStructureDTO => ({
  id: r.id,
  workId: r.workId as string,
  description: r.description as string,
  entries: structuredClone(r.entries) as WorkStructureDTO['entries'],
  erpCode: (r.erpCode as number) ?? null,
  sentAt: (r.sentAt as string) ?? null,
  updatedAt: r.updatedAt as string,
})

export function createMemoryStructures(db: MemoryDb, audit: AuditCtx): StructureRepository {
  return {
    async list(workId) {
      return db.find(TABLE, (r) => r.workId === workId).sort((a, b) => String(a.description).localeCompare(String(b.description))).map(toDto)
    },
    async get(id) {
      const r = db.get(TABLE, id)
      return r ? toDto(r) : null
    },
    async create(workId, data, actorId) {
      return db.insert(TABLE, { workId, ...data, erpCode: null, sentAt: null, createdBy: actorId, updatedBy: actorId }, audit, { workId }).id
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
