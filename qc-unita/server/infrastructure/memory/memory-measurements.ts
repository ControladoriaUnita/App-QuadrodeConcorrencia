/**
 * Estruturas da obra e medições de contrato em memória (modo demonstração). Mesmo formato das
 * tabelas work_structures e contract_measurements (migration 031): linhas em JSON na própria tabela.
 */
import type { MeasurementDTO, WorkStructureDTO } from '../../../shared/contracts'
import type { MeasurementRepository, StructureRepository } from '../../application/ports'
import type { AuditCtx, MemoryDb, Row } from './memory-db'

const STRUCTURES = 'work_structures'
const MEASUREMENTS = 'contract_measurements'

export function createMemoryStructures(db: MemoryDb, audit: AuditCtx): StructureRepository {
  const toDto = (r: Row): WorkStructureDTO => ({
    id: r.id,
    workId: r.workId as string,
    description: r.description as string,
    entries: (r.entries as WorkStructureDTO['entries']) ?? [],
    erpCode: (r.erpCode as number) ?? null,
    sentAt: (r.sentAt as string) ?? null,
    updatedAt: r.updatedAt as string,
  })
  return {
    async list(workId) {
      return db.find(STRUCTURES, (r) => r.workId === workId).sort((a, b) => String(a.description).localeCompare(String(b.description))).map(toDto)
    },
    async get(id) {
      const r = db.get(STRUCTURES, id)
      return r ? toDto(r) : null
    },
    async create(workId, data, actorId) {
      return db.insert(STRUCTURES, { workId, ...data, erpCode: null, sentAt: null, createdBy: actorId, updatedBy: actorId }, audit, { workId }).id
    },
    async update(id, patch, actorId) {
      const r = db.get(STRUCTURES, id)
      if (r) db.update(STRUCTURES, id, { ...patch, updatedBy: actorId }, audit, { workId: r.workId as string })
    },
    async delete(id) {
      const r = db.get(STRUCTURES, id)
      if (r) db.remove(STRUCTURES, id, audit, { workId: r.workId as string })
    },
  }
}

export function createMemoryMeasurements(db: MemoryDb, audit: AuditCtx): MeasurementRepository {
  const workOf = (contractId: string) => (db.get('contract_requests', contractId)?.workId as string) ?? null
  const toDto = (r: Row): MeasurementDTO => ({
    id: r.id,
    contractRequestId: r.contractRequestId as string,
    number: r.number as number,
    periodStart: r.periodStart as string,
    periodEnd: r.periodEnd as string,
    supplierId: (r.supplierId as string) ?? null,
    structureId: (r.structureId as string) ?? null,
    notes: (r.notes as string) ?? null,
    lines: (r.lines as MeasurementDTO['lines']) ?? [],
    erpNumber: (r.erpNumber as number) ?? null,
    sentAt: (r.sentAt as string) ?? null,
    createdAt: r.createdAt as string,
    createdByName: typeof r.createdBy === 'string' ? ((db.get('profiles', r.createdBy)?.fullName as string) ?? null) : null,
  })
  return {
    async list(contractRequestId) {
      return db.find(MEASUREMENTS, (r) => r.contractRequestId === contractRequestId).sort((a, b) => (a.number as number) - (b.number as number)).map(toDto)
    },
    async get(id) {
      const r = db.get(MEASUREMENTS, id)
      return r ? toDto(r) : null
    },
    async create(contractRequestId, data, actorId) {
      const number = db.find(MEASUREMENTS, (r) => r.contractRequestId === contractRequestId).reduce((m, r) => Math.max(m, r.number as number), 0) + 1
      const row = { contractRequestId, number, ...data, erpNumber: null, sentAt: null, createdBy: actorId, updatedBy: actorId }
      return db.insert(MEASUREMENTS, row, audit, { workId: workOf(contractRequestId) }).id
    },
    async update(id, patch, actorId) {
      const r = db.get(MEASUREMENTS, id)
      if (r) db.update(MEASUREMENTS, id, { ...patch, updatedBy: actorId }, audit, { workId: workOf(r.contractRequestId as string) })
    },
    async delete(id) {
      const r = db.get(MEASUREMENTS, id)
      if (r) db.remove(MEASUREMENTS, id, audit, { workId: workOf(r.contractRequestId as string) })
    },
  }
}
