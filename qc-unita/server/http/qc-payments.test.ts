/** QC de material pela API (modo memória): em vez de contrato, gera APs até o saldo aprovado. */
import { beforeAll, expect, it } from 'vitest'
import type { BudgetLineUsageDTO, CompetitionDetailDTO, CompetitionListItemDTO, ContractListItemDTO, PaymentListDTO, QcPaymentsDTO, WorkDTO } from '../../shared/contracts'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC, ENG, MGR, DIR] = DEMO_USERS.map((u) => u.id)
async function call<T = { error: { code: string } }>(method: string, path: string, body?: unknown, user = PROC): Promise<{ status: number; data: T }> {
  const res = await handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-demo-user': user! },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, data: (await res.json()) as T }
}
let work: string
let id: string
let rid: string
const qc = async () => (await call<CompetitionDetailDTO>('GET', `/competitions/${id}`)).data
const contracts = async () => (await call<ContractListItemDTO[]>('GET', `/contracts?competitionId=${id}`)).data.filter((c) => c.status !== 'cancelled')
const balance = async () => (await call<QcPaymentsDTO>('GET', `/competitions/${id}/payments`)).data
const payment = async (pid: string) => (await call<PaymentListDTO>('GET', `/works/${work}/payments`)).data.items.find((p) => p.id === pid)!
/** Quantidades por insumo, ao preço aprovado (ou com acréscimo) */
const save = async (pid: string, quantity: (approved: string) => number, extra = 0) => {
  const s = (await balance()).suppliers[0]!
  const items = s.items.map((i) => ({ lineKey: i.key, quantity: quantity(i.quantity).toFixed(4), amount: (Number(quantity(i.quantity).toFixed(4)) * Number(i.unitPrice) + extra).toFixed(2) }))
  const total = items.reduce((t, i) => t + Number(i.amount), 0).toFixed(2)
  return call('PUT', `/payments/${pid}`, {
    kind: 'general', supplierId: null, controlStock: false, trackDelivery: false, deliveryOn: '2027-01-20', notes: null, items,
    installments: [{ dueOn: '2027-01-30', amount: total, invoice: null, barcode: null }],
  })
}

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  work = (await call<WorkDTO[]>('GET', '/works', undefined, ADMIN)).data.find((w) => w.code === '2041')!.id
  id = (await call<CompetitionListItemDTO[]>('GET', `/competitions?workId=${work}`)).data.find((c) => c.revisionStatus === 'draft' && c.title.startsWith('Pavimentação'))!.id
  const d = await qc()
  rid = d.revision.id
  // Sem tipo de contrato: o QC de material não precisa dele
  const patch = {
    origin: 'work', serviceStartOn: '2027-01-04', serviceEndOn: '2027-03-31', engineeringOwnerName: 'Eng. Teste', procurementOwnerName: 'Supr. Teste',
    winnerSupplierId: d.suppliers.find((s) => !s.isPlaceholder)!.supplierId, winnerJustification: 'Melhor preço.',
  }
  expect((await call('PATCH', `/revisions/${rid}`, { ...patch, requestKind: 'labor', contractTypeId: (await call<{ id: string }[]>('GET', '/contract-types')).data[0]!.id })).status).toBe(200)
  expect((await call('POST', '/contracts', { competitionId: id })).status).toBe(201)
  expect(await contracts()).toHaveLength(1)
  // Virou material: o contrato em rascunho sai
  expect((await call('PATCH', `/revisions/${rid}`, { requestKind: 'material', contractTypeId: null })).status).toBe(200)
  expect(await contracts()).toHaveLength(0)
})

