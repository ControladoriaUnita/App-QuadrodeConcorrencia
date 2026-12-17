/** Correções do dev em qualquer situação (modo memória; na demonstração, o administrador é o dev). */
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { AuditLogDTO, BudgetLineUsageDTO, CompetitionDetailDTO, CompetitionListItemDTO, ContractListItemDTO, ContractRequestDTO, WorkDTO } from '../../shared/contracts'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC] = DEMO_USERS.map((u) => u.id) as unknown as [string, string]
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
const reason = { reason: 'Corrigir lançamento' }
let work: string
const competitions = async () => (await call<CompetitionListItemDTO[]>('GET', `/competitions?workId=${work}`)).data
const contracts = async () => (await call<ContractListItemDTO[]>('GET', `/contracts?workId=${work}`)).data
const competition = async (id: string) => (await call<CompetitionDetailDTO>('GET', `/competitions/${id}`)).data
const contract = async (id: string) => (await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  work = (await call<WorkDTO[]>('GET', '/works')).data.find((w) => w.code === '2041')!.id
})
afterEach(() => vi.unstubAllEnvs())

it('só o dev: suprimentos e administrador fora de DEV_EMAILS são barrados; o motivo é obrigatório', async () => {
  const id = (await competitions())[0]!.id
  for (const action of ['reopen', 'delete']) expect((await call('POST', `/dev/competition/${id}/${action}`, reason, PROC)).status).toBe(403)
  vi.stubEnv('DEV_EMAILS', 'outra.pessoa@unita.example')
  expect((await call('POST', `/dev/competition/${id}/delete`, reason)).status).toBe(403)
  vi.unstubAllEnvs()
  expect((await call('POST', `/dev/competition/${id}/delete`, { reason: '' })).status).toBe(422)
  expect((await call('POST', `/dev/measurement/${id}/reopen`, reason)).status).toBe(409)
  expect((await call('POST', `/dev/competition/${crypto.randomUUID()}/delete`, reason)).status).toBe(404)
})

it('QC aprovado e congelado reabre, aceita edição e o histórico guarda o motivo', async () => {
  const target = (await competitions()).find((c) => c.revisionStatus === 'in_approval')!
  const sent = await competition(target.id)
  for (const a of sent.approvals.filter((x) => x.status === 'pending')) {
    const tries = []
    for (const u of DEMO_USERS.slice(1)) tries.push((await call('POST', `/revisions/${sent.revision.id}/approvals`, { stepOrder: a.stepOrder, decision: 'approved', comment: 'De acordo.' }, u.id)).status)
    expect(tries).toContain(200)
  }
  const before = await competition(target.id)
  expect([before.revision.status, !!before.revision.frozenAt]).toEqual(['approved', true])
  const item = before.items[0]!
  const edit = () => call('PATCH', `/revisions/${before.revision.id}/items/${item.id}`, { quantity: '7' })
  expect((await edit()).status).toBe(409)

  expect((await call('POST', `/dev/competition/${target.id}/reopen`, reason)).status).toBe(200)
  const open = await competition(target.id)
  expect([open.revision.status, open.revision.frozenAt, open.approvals, open.can.edit]).toEqual(['draft', null, [], true])
  expect((await edit()).status).toBe(200)
  expect(Number((await competition(target.id)).items.find((i) => i.id === item.id)!.quantity)).toBe(7)
  const log = (await call<AuditLogDTO[]>('GET', `/competitions/${target.id}/audit`)).data.find((l) => l.field === 'dev_reopen')!
  expect([log.userId, log.newValue]).toEqual([ADMIN, reason.reason])
  expect((await call('POST', `/dev/competition/${target.id}/reopen`, reason)).status).toBe(409)
})

it('contrato com aditivo: o aditivo reabre e sai, e só então o contrato reabre', async () => {
  const all = await Promise.all((await contracts()).map((c) => contract(c.id)))
  const c = all.find((x) => x.status !== 'draft' && x.status !== 'cancelled' && x.addenda.some((a) => a.status === 'approved' || a.status === 'submitted'))!
  expect((await call('POST', `/dev/contract/${c.id}/reopen`, reason)).status).toBe(409)

  const open = c.addenda.filter((a) => a.status === 'draft' || a.status === 'submitted')
  for (const a of open) expect((await call('POST', `/dev/addendum/${a.id}/delete`, reason)).status).toBe(200)
  const done = (await contract(c.id)).addenda
  if (done[0]) {
    expect((await call('POST', `/dev/addendum/${done[0].id}/reopen`, reason)).status).toBe(200)
    const a = (await contract(c.id)).addenda.find((x) => x.id === done[0]!.id)!
    expect([a.status, a.decidedAt, a.approvals]).toEqual(['draft', null, []])
  }
  for (const a of done) expect((await call('POST', `/dev/addendum/${a.id}/delete`, reason)).status).toBe(200)
  expect((await contract(c.id)).addenda).toEqual([])

  expect((await call('POST', `/dev/contract/${c.id}/reopen`, reason)).status).toBe(200)
  const now = await contract(c.id)
  expect([now.status, now.can.edit, now.erpContractId]).toEqual(['draft', true, c.erpContractId])
  expect((await competitions()).find((x) => x.id === c.competition.id)!.status).not.toBe('contracted')
})

it('apagar a concorrência leva contratos junto e devolve a verba usada', async () => {
  const c = (await contracts())[0]!
  const d = await competition(c.competitionId)
  const usage = async () => JSON.stringify((await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines`)).data)
  expect(await usage()).toContain(d.competition.id)
  expect((await call('POST', `/dev/competition/${d.competition.id}/delete`, reason)).status).toBe(200)
  expect((await call('GET', `/competitions/${d.competition.id}`)).status).toBe(404)
  expect((await contracts()).some((x) => x.competitionId === d.competition.id)).toBe(false)
  expect(await usage()).not.toContain(d.competition.id)
})
