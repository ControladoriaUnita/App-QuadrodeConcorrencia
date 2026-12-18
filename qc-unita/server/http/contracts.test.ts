/**
 * Solicitação de contrato e aditivos pela API (modo memória).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { CompetitionDetailDTO, CompetitionListItemDTO, ContractListItemDTO, ContractRequestDTO, MeasurementDTO, WorkStructureDTO } from '../../shared/contracts'
import { buildQcMap } from '../../shared/domain/competition/qc-map'
import { Decimal } from '../../shared/domain/decimal'
import { getMemoryDb } from '../infrastructure/memory/memory-db'
import { getErpProvider } from '../infrastructure/erp'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [, PROC, ENG, MGR, DIR, PLAN] = DEMO_USERS.map((u) => u.id)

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

const comps = async () => (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data
let workId: string
const contracted = async () =>
  Number((await call<{ code: string; summary: { contracted: string } }[]>('GET', '/works')).data.find((w) => w.code === '2041')!.summary.contracted)
/** Contrato da semente: o da Terraplenagem (concluído, com aditivo) */
const seeded = async () => {
  const terra = (await comps()).find((c) => c.title.startsWith('Terraplenagem'))!
  return (await call<ContractListItemDTO[]>('GET', `/contracts?competitionId=${terra.id}`)).data.find((c) => c.status !== 'cancelled')!.id
}


/** Aprova as etapas pendentes em ordem, cada uma com o usuário do papel (inclui a etapa de desvio) */
async function approveAll(competitionId: string) {
  const byRole: Record<string, typeof PROC> = { Suprimentos: PROC, Engenharia: ENG, 'Gerente / Coordenador de Obra': MGR, Diretoria: DIR }
  for (;;) {
    const { data } = await call<CompetitionDetailDTO>('GET', `/competitions/${competitionId}`)
    const step = data.approvals.find((a) => a.status === 'pending')
    if (!step || data.revision.status !== 'in_approval') return
    const res = await call('POST', `/revisions/${data.revision.id}/approvals`, { stepOrder: step.stepOrder, decision: 'approved', comment: 'De acordo.' }, byRole[step.roleName])
    expect(res.status, JSON.stringify(res.data)).toBe(200)
  }
}

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  workId = (await call<{ id: string; code: string }[]>('GET', '/works')).data.find((w) => w.code === '2041')!.id
})

