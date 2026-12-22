/**
 * Assistente de Pagamentos pela API (modo memória): lançamento ligado a linhas do orçamento,
 * consumo da verba com selo próprio, aprovação pelo fluxo "payment", trava do envio ao UAU e o
 * envio com um ERP simulado.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import type { ApprovalInboxDTO, BudgetLineUsageDTO, PaymentListDTO, SavePaymentInput, WorkDTO } from '../../shared/contracts'
import { paymentIssues } from '../../shared/domain/payment/payment'
import type { ErpPaymentPayload, ERPProvider } from '../infrastructure/erp/erp-provider'
import { getMemoryDb } from '../infrastructure/memory/memory-db'
import { createMemoryRepositories } from '../infrastructure/memory/memory-repositories'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { sendPaymentToErp } from '../application/use-cases/payments'
import { handle } from './router'

const [ADMIN, PROC, , MGR, DIR] = DEMO_USERS.map((u) => u.id)

async function call<T = unknown>(method: string, path: string, body?: unknown, user = PROC): Promise<{ status: number; data: T }> {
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
let line: BudgetLineUsageDTO
let supplierId: string
const input = (over: Partial<SavePaymentInput> = {}): SavePaymentInput => ({
  kind: 'general',
  supplierId,
  controlStock: true,
  trackDelivery: false,
  deliveryOn: '2027-01-15',
  notes: 'Compra rápida de cimento',
  items: [{ lineKey: line.lineKey, quantity: '2', amount: '150.00' }],
  installments: [{ dueOn: '2027-01-10', amount: '150.00', invoice: { number: '123', series: '1', kind: 'NF', scope: 'state', electronic: true, key: null }, barcode: null }],
  ...over,
})
const list = async () => (await call<PaymentListDTO>('GET', `/works/${work}/payments`)).data

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  const works = (await call<WorkDTO[]>('GET', '/works', undefined, ADMIN)).data
  work = works.find((w) => w.code === '2041')!.id
  line = (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines`)).data.find((l) => l.packageCode)!
  supplierId = (await call<{ id: string; isPlaceholder?: boolean }[]>('GET', '/suppliers')).data.find((s) => !s.isPlaceholder)!.id
})

describe('assistente de pagamentos', () => {
  it('pendências: fornecedor, itens, parcelas que fecham com o total e data de entrega', () => {
    const ok = { supplierId: 's', controlStock: false, trackDelivery: false, deliveryOn: '2027-01-05', items: [{ code: 'IM1', amount: '10', quantity: '1' }], installments: [{ dueOn: '2027-01-01', amount: '10' }] }
    expect(paymentIssues(ok)).toEqual([])
    // O UAU exige a previsão de entrega mesmo sem acompanhar entrega
    expect(paymentIssues({ ...ok, supplierId: null, deliveryOn: null })).toEqual(['Escolha o fornecedor.', 'Informe a data prevista de entrega.'])
    expect(paymentIssues({ ...ok, controlStock: true, trackDelivery: true })).toEqual(['Escolha só um: controlar estoque ou acompanhar entrega.'])
    expect(paymentIssues({ ...ok, installments: [{ dueOn: '2027-01-01', amount: '9' }] })[0]).toMatch(/somam 9\.00 e os itens 10\.00/)
  })

  it('lança com dados da linha do orçamento e o valor consome a verba da linha com o selo AP', async () => {
    const r = await call<{ id: string; number: number }>('POST', `/works/${work}/payments`, input())
    expect(r.status).toBe(201)
    const p = (await list()).items.find((x) => x.id === r.data.id)!
    expect(p).toMatchObject({ code: `AP-${String(r.data.number).padStart(3, '0')}`, status: 'draft', total: '150.0000', can: { edit: true, decide: false, send: false } })
    expect(p.items[0]).toMatchObject({ code: line.code, packageCode: line.packageCode, amount: '150.0000' })

    const after = (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines`)).data.find((l) => l.lineKey === line.lineKey)!
    const usage = after.usage.find((u) => u.competitionId === r.data.id)!
    expect(usage).toMatchObject({ category: 'payment', competitionCode: p.code, budgetValue: '150.0000' })
    // O próprio processo sai do saldo quando é ele que está sendo editado
    const editing = (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines?excludeCompetitionId=${r.data.id}`)).data.find((l) => l.lineKey === line.lineKey)!
    expect(editing.usage.some((u) => u.competitionId === r.data.id)).toBe(false)
  })

  it('IP trocado no orçamento depois do rascunho: o envio para aprovação leva o atual e depois não muda', async () => {
    const setIp = async (code: string | null) => expect((await call('PUT', `/works/${work}/budget-lines/planning`, { lineKeys: [line.lineKey], code }, ADMIN)).status).toBe(200)
    const { data } = await call<{ id: string }>('POST', `/works/${work}/payments`, input())
    const ip = async () => (await list()).items.find((x) => x.id === data.id)!.items[0]!.packageCode
    await setIp('IP99999')
    expect(await ip()).toBe(line.packageCode)
    expect((await call('POST', `/payments/${data.id}/submit`)).status).toBe(200)
    expect(await ip()).toBe('IP99999')
    await setIp(null)
    expect(await ip()).toBe('IP99999')
  })

  it('estoque e entrega juntos são recusados', async () => {
    expect((await call('POST', `/works/${work}/payments`, input({ controlStock: true, trackDelivery: true }))).status).toBe(422)
  })

  it('quem só vê não lança; linha fora do orçamento é recusada', async () => {
    expect((await call('POST', `/works/${work}/payments`, input(), MGR)).status).toBe(403)
    const bad = await call<{ error: { code: string } }>('POST', `/works/${work}/payments`, input({ items: [{ lineKey: 'nao-existe', quantity: '1', amount: '1' }] }))
    expect([bad.status, bad.data.error.code]).toEqual([422, 'PAYMENT_LINE'])
  })

  it('aprovação pelo fluxo do Assistente: gerente decide, reprovação pede motivo, aprovado não muda mais', async () => {
    const { data } = await call<{ id: string }>('POST', `/works/${work}/payments`, input())
    // Parcelas que não fecham barram o envio
    await call('PUT', `/payments/${data.id}`, input({ installments: [{ dueOn: '2027-01-10', amount: '100.00', invoice: null, barcode: null }] }))
    const bad = await call<{ error: { code: string; details: string[] } }>('POST', `/payments/${data.id}/submit`)
    expect([bad.status, bad.data.error.code]).toEqual([422, 'PAYMENT_INVALID'])
    await call('PUT', `/payments/${data.id}`, input())
    const sub = await call<{ status: string; steps: number }>('POST', `/payments/${data.id}/submit`)
    expect(sub.data).toEqual({ status: 'submitted', steps: 1 })

    const inbox = (await call<ApprovalInboxDTO>('GET', '/approvals/inbox', undefined, MGR)).data
    expect(inbox.payments.map((p) => p.id)).toContain(data.id)
    // Diretor não tem o cargo da etapa
    expect((await call('POST', `/payments/${data.id}/decide`, { decision: 'approved' }, DIR)).status).toBe(403)
    expect((await call('POST', `/payments/${data.id}/decide`, { decision: 'rejected' }, MGR)).status).toBe(409)
    const ok = await call<{ status: string }>('POST', `/payments/${data.id}/decide`, { decision: 'approved', comment: null }, MGR)
    expect(ok.data.status).toBe('approved')
    expect((await call('PUT', `/payments/${data.id}`, input())).status).toBe(409)
    const p = (await list()).items.find((x) => x.id === data.id)!
    expect(p.approvals[0]).toMatchObject({ status: 'approved', decidedByName: 'Roberto Lima', roleName: expect.any(String) })
    expect(p.can.send).toBe(true)

    // A obra 2041 não está liberada: o envio barra antes de chamar o ERP
    const send = await call<{ error: { code: string; message: string } }>('POST', `/payments/${data.id}/erp`)
    expect([send.status, send.data.error.code]).toEqual([422, 'PAYMENT_ERP_INVALID'])
    expect(send.data.error.message).toMatch(/ainda não está liberado|chave do UAU/)
  })

  it('envia ao ERP com tipo, CAP via provider, parcelas com nota e anexos; grava o nº do processo', async () => {
    const { data } = await call<{ id: string }>('POST', `/works/${work}/payments`, input({ kind: 'asset' }))
    await call('POST', `/payments/${data.id}/submit`)
    await call('POST', `/payments/${data.id}/decide`, { decision: 'approved' }, MGR)

    const db = getMemoryDb()
    const base = createMemoryRepositories(db, { actorId: PROC!, origin: 'system', correlationId: 't' })
    // Obra e fornecedor com as chaves do UAU para o teste
    const w = db.get('works', work)!
    db.put('works', { ...w, erpId: '71:P071C' })
    const s = db.get('suppliers', supplierId)!
    db.put('suppliers', { ...s, erpId: '5030' })
    const repos = { ...base, storage: { ...base.storage, read: async () => new TextEncoder().encode('pdf') } }
    await repos.attachments.create({ workId: work, entityType: 'payment_request', entityId: data.id, category: 'other', storagePath: 'x/nf.pdf', fileName: 'NF 123.pdf', mimeType: 'application/pdf', sizeBytes: 3, description: null, competitionSupplierId: null }, PROC!)

    let sent: ErpPaymentPayload | null = null
    const erp = { pushPayment: async (p: ErpPaymentPayload) => { sent = p; return { erpNumber: 777 } } } as unknown as ERPProvider
    const actor = { id: PROC!, fullName: 'x', email: null, roles: [], permissions: [{ key: 'payment.manage', workId: null }] }
    const ctx = { correlationId: 't', actor, origin: 'ui' as const, now: () => new Date('2026-12-21T12:00:00Z') }
    // Aprovado antes de a previsão de entrega ser obrigatória: pede a data no envio e grava no processo
    await repos.payments.update(data.id, { deliveryOn: null }, PROC!)
    await expect(sendPaymentToErp(repos, erp, ctx, data.id)).rejects.toThrow(/data prevista de entrega/)
    expect(sent).toBeNull()
    expect(await sendPaymentToErp(repos, erp, ctx, data.id, '2027-01-20')).toEqual({ erpNumber: 777 })
    expect((await repos.payments.get(data.id))!.deliveryOn).toBe('2027-01-20')
    expect(sent).toMatchObject({ deliveryOn: '2027-01-20', company: '71', work: 'P071C', supplierCode: '5030', processType: 11, itemType: 0, controlStock: true })
    expect(sent!.items[0]).toMatchObject({ code: line.code, planningCode: line.packageCode, amount: '150.0000' })
    expect(sent!.installments[0]!.invoice).toMatchObject({ number: '123', kind: 'NF', scope: 0 })
    expect(sent!.files.map((f) => f.fileName)).toEqual(['NF 123.pdf'])
    expect((await repos.payments.get(data.id))!.erpNumber).toBe(777)
    // Não vai duas vezes e não cancela depois de estar no UAU
    await expect(sendPaymentToErp(repos, erp, ctx, data.id)).rejects.toThrow(/já está no UAU/)
    db.put('works', w)
    db.put('suppliers', s)
  })

  it('administrador exclui em qualquer situação, com os anexos, e devolve a verba; suprimentos só rascunho', async () => {
    const { data } = await call<{ id: string }>('POST', `/works/${work}/payments`, input())
    await call('POST', `/payments/${data.id}/submit`)
    await call('POST', `/payments/${data.id}/decide`, { decision: 'approved' }, MGR)
    const repos = createMemoryRepositories(getMemoryDb(), { actorId: PROC!, origin: 'system', correlationId: 't' })
    await repos.payments.update(data.id, { erpNumber: 778 }, PROC!)
    const file = await repos.attachments.create({ workId: work, entityType: 'payment_request', entityId: data.id, category: 'other', storagePath: 'x/excluir.pdf', fileName: 'NF.pdf', mimeType: 'application/pdf', sizeBytes: 3, description: null, competitionSupplierId: null }, PROC!)
    const can = async (user: typeof PROC) => (await call<PaymentListDTO>('GET', `/works/${work}/payments`, undefined, user)).data.items.find((x) => x.id === data.id)!.can.remove
    expect([await can(PROC), await can(ADMIN)]).toEqual([false, true])
    expect((await call('DELETE', `/payments/${data.id}`)).status).toBe(409)
    expect((await call('DELETE', `/payments/${data.id}`, undefined, ADMIN)).status).toBe(200)
    expect(await repos.payments.get(data.id)).toBeNull()
    expect(await repos.attachments.get(file)).toBeNull()
    const l = (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines`)).data.find((x) => x.lineKey === line.lineKey)!
    expect(l.usage.some((u) => u.competitionId === data.id)).toBe(false)
  })

  it('cancelado deixa de consumir a verba', async () => {
    const { data } = await call<{ id: string }>('POST', `/works/${work}/payments`, input())
    expect((await call('POST', `/payments/${data.id}/cancel`, { reason: 'Lançado em duplicidade' })).status).toBe(200)
    const l = (await call<BudgetLineUsageDTO[]>('GET', `/works/${work}/budget-lines`)).data.find((x) => x.lineKey === line.lineKey)!
    expect(l.usage.some((u) => u.competitionId === data.id)).toBe(false)
  })
})
