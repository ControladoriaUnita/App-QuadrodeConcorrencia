/** Acordos corporativos pela API (modo memória): o que aparece na obra, a verba reservada e os GPs que abatem dela. */
import { beforeAll, expect, it, vi } from 'vitest'
import type { AgreementListDTO, BudgetLineUsageDTO, PaymentListDTO, WorkDTO } from '../../shared/contracts'
import { agreementBlock, agreementKey, agreementWarnings } from '../../shared/domain/payment/agreement'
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
const tie = (items: { agreementCode: string; lineKey: string; amount: string }[], number = 35, user = PROC) => call('PUT', `/works/${work}/agreements/${number}`, { items }, user)
/** Linha livre do orçamento com o insumo dado */
const budgetLine = async (code: string, min = 100) => (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines`)).data.find((l) => l.code === code && Number(l.total) > min)!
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

it('mostra os vigentes e diz quais têm insumo no orçamento; quem só vê não amarra', async () => {
  const l = await list()
  expect(l.items.map((a) => [a.number, a.items.some((i) => i.inBudget)])).toEqual([[38, false], [35, true]])
  expect(l).toMatchObject({ warning: null, canManage: true })
  const a = await ac()
  expect(a.items.map((i) => i.code)).toEqual(['IM00012', 'IM00013'])
  expect(a.items[0]!.description).toMatch(/Cimento/)
  expect(a.lines).toEqual([])
  expect(a.supplier.id).not.toBeNull()
  expect((await tie([], 35, MGR)).status).toBe(403)
})

it('a verba amarrada fica reservada na linha e o GP abate dela, sem contar duas vezes', async () => {
  const target = await budgetLine('IM00012')
  const key = agreementKey('IM00012', target.lineKey)
  const before = Number((await line(target.lineKey)).committedValue)
  expect((await tie([{ agreementCode: 'IM00012', lineKey: target.lineKey, amount: '70' }])).status).toBe(200)
  const a = await ac()
  const reserved = await line(target.lineKey)
  expect(Number(reserved.committedValue)).toBeCloseTo(before + 70, 2)
  expect(reserved.usage.find((u) => u.category === 'agreement')).toMatchObject({ competitionId: a.id, competitionCode: 'AC-35', budgetValue: '70.0000' })

  const gp = await generate()
  expect(gp.status).toBe(201)
  const p = await payment(gp.data.id)
  expect(p).toMatchObject({ total: '70.0000', trackDelivery: true, controlStock: false, agreement: { number: 35 } })
  expect(Number(p.items[0]!.quantity)).toBeCloseTo(70 / 0.7, 3)
  const after = await line(target.lineKey)
  expect(Number(after.committedValue)).toBeCloseTo(before + 70, 2)
  expect(after.usage.find((u) => u.competitionId === p.id)).toMatchObject({ budgetValue: '0.0000', fromQc: { code: 'AC-35', amount: '70.0000' } })
  // O saldo da linha para o acordo não conta o próprio acordo nem os GPs dele
  expect(Number((await line(target.lineKey, a.id!)).committedValue)).toBeCloseTo(before, 2)

  // Sem saldo não gera outro, e a verba não cai abaixo do que já está em GP
  expect((await generate()).data).toMatchObject({ error: { code: 'AGREEMENT_NO_BALANCE' } })
  expect((await tie([])).data).toMatchObject({ error: { code: 'AGREEMENT_IN_USE' } })

  // O que passa da reserva consome a linha; item sem verba amarrada é recusado
  const input = (items: { lineKey: string; quantity: string; amount: string }[]) => ({
    kind: 'general', supplierId: null, controlStock: false, trackDelivery: true, deliveryOn: '2027-01-20', notes: null, items,
    installments: [{ dueOn: '2027-01-30', amount: items[0]!.amount, invoice: null, barcode: null }],
  })
  expect((await call('PUT', `/payments/${p.id}`, input([{ lineKey: agreementKey('IM00013', target.lineKey), quantity: '1', amount: '1' }]))).data).toMatchObject({ error: { code: 'PAYMENT_LINE' } })
  expect((await call('PUT', `/payments/${p.id}`, input([{ lineKey: key, quantity: '100', amount: '80' }]))).status).toBe(200)
  expect(Number((await line(target.lineKey)).committedValue)).toBeCloseTo(before + 80, 2)
  expect((await payment(p.id)).supplier).not.toBeNull()

  // Dentro do acordo também: sempre vai para a alçada
  await call('PUT', `/payments/${p.id}`, input([{ lineKey: key, quantity: '100', amount: '50' }]))
  expect((await call<{ status: string }>('POST', `/payments/${p.id}/submit`)).data.status).toBe('submitted')
  expect((await generate()).status).toBe(201)

  // Cancelado devolve o saldo ao acordo
  await call('POST', `/payments/${p.id}/cancel`, { reason: 'Compra suspensa' })
  expect((await ac()).lines.find((l) => l.lineKey === target.lineKey)!.used).toBe('20.0000')
})

it('qualquer linha paga o insumo do acordo, e uma linha paga vários; o GP leva o insumo do acordo com o IP da linha', async () => {
  const before = await ac()
  const kept = before.lines.map(({ agreementCode, lineKey, amount }) => ({ agreementCode, lineKey, amount }))
  const steel = (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines`)).data.find((l) => !['IM00012', 'IM00013'].includes(l.code) && l.packageCode && Number(l.total) > 500)!
  const committed = Number(steel.committedValue)
  const links = [{ agreementCode: 'IM00012', lineKey: steel.lineKey, amount: '30' }, { agreementCode: 'im00013', lineKey: steel.lineKey, amount: '190' }]
  expect((await tie([...kept, ...links])).status).toBe(200)
  expect((await ac()).lines.filter((l) => l.lineKey === steel.lineKey)).toMatchObject([
    { agreementCode: 'IM00012', agreementUnit: 'kg', code: steel.code, amount: '30.0000', used: '0.0000' },
    { agreementCode: 'IM00013', code: steel.code, amount: '190.0000' },
  ])
  expect(Number((await line(steel.lineKey)).committedValue)).toBeCloseTo(committed + 220, 2)

  const p = await payment((await generate()).data.id)
  expect(p.items.filter((i) => i.lineKey === steel.lineKey)).toMatchObject([
    { code: 'IM00012', unit: 'kg', packageCode: steel.packageCode, amount: '30.0000' },
    { code: 'IM00013', unit: 'm³', packageCode: steel.packageCode, quantity: '1.0000', amount: '190.0000' },
  ])
  expect(p.agreement!.lines.find((l) => l.key === agreementKey('IM00013', steel.lineKey))).toMatchObject({ code: steel.code, amount: '190.0000', used: '0.0000' })
  expect(Number((await line(steel.lineKey)).committedValue)).toBeCloseTo(committed + 220, 2)

  // Editar mantém o insumo do acordo; o que passa da verba de um insumo não usa a do outro
  const items = [{ lineKey: agreementKey('IM00013', steel.lineKey), quantity: '1', amount: '200' }]
  const body = { kind: 'general', supplierId: null, controlStock: false, trackDelivery: true, deliveryOn: '2027-01-20', notes: null, items, installments: [{ dueOn: '2027-01-30', amount: '200', invoice: null, barcode: null }] }
  expect((await call('PUT', `/payments/${p.id}`, body)).status).toBe(200)
  expect((await payment(p.id)).items).toMatchObject([{ code: 'IM00013', unit: 'm³', lineKey: steel.lineKey }])
  expect(Number((await line(steel.lineKey)).committedValue)).toBeCloseTo(committed + 230, 2)
  expect((await tie(kept)).data).toMatchObject({ error: { code: 'AGREEMENT_IN_USE' } })

  // Insumo que não é do acordo é recusado
  expect((await tie([...kept, ...links, { agreementCode: steel.code, lineKey: steel.lineKey, amount: '1' }])).data).toMatchObject({ error: { code: 'AGREEMENT_LINE' } })
})

it('acordo vencido ou de outra obra não recebe verba; UAU fora do ar mantém o que já está amarrado', async () => {
  const { lineKey } = await budgetLine('IM00012')
  for (const n of [36, 37]) expect((await tie([{ agreementCode: 'IM00012', lineKey, amount: '1' }], n)).data).toMatchObject({ error: { code: 'AGREEMENT_BLOCKED' } })
  const down = vi.spyOn(getErpProvider() as Required<ERPProvider>, 'listAgreements').mockRejectedValue(new Error('UAU fora do ar'))
  const l = await list()
  down.mockRestore()
  expect(l.warning).toBe('UAU fora do ar')
  expect(l.items.map((a) => a.number)).toEqual([35])
  expect(l.items[0]!.block).not.toBeNull()
})