describe('solicitação de contrato', () => {
  it('semente: contrato da Terraplenagem enviado e 1º aditivo aguardando a Gerência', async () => {
    const terra = (await comps()).find((c) => c.title.startsWith('Terraplenagem'))!
    expect(terra.status).toBe('contracted')
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${await seeded()}`)
    expect(c.status).toBe('submitted')
    expect(c.revision.number).toBe(0)
    expect(c.supplier.tradeName).toBe('Terra Forte')
    expect(c.items.length).toBeGreaterThan(0)
    expect(c.items.every((i) => i.allocations.length > 0)).toBe(true)
    expect(c.totalAmount).toBe(Decimal.sum(c.items.map((i) => i.totalPrice)).toDb())
    expect(Decimal.from(c.pctMaterial).plus(c.pctEquipment).plus(c.pctService).toFixed(4)).toBe('1.0000')
    expect(c.addenda.map((a) => [a.number, a.status])).toEqual([[1, 'submitted']])
    expect(c.can.edit).toBe(false)
    expect(c.can.addendum).toBe(false) // há aditivo em aberto
  })

  it('minhas aprovações: só os QCs em que é a vez do usuário decidir, com a etapa atual', async () => {
    type Inbox = { competitions: { id: string; title: string; stepName: string }[] }
    const inbox = async (user: typeof PROC) => (await call<Inbox>('GET', '/approvals/inbox', undefined, user)).data.competitions
    // Semente: Contrapiso em aprovação, na vez da Engenharia
    expect((await inbox(ENG)).map((x) => [x.title.split(' ')[0], x.stepName])).toContainEqual(['Contrapiso', 'Engenharia'])
    for (const user of [PROC, ENG, MGR, DIR, PLAN]) {
      const expected: string[] = []
      for (const q of (await comps()).filter((x) => x.status === 'in_approval')) {
        const { data } = await call<CompetitionDetailDTO>('GET', `/competitions/${q.id}`, undefined, user)
        if (data.can.decide) expected.push(q.id)
      }
      expect((await inbox(user)).map((x) => x.id).sort()).toEqual(expected.sort())
    }
  })

  it('não gera duas solicitações nem solicitação de QC sem vencedora, tipo de contrato e datas', async () => {
    const all = await comps()
    const terra = all.find((c) => c.title.startsWith('Terraplenagem'))!
    const dup = await call<{ error: { code: string } }>('POST', '/contracts', { competitionId: terra.id })
    expect(dup.status).toBe(409)
    expect(dup.data.error.code).toBe('CONTRACT_EXISTS')
    const draft = all.find((c) => c.title.startsWith('Pavimentação'))!
    const none = await call<{ error: { code: string } }>('POST', '/contracts', { competitionId: draft.id })
    expect(none.data.error.code).toBe('CONTRACT_REVISION_INCOMPLETE')
    expect((await call('POST', '/contracts', { competitionId: terra.id }, ENG)).status).toBe(403)
  })

  it('nasce no envio do QC (antes da aprovação), só conclui depois de aprovado, exige critérios de medição e cancela', async () => {
    const contrapiso = (await comps()).find((c) => c.title.startsWith('Contrapiso'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${contrapiso.id}`)
    expect(d.revision.status).toBe('in_approval')
    // A semente enviou o QC: a solicitação já existe em rascunho, antes da aprovação
    const list = (await call<ContractListItemDTO[]>('GET', `/contracts?competitionId=${contrapiso.id}`)).data
    expect(list.map((x) => [x.code, x.status])).toEqual([['SC-2041-001', 'draft']])
    const id = list[0]!.id
    const { data: early } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(early.qcApproved).toBe(false)
    expect(early.can.submit).toBe(false)
    expect(early.can.edit).toBe(true)
    expect(early.issues.map((i) => i.field)).toContain('competition')
    const tooSoon = await call<{ error: { code: string } }>('POST', `/contracts/${id}/submit`)
    expect(tooSoon.data.error.code).toBe('CONTRACT_QC_NOT_APPROVED')

    await approveAll(contrapiso.id)
    expect((await comps()).find((x) => x.id === contrapiso.id)!.status).toBe('approved')
    // Já existe: nada a gerar
    expect((await call<CompetitionDetailDTO>('GET', `/competitions/${contrapiso.id}`)).data.can.createContract).toBe(false)

    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(c.status).toBe('draft')
    expect(c.qcApproved).toBe(true)
    expect(c.can.edit).toBe(true)
    expect(c.contractType.code).toBe('CTD08')
    expect(c.issues.map((i) => i.field)).toContain('measurementCriteria')

    const sub = await call<{ error: { code: string } }>('POST', `/contracts/${id}/submit`)
    expect(sub.data.error.code).toBe('CONTRACT_INVALID')
    expect((await call('PATCH', `/contracts/${id}`, { startOn: '2026-12-01', endOn: '2026-11-01' })).status).toBe(409)
    expect(
      (await call('PATCH', `/contracts/${id}`, {
        measurementCriteria: 'Medição quinzenal por m² executado.',
        projects: [{ sheet: 'A-01', fileName: 'Planta.pdf', revision: 'R00' }],
      })).status,
    ).toBe(200)
    expect((await call('PATCH', `/contracts/${id}/items/${c.items[0]!.id}`, { specification: 'Conforme memorial' })).status).toBe(200)
    expect((await call('POST', `/contracts/${id}/submit`)).status).toBe(200)

    const { data: after } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(after.items[0]!.specification).toBe('Conforme memorial')
    expect(after.projects).toHaveLength(1)
    expect((await comps()).find((x) => x.id === contrapiso.id)!.status).toBe('contracted')
    expect((await call('PATCH', `/contracts/${id}/items/${c.items[0]!.id}`, { specification: 'Outra' })).status).toBe(409)
    // cancelar a enviada devolve o QC para "aprovado"
    expect((await call('POST', `/contracts/${id}/cancel`, { reason: 'Fornecedor desistiu' })).status).toBe(200)
    expect((await comps()).find((x) => x.id === contrapiso.id)!.status).toBe('approved')
  })

  it('cotação escolhida: gera uma solicitação por empresa escolhida, só as que faltam', async () => {
    const contrapiso = (await comps()).find((c) => c.title.startsWith('Contrapiso'))!
    const detail = async () => (await call<CompetitionDetailDTO>('GET', `/competitions/${contrapiso.id}`)).data
    const { data: rev } = await call<{ revisionId: string }>('POST', `/competitions/${contrapiso.id}/revisions`, { reason: 'Dividir entre duas empresas' }, ENG)
    const d = await detail()
    expect(d.revision.id).toBe(rev.revisionId)
    // Duas empresas com CND válida (para poder enviar as solicitações)
    const hoje = new Date().toISOString().slice(0, 10)
    const [a, b] = d.suppliers.filter((s) => !s.cndValidUntil || s.cndValidUntil >= hoje)
    const items = d.items.filter((i) => Number(i.quantity) > 0)
    // 1º insumo com a 2ª empresa, os demais com a 1ª
    const choose = (itemId: string, chosenSupplierId: string) => call('PATCH', `/revisions/${rev.revisionId}/items/${itemId}`, { chosenSupplierId })
    for (const [n, item] of items.slice(0, -1).entries()) expect((await choose(item.id, (n === 0 ? b : a)!.id)).status).toBe(200)
    // Com cotação escolhida, todo insumo com quantidade precisa de empresa (a vencedora única não é mais exigida)
    const incomplete = await call<{ error: { details: { field: string; message: string }[] } }>('POST', `/revisions/${rev.revisionId}/submit`)
    expect(incomplete.status).toBe(422)
    expect(incomplete.data.error.details).toEqual([{ field: 'chosen', message: 'Cotação escolhida: 1 insumo(s) com quantidade sem empresa escolhida.' }])
    expect((await choose(items.at(-1)!.id, a!.id)).status).toBe(200)
    expect((await call('PATCH', `/revisions/${rev.revisionId}`, { winnerSupplierId: null })).status).toBe(200)
    expect((await call('POST', `/revisions/${rev.revisionId}/submit`)).status).toBe(200)
    // A alçada usa o total da cotação escolhida
    const sent = await detail()
    expect(sent.revision.status).toBe('in_approval')
    // O envio do QC já gerou uma solicitação por empresa escolhida
    const active = async () => (await call<ContractListItemDTO[]>('GET', `/contracts?competitionId=${contrapiso.id}`)).data.filter((x) => x.status !== 'cancelled')
    expect((await active()).map((x) => x.status)).toEqual(['draft', 'draft'])
    await approveAll(contrapiso.id)
    expect((await detail()).can.createContract).toBe(false)

    const made = (await Promise.all((await active()).map(async (x) => (await call<ContractRequestDTO>('GET', `/contracts/${x.id}`)).data)))
      .sort((x, y) => x.code.localeCompare(y.code))
    expect(made.every((c) => c.revision.id === rev.revisionId)).toBe(true)
    expect(made.map((c) => c.supplier.id)).toEqual([a!.supplierId, b!.supplierId])
    expect(made[1]!.items.map((i) => i.code)).toEqual([items[0]!.code])
    expect(made[0]!.items.map((i) => i.code)).toEqual(items.slice(1).map((i) => i.code))
    // Cada solicitação leva só a verba dos seus insumos: a soma volta à verba do QC
    const { data: approved } = await call<CompetitionDetailDTO>('GET', `/competitions/${contrapiso.id}?revisionId=${rev.revisionId}`)
    const qcBudget = buildQcMap(approved).budgetTotal
    expect(made.every((c) => Decimal.from(c.budgetAmount).lt(qcBudget))).toBe(true)
    expect(Decimal.sum(made.map((c) => c.budgetAmount)).toDb()).toBe(qcBudget.toDb())
    expect((await detail()).can.createContract).toBe(false)
    const dup = await call<{ error: { code: string } }>('POST', '/contracts', { competitionId: contrapiso.id })
    expect(dup.data.error.code).toBe('CONTRACT_EXISTS')

    // Cancelada a de uma empresa, gera de novo só a dela
    expect((await call('POST', `/contracts/${made[1]!.id}/cancel`, { reason: 'Refazer' })).status).toBe(200)
    expect((await detail()).can.createContract).toBe(true)
    const again = await call<{ created: { id: string }[] }>('POST', '/contracts', { competitionId: contrapiso.id })
    expect(again.data.created).toHaveLength(1)
    expect((await call<ContractRequestDTO>('GET', `/contracts/${again.data.created[0]!.id}`)).data.supplier.id).toBe(b!.supplierId)

    // Com as duas enviadas, cancelar uma mantém a concorrência contratada
    for (const id of [made[0]!.id, again.data.created[0]!.id]) {
      await call('PATCH', `/contracts/${id}`, { measurementCriteria: 'Medição mensal por m² executado.' })
      const sub = await call('POST', `/contracts/${id}/submit`)
      expect(sub.status, JSON.stringify(sub.data)).toBe(200)
    }
    expect((await call('POST', `/contracts/${made[0]!.id}/cancel`, { reason: 'Fornecedor desistiu' })).status).toBe(200)
    expect((await comps()).find((x) => x.id === contrapiso.id)!.status).toBe('contracted')
  })
})

