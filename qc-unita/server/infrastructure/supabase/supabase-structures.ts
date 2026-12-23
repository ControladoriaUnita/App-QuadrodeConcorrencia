/** Estruturas de contrato da obra no Supabase (migration 031), com o client do usuário (RLS). */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { WorkStructureDTO } from '../../../shared/contracts'
import type { StructureRepository } from '../../application/ports'

const COLS = 'id, workId:work_id, description, entries, erpCode:erp_code, sentAt:sent_at, updatedAt:updated_at'

function must<T>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

export function createSupabaseStructures(db: SupabaseClient): StructureRepository {
  return {
    async list(workId) {
      return must<WorkStructureDTO[]>(await db.from('work_structures').select(COLS).eq('work_id', workId).order('description'))
    },
    async get(id) {
      return must<WorkStructureDTO | null>(await db.from('work_structures').select(COLS).eq('id', id).maybeSingle())
    },
    async create(workId, d, actorId) {
      return must<{ id: string }>(await db.from('work_structures').insert({ work_id: workId, description: d.description, entries: d.entries, created_by: actorId, updated_by: actorId }).select('id').single()).id
    },
    async update(id, p, actorId) {
      const row = Object.fromEntries(Object.entries({ description: p.description, entries: p.entries, erp_code: p.erpCode, sent_at: p.sentAt }).filter(([, v]) => v !== undefined))
      must(await db.from('work_structures').update({ ...row, updated_by: actorId }).eq('id', id))
    },
    async delete(id) {
      must(await db.from('work_structures').delete().eq('id', id))
    },
  }
}
