/** Rotas do backup no SharePoint: só o administrador; a rotina diária só com o CRON_SECRET. */
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { BackupStatusDTO } from '../../shared/contracts'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC] = DEMO_USERS.map((u) => u.id) as unknown as [string, string]
const call = (method: string, path: string, user = ADMIN, headers: Record<string, string> = {}) =>
  handle(new Request(`http://localhost/api${path}`, { method, headers: { 'x-demo-user': user, ...headers } }))

beforeAll(() => {
  process.env.DATA_SOURCE = 'memory'
})
afterEach(() => vi.unstubAllEnvs())

it('status só para o administrador, com a pasta padrão para colar', async () => {
  expect((await call('GET', '/backup', PROC)).status).toBe(403)
  const res = await call('GET', '/backup')
  expect(res.status).toBe(200)
  const d = (await res.json()) as BackupStatusDTO
  expect(d.defaultFolderUrl).toMatch(/intra-controladoria/)
  expect(d.settings).toBeNull()
  expect((await call('POST', '/backup/run')).status).toBe(409)
})

it('rotina diária recusa sem o segredo e responde com ele', async () => {
  expect((await call('GET', '/backup/cron')).status).toBe(401)
  vi.stubEnv('CRON_SECRET', 's3gredo')
  expect((await call('GET', '/backup/cron', ADMIN, { authorization: 'Bearer errado' })).status).toBe(401)
  expect((await call('GET', '/backup/cron', ADMIN, { authorization: 'Bearer s3gredo' })).status).toBe(200)
})
