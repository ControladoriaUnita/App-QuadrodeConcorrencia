/**
 * Backup no SharePoint em memória (modo demonstração e testes). Sem os gatilhos do banco a fila fica
 * vazia: aqui só a varredura completa (que compara o conteúdo de todos os QCs) envia.
 */
import type { BackupRepository, BackupSettings, BackupState } from '../../application/ports'
import type { MemoryDb } from './memory-db'

export function createMemoryBackup(db: MemoryDb): BackupRepository {
  return {
    async getSettings() {
      return db.get<BackupSettings & { id: string }>('backup_settings', '1') ?? null
    },
    async saveSettings(s) {
      db.put('backup_settings', { ...s, id: '1', updatedAt: new Date().toISOString() })
    },
    async listDirty() {
      return []
    },
    async clearDirty() {},
    async listStates() {
      return db.all<{ state: BackupState }>('backup_state').map((r) => structuredClone(r.state))
    },
    async saveState(state) {
      // Id e campos próprios: a exclusão do dev em memória leva toda linha ligada ao QC, e no banco o estado sobrevive a ele
      db.put('backup_state', { id: `backup:${state.competitionId}`, state: structuredClone(state) })
    },
    async history(competitionId) {
      const revs = new Set(db.find('competition_revisions', (r) => r.competitionId === competitionId).map((r) => r.id))
      return db.auditLogs.filter((l) => l.entityId === competitionId || (l.revisionId && revs.has(l.revisionId)))
    },
  }
}
