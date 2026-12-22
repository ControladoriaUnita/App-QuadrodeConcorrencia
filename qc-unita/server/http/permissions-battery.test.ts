/**
 * Bateria de permissões pela API: quem só consulta não grava em rota nenhuma, e nenhuma rota responde 5xx
 * a um pedido mal formado ou a um registro que não existe.
 */
import { readFileSync } from 'node:fs'
import { beforeAll, expect, it } from 'vitest'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const ROUTES = [...readFileSync('server/http/router.ts', 'utf8').matchAll(/route\(\s*'(\w+)',\s*'([^']+)'/g)].map((m) => ({ method: m[1]!, path: m[2]! }))
/** Excluir o que já não existe responde ok ao administrador, sem mudar nada */
const IDEMPOTENT = new Set(['DELETE /approval-flows/:id'])
const NOBODY = '00000000-0000-4000-8000-00000000abcd'

const call = async (method: string, path: string, user: string, body?: unknown) => {
  const res = await handle(new Request(`http://localhost/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-demo-user': user }, body: method === 'GET' || body === undefined ? undefined : JSON.stringify(body) }))
  return { status: res.status, data: await res.json().catch(() => null) }
}

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  await call('GET', '/works', DEMO_USERS[0].id)
})

it('achou as rotas', () => expect(ROUTES.length).toBeGreaterThan(90))

it('registro inexistente ou corpo vazio nunca dá 5xx nem grava', async () => {
  const bad: string[] = []
  for (const u of DEMO_USERS) {
    for (const r of ROUTES) {
      const path = r.path.replace(':number', '99999').replace(/:entity/, 'competition').replace(/:action/, 'reopen').replace(/:\w+/g, NOBODY)
      const res = await call(r.method, path, u.id, {})
      if (res.status >= 500 || (r.method !== 'GET' && res.status < 300 && !IDEMPOTENT.has(`${r.method} ${r.path}`))) bad.push(`${u.fullName} ${r.method} ${r.path} → ${res.status} ${JSON.stringify(res.data)?.slice(0, 160)}`)
    }
  }
  expect(bad).toEqual([])
})

it('com registros de verdade, quem só consulta também não grava', async () => {
  const admin = DEMO_USERS[0].id
  const paula = DEMO_USERS.find((u) => u.fullName === 'Paula Reis')!.id
  const get = async (path: string) => (await call('GET', path, admin)).data
  const work = (await get('/works')).find((w: { name: string }) => w.name === 'Residencial Alpha').id
  const viewer = (await get('/access')).roles.find((r: { key: string }) => r.key === 'viewer').id
  expect((await call('PUT', `/access/users/${paula}`, admin, { fullName: 'Paula Reis', active: true, grants: [{ roleId: viewer, workId: null }] })).status).toBe(200)

  const contracts = await Promise.all((await get(`/contracts?workId=${work}`)).map((c: { id: string }) => get(`/contracts/${c.id}`)))
  const qcs = await Promise.all((await get(`/competitions?workId=${work}`)).map((c: { id: string }) => get(`/competitions/${c.id}`)))
  const paths: string[] = []
  for (const r of ROUTES.filter((x) => x.method !== 'GET')) {
    const add = (p: string) => paths.push(`${r.method} ${p}`)
    if (r.path.startsWith('/works/:id')) add(r.path.replace(':id', work).replace(':number', '1').replace(':costId', NOBODY))
    for (const c of contracts) {
      if (r.path.startsWith('/contracts/:id')) add(r.path.replace(':id', c.id).replace(':itemId', c.items[0].id))
      if (r.path.startsWith('/addenda/:aid')) for (const a of c.addenda) add(r.path.replace(':aid', a.id))
    }
    for (const q of qcs) {
      if (r.path.startsWith('/competitions/:id')) add(r.path.replace(':id', q.competition.id))
      if (r.path.startsWith('/revisions/:rid')) add(r.path.replace(':rid', q.revision.id).replace(':itemId', q.items[0]?.id ?? NOBODY).replace(':csId', q.suppliers[0]?.id ?? NOBODY).replace(':refId', q.references[0]?.id ?? NOBODY))
    }
  }
  expect(paths.length).toBeGreaterThan(60)
  const odd: string[] = []
  for (const p of paths) {
    const [method, path] = p.split(' ') as [string, string]
    const res = await call(method, path, paula, {})
    if (res.status !== 403) odd.push(`${p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')} → ${res.status} ${res.data?.error?.code ?? ''} ${res.data?.error?.message ?? ''}`)
  }
  expect(odd.filter((o) => / → [25]/.test(o))).toEqual([])
})
