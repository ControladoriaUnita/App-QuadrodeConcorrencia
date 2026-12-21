/**
 * Medições de contratos do UAU no Supabase (migration 040). Client do usuário: o RLS reaplica
 * contract.read (leitura) e measurement.manage / approval.decide (gravação). Linhas e plano de
 * aprovação em JSON na própria linha.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { MeasurementRecord, MeasurementRepository } from '../../application/ports'
import { allPages } from './pages'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function must<T = any>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

const COLS = 'id, work_id, erp_contract, number, status, period_start, period_end, supplier_id, notes, lines, total, approvals, erp_number, sent_at, submitted_at, created_at, created_by'

interface Row {
  id: string
  work_id: string
  erp_contract: number
  number: number
  status: MeasurementRecord['status']
  period_start: string
  period_end: string
  supplier_id: string | null
  notes: string | null
  lines: MeasurementRecord['lines']
  total: string | number
  approvals: MeasurementRecord['approvals']
  erp_number: number | null
  sent_at: string | null
  submitted_at: string | null
  created_at: string
  created_by: string | null
}

const toRecord = (r: Row): MeasurementRecord => ({
  id: r.id,
  workId: r.work_id,
  contractNumber: r.erp_contract,
  number: r.number,
  status: r.status,
  periodStart: r.period_start,
  periodEnd: r.period_end,
  supplierId: r.supplier_id,
  notes: r.notes,
  lines: r.lines ?? [],
  total: String(r.total),
  approvals: r.approvals ?? [],
  erpNumber: r.erp_number,
  sentAt: r.sent_at,
  submittedAt: r.submitted_at,
  createdAt: r.created_at,
  createdBy: r.created_by,
})

export function createSupabaseMeasurements(db: SupabaseClient): MeasurementRepository {
  return {
    async list(filter) {
      const rows = await allPages<Row>((from, to) => {
        // Medições antigas (do contrato criado pelo app, sem obra) ficam de fora
        let q = db.from('contract_measurements').select(COLS).not('work_id', 'is', null)
        if (filter.workId) q = q.eq('work_id', filter.workId)
        if (filter.contractNumber) q = q.eq('erp_contract', filter.contractNumber)
        if (filter.status) q = q.eq('status', filter.status)
        return q.order('work_id').order('erp_contract').order('number').range(from, to)
      })
      return rows.map(toRecord)
    },
    async get(id) {
      const r = must(await db.from('contract_measurements').select(COLS).eq('id', id).not('work_id', 'is', null).maybeSingle()) as Row | null
      return r ? toRecord(r) : null
    },
    async create(workId, contractNumber, d, actorId) {
      const r = must(
        await db
          .from('contract_measurements')
          .insert({
            work_id: workId,
            erp_contract: contractNumber,
            number: 0,
            period_start: d.periodStart,
            period_end: d.periodEnd,
            supplier_id: d.supplierId,
            notes: d.notes,
            lines: d.lines,
            total: d.total,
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
          period_start: p.periodStart,
          period_end: p.periodEnd,
          supplier_id: p.supplierId,
          notes: p.notes,
          lines: p.lines,
          total: p.total,
          status: p.status,
          approvals: p.approvals,
          erp_number: p.erpNumber,
          sent_at: p.sentAt,
          submitted_at: p.submittedAt,
          submitted_by: p.submittedBy,
        }).filter(([, v]) => v !== undefined),
      )
      must(await db.from('contract_measurements').update({ ...row, updated_by: actorId }).eq('id', id))
    },
    async delete(id) {
      must(await db.from('contract_measurements').delete().eq('id', id))
    },
  }
}
