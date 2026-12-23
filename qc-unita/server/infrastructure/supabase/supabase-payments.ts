/**
 * Processos do Gerador de Processos no Supabase (migration 039). Client do usuário: o RLS
 * reaplica payment.read (leitura) e payment.manage / approval.decide (gravação). Itens, parcelas e
 * plano de aprovação em JSON na própria linha; número sequencial e auditoria pelos triggers.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { PaymentRecord, PaymentRepository } from '../../application/ports'
import { allPages } from './pages'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function must<T = any>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

const COLS =
  'id, work_id, number, kind, status, supplier_id, control_stock, track_delivery, delivery_on, notes, items, installments, approvals, total, erp_number, sent_at, submitted_at, cancel_reason, created_at, created_by, competition_id, agreement_id, competitions(code)'

interface Row {
  id: string
  work_id: string
  number: number
  kind: PaymentRecord['kind']
  status: PaymentRecord['status']
  supplier_id: string | null
  control_stock: boolean
  track_delivery: boolean
  delivery_on: string | null
  notes: string | null
  items: PaymentRecord['items']
  installments: PaymentRecord['installments']
  approvals: PaymentRecord['approvals']
  total: string | number
  erp_number: number | null
  sent_at: string | null
  submitted_at: string | null
  cancel_reason: string | null
  created_at: string
  created_by: string | null
  competition_id: string | null
  agreement_id: string | null
  competitions: { code: string } | null
}

const toRecord = (r: Row): PaymentRecord => ({
  id: r.id,
  competitionId: r.competition_id,
  competitionCode: r.competitions?.code ?? null,
  agreementId: r.agreement_id,
  workId: r.work_id,
  number: r.number,
  kind: r.kind,
  status: r.status,
  supplierId: r.supplier_id,
  controlStock: r.control_stock,
  trackDelivery: r.track_delivery,
  deliveryOn: r.delivery_on,
  notes: r.notes,
  items: r.items ?? [],
  installments: r.installments ?? [],
  approvals: r.approvals ?? [],
  total: String(r.total),
  erpNumber: r.erp_number,
  sentAt: r.sent_at,
  submittedAt: r.submitted_at,
  cancelReason: r.cancel_reason,
  createdAt: r.created_at,
  createdBy: r.created_by,
})

export function createSupabasePayments(db: SupabaseClient): PaymentRepository {
  return {
    async list(filter) {
      const rows = await allPages<Row>((from, to) => {
        let q = db.from('payment_requests').select(COLS)
        if (filter.workId) q = q.eq('work_id', filter.workId)
        if (filter.competitionId) q = q.eq('competition_id', filter.competitionId)
        if (filter.status) q = q.eq('status', filter.status)
        return q.order('work_id').order('number').range(from, to)
      })
      return rows.map(toRecord)
    },
    async get(id) {
      const r = must(await db.from('payment_requests').select(COLS).eq('id', id).maybeSingle()) as Row | null
      return r ? toRecord(r) : null
    },
    async create(workId, d, actorId) {
      const r = must(
        await db
          .from('payment_requests')
          .insert({
            work_id: workId,
            number: 0,
            competition_id: d.competitionId ?? null,
            agreement_id: d.agreementId ?? null,
            kind: d.kind,
            supplier_id: d.supplierId,
            control_stock: d.controlStock,
            track_delivery: d.trackDelivery,
            delivery_on: d.deliveryOn,
            notes: d.notes,
            items: d.items,
            installments: d.installments,
            total: d.total,
            created_by: actorId,
            updated_by: actorId,
          })
          .select('id, number')
          .single(),
      ) as { id: string; number: number }
      return r
    },
    async update(id, p, actorId) {
      const row = Object.fromEntries(
        Object.entries({
          kind: p.kind,
          supplier_id: p.supplierId,
          control_stock: p.controlStock,
          track_delivery: p.trackDelivery,
          delivery_on: p.deliveryOn,
          notes: p.notes,
          items: p.items,
          installments: p.installments,
          total: p.total,
          status: p.status,
          approvals: p.approvals,
          erp_number: p.erpNumber,
          sent_at: p.sentAt,
          submitted_at: p.submittedAt,
          submitted_by: p.submittedBy,
          cancel_reason: p.cancelReason,
        }).filter(([, v]) => v !== undefined),
      )
      must(await db.from('payment_requests').update({ ...row, updated_by: actorId }).eq('id', id))
    },
    async delete(id) {
      must(await db.from('payment_requests').delete().eq('id', id))
    },
  }
}
