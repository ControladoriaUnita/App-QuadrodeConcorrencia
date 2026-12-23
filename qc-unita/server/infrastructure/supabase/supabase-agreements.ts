/** Verbas amarradas aos acordos corporativos no Supabase (migration 045), com o client do usuário (RLS). */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AgreementRepository, WorkAgreementRecord } from '../../application/ports'

const COLS = 'id, workId:work_id, number, object, supplierCode:supplier_code, items'

function must<T>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

export function createSupabaseAgreements(db: SupabaseClient): AgreementRepository {
  return {
    async list(workId) {
      return must<WorkAgreementRecord[]>(await db.from('work_agreements').select(COLS).eq('work_id', workId).order('number'))
    },
    async get(id) {
      return must<WorkAgreementRecord | null>(await db.from('work_agreements').select(COLS).eq('id', id).maybeSingle())
    },
    async save(workId, d, actorId) {
      const row = { work_id: workId, number: d.number, object: d.object, supplier_code: d.supplierCode, items: d.items, updated_by: actorId }
      return must<{ id: string }>(await db.from('work_agreements').upsert(row, { onConflict: 'work_id,number' }).select('id').single()).id
    },
  }
}