describe('aditivos', () => {
  it('é decidido pela Gerência e entra no contratado da obra', async () => {
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${await seeded()}`)
    const a = c.addenda[0]!
    expect(Number(a.totalDelta)).toBeGreaterThan(0)
    expect((await call('POST', `/addenda/${a.id}/decide`, { decision: 'approved' }, PROC)).status).toBe(403)
    expect((await call('POST', `/addenda/${a.id}/decide`, { decision: 'rejected' }, MGR)).status).toBe(409)
    const before = await contracted()
    expect((await call('POST', `/addenda/${a.id}/decide`, { decision: 'approved', comment: 'De acordo.' }, MGR)).status).toBe(200)
    expect(await contracted()).toBeCloseTo(before + Number(a.totalDelta), 2)
    const row = (await call<ContractListItemDTO[]>('GET', `/contracts?workId=${workId}`)).data.find((x) => x.id === c.id)!
    expect(row.addendaTotal).toBe(a.totalDelta)
    expect((await call('PUT', `/addenda/${a.id}`, { reason: 'Alterar depois de aprovado', items: [] })).status).toBe(409)
  })

  it('distrato: numeração própria, sinal negativo, sem passar do contratado e com vínculo por IP', async () => {
    const id = await seeded()
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const item = c.items[0]!
    const ip = item.allocations[0]!.packageCode!
    const tooMuch = Decimal.from(item.quantity).times('2').toDb()
    const created = await call<{ id: string; kind: string; number: number }>('POST', `/contracts/${id}/addenda`, {
      kind: 'termination',
      reason: 'Redução de escopo do item',
      items: [{ contractItemId: item.id, quantity: tooMuch, allocations: [{ packageCode: ip, quantity: tooMuch }] }],
    })
    expect(created.status).toBe(201)
    expect([created.data.kind, created.data.number]).toEqual(['termination', 1])
    const sub = await call<{ error: { details: { message: string }[] } }>('POST', `/addenda/${created.data.id}/submit`)
    expect(sub.status).toBe(422)
    expect(sub.data.error.details.map((d) => d.message).join()).toMatch(/passa da quantidade contratada/)

    // Distrato não aceita item novo
    const novo = await call('PUT', `/addenda/${created.data.id}`, {
      reason: 'Item novo no distrato',
      items: [{ code: 'IS99999', description: 'X', unit: 'm', quantity: '1', unitPrice: '1', allocations: [{ packageCode: ip, quantity: '1' }] }],
    })
    expect(novo.status).toBe(422)

    const half = Decimal.from(item.quantity).div(2).round(4).toDb()
    const saved = await call('PUT', `/addenda/${created.data.id}`, {
      reason: 'Redução de escopo do item',
      items: [{ contractItemId: item.id, quantity: half, unitPrice: '1', allocations: [{ packageCode: ip, quantity: half }] }],
    })
    expect(saved.status).toBe(200)
    const { data: c2 } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const t = c2.addenda.find((x) => x.id === created.data.id)!
    expect(t.items[0]!.quantityDelta).toBe(Decimal.from(half).neg().toDb())
    expect(t.items[0]!.unitPrice).toBe(item.unitPrice) // distrato usa o preço contratado
    expect(t.items[0]!.allocations).toEqual([{ packageCode: ip, locationCode: null, quantity: Decimal.from(half).neg().toDb() }])
    expect(Number(t.totalDelta)).toBeLessThan(0)
    expect((await call('POST', `/contracts/${id}/addenda`, { reason: 'Outro aditivo', items: [] })).status).toBe(409)
    expect((await call('POST', `/addenda/${created.data.id}/submit`)).status).toBe(200)
    const before = await contracted()
    expect((await call('POST', `/addenda/${created.data.id}/decide`, { decision: 'approved', comment: 'De acordo.' }, MGR)).status).toBe(200)
    expect(await contracted()).toBeCloseTo(before + Number(t.totalDelta), 2) // distrato reduz o contratado
  })

  it('aditivo com remanejamento: reduz um item e acrescenta em outro na mesma solicitação, sempre ao preço contratado', async () => {
    const id = await seeded()
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const item = c.items[0]!
    const other = c.items[1]!
    const ip = item.allocations[0]!.packageCode!
    const ip2 = other.allocations[0]!.packageCode!
    // Um décimo do contratado cabe no vigente mesmo depois do distrato aprovado acima (metade)
    const q = Decimal.from(item.allocations[0]!.quantity).div(10).round(4)
    const created = await call<{ id: string; kind: string }>('POST', `/contracts/${id}/addenda`, {
      reason: 'Remanejamento entre itens',
      items: [
        // O R$ informado é ignorado: item do contrato fica sempre no preço contratado
        { contractItemId: item.id, reduce: true, quantity: q.toDb(), unitPrice: '999', allocations: [{ packageCode: ip, quantity: q.toDb() }] },
        { contractItemId: other.id, quantity: '2', unitPrice: '999', allocations: [{ packageCode: ip2, quantity: '2' }] },
      ],
    })
    expect(created.status, JSON.stringify(created.data)).toBe(201)
    expect(created.data.kind).toBe('addendum')
    const { data: c2 } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const a = c2.addenda.find((x) => x.id === created.data.id)!
    const reduced = a.items.find((i) => i.contractItemId === item.id)!
    const added = a.items.find((i) => i.contractItemId === other.id)!
    expect([reduced.quantityDelta, reduced.unitPrice]).toEqual([q.neg().toDb(), item.unitPrice])
    expect([added.quantityDelta, added.unitPrice]).toEqual(['2.0000', other.unitPrice])
    expect(reduced.allocations[0]!.quantity).toBe(q.neg().toDb())
    expect(a.totalDelta).toBe(Decimal.from(other.unitPrice).times(2).round(4).minus(q.times(item.unitPrice).round(4)).toDb())
    const sub = await call('POST', `/addenda/${created.data.id}/submit`)
    expect(sub.status, JSON.stringify(sub.data)).toBe(200)
    expect((await call('POST', `/addenda/${created.data.id}/decide`, { decision: 'rejected', comment: 'Refazer.' }, MGR)).status).toBe(200)
  })

  it('aditivo não inclui insumo novo; mudar o R$ unitário duplica a linha e zera a original (histórico)', async () => {
    const id = await seeded()
    const novo = await call('POST', `/contracts/${id}/addenda`, {
      reason: 'Serviço complementar de drenagem',
      items: [{ code: 'IS99999', description: 'Drenagem provisória', unit: 'm', quantity: '120', unitPrice: '35.5', allocations: [] }],
    })
    expect(novo.status).toBeGreaterThanOrEqual(400)

    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const item = c.items[1]!
    const approvedDelta = Decimal.sum(c.addenda.filter((x) => x.status === 'approved').flatMap((x) => x.items.filter((i) => i.contractItemId === item.id).map((i) => i.quantityDelta)))
    const vigente = Decimal.from(item.quantity).plus(approvedDelta)
    const ips = item.allocations.map((al) => ({ packageCode: al.packageCode!, quantity: al.quantity }))
    const saldo = vigente.minus(1)
    const newPrice = Decimal.from(item.unitPrice).plus('7.5').toDb()
    const zero = { contractItemId: item.id, reduce: true, quantity: vigente.toDb(), allocations: ips }
    const dup = { sourceItemId: item.id, quantity: saldo.toDb(), unitPrice: newPrice, allocations: [] as { packageCode: string; quantity: string }[] }

    // Sem zerar a original: recusa
    const noZero = await call<{ error: { code: string } }>('POST', `/contracts/${id}/addenda`, { reason: 'Novo preço negociado', items: [dup] })
    expect(noZero.data.error.code).toBe('ADDENDUM_DUPLICATE_ORIGINAL')
    // Mesmo unitário: recusa
    const same = await call<{ error: { code: string } }>('POST', `/contracts/${id}/addenda`, { reason: 'Novo preço negociado', items: [zero, { ...dup, unitPrice: item.unitPrice }] })
    expect(same.data.error.code).toBe('ADDENDUM_SAME_PRICE')

    const created = await call<{ id: string; number: number }>('POST', `/contracts/${id}/addenda`, { reason: 'Novo preço negociado', newEndOn: '2027-04-30', items: [zero, dup] })
    expect(created.status, JSON.stringify(created.data)).toBe(201)
    expect(created.data.number).toBe(3)
    const { data: c2 } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const a = c2.addenda.find((x) => x.id === created.data.id)!
    const original = a.items.find((i) => i.contractItemId === item.id)!
    const copy = a.items.find((i) => !i.contractItemId)!
    // A original fica com saldo zero e o unitário original; a duplicada leva o saldo (editável) com o novo unitário
    expect([original.quantityDelta, original.unitPrice]).toEqual([vigente.neg().toDb(), item.unitPrice])
    expect([copy.code, copy.description, copy.unit, copy.quantityDelta, copy.unitPrice]).toEqual([item.code, item.description, item.unit, saldo.toDb(), newPrice])
    // Vínculo continua obrigatório na linha duplicada
    const sub = await call<{ error: { details: { message: string }[] } }>('POST', `/addenda/${created.data.id}/submit`)
    expect(sub.data.error.details.map((d) => d.message).join()).toMatch(/Vincule ao planejamento/)
    expect((await call('DELETE', `/addenda/${created.data.id}`)).status).toBe(200)
  })

  it('enviar conclui o contrato: sem assinatura', async () => {
    const id = await seeded()
    const edit = await call<{ error: { code: string } }>('PATCH', `/contracts/${id}`, { notes: 'x' })
    expect(edit.data.error.code).toBe('CONTRACT_STATUS')
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(c.status).toBe('submitted')
    expect(c.can).not.toHaveProperty('sign')
    expect((await call('POST', `/contracts/${id}/sign`, { signedOn: '2026-10-05' })).status).toBe(404)
  })

  it('minhas aprovações: QCs na vez do usuário e contratos do último aprovador, que também envia ao UAU', async () => {
    const id = await seeded()
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const { data: qcDetail } = await call<CompetitionDetailDTO>('GET', `/competitions/${c.competition.id}?revisionId=${c.revision.id}`)
    const last = qcDetail.approvals.filter((a) => a.status === 'approved').sort((a, b) => b.stepOrder - a.stepOrder)[0]!
    const approver = last.decidedById as typeof PROC

    type Inbox = { competitions: { id: string; stepName: string }[]; contracts: { id: string }[] }
    expect((await call<Inbox>('GET', '/approvals/inbox', undefined, approver)).data.contracts.map((x) => x.id)).toContain(id)
    expect((await call<Inbox>('GET', '/approvals/inbox', undefined, PLAN)).data.contracts).toEqual([])
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`, undefined, approver)).data.can.sendToErp).toBe(true)
  })

  it('enviar ao UAU: exige a chave da obra e o código do fornecedor, grava o número e não repete', async () => {
    const id = await seeded()
    const { data: before } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(before.can.sendToErp).toBe(true)
    expect((await call('POST', `/contracts/${id}/erp`, undefined, PLAN)).status).toBe(403)

    const missing = await call<{ error: { code: string; message: string } }>('POST', `/contracts/${id}/erp`)
    expect(missing.status).toBe(422)
    expect(missing.data.error.message).toContain('não tem a chave do UAU')
    expect(missing.data.error.message).toContain('não tem o código de pessoa do UAU')

    const db = getMemoryDb()
    db.put('works', { ...db.get('works', before.work.id)!, erpId: '2:CTEST' })
    db.put('suppliers', { ...db.get('suppliers', before.supplier.id)!, erpId: '1234' })
    // Item que não é IS nem IM (o UAU só aceita serviço ou material) barra o envio
    const odd = before.items.filter((i) => !/^I[SM]/.test(i.code))
    expect(odd.length).toBeGreaterThan(0)
    expect((await call<{ error: { message: string } }>('POST', `/contracts/${id}/erp`)).data.error.message).toContain(`O item ${odd[0]!.code} não é serviço (IS) nem material (IM)`)
    for (const i of odd) db.put('contract_request_items', { ...db.get('contract_request_items', i.id)!, code: 'IS00002' })
    const sent = await call<{ erpContractId: string }>('POST', `/contracts/${id}/erp`)
    expect(sent.status, JSON.stringify(sent.data)).toBe(200)
    const { data: after } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(after.erpContractId).toBe(sent.data.erpContractId)
    expect(after.sentToErpAt).toBeTruthy()
    expect(after.can.sendToErp).toBe(false)
    const again = await call<{ error: { code: string } }>('POST', `/contracts/${id}/erp`)
    expect(again.data.error.code).toBe('CONTRACT_ALREADY_IN_ERP')
  })

  it('adiantamento: vai no campo de adiantamento do contrato criado no UAU; não gera pedido nem novo envio', async () => {
    const id = await seeded()
    const db = getMemoryDb()
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(c.erpContractId).toBeTruthy()
    const original = db.get('contract_requests', id)!
    // Contrato já no UAU com os anexos enviados: o adiantamento não deixa nada pendente
    db.put('contract_requests', { ...original, advanceAmount: '1000.00', erpAdvanceOrders: 'anexos:1' })
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.can.sendToErp).toBe(false)
    // Na criação, o valor vai com o contrato
    db.put('contract_requests', { ...original, advanceAmount: '1000.00', erpContractId: null, erpAdvanceOrders: null })
    const push = vi.spyOn(getErpProvider(), 'pushContract')
    const sent = await call<{ erpContractId: string }>('POST', `/contracts/${id}/erp`)
    expect(sent.status, JSON.stringify(sent.data)).toBe(200)
    expect(push.mock.calls[0]![0].advanceAmount).toBe('1000.00')
    push.mockRestore()
    const { data: after } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(after.erpAdvanceOrders).toBe('anexos:1')
    expect(after.can.sendToErp).toBe(false)
    // Aditivo e distrato seguem só no app, também para o contrato que já está no UAU
    expect(after.can.addendum).toBe(true)
    db.put('contract_requests', original)
  })

  it('contrato global: % de material vira a linha IM07922 no UAU; o total do contrato e o vínculo de cada IP não mudam', async () => {
    const id = await seeded()
    const db = getMemoryDb()
    const original = db.get('contract_requests', id)!
    const rows = db.find('contract_request_items', (i) => i.contractRequestId === id)
    const first = rows[0]!
    // A retenção enviada é a do mapa (5%), não a que ficou gravada na solicitação (9%)
    db.put('contract_request_items', { ...first, pctMaterial: '0.400000', pctRetention: '0.090000' })
    const qcItem = db.get('competition_items', first.competitionItemId as string)!
    db.put('competition_items', { ...qcItem, pctRetention: '0.050000' })
    // Adiantamento digitado antes não vale quando há linha de material
    db.put('contract_requests', { ...original, advanceAmount: '1.00', erpContractId: null, erpAdvanceOrders: null })
    const push = vi.spyOn(getErpProvider(), 'pushContract')
    const sent = await call<{ erpContractId: string }>('POST', `/contracts/${id}/erp`)
    expect(sent.status, JSON.stringify(sent.data)).toBe(200)
    const { items, advanceAmount } = push.mock.calls[0]![0]
    push.mockRestore()
    // O adiantamento do contrato é o valor da linha de material; a retenção fica só no serviço
    expect(advanceAmount).toBe(items.at(-1)!.unitPrice)
    expect(items[0]!.pctRetention).toBe('0.050000')
    expect(items.at(-1)!.pctRetention).toBeUndefined()
    const sum = (xs: { quantity: string; unitPrice: string }[]) => xs.reduce((t, i) => t + Number(i.quantity) * Number(i.unitPrice), 0)
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(items.at(-1)).toMatchObject({ code: 'IM07922', kind: 'material', quantity: '1' })
    expect(Number(items.at(-1)!.unitPrice)).toBeCloseTo(Number(c.items.find((i) => i.id === first.id)!.totalPrice) * 0.4, 2)
    expect(items).toHaveLength(c.items.length + 1)
    expect(sum(items)).toBeCloseTo(Number(c.totalAmount), 1)
    db.put('contract_request_items', first)
    db.put('competition_items', qcItem)
    db.put('contract_requests', original)
  })

  it('anexos: todo contrato leva a imagem do fluxo de aprovação; anexo novo depois do envio volta a poder ser enviado', async () => {
    const id = await seeded()
    const db = getMemoryDb()
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(c.erpContractId).toBeTruthy()
    // Contrato enviado antes da imagem do fluxo (só o pedido de adiantamento registrado): ainda falta anexá-la
    db.put('contract_requests', { ...db.get('contract_requests', id)!, erpAdvanceOrders: 'material:123' })
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.can.sendToErp).toBe(true)
    const erp = getErpProvider()
    const push = vi.spyOn(erp, 'pushAttachments')
    expect((await call('POST', `/contracts/${id}/erp`)).status).toBe(200)
    const files = push.mock.calls[0]![0].files
    expect(files.map((f) => f.fileName)).toEqual([`Fluxo de aprovação - ${c.competition.code}.pdf`])
    const pdf = await files[0]!.read()
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe('%PDF-')
    expect(pdf.length).toBeGreaterThan(5000)
    const { data: after } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(after.erpAdvanceOrders).toBe('material:123,anexos:1')
    expect(after.can.sendToErp).toBe(false)

    db.put('attachments', { id: 'anexo-1', workId: c.work.id, entityType: 'contract_request', entityId: id, category: 'contract', storagePath: `${c.work.id}/contract_request/${id}/x-minuta.pdf`, fileName: 'minuta.pdf', uploadedAt: '2026-12-15T10:00:00Z' })
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.can.sendToErp).toBe(true)
    expect((await call('POST', `/contracts/${id}/erp`)).status).toBe(200)
    expect(push.mock.calls[1]![0].files.map((f) => f.fileName)).toEqual(['minuta.pdf', `Fluxo de aprovação - ${c.competition.code}.pdf`])
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.erpAdvanceOrders).toMatch(/,anexos:2$/)

    // Da concorrência vão os do contratado (mesmo de revisão anterior) e os gerais; de outro fornecedor ou sem fornecedor, não
    db.put('competition_suppliers', { id: 'cs-antigo', revisionId: 'rev-antiga', supplierId: c.supplier.id })
    db.put('competition_suppliers', { id: 'cs-outro', revisionId: 'rev-antiga', supplierId: 'outro-fornecedor' })
    const attach = (n: number, fileName: string, category: string, competitionSupplierId: string | null) =>
      db.put('attachments', { id: `anexo-${n}`, workId: c.work.id, entityType: 'competition', entityId: c.competition.id, category, competitionSupplierId, storagePath: `${c.work.id}/competition/${c.competition.id}/${n}`, fileName, uploadedAt: `2026-12-15T1${n}:00:00Z` })
    attach(2, 'outro.pdf', 'proposal', 'cs-outro')
    attach(3, 'sem-fornecedor.pdf', 'proposal', null)
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.can.sendToErp).toBe(false)
    attach(4, 'contratado.pdf', 'proposal', 'cs-antigo')
    attach(5, 'memorial.pdf', 'memorial', null)
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.can.sendToErp).toBe(true)
    expect((await call('POST', `/contracts/${id}/erp`)).status).toBe(200)
    expect(push.mock.calls[2]![0].files.map((f) => f.fileName)).toEqual(['minuta.pdf', 'contratado.pdf', 'memorial.pdf', `Fluxo de aprovação - ${c.competition.code}.pdf`])
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.can.sendToErp).toBe(false)
    push.mockRestore()
  })

  it('estrutura e medição: estrutura gravada no UAU e amarrada ao contrato; serviço medido por pavimento; travadas depois', async () => {
    const id = await seeded()
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const workId = c.work.id
    const structure = {
      description: 'Torre A',
      entries: [
        { sequence: '01', kind: 'level', itemCode: 'TA', itemDescription: 'Torre A' },
        { sequence: '01.01', kind: 'item', itemCode: 'P1', itemDescription: '1º pavimento' },
        { sequence: '01.02', kind: 'item', itemCode: 'P2', itemDescription: '2º pavimento' },
      ],
    }
    expect((await call('POST', `/works/${workId}/structures`, structure, PLAN)).status).toBe(403)
    expect((await call('POST', `/works/${workId}/structures`, { ...structure, entries: [structure.entries[0], structure.entries[0]] })).status).toBe(422)
    const { data: s } = await call<{ id: string }>('POST', `/works/${workId}/structures`, structure)
    // Só estrutura já gravada no UAU vai para o contrato
    const early = await call<{ error: { message: string } }>('PUT', `/contracts/${id}/structure`, { structureId: s.id })
    expect(early.data.error.message).toContain('Grave a estrutura no UAU')

    const sentS = await call<{ erpCode: number }>('POST', `/structures/${s.id}/erp`)
    expect(sentS.status, JSON.stringify(sentS.data)).toBe(200)
    const [listed] = (await call<WorkStructureDTO[]>('GET', `/works/${workId}/structures`)).data
    expect(listed!.erpCode).toBe(sentS.data.erpCode)
    expect(listed!.entries.every((e) => e.sent)).toBe(true)
    expect((await call<{ error: { code: string } }>('PUT', `/structures/${s.id}`, structure)).data.error.code).toBe('STRUCTURE_IN_ERP')
    expect((await call('PUT', `/contracts/${id}/structure`, { structureId: s.id }, PLAN)).status).toBe(403)
    expect((await call('PUT', `/contracts/${id}/structure`, { structureId: s.id })).status).toBe(200)
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.structureId).toBe(s.id)
    // A lista de contratos da obra diz a estrutura de cada um (tela de Estruturas › Vincular a contratos)
    const { data: workContracts } = await call<{ id: string; structureId?: string | null }[]>('GET', `/contracts?workId=${c.work.id}`)
    expect(workContracts.find((x) => x.id === id)!.structureId).toBe(s.id)

    const service = c.items.find((i) => /^IS/.test(i.code))!
    const line = (sequence: string | null, quantity = '0.1') => ({ contractItemId: service.id, quantity, percent: null, sequence })
    const measurement = { periodStart: c.startOn, periodEnd: c.endOn, notes: null, lines: [line('01.01', '0.25'), line('01.02', '0.5')] }
    const msg = async (lines: ReturnType<typeof line>[]) =>
      (await call<{ error: { message: string } }>('POST', `/contracts/${id}/measurements`, { ...measurement, lines })).data.error.message
    expect(await msg([line(null)])).toContain('Informe o pavimento')
    expect(await msg([line('01')])).toContain('fora da estrutura')
    expect(await msg([line('01.01'), line('01.01')])).toContain('mesmo pavimento')
    // O UAU recusa período antes do início do contrato; não mede além do contratado
    const beforeStart = await call<{ error: { message: string } }>('POST', `/contracts/${id}/measurements`, { ...measurement, periodStart: '2000-01-01' })
    expect(beforeStart.data.error.message).toContain('antes do início do contrato')
    const over = Decimal.from(service.quantity).plus(1).toDb()
    expect(await msg([line('01.01', over)])).toContain('passa do contratado')
    const material = c.items.find((i) => /^IM/.test(i.code))
    if (material) expect(await msg([{ ...line('01.01'), contractItemId: material.id }])).toContain('não é serviço (IS)')

    const created = await call<{ id: string }>('POST', `/contracts/${id}/measurements`, measurement)
    expect(created.status, JSON.stringify(created.data)).toBe(201)
    const m = created.data
    // Com medição, a estrutura do contrato não muda mais
    expect((await call<{ error: { code: string } }>('PUT', `/contracts/${id}/structure`, { structureId: null })).data.error.code).toBe('CONTRACT_MEASURED')
    const sentM = await call<{ erpNumber: number }>('POST', `/measurements/${m.id}/erp`)
    expect(sentM.status, JSON.stringify(sentM.data)).toBe(200)
    const [ms] = (await call<MeasurementDTO[]>('GET', `/contracts/${id}/measurements`)).data
    expect(ms).toMatchObject({ number: 1, structureId: s.id, erpNumber: sentM.data.erpNumber, lines: [{ sequence: '01.01' }, { sequence: '01.02', quantity: '0.5' }] })
    expect(ms!.lines.every((l) => l.trackingCode)).toBe(true)
    expect((await call<{ error: { code: string } }>('DELETE', `/measurements/${m.id}`)).data.error.code).toBe('MEASUREMENT_IN_ERP')
  })
})

