/** Administração de usuários, cargos e permissões (modo memória). */
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { AccessConfigDTO, UserDTO, WorkDTO } from '../../shared/contracts'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { isDev } from '../application/context'
import { handle } from './router'

const [ADMIN, PROC, ENG] = DEMO_USERS.map((u) => u.id) as unknown as [string, string, string]
async function call<T = unknown>(method: string, path: string, body?: unknown, user = ADMIN): Promise<{ status: number; data: T }> {
  const res = await handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-demo-user': user },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, data: (await res.json()) as T }
}
const config = async () => (await call<AccessConfigDTO>('GET', '/access')).data
const roleId = (c: AccessConfigDTO, key: string) => c.roles.find((r) => r.key === key)!.id

beforeAll(() => {
  process.env.DATA_SOURCE = 'memory'
})

it('só o administrador consulta e grava', async () => {
  const c = await config()
  const body = { fullName: 'X', active: true, grants: [{ roleId: roleId(c, 'admin'), workId: null }] }
  expect((await call('GET', '/access', undefined, PROC)).status).toBe(403)
  expect((await call('PUT', `/access/users/${PROC}`, body, PROC)).status).toBe(403)
  expect((await call('PUT', `/access/roles/${roleId(c, 'procurement')}`, { permissionIds: [] }, PROC)).status).toBe(403)
})

it('cargo só numa obra limita as obras visíveis; inativo perde o acesso; reativar devolve', async () => {
  const c = await config()
  const before = c.users.find((u) => u.id === ENG)!
  const works = (await call<WorkDTO[]>('GET', '/works')).data
  expect(works.length).toBeGreaterThan(1)
  const save = (over: object) => call('PUT', `/access/users/${ENG}`, { fullName: before.fullName, active: true, grants: before.grants, ...over })
  const grant = { roleId: roleId(c, 'engineering'), workId: works[0]!.id }

  expect((await save({ grants: [grant] })).status).toBe(200)
  expect((await call<WorkDTO[]>('GET', '/works', undefined, ENG)).data.map((w) => w.id)).toEqual([works[0]!.id])
  // Os cadastros da UAU não são de uma obra: continuam abertos, mesmo só com cargo de visualizador
  for (const key of ['engineering', 'viewer']) {
    expect((await save({ grants: [{ ...grant, roleId: roleId(c, key) }] })).status).toBe(200)
    for (const path of ['/suppliers', '/materials?type=ip', '/materials?type=insumo']) expect((await call('GET', path, undefined, ENG)).status, path).toBe(200)
  }
  expect((await save({ grants: [] })).status).toBe(200)
  for (const path of ['/suppliers', '/materials?type=ip']) expect((await call('GET', path, undefined, ENG)).status, path).toBe(403)
  expect((await save({ grants: [grant, grant] })).status).toBe(422)
  expect((await save({ grants: [{ ...grant, workId: crypto.randomUUID() }] })).status).toBe(422)

  expect((await save({ active: false })).status).toBe(200)
  expect((await call('GET', '/me', undefined, ENG)).status).toBe(401)
  expect((await save({})).status).toBe(200)
  expect((await config()).users.find((u) => u.id === ENG)).toEqual(before)
})

it('o administrador não se tranca para fora', async () => {
  const me = (await config()).users.find((u) => u.id === ADMIN)!
  const works = (await call<WorkDTO[]>('GET', '/works')).data
  for (const over of [{ active: false }, { grants: [] }, { grants: [{ ...me.grants[0]!, workId: works[0]!.id }] }]) {
    expect((await call('PUT', `/access/users/${ADMIN}`, { fullName: me.fullName, active: true, grants: me.grants, ...over })).status).toBe(422)
  }
})

it('permissões do cargo valem na hora; as do Administrador não mudam', async () => {
  const c = await config()
  const proc = c.roles.find((r) => r.key === 'procurement')!
  const create = c.permissions.find((p) => p.key === 'competition.create')!
  const perms = async () => (await call<{ user: UserDTO }>('GET', '/me', undefined, PROC)).data.user.permissions
  expect((await call('PUT', `/access/roles/${proc.id}`, { permissionIds: proc.permissionIds.filter((p) => p !== create.id) })).status).toBe(200)
  expect(await perms()).not.toContain('competition.create')
  expect((await call('PUT', `/access/roles/${proc.id}`, { permissionIds: proc.permissionIds })).status).toBe(200)
  expect(await perms()).toContain('competition.create')
  expect((await call('PUT', `/access/roles/${roleId(c, 'admin')}`, { permissionIds: [] })).status).toBe(422)
})

