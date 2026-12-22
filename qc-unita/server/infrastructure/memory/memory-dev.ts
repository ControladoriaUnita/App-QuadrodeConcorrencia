/** Como qc_dev_action (migration 036): escreve direto nas tabelas, sem as travas, com um registro único. */
import type { Repositories } from '../../application/ports'
import type { AuditCtx, MemoryDb, Row } from './memory-db'

const TABLE = { competition: 'competitions', contract: 'contract_requests', addendum: 'contract_addenda' } as const
/** Colunas que levam o registro junto quando o dono sai */
const OWNER = ['competitionId', 'revisionId', 'contractRequestId', 'contractRequestItemId', 'addendumId', 'addendumItemId', 'proposalId', 'entityId']

export function createMemoryDevAction(db: MemoryDb, audit: AuditCtx): Repositories['devAction'] {
  return async (entity, id, action, _actorId, reason) => {
    const row = db.get(TABLE[entity], id)!
    const contract = entity === 'contract' ? row : entity === 'competition' ? null : db.get('contract_requests', row.contractRequestId as string)!
    const competition = entity === 'competition' ? row : db.get('competitions', contract!.competitionId as string)!
    const latest = db.find('competition_revisions', (r) => r.competitionId === competition.id).sort((a, b) => (b.number as number) - (a.number as number))[0]!
    const revisionId = contract ? (contract.qcRevisionId as string) : latest.id
    const write = (table: string, r: Row, patch: Record<string, unknown>) => db.put(table, { ...r, ...patch, updatedAt: new Date().toISOString() })
    const drop = (table: string, match: (r: Row) => boolean) => {
      for (const r of db.find(table, match)) db.t(table).delete(r.id)
    }
    db.log(audit, TABLE[entity], id, action === 'delete' ? 'delete' : 'update', `dev_${action}`, row, reason, revisionId, competition.workId as string)

    const files: string[] = []
    const open = { status: 'draft', submittedAt: null, submittedBy: null, decidedAt: null }
    if (action === 'reopen') {
      if (entity === 'competition') {
        drop('approvals', (a) => a.revisionId === latest.id)
        write('competition_revisions', latest, { ...open, snapshot: null, snapshotHash: null, frozenAt: null })
        write('competitions', competition, { currentRevisionId: latest.id })
      } else if (entity === 'contract') write('contract_requests', row, { status: 'draft', submittedAt: null, submittedBy: null, cancelReason: null })
      else {
        drop('addendum_approvals', (a) => a.addendumId === id)
        write('contract_addenda', row, { ...open, decidedBy: null, decisionComment: null })
      }
    } else {
      for (const c of db.find('out_of_scope_costs', (x) => x.competitionId === id)) db.put('out_of_scope_costs', { ...c, competitionId: null })
      // Como na migration 042 (on delete set null): o processo de pagamento fica
      for (const p of db.find('payment_requests', (x) => x.competitionId === id)) db.put('payment_requests', { ...p, competitionId: null })
      const gone = new Set([id])
      for (let before = 0; before !== gone.size; ) {
        before = gone.size
        for (const rows of db.tables.values()) for (const r of rows.values()) if (OWNER.some((k) => gone.has(r[k] as string))) gone.add(r.id)
      }
      files.push(...db.find('attachments', (a) => gone.has(a.id)).map((a) => a.storagePath as string))
      for (const rows of db.tables.values()) for (const r of [...rows.values()]) if (gone.has(r.id)) rows.delete(r.id)
    }

    const now = db.get('competitions', competition.id)
    if (now && (entity === 'competition' || entity === 'contract') && !db.find('contract_requests', (x) => x.competitionId === now.id && x.status !== 'draft' && x.status !== 'cancelled').length) {
      const status = db.get('competition_revisions', now.currentRevisionId as string)!.status
      db.put('competitions', { ...now, status: status === 'approved' || status === 'in_approval' ? status : 'open' })
    }
    return files
  }
}