describe('contrato com múltiplos fornecedores', () => {
  it('definido no QC: vai ao UAU com o indicador e a medição sai em nome do fornecedor escolhido', async () => {
    const id = await seeded()
    const db = getMemoryDb()
    const original = db.get('contract_requests', id)!
    const comp = db.get('competitions', original.competitionId as string)!
    const main = original.supplierId as string
    const [other, stranger] = db.find('suppliers', (s) => s.id !== main && !s.isPlaceholder)
    db.put('suppliers', { ...other!, erpId: '7670' })
    db.put('suppliers', { ...db.get('suppliers', main)!, erpId: '6923' })
    db.put('competitions', { ...comp, contractSupplierIds: [main, other!.id] })
    db.put('contract_requests', { ...original, structureId: null, erpContractId: null, erpAdvanceOrders: null })
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(c.otherSuppliers.map((s) => s.id)).toEqual([other!.id])

    const push = vi.spyOn(getErpProvider(), 'pushContract')
    const sent = await call('POST', `/contracts/${id}/erp`)
    expect(sent.status, JSON.stringify(sent.data)).toBe(200)
    expect(push.mock.calls[0]![0]).toMatchObject({ supplierCode: '6923', multipleSuppliers: true })
    push.mockRestore()

    const service = c.items.find((i) => /^IS/.test(i.code))!
    const body = { periodStart: c.startOn, periodEnd: c.endOn, notes: null, lines: [{ contractItemId: service.id, quantity: '0.1', percent: null, sequence: null }] }
    const wrong = await call<{ error: { message: string } }>('POST', `/contracts/${id}/measurements`, { ...body, supplierId: stranger!.id })
    expect(wrong.data.error.message).toContain('não é deste contrato')
    const measure = vi.spyOn(getErpProvider(), 'pushMeasurement')
    for (const supplierId of [other!.id, undefined]) {
      const m = await call<{ id: string }>('POST', `/contracts/${id}/measurements`, { ...body, supplierId })
      expect(m.status, JSON.stringify(m.data)).toBe(201)
      expect((await call('POST', `/measurements/${m.data.id}/erp`)).status).toBe(200)
    }
    expect(measure.mock.calls.map((x) => x[0].supplierCode)).toEqual(['7670', '6923'])
    measure.mockRestore()
    db.put('competitions', comp)
    db.put('contract_requests', original)
  })

  it('o QC em rascunho guarda a lista; um só, repetido ou "Sem Fornecedor" é recusado', async () => {
    const draft = (await comps()).find((c) => c.title.startsWith('Pavimentação'))!
    const { data: qc } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    const db = getMemoryDb()
    const [a, b] = db.find('suppliers', (s) => !s.isPlaceholder).map((s) => s.id)
    const none = db.find('suppliers', (s) => s.isPlaceholder === true)[0]!.id
    const patch = (contractSupplierIds: unknown[]) => call('PATCH', `/revisions/${qc.revision.id}`, { contractSupplierIds })
    for (const bad of [[a], [a, a], [a, none]]) expect((await patch(bad)).status).toBe(422)
    expect((await patch([a, b])).status).toBe(200)
    expect((await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)).data.competition.contractSuppliers.map((s) => s.id)).toEqual([a, b])
    expect((await patch([])).status).toBe(200)
  })
})

