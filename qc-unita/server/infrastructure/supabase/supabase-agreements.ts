/** Verbas amarradas aos acordos corporativos no Supabase (migration 045), com o client do usuário (RLS). */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AgreementRepository, WorkAgreementRecord } from '../../application/ports'

const COLS = 'id, workId:work_id, number, object, supplierCode:supplier_code, items'

function must<T>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

/** Até a v95 a linha só podia ser do próprio insumo do acordo, que não era gravado à parte */
const toRecord = (r: WorkAgreementRecord): WorkAgreementRecord => ({ ...r, items: r.items.map((i) => ({ ...i, agreementCode: i.agreementCode ?? i.code, agreementDescription: i.agreementDescription ?? i.description })) })

export function createSupabaseAgreements(db: SupabaseClient): AgreementRepository {
  return {
    async list(workId) {
      return must<WorkAgreementRecord[]>(await db.from('work_agreements').select(COLS).eq('work_id', workId).order('number')).map(toRecord)
    },
    async get(id) {
      const r = must<WorkAgreementRecord | null>(await db.from('work_agreements').select(COLS).eq('id', id).maybeSingle())
      return r && toRecord(r)
    },
    async save(workId, d, actorId) {
      const row = { work_id: workId, number: d.number, object: d.object, supplier_code: d.supplierCode, items: d.items, updated_by: actorId }
      return must<{ id: string }>(await db.from('work_agreements').upsert(row, { onConflict: 'work_id,number' }).select('id').single()).id
    },
  }
}
