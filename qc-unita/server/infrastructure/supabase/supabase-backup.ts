/**
 * Backup no SharePoint (migrations 038 e 041; a coluna competition_id guarda o id de qualquer tipo de registro). As tabelas não têm política de acesso: só o client de
 * serviço (service_role) lê e grava, depois de a API conferir o administrador ou o agendamento.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AuditLogDTO } from '../../../shared/contracts'
import type { BackupKind, BackupRepository, BackupSettings, BackupState } from '../../application/ports'
import { allPages } from './pages'

function must<T = unknown>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

const SETTINGS_COLS = 'driveId:drive_id, folderId:folder_id, folderUrl:folder_url, folderName:folder_name, enabled, updatedAt:updated_at'
const STATE_COLS = `kind, entityId:competition_id, folderPath:folder_path, contentHash:content_hash, files, backedUpAt:backed_up_at,
  deletedAt:deleted_at, lastError:last_error, lastErrorAt:last_error_at, attempts`

export function createSupabaseBackup(service: SupabaseClient): BackupRepository {
  return {
    async getSettings() {
      return must<BackupSettings | null>(await service.from('backup_settings').select(SETTINGS_COLS).eq('id', 1).maybeSingle())
    },
    async saveSettings(s, actorId) {
      must(
        await service.from('backup_settings').upsert({
          id: 1, drive_id: s.driveId, folder_id: s.folderId, folder_url: s.folderUrl, folder_name: s.folderName,
          enabled: s.enabled, updated_by: actorId, updated_at: new Date().toISOString(),
        }),
      )
    },
    async listDirty() {
      const rows = await allPages<{ kind: BackupKind; competition_id: string; dirty_at: string; deleted_by: string | null }>((from, to) =>
        service.from('backup_queue').select('kind, competition_id, dirty_at, deleted_by').order('dirty_at').range(from, to),
      )
      return rows.map((r) => ({ kind: r.kind, entityId: r.competition_id, dirtyAt: r.dirty_at, deletedBy: r.deleted_by }))
    },
    async clearDirty(entityId, upTo) {
      must(await service.from('backup_queue').delete().eq('competition_id', entityId).lte('dirty_at', upTo))
    },
    async listStates() {
      return allPages<BackupState>((from, to) => service.from('backup_state').select(STATE_COLS).order('competition_id').range(from, to))
    },
    async saveState(s) {
      must(
        await service.from('backup_state').upsert({
          kind: s.kind, competition_id: s.entityId, folder_path: s.folderPath, content_hash: s.contentHash, files: s.files,
          backed_up_at: s.backedUpAt, deleted_at: s.deletedAt, last_error: s.lastError, last_error_at: s.lastErrorAt, attempts: s.attempts,
        }),
      )
    },
    async history(entityId) {
      const rows = await allPages<Record<string, unknown>>((from, to) => service.rpc('qc_backup_audit', { p_competition_id: entityId }).range(from, to))
      return rows.map<AuditLogDTO>((r) => ({
        id: Number(r.id), occurredAt: r.occurred_at as string, userId: (r.user_id as string) ?? null, userName: (r.user_name as string) ?? null,
        entity: r.entity as string, entityId: (r.entity_id as string) ?? null, action: r.action as AuditLogDTO['action'],
        field: (r.field as string) ?? null, oldValue: r.old_value, newValue: r.new_value, revisionId: (r.revision_id as string) ?? null,
        origin: r.origin as string, correlationId: (r.correlation_id as string) ?? null,
      }))
    },
  }
}
