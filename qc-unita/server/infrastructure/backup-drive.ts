/** Gravação do backup no SharePoint: o mesmo registro do Entra (MS_GRAPH_*) dos orçamentos e e-mails. */
import type { BackupDrive } from '../application/ports'
import { graphCredentialsFromEnv } from './budget-sheet'
import { GraphClient } from './microsoft-graph/graph-client'

let shared: { key: string; client: GraphClient } | null = null

/** null sem credenciais da Microsoft (modo demonstração local) */
export function getBackupDrive(env: NodeJS.ProcessEnv = process.env): BackupDrive | null {
  const credentials = graphCredentialsFromEnv(env)
  if (!credentials) return null
  const key = `${credentials.tenantId}|${credentials.clientId}`
  if (shared?.key !== key) shared = { key, client: new GraphClient(credentials) }
  return shared.client
}
