/** Estruturas de contrato pela API (modo memória): rascunho, envio em partes, retomada e trava. */
import { beforeAll, expect, it, vi } from 'vitest'
import type { WorkDTO, WorkStructureDTO } from '../../shared/contracts'
import { towerEntries } from '../../shared/domain/structure/tower'
import { getErpProvider } from '../infrastructure/erp'
import type { ERPProvider } from '../infrastructure/erp/erp-provider'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC, , MGR] = DEMO_USERS.map((u) => u.id)
async function call<T = { error: { code: string } }>(method: string, path: string, body?: unknown, user = PROC): Promise<{ status: number; data: T }> {
  const res = await handle(new Request(`http://localhost/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-demo-user': user! }, body: body === undefined ? undefined : JSON.stringify(body) }))
  return { status: res.status, data: (await res.json()) as T }
}
let work: string
const list = async () => (await call<WorkStructureDTO[]>('GET', `/works/${work}/structures`)).data
const entries = towerEntries({ towers: 1, floors: 14, halls: 0, commonAreas: 0, groundFloor: true, roof: false })

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  work = (await call<WorkDTO[]>('GET', '/works', undefined, ADMIN)).data.find((w) => w.code === '2041')!.id
})

it('rascunho muda e sai; montagem errada e quem só lê são recusados', async () => {
  expect((await call('POST', `/works/${work}/structures`, { description: 'X', entries }, MGR)).status).toBe(403)
  expect((await call('POST', `/works/${work}/structures`, { description: 'X', entries: entries.slice(1) })).status).toBe(422)
  const { data } = await call<{ id: string }>('POST', `/works/${work}/structures`, { description: 'Rascunho', entries })
  expect((await call('PUT', `/structures/${data.id}`, { description: 'Outro nome', entries: entries.slice(0, 3) })).status).toBe(200)
  expect(await list()).toMatchObject([{ description: 'Outro nome', erpCode: null, entries: { length: 3 } }])
  expect((await call('DELETE', `/structures/${data.id}`)).status).toBe(200)
  expect(await list()).toEqual([])
})

it('envio que o UAU recusa no meio guarda o que entrou, deixa corrigir o resto e continua dali', async () => {
  const { data: { id } } = await call<{ id: string }>('POST', `/works/${work}/structures`, { description: 'Bloco 1', entries })
  const erp = getErpProvider() as Required<ERPProvider>
  const push = vi.spyOn(erp, 'pushStructure').mockImplementationOnce(async (p, on) => {
    await on.onCreated(41)
    for (const e of p.entries.slice(0, 12)) await on.onEntry(e.sequence)
    throw new Error('linha recusada')
  })
  expect((await call('POST', `/structures/${id}/erp`)).status).toBeGreaterThanOrEqual(400)
  const s = (await list())[0]!
  expect(s).toMatchObject({ erpCode: 41, sentAt: null })
  expect(s.entries.filter((e) => e.sent)).toHaveLength(12)

  const edit = (k: number) => entries.map((e, i) => (i === k ? { ...e, itemCode: 'NOVO', itemDescription: 'Novo' } : e))
  expect((await call('PUT', `/structures/${id}`, { description: 'Bloco 1', entries: edit(2) })).data).toMatchObject({ error: { code: 'STRUCTURE_IN_ERP' } })
  expect((await call('PUT', `/structures/${id}`, { description: 'Bloco 1', entries: edit(13) })).status).toBe(200)
  expect((await call('DELETE', `/structures/${id}`)).data).toMatchObject({ error: { code: 'STRUCTURE_IN_ERP' } })

  // Sem tempo na chamada: para e avisa que falta
  push.mockImplementationOnce(async (_, on) => { await on.onEntry(entries[12]!.sequence) })
  expect((await call('POST', `/structures/${id}/erp`)).data).toEqual({ erpCode: 41, sent: 13, total: 16, done: false })
  expect((await call('POST', `/structures/${id}/erp`)).data).toMatchObject({ erpCode: 41, sent: 16, done: true })
  expect(push.mock.lastCall![0].entries.filter((e) => e.itemCode === 'NOVO')).toHaveLength(1)
  push.mockRestore()
  expect((await list())[0]!.sentAt).not.toBeNull()
  for (const [m, p] of [['PUT', ''], ['DELETE', ''], ['POST', '/erp']] as const) {
    expect((await call(m, `/structures/${id}${p}`, m === 'PUT' ? { description: 'Bloco 1', entries } : undefined)).data).toMatchObject({ error: { code: 'STRUCTURE_IN_ERP' } })
  }
})
