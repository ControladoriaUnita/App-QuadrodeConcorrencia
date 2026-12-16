/** Administração de usuários, cargos e permissões (modo memória). */
import { beforeAll, expect, it } from 'vitest'
import type { AccessConfigDTO, UserDTO, WorkDTO } from '../../shared/contracts'
import { DEMO_USERS } from '../infrastructure/memory/seed'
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