afterEach(() => vi.unstubAllEnvs())

it('só o dev exclui usuário; o excluído perde o acesso e sai da lista, e o histórico guarda o nome', async () => {
  const [, , , , DIR, PLAN] = DEMO_USERS.map((u) => u.id) as string[]
  const meIsDev = async () => (await call<{ user: UserDTO }>('GET', '/me')).data.user.isDev
  expect((await call('DELETE', `/access/users/${PLAN}`, undefined, PROC)).status).toBe(403)
  // Administrador que não está em DEV_EMAILS não exclui usuário nem obra
  vi.stubEnv('DEV_EMAILS', 'outra.pessoa@unita.example')
  const works = (await call<WorkDTO[]>('GET', '/works')).data
  expect(await meIsDev()).toBe(false)
  expect((await call('DELETE', `/access/users/${PLAN}`)).status).toBe(403)
  expect((await call('DELETE', `/works/${works[0]!.id}`, { confirmCode: works[0]!.code })).status).toBe(403)
  vi.stubEnv('DEV_EMAILS', `outra.pessoa@unita.example, ${DEMO_USERS[0].email.toUpperCase()}`)
  expect(await meIsDev()).toBe(true)

  expect((await call('DELETE', `/access/users/${ADMIN}`)).status).toBe(422)
  // Ligado a um diretor do fluxo: troca primeiro em Fluxos de aprovação
  expect((await call('DELETE', `/access/users/${DIR}`)).status).toBe(422)
  expect((await call('DELETE', `/access/users/${PLAN}`)).status).toBe(200)
  expect((await config()).users.some((u) => u.id === PLAN)).toBe(false)
  expect((await call('GET', '/me', undefined, PLAN)).status).toBe(401)
  expect((await call('DELETE', `/access/users/${PLAN}`)).status).toBe(404)
})

it('em produção, sem DEV_EMAILS ninguém é dev', () => {
  const admin = { id: ADMIN, fullName: 'A', email: 'a@b.c', roles: [{ roleId: 'r', roleKey: 'admin', roleName: 'Administrador', workId: null }], permissions: [] }
  vi.stubEnv('DATA_SOURCE', 'supabase')
  expect(isDev(admin)).toBe(false)
})

it('o administrador cria cargo com permissões; nome repetido é recusado; o cargo entra no fluxo e decide', async () => {
  const c = await config()
  const decide = c.permissions.find((p) => p.key === 'approval.decide')!.id
  expect((await call('POST', '/access/roles', { name: 'Compras regionais', permissionIds: [decide] }, PROC)).status).toBe(403)
  const created = await call<{ id: string }>('POST', '/access/roles', { name: 'Compras regionais', permissionIds: [decide] })
  expect(created.status).toBe(201)
  const role = (await config()).roles.find((r) => r.id === created.data.id)!
  expect([role.name, role.key, role.permissionIds]).toEqual(['Compras regionais', 'custom_compras_regionais', [decide]])
  const dup = await call<{ error: { code: string } }>('POST', '/access/roles', { name: 'COMPRAS REGIONAIS', permissionIds: [] })
  expect(dup.data.error.code).toBe('ACCESS_ROLE_DUPLICATED')
  // Pode aprovar: o fluxo aceita o cargo novo numa etapa
  const flow = { kind: 'competition', name: 'Fluxo com cargo novo', origin: null, requestKind: null, directorId: null, active: false, steps: [{ name: 'Compras', roleId: role.id, director: false, minAmount: null, active: true }] }
  const saved = await call<{ id: string }>('POST', '/approval-flows', flow)
  expect(saved.status, JSON.stringify(saved.data)).toBe(201)
  await call('DELETE', `/approval-flows/${saved.data.id}`)
})
