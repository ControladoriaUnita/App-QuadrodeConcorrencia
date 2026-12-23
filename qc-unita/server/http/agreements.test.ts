/** Acordos corporativos pela API (modo memória): o que aparece na obra, a verba reservada e os GPs que abatem dela. */
import { beforeAll, expect, it, vi } from 'vitest'
import type { AgreementListDTO, BudgetLineUsageDTO, PaymentListDTO, WorkDTO } from '../../shared/contracts'
import { agreementBlock, agreementWarnings } from '../../shared/domain/payment/agreement'
import { getErpProvider } from '../infrastructure/erp'
import type { ERPProvider } from '../infrastructure/erp/erp-provider'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC, , MGR] = DEMO_USERS.map((u) => u.id)
async function call<T = { error: { code: string; message: string } }>(method: string, path: string, body?: unknown, user = PROC): Promise<{ status: number; data: T }> {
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
const list = async () => (await call<AgreementListDTO>('GET', `/works/${work}/agreements`)).data
const ac = async () => (await list()).items.find((a) => a.number === 35)!
const line = async (key: string, exclude = '') => (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines${exclude && `?excludeCompetitionId=${exclude}`}`)).data.find((l) => l.lineKey === key)!
const payment = async (id: string) => (await call<PaymentListDTO>('GET', `/works/${work}/payments`)).data.items.find((p) => p.id === id)!
const tie = (items: { lineKey: string; amount: string }[], number = 35, user = PROC) => call('PUT', `/works/${work}/agreements/${number}`, { items }, user)
const generate = () => call<{ id: string }>('POST', `/works/${work}/agreements/35/payments`)

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  work = (await call<WorkDTO[]>('GET', '/works', undefined, ADMIN)).data.find((w) => w.code === '2041')!.id
})

it('vigência: excluída, inativo, antes do início e vencido não valem; o último dia ainda vale', () => {
  const a = { startsOn: '2026-01-01', endsOn: '2026-12-31', active: true, excludedWorks: ['P077C'] }
  expect(agreementBlock(a, 'P078C', '2026-12-31')).toBeNull()
  expect(agreementBlock(a, 'p077c', '2026-06-01')).toMatch(/excluída/)
  expect(agreementBlock({ ...a, active: false }, 'P078C', '2026-06-01')).toMatch(/Inativo/)
  expect(agreementBlock(a, 'P078C', '2025-12-31')).toMatch(/não começou/)
  expect(agreementBlock(a, 'P078C', '2027-01-01')).toBe('Vencido')
  const terms = { unitPrice: '10', amount: '100', used: '40' }
  expect(agreementWarnings({ quantity: '6', amount: '60' }, terms)).toEqual([])
  expect(agreementWarnings({ quantity: '6', amount: '66' }, terms)).toHaveLength(2)
})

it('mostra só o vigente com insumo no orçamento; quem só vê não amarra', async () => {
  const l = await list()
  expect(l.items.map((a) => a.number)).toEqual([35])
  expect(l).toMatchObject({ warning: null, canManage: true })
  expect(new Set(l.items[0]!.lines.map((x) => x.code))).toEqual(new Set(['IM00012', 'IM00013']))
  expect(l.items[0]!.supplier.id).not.toBeNull()
  expect((await tie([], 35, MGR)).status).toBe(403)
})

it('a verba amarrada fica reservada na linha e o GP abate dela, sem contar duas vezes', async () => {
  const target = (await ac()).lines.find((l) => Number(l.total) > 100)!
  const before = Number((await line(target.lineKey)).committedValue)
  expect((await tie([{ lineKey: target.lineKey, amount: '70' }])).status).toBe(200)
  const a = await ac()
  const reserved = await line(target.lineKey)
  expect(Number(reserved.committedValue)).toBeCloseTo(before + 70, 2)
  expect(reserved.usage.find((u) => u.category === 'agreement')).toMatchObject({ competitionId: a.id, competitionCode: 'AC-35', budgetValue: '70.0000' })

  const gp = await generate()
  expect(gp.status).toBe(201)
  const p = await payment(gp.data.id)
  expect(p).toMatchObject({ total: '70.0000', trackDelivery: true, controlStock: false, agreement: { number: 35 } })
  expect(Number(p.items[0]!.quantity)).toBeCloseTo(70 / Number(target.unitPrice), 3)
  const after = await line(target.lineKey)
  expect(Number(after.committedValue)).toBeCloseTo(before + 70, 2)
  expect(after.usage.find((u) => u.competitionId === p.id)).toMatchObject({ budgetValue: '0.0000', fromQc: { code: 'AC-35', amount: '70.0000' } })
  // O saldo livre da linha para o acordo não conta o próprio acordo nem os GPs dele
  expect(Number((await ac()).lines.find((l) => l.lineKey === target.lineKey)!.free)).toBeCloseTo(Number(target.free), 2)
  expect(Number((await line(target.lineKey, a.id!)).committedValue)).toBeCloseTo(before, 2)

  // Sem saldo não gera outro, e a verba não cai abaixo do que já está em GP
  expect((await generate()).data).toMatchObject({ error: { code: 'AGREEMENT_NO_BALANCE' } })
  expect((await tie([])).data).toMatchObject({ error: { code: 'AGREEMENT_IN_USE' } })

  // O que passa da reserva consome a linha; item sem verba amarrada é recusado
  const input = (items: { lineKey: string; quantity: string; amount: string }[]) => ({
    kind: 'general', supplierId: null, controlStock: false, trackDelivery: true, deliveryOn: '2027-01-20', notes: null, items,
    installments: [{ dueOn: '2027-01-30', amount: items[0]!.amount, invoice: null, barcode: null }],
  })
  const other = (await ac()).lines.find((l) => l.lineKey !== target.lineKey)!
  expect((await call('PUT', `/payments/${p.id}`, input([{ lineKey: other.lineKey, quantity: '1', amount: '1' }]))).data).toMatchObject({ error: { code: 'PAYMENT_LINE' } })
  expect((await call('PUT', `/payments/${p.id}`, input([{ lineKey: target.lineKey, quantity: '100', amount: '80' }]))).status).toBe(200)
  expect(Number((await line(target.lineKey)).committedValue)).toBeCloseTo(before + 80, 2)
  expect((await payment(p.id)).supplier).not.toBeNull()

  // Dentro do acordo também: sempre vai para a alçada
  await call('PUT', `/payments/${p.id}`, input([{ lineKey: target.lineKey, quantity: '100', amount: '50' }]))
  expect((await call<{ status: string }>('POST', `/payments/${p.id}/submit`)).data.status).toBe('submitted')
  expect((await generate()).status).toBe(201)

  // Cancelado devolve o saldo ao acordo
  await call('POST', `/payments/${p.id}/cancel`, { reason: 'Compra suspensa' })
  expect((await ac()).lines.find((l) => l.lineKey === target.lineKey)!.used).toBe('20.0000')
})

it('acordo vencido ou de outra obra não recebe verba; UAU fora do ar mantém o que já está amarrado', async () => {
  const key = (await ac()).lines[0]!.lineKey
  for (const n of [36, 37]) expect((await tie([{ lineKey: key, amount: '1' }], n)).data).toMatchObject({ error: { code: 'AGREEMENT_BLOCKED' } })
  const down = vi.spyOn(getErpProvider() as Required<ERPProvider>, 'listAgreements').mockRejectedValue(new Error('UAU fora do ar'))
  const l = await list()
  down.mockRestore()
  expect(l.warning).toBe('UAU fora do ar')
  expect(l.items.map((a) => a.number)).toEqual([35])
  expect(l.items[0]!.block).not.toBeNull()
})
