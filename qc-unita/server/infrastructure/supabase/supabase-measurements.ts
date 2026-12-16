/**
 * Estruturas da obra e medições de contrato no Supabase (migration 031). Client do usuário: o RLS
 * reaplica contract.read (leitura) e contract.manage (gravação). Linhas em JSON na própria tabela.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { MeasurementDTO, WorkStructureDTO } from '../../../shared/contracts'
import type { MeasurementRepository, StructureRepository } from '../../application/ports'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function must<T = any>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

const STRUCTURE_COLS = 'id, work_id, description, entries, erp_code, sent_at, updated_at'
interface StructureRow { id: string; work_id: string; description: string; entries: WorkStructureDTO['entries']; erp_code: number | null; sent_at: string | null; updated_at: string }

export function createSupabaseStructures(db: SupabaseClient): StructureRepository {
  const toDto = (r: StructureRow): WorkStructureDTO => ({
    id: r.id, workId: r.work_id, description: r.description, entries: r.entries ?? [], erpCode: r.erp_code, sentAt: r.sent_at, updatedAt: r.updated_at,
  })
  return {
    async list(workId) {
      return (must(await db.from('work_structures').select(STRUCTURE_COLS).eq('work_id', workId).order('description')) as StructureRow[]).map(toDto)
    },
    async get(id) {
      const r = must(await db.from('work_structures').select(STRUCTURE_COLS).eq('id', id).maybeSingle()) as StructureRow | null
      return r ? toDto(r) : null
    },
    async create(workId, data, actorId) {
      const r = must(await db.from('work_structures').insert({ work_id: workId, description: data.description, entries: data.entries, created_by: actorId, updated_by: actorId }).select('id').single()) as { id: string }
      return r.id
    },
    async update(id, p, actorId) {
      const row = Object.fromEntries(
        Object.entries({ description: p.description, entries: p.entries, erp_code: p.erpCode, sent_at: p.sentAt }).filter(([, v]) => v !== undefined),
      )
      must(await db.from('work_structures').update({ ...row, updated_by: actorId }).eq('id', id))
    },
    async delete(id) {
      must(await db.from('work_structures').delete().eq('id', id))
    },
  }
}

const MEASUREMENT_COLS = 'id, contract_request_id, number, period_start, period_end, supplier_id, structure_id, notes, lines, erp_number, sent_at, created_at, created_by'
interface MeasurementRow {
  id: string
  contract_request_id: string
  number: number
  period_start: string
  period_end: string
  supplier_id: string | null
  structure_id: string | null
  notes: string | null
  lines: MeasurementDTO['lines']
  erp_number: number | null
  sent_at: string | null
  created_at: string
  created_by: string | null
}

export function createSupabaseMeasurements(db: SupabaseClient): MeasurementRepository {
  const names = async (ids: (string | null)[]): Promise<Map<string, string>> => {
    const list = [...new Set(ids.filter((x): x is string => !!x))]
    if (!list.length) return new Map()
    const rows = must(await db.from('profiles').select('id, full_name').in('id', list)) as { id: string; full_name: string }[]
    return new Map(rows.map((r) => [r.id, r.full_name]))
  }
  const toDto = (r: MeasurementRow, who: Map<string, string>): MeasurementDTO => ({
    id: r.id,
    contractRequestId: r.contract_request_id,
    number: r.number,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    supplierId: r.supplier_id,
    structureId: r.structure_id,
    notes: r.notes,
    lines: r.lines ?? [],
    erpNumber: r.erp_number,
    sentAt: r.sent_at,
    createdAt: r.created_at,
    createdByName: (r.created_by && who.get(r.created_by)) ?? null,
  })
  return {
    async list(contractRequestId) {
      const rows = must(await db.from('contract_measurements').select(MEASUREMENT_COLS).eq('contract_request_id', contractRequestId).order('number')) as MeasurementRow[]
      const who = await names(rows.map((r) => r.created_by))
      return rows.map((r) => toDto(r, who))
    },
    async get(id) {
      const r = must(await db.from('contract_measurements').select(MEASUREMENT_COLS).eq('id', id).maybeSingle()) as MeasurementRow | null
      return r ? toDto(r, await names([r.created_by])) : null
    },
    async create(contractRequestId, d, actorId) {
      const last = must(await db.from('contract_measurements').select('number').eq('contract_request_id', contractRequestId).order('number', { ascending: false }).limit(1)) as { number: number }[]
      const r = must(
        await db
          .from('contract_measurements')
          .insert({
            contract_request_id: contractRequestId,
            number: (last[0]?.number ?? 0) + 1,
            period_start: d.periodStart,
            period_end: d.periodEnd,
            supplier_id: d.supplierId,
            structure_id: d.structureId,
            notes: d.notes,
            lines: d.lines,
            created_by: actorId,
            updated_by: actorId,
          })
          .select('id')
          .single(),
      ) as { id: string }
      return r.id
    },
    async update(id, p, actorId) {
      const row = Object.fromEntries(
        Object.entries({
          period_start: p.periodStart, period_end: p.periodEnd, supplier_id: p.supplierId, structure_id: p.structureId, notes: p.notes, lines: p.lines, erp_number: p.erpNumber, sent_at: p.sentAt,
        }).filter(([, v]) => v !== undefined),
      )
      must(await db.from('contract_measurements').update({ ...row, updated_by: actorId }).eq('id', id))
    },
    async delete(id) {
      must(await db.from('contract_measurements').delete().eq('id', id))
    },
  }
}