describe('vínculos de planejamento na solicitação', () => {
  it('o Planejamento edita os vínculos do contrato concluído; a soma fecha com a quantidade; sem permissão → 403', async () => {
    const id = await seeded()
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`, undefined, PLAN)
    expect(c.status).toBe('submitted')
    expect(c.can.planning).toBe(true)
    expect(c.can.edit).toBe(false)
    const item = c.items[0]!
    const half = Decimal.from(item.quantity).div(2).round(4)
    const rest = Decimal.from(item.quantity).minus(half)
    const url = `/contracts/${id}/items/${item.id}/allocations`

    const wrong = await call<{ error: { code: string } }>('PUT', url, { allocations: [{ packageCode: 'IP00104', quantity: half.toDb() }] }, PLAN)
    expect(wrong.data.error.code).toBe('ALLOCATION_SUM')
    expect((await call('PUT', url, { allocations: [{ packageCode: 'IP00104', quantity: item.quantity }] }, ENG)).status).toBe(403)

    const ok = await call('PUT', url, { allocations: [{ packageCode: 'IP00104', quantity: half.toDb() }, { packageCode: 'IP00999', quantity: rest.toDb() }] }, PLAN)
    expect(ok.status, JSON.stringify(ok.data)).toBe(200)
    const { data: after } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const allocs = after.items.find((i) => i.id === item.id)!.allocations
    expect(allocs.map((a) => [a.packageCode, a.quantity]).sort()).toEqual([['IP00104', half.toDb()], ['IP00999', rest.toDb()]].sort())
    // As referências do item não mudam
    expect(after.items.find((i) => i.id === item.id)!.references).toEqual(item.references)
    // volta ao vínculo original
    await call('PUT', url, { allocations: item.allocations.map((a) => ({ packageCode: a.packageCode, quantity: a.quantity })) }, PLAN)
  })

  it('aprovação do Planejamento: à parte do fluxo, só o Planejamento muda vínculos depois do envio do QC, e sem ela o contrato não vai ao UAU', async () => {
    const id = await seeded()
    const db = getMemoryDb()
    db.put('contract_requests', { ...db.get('contract_requests', id)!, erpContractId: null, erpAdvanceOrders: null })
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`, undefined, PLAN)
    const item = c.items[0]!
    const url = `/contracts/${id}/items/${item.id}/allocations`
    const same = { allocations: item.allocations.map((a) => ({ packageCode: a.packageCode, quantity: a.quantity })) }
    // QC já enviado: Suprimentos não mexe mais nos vínculos
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data.can.planning).toBe(false)
    expect((await call('PUT', url, same)).status).toBe(403)

    // Mudou o vínculo: a aprovação cai e o envio ao UAU para
    expect((await call('PUT', url, same, PLAN)).status).toBe(200)
    const pending = (await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data
    expect([pending.planningApproval, pending.can.sendToErp]).toEqual([null, false])
    const blocked = await call<{ error: { code: string } }>('POST', `/contracts/${id}/erp`)
    expect(blocked.data.error.code).toBe('CONTRACT_PLANNING_PENDING')

    // Só o Planejamento aprova; aprovado, o contrato pode ir ao UAU
    expect((await call('POST', `/contracts/${id}/planning-approval`)).status).toBe(403)
    expect((await call<ContractRequestDTO>('GET', `/contracts/${id}`, undefined, PLAN)).data.can.approvePlanning).toBe(true)
    expect((await call('POST', `/contracts/${id}/planning-approval`, undefined, PLAN)).status).toBe(200)
    const ok = (await call<ContractRequestDTO>('GET', `/contracts/${id}`)).data
    expect([ok.planningApproval?.approvedByName, ok.can.sendToErp]).toEqual([DEMO_USERS[5].fullName, true])
  })

  it('o rascunho acompanha o mapa ao reenviar o QC e mantém os vínculos editados de itens que não mudaram', async () => {
    // Pavimentação: em rascunho na semente; preenche o necessário, gera a solicitação antes de enviar
    const pav = (await comps()).find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${pav.id}`)
    const rid = d.revision.id
    const winner = d.suppliers.find((s) => !s.isPlaceholder)!
    const types = (await call<{ id: string; code: string }[]>('GET', '/contract-types')).data
    const head = await call('PATCH', `/revisions/${rid}`, {
      winnerSupplierId: winner.supplierId, winnerJustification: 'Melhor preço.', contractTypeId: types[0]!.id,
      serviceStartOn: '2027-01-04', serviceEndOn: '2027-03-31',
    })
    expect(head.status, JSON.stringify(head.data)).toBe(200)
    expect((await call<CompetitionDetailDTO>('GET', `/competitions/${pav.id}`)).data.can.createContract).toBe(true)
    const created = await call<{ id: string }>('POST', '/contracts', { competitionId: pav.id })
    expect(created.status, JSON.stringify(created.data)).toBe(201)
    const id = created.data.id
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    expect(c.revision.id).toBe(rid)
    expect(c.can.sync).toBe(true)
    const [keep, change] = c.items
    // vínculo editado à mão no item que não muda
    const put = await call('PUT', `/contracts/${id}/items/${keep!.id}/allocations`, { allocations: [{ packageCode: 'IP00777', quantity: keep!.quantity }] })
    expect(put.status, JSON.stringify(put.data)).toBe(200)
    // muda a quantidade de outro item no mapa e atualiza pelo mapa
    const qcItem = d.items.find((i) => i.id === change!.competitionItemId)!
    expect((await call('PATCH', `/revisions/${rid}/items/${qcItem.id}`, { quantity: Decimal.from(qcItem.quantity).plus(1).toDb() })).status).toBe(200)
    // % de retenção preenchida no mapa depois da solicitação gerada chega a ela
    expect((await call('PATCH', `/revisions/${rid}/items/${keep!.competitionItemId}`, { pctRetention: '0.05' })).status).toBe(200)
    const sync = await call<{ updated: number }>('POST', `/contracts/${id}/sync`)
    expect(sync.data.updated).toBe(1)
    const { data: after } = await call<ContractRequestDTO>('GET', `/contracts/${id}`)
    const k = after.items.find((i) => i.competitionItemId === keep!.competitionItemId)!
    const ch = after.items.find((i) => i.competitionItemId === change!.competitionItemId)!
    expect(k.allocations.map((a) => a.packageCode)).toEqual(['IP00777'])
    expect(Number(k.pctRetention)).toBe(0.05)
    expect(ch.quantity).toBe(Decimal.from(change!.quantity).plus(1).toDb())
    expect(after.totalAmount).toBe(Decimal.sum(after.items.map((i) => i.totalPrice)).toDb())
  })
})

describe('solicitação acompanha o mapa e aponta o item do orçamento', () => {
  it('insumo criado no mapa depois da solicitação entra sozinho; cada linha aponta o Item da EAP e a composição', async () => {
    const pav = (await comps()).find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${pav.id}`)
    const rid = d.revision.id
    const draft = (await call<ContractListItemDTO[]>('GET', `/contracts?competitionId=${pav.id}`)).data.find((x) => x.status === 'draft')!
    expect(draft).toBeTruthy()
    const winner = d.suppliers.find((s) => s.supplierId === d.revision.winnerSupplierId)!

    // Insumo criado no mapa, com preço da vencedora: entra na solicitação sem "Atualizar pelo mapa"
    const add = await call<{ id: string }>('POST', `/revisions/${rid}/items`, { code: 'IS77777', description: 'Item criado no mapa', unit: 'm', quantity: '10', referenceIds: [], planningCode: 'IP00105', planningDescription: 'Pavimentação' })
    expect(add.status, JSON.stringify(add.data)).toBe(201)
    expect((await call('PUT', `/revisions/${rid}/prices`, { prices: [{ competitionSupplierId: winner.id, itemId: add.data.id, unitPrice: '12' }] })).status).toBe(200)
    const { data: c } = await call<ContractRequestDTO>('GET', `/contracts/${draft.id}`)
    const manual = c.items.find((i) => i.code === 'IS77777')!
    expect(manual).toBeTruthy()
    expect(manual.totalPrice).toBe('120.0000')
    expect(c.totalAmount).toBe(Decimal.sum(c.items.map((i) => i.totalPrice)).toDb())
    // Sem referência do orçamento: fora do orçamento
    expect(manual.budgetItems).toEqual([])
    // Os insumos que vêm do orçamento apontam Item da EAP e composição
    const fromBudget = c.items.filter((i) => i.references.length)
    expect(fromBudget.length).toBeGreaterThan(0)
    for (const i of fromBudget) {
      expect(i.budgetItems!.length).toBeGreaterThan(0)
      for (const b of i.budgetItems!) expect(b.activityWbs.startsWith(b.itemWbs)).toBe(true)
    }
    // Removido do mapa, sai da solicitação
    expect((await call('DELETE', `/revisions/${rid}/items/${add.data.id}`)).status).toBe(200)
    expect((await call<ContractRequestDTO>('GET', `/contracts/${draft.id}`)).data.items.some((i) => i.code === 'IS77777')).toBe(false)
  })
})