it('não gera contrato nem AP antes da aprovação; o envio não pede tipo de contrato', async () => {
  expect((await call('POST', '/contracts', { competitionId: id })).data.error.code).toBe('CONTRACT_MATERIAL')
  const winner = (await qc()).revision.winnerSupplierId
  expect((await call('POST', `/competitions/${id}/payments`, { supplierId: winner })).data.error.code).toBe('QC_PAYMENT_NOT_APPROVED')
  const sub = await call('POST', `/revisions/${rid}/submit`)
  expect(sub.status, JSON.stringify(sub.data)).toBe(200)
  expect(await contracts()).toHaveLength(0)
  for (const a of (await qc()).approvals) {
    for (const user of [PROC, ENG, MGR, DIR]) {
      if ((await call('POST', `/revisions/${rid}/approvals`, { stepOrder: a.stepOrder, decision: 'approved', comment: 'De acordo.' }, user)).status === 200) break
    }
  }
  expect((await qc()).revision.status).toBe('approved')
})

it('AP parcial dentro do saldo vale a aprovação do QC, não consome a verba de novo e abate do saldo', async () => {
  const usage = async () => (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines`)).data.map((l) => l.committedValue)
  const before = await usage()
  const supplierId = (await balance()).suppliers[0]!.id
  const { status, data } = await call<{ id: string }>('POST', `/competitions/${id}/payments`, { supplierId })
  expect(status, JSON.stringify(data)).toBe(201)
  // Nasce com todo o saldo
  for (const i of (await balance()).suppliers[0]!.items) expect(Number(i.usedQuantity)).toBe(Number(i.quantity))
  expect((await call('POST', `/competitions/${id}/payments`, { supplierId })).data.error.code).toBe('QC_PAYMENT_NO_BALANCE')

  expect((await save(data.id, (q) => Number(q) / 2)).status).toBe(200)
  const p = await payment(data.id)
  expect(p.competition?.id).toBe(id)
  expect(p.supplier?.id).toBe(supplierId)
  expect(p.items.every((i) => i.packageCode && i.lineKey)).toBe(true)
  expect(p.items.reduce((t, i) => t + Number(i.amount), 0)).toBeCloseTo(Number(p.installments[0]!.amount), 2)
  expect((await call('POST', `/payments/${data.id}/submit`)).data).toEqual({ status: 'approved', steps: 0 })
  expect((await payment(data.id)).can.send).toBe(true)
  expect(await usage()).toEqual(before)
  expect((await qc()).competition.status).toBe('contracted')
  for (const i of (await balance()).suppliers[0]!.items) expect(Number(i.usedQuantity)).toBeCloseTo(Number(i.quantity) / 2, 3)
})

it('acima do saldo ou do preço vai para a alçada; insumo fora do QC é recusado', async () => {
  const s = (await balance()).suppliers[0]!
  const { data } = await call<{ id: string }>('POST', `/competitions/${id}/payments`, { supplierId: s.id })
  await save(data.id, (q) => Number(q))
  expect((await call<{ status: string }>('POST', `/payments/${data.id}/submit`)).data.status).toBe('submitted')
  await call('POST', `/payments/${data.id}/decide`, { decision: 'rejected', comment: 'Passou do saldo' }, MGR)
  // Mesma quantidade do saldo, mais caro
  await save(data.id, (q) => Number(q) / 4, 50)
  expect((await call<{ status: string }>('POST', `/payments/${data.id}/submit`)).data.status).toBe('submitted')
  await call('POST', `/payments/${data.id}/decide`, { decision: 'rejected', comment: 'Preço' }, MGR)
  const bad = await call('PUT', `/payments/${data.id}`, {
    kind: 'general', supplierId: null, controlStock: false, trackDelivery: false, deliveryOn: null, notes: null, installments: [],
    items: [{ lineKey: 'IM99999|Outro', quantity: '1', amount: '1' }],
  })
  expect([bad.status, bad.data.error.code]).toEqual([422, 'PAYMENT_LINE'])
})

it('cancelado o último AP aprovado, o QC volta a aprovado e o saldo volta', async () => {
  const active = (await balance()).payments.find((p) => p.status === 'approved')!
  expect((await call('POST', `/payments/${active.id}/cancel`, { reason: 'Compra desfeita' })).status).toBe(200)
  expect((await qc()).competition.status).toBe('approved')
  for (const i of (await balance()).suppliers[0]!.items) expect(Number(i.usedQuantity)).toBe(0)
})
