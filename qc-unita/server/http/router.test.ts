/**
 * Teste de integração da API em modo memória (mesmo router das Vercel Functions).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import type { BudgetLineUsageDTO, BudgetStructureDTO, CompetitionDetailDTO, CompetitionListItemDTO } from '../../shared/contracts'
import { parseBudgetSheet } from '../../shared/domain/budget/excel-import'
import { buildQcMap } from '../../shared/domain/competition/qc-map'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC, ENG, MGR, DIR] = DEMO_USERS.map((u) => u.id)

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

let list: CompetitionListItemDTO[]

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  list = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data
})

describe('API modo memória', () => {
  it('semente cria 4 QCs em estados diferentes', () => {
    expect(list).toHaveLength(4)
    const byTitle = Object.fromEntries(list.map((c) => [c.title, c]))
    expect(byTitle['Pavimentação externa e passeio']!.revisionStatus).toBe('draft')
    expect(byTitle['Contrapiso — torres e áreas comuns']!.revisionStatus).toBe('in_approval')
    expect(byTitle['Terraplenagem e bota-fora']!.revisionNumber).toBe(1)
  })

  it('detalhe calcula melhor condição coerente com a persistida', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const { data } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    expect(data.items.length).toBeGreaterThan(5)
    expect(data.suppliers).toHaveLength(4)
    const map = buildQcMap(data)
    expect(map.mixTotal.toDb()).toBe(draft.bestMixTotal)
    expect(data.can.editPrices).toBe(true)
  })

  it('% material e % equipamento não mudam o R$ unitário dos fornecedores no mapa', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const before = (await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)).data
    const item = before.items.find((i) => before.prices.some((p) => p.itemId === i.id && p.unitPrice))!
    const pct = item.pctMaterial === '0.500000' ? '0.25' : '0.5'
    expect((await call('PATCH', `/revisions/${before.revision.id}/items/${item.id}`, { pctMaterial: pct, pctEquipment: '0.1' })).status).toBe(200)
    const after = (await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)).data
    const pricesOf = (d: CompetitionDetailDTO) => d.prices.filter((p) => p.itemId === item.id).map((p) => [p.competitionSupplierId, p.unitPrice]).sort()
    expect(pricesOf(after)).toEqual(pricesOf(before))
    expect(buildQcMap(after).mixTotal.toDb()).toBe(buildQcMap(before).mixTotal.toDb())
    // volta como estava para não afetar os outros testes
    await call('PATCH', `/revisions/${before.revision.id}/items/${item.id}`, { pctMaterial: item.pctMaterial, pctEquipment: item.pctEquipment })
  })

  it('valida entrada com Zod', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    const r = await call('PUT', `/revisions/${d.revision.id}/prices`, { prices: [{ competitionSupplierId: 'x', itemId: 'y', unitPrice: '1,5' }] })
    expect(r.status).toBe(422)
  })

  it('lançar preço recalcula a melhor condição', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    const item = d.items[0]!
    const lastSupplier = d.suppliers[3]!
    const r = await call<{ bestMixTotal: string }>('PUT', `/revisions/${d.revision.id}/prices`, {
      prices: [{ competitionSupplierId: lastSupplier.id, itemId: item.id, unitPrice: '0.01' }],
    })
    expect(r.status).toBe(200)
    const { data: after } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    expect(buildQcMap(after).bestByItem.get(item.id)!.competitionSupplierId).toBe(lastSupplier.id)
  })

  it('envio com pendências retorna 422 com a lista', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    const r = await call<{ error: { code: string; details: { field: string }[] } }>('POST', `/revisions/${d.revision.id}/submit`)
    expect(r.status).toBe(422)
    expect(r.data.error.details.map((x) => x.field)).toContain('winnerSupplierId')
  })

  it('aprovação respeita ordem e papel; conclusão congela a revisão', async () => {
    const comp = list.find((c) => c.revisionStatus === 'in_approval')!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${comp.id}`)
    const rid = d.revision.id
    expect((await call('POST', `/revisions/${rid}/approvals`, { stepOrder: 3, decision: 'approved' }, MGR)).status).toBe(409)
    expect((await call('POST', `/revisions/${rid}/approvals`, { stepOrder: 2, decision: 'approved' }, MGR)).status).toBe(403)
    expect((await call('POST', `/revisions/${rid}/approvals`, { stepOrder: 2, decision: 'approved' }, ENG)).status).toBe(200)
    // O mapa tem desvio de preço em alguma linha: o fluxo de desvio soma a etapa do diretor no fim
    const steps = d.approvals.map((a) => a.stepName)
    expect(steps.at(-1)).toBe('Diretor responsável (desvio)')
    let outcome = (await call<{ outcome: string }>('POST', `/revisions/${rid}/approvals`, { stepOrder: 3, decision: 'approved' }, MGR)).data.outcome
    expect(outcome).toBe('pending')
    expect((await call('POST', `/revisions/${rid}/approvals`, { stepOrder: steps.length, decision: 'approved' }, MGR)).status).toBe(403)
    outcome = (await call<{ outcome: string }>('POST', `/revisions/${rid}/approvals`, { stepOrder: steps.length, decision: 'approved' }, DIR)).data.outcome
    expect(outcome).toBe('approved')

    const { data: frozen } = await call<CompetitionDetailDTO>('GET', `/competitions/${comp.id}`)
    expect(frozen.revision.status).toBe('approved')
    expect(frozen.revision.snapshotHash).toMatch(/^[0-9a-f]{64}$/)
    expect(frozen.can.edit).toBe(false)

    const edit = await call<{ error: { code: string } }>('PATCH', `/revisions/${rid}/items/${frozen.items[0]!.id}`, { quantity: '1' })
    expect(edit.status).toBe(409)
    expect(edit.data.error.code).toBe('REVISION_NOT_EDITABLE')
  })

  it('auditoria registra quem, o quê, valores e revisão', async () => {
    const comp = list.find((c) => c.title.startsWith('Pavimentação'))!
    const { data } = await call<{ field: string; oldValue: unknown; newValue: unknown; userName: string; revisionId: string; correlationId: string }[]>('GET', `/competitions/${comp.id}/audit`)
    const priceChange = data.find((l) => l.field === 'unitPrice' && l.newValue === '0.01')
    expect(priceChange).toBeTruthy()
    expect(priceChange!.userName).toBe('Adriano Carvalho')
    expect(priceChange!.revisionId).toBeTruthy()
    expect(priceChange!.correlationId).toBeTruthy()
  })

  it('sincronização ERP gera logs de integração e não altera QC aprovado', async () => {
    const terra = list.find((c) => c.title.startsWith('Terraplenagem'))!
    const before = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}?revisionId=${(await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}`)).data.revisions[0]!.id}`)
    const sync = await call<{ steps: { status: string }[]; correlationId: string }>('POST', '/integration/erp-sync', { scope: 'all' }, ADMIN)
    expect(sync.status).toBe(200)
    expect(sync.data.steps.every((s) => s.status === 'success')).toBe(true)
    const logs = await call<{ correlationId: string }[]>('GET', '/integration/logs', undefined, ADMIN)
    expect(logs.data.some((l) => l.correlationId === sync.data.correlationId)).toBe(true)
    const after = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}?revisionId=${before.data.revision.id}`)
    expect(after.data.items).toEqual(before.data.items)
    expect(after.data.revision.snapshotHash).toBe(before.data.revision.snapshotHash)
  })

  it('sem permissão de integração → 403', async () => {
    expect((await call('POST', '/integration/erp-sync', { scope: 'works' }, ENG)).status).toBe(403)
  })
})

describe('cotação escolhida e responsáveis por extenso', () => {
  it('escolhe um fornecedor por insumo (mais de uma vencedora) sem mexer na melhor condição', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    const quoted = (itemId: string) => d.suppliers.filter((s) => d.prices.some((p) => p.itemId === itemId && p.competitionSupplierId === s.id && Number(p.unitPrice) > 0))
    const [i1, i2] = d.items.filter((i) => quoted(i.id).length >= 2)
    const before = buildQcMap(d)
    const s1 = quoted(i1!.id)[0]!
    const s2 = quoted(i2!.id)[1]!

    expect((await call('PATCH', `/revisions/${d.revision.id}/items/${i1!.id}`, { chosenSupplierId: s1.id })).status).toBe(200)
    expect((await call('PATCH', `/revisions/${d.revision.id}/items/${i2!.id}`, { chosenSupplierId: s2.id })).status).toBe(200)
    // Fornecedor de outra revisão/inexistente é recusado
    expect((await call('PATCH', `/revisions/${d.revision.id}/items/${i1!.id}`, { chosenSupplierId: crypto.randomUUID() })).status).toBe(409)

    const { data: after } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    expect(after.items.find((i) => i.id === i1!.id)!.chosenSupplierId).toBe(s1.id)
    const map = buildQcMap(after)
    expect(map.chosen.suppliers.map((s) => s.competitionSupplierId).sort()).toEqual([s1.id, s2.id].sort())
    expect(map.mixTotal.toDb()).toBe(before.mixTotal.toDb())
    expect(after.revision.winnerSupplierId).toBe(d.revision.winnerSupplierId)

    expect((await call('PATCH', `/revisions/${d.revision.id}/items/${i1!.id}`, { chosenSupplierId: null })).status).toBe(200)
    const { data: cleared } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    expect(cleared.items.find((i) => i.id === i1!.id)!.chosenSupplierId).toBeNull()
  })

  it('engenheiro e suprimentos digitados; apagar o nome não volta ao usuário anterior', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    await call('PATCH', `/revisions/${d.revision.id}`, { engineeringOwnerName: '  Eng. Fulano de Tal ', procurementOwnerName: 'Ciclana' })
    const { data: named } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    expect(named.competition.engineeringOwnerName).toBe('Eng. Fulano de Tal')
    expect(named.competition.procurementOwnerName).toBe('Ciclana')

    await call('PATCH', `/revisions/${d.revision.id}`, { engineeringOwnerName: '' })
    const { data: cleared } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    expect(cleared.competition.engineeringOwnerName).toBeNull()
    expect(buildQcMap(cleared).issues.map((i) => i.field)).toContain('engineeringOwnerName')
  })
})

describe('edição só da revisão da URL e sem valores negativos', () => {
  it('ids de outra revisão (fora do rascunho) são recusados pela URL do rascunho', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const locked = list.find((c) => c.title.startsWith('Contrapiso'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    const { data: other } = await call<CompetitionDetailDTO>('GET', `/competitions/${locked.id}`)
    expect(other.revision.status).not.toBe('draft')
    const p = other.prices.find((x) => x.unitPrice)!
    const item = other.items[0]!
    const sup = other.suppliers[0]!
    const base = `/revisions/${d.revision.id}`

    expect((await call('PUT', `${base}/prices`, { prices: [{ itemId: p.itemId, competitionSupplierId: p.competitionSupplierId, unitPrice: '0.01' }] })).status).toBe(404)
    // item do rascunho com fornecedor da outra revisão também não passa
    expect((await call('PUT', `${base}/prices`, { prices: [{ itemId: d.items[0]!.id, competitionSupplierId: sup.id, unitPrice: '0.01' }] })).status).toBe(404)
    expect((await call('PATCH', `${base}/items/${item.id}`, { quantity: '1' })).status).toBe(404)
    expect((await call('DELETE', `${base}/items/${item.id}`)).status).toBe(404)
    expect((await call('PATCH', `${base}/suppliers/${sup.id}`, { notes: 'x' })).status).toBe(404)
    expect((await call('DELETE', `${base}/suppliers/${sup.id}`)).status).toBe(404)
    expect((await call('PUT', `${base}/overrides`, { itemId: item.id, competitionSupplierId: sup.id, reason: 'x' })).status).toBe(404)

    const { data: after } = await call<CompetitionDetailDTO>('GET', `/competitions/${locked.id}`)
    expect(after.prices).toEqual(other.prices)
    expect(after.items).toEqual(other.items)
    expect(after.suppliers).toEqual(other.suppliers)
  })

  it('quantidade e preço negativos são recusados', async () => {
    const draft = list.find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    const item = d.items[0]!
    const base = `/revisions/${d.revision.id}`
    const neg = await call<{ error: { message: string } }>('PATCH', `${base}/items/${item.id}`, { quantity: '-1000' })
    expect([neg.status, neg.data.error.message]).toEqual([422, 'Dados inválidos: Quantidade não pode ser negativa'])
    // % acima de 100: a mensagem diz o limite (antes só "Dados inválidos.")
    const pct = await call<{ error: { message: string } }>('PATCH', `${base}/items/${item.id}`, { pctMaterial: '1.5' })
    expect(pct.data.error.message).toBe('Dados inválidos: Percentual deve estar entre 0% e 100%')
    expect((await call('PUT', `${base}/prices`, { prices: [{ itemId: item.id, competitionSupplierId: d.suppliers[0]!.id, unitPrice: '-5' }] })).status).toBe(422)
    const { data: after } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    expect(after.items[0]!.quantity).toBe(item.quantity)
    expect(after.prices).toEqual(d.prices)
  })
})

describe('obra e vínculos de planejamento', () => {
  it('lista obras com resumo de consumo e visão por tipo de serviço', async () => {
    const works = await call<{ id: string; code: string; summary: { budgetTotal: string; contracted: string; competitions: number } }[]>('GET', '/works')
    const alpha = works.data.find((w) => w.code === '2041')!
    expect(alpha.summary.competitions).toBe(4)
    expect(Number(alpha.summary.contracted)).toBeGreaterThan(0)
    const ov = await call<{ packages: unknown[]; competitions: { category: string }[]; links: unknown[] }>('GET', `/works/${alpha.id}/overview`)
    expect(ov.status).toBe(200)
    expect(ov.data.packages.length).toBeGreaterThan(3)
    expect(ov.data.competitions.map((c) => c.category).sort()).toContain('contracted')
    expect(ov.data.links.length).toBeGreaterThan(0)
  })

  it('não puxa linhas do orçamento de outra obra', async () => {
    const works = (await call<{ id: string; code: string }[]>('GET', '/works')).data
    const other = works.find((w) => w.code === '2055')!
    const { data: foreign } = await call<{ id: string }[]>('GET', `/works/${other.id}/budget-lines`)
    const draft = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data.find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${draft.id}`)
    const add = await call<{ error: { code: string } }>('POST', `/revisions/${d.revision.id}/lines`, { lineIds: [foreign[0]!.id], shares: {}, fillMap: false })
    expect([add.status, add.data.error.code]).toEqual([422, 'LINK_LINE'])
    const set = await call<{ error: { code: string } }>('PUT', `/revisions/${d.revision.id}/references/${d.references[0]!.id}/lines`, { links: [{ activityItemId: foreign[0]!.id, share: '1' }] })
    expect([set.status, set.data.error.code]).toEqual([422, 'LINK_LINE'])
  })

  it('QC com vários IPs, linha a linha, consolidando outros QCs', async () => {
    const mats = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data.find((c) => c.title.startsWith('Materiais'))!
    expect(mats.packageCode).toBe('IP00138')
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${mats.id}`)
    expect(new Set(d.links.map((l) => l.packageCode)).size).toBeGreaterThan(1)
    expect(d.links.some((l) => l.packageCode === 'IP00105')).toBe(false)
    expect(d.links.every((l) => l.activityItemId && l.lineKey)).toBe(true)
    expect(buildQcMap(d).issues.some((i) => i.field === 'references')).toBe(false)
    expect(d.otherCommitments.length).toBeGreaterThan(0)
    // orçado do QC = verba das referências (linhas puxadas); cada referência nasce com seu insumo no mapa
    const pulled = d.links.reduce((a, l) => a + Number(l.budgetValue), 0)
    expect(Number(d.revision.budgetAmount)).toBeCloseTo(pulled, 2)
    expect(Number(d.revision.budgetAmount)).toBeLessThan(112000)
    expect(d.items.every((i) => i.referenceIds.length === 1)).toBe(true)
    expect(new Set(d.items.map((i) => i.referenceIds[0])).size).toBe(d.references.length)
  })

  it('compromete % da linha na referência; insumos do mapa criados e ligados a referências', async () => {
    const all = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data
    const terra = all.find((c) => c.title.startsWith('Terraplenagem'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}`)
    expect(d.links.length).toBeGreaterThanOrEqual(d.references.length)
    expect(d.budgetLines.length).toBeGreaterThan(3)
    const ref = d.references.find((r) => d.links.filter((l) => l.referenceId === r.id).length === 1)!
    const item = d.items.find((i) => i.referenceIds[0] === ref.id)!
    const link = d.links.find((l) => l.referenceId === ref.id)!
    const line = d.budgetLines.find((l) => l.id === link.activityItemId)!
    expect(link.share).toBe('1.000000')
    expect(link.budgetValue).toBe(Number(line.total).toFixed(4))

    // 40% da linha: verba e quantidade proporcionais; o insumo do mapa (1:1) acompanha a quantidade
    const r = await call('PUT', `/revisions/${d.revision.id}/references/${ref.id}/lines`, {
      links: [{ activityItemId: link.activityItemId, share: '0.4' }],
    })
    expect(r.status).toBe(200)
    const { data: after } = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}`)
    const l2 = after.links.find((l) => l.referenceId === ref.id)!
    expect(l2.share).toBe('0.400000')
    expect(Number(l2.budgetValue)).toBeCloseTo(Number(line.total) * 0.4, 3)
    expect(Number(l2.quantity)).toBeCloseTo(Number(line.quantity) * 0.4, 3)
    expect(after.items.find((i) => i.id === item.id)!.quantity).toBe(l2.quantity)

    // Insumo criado no mapa, ligado a duas referências; outro sem referência acusa pendência
    const [r1, r2] = after.references.filter((x) => x.id !== ref.id)
    const created = await call<{ id: string }>('POST', `/revisions/${d.revision.id}/items`, {
      code: 'IS99999', description: 'Serviço contratado de outra forma', unit: 'vb', quantity: '1', referenceIds: [r1!.id, r2!.id],
    })
    expect(created.status).toBe(201)
    const orphan = await call<{ id: string }>('POST', `/revisions/${d.revision.id}/items`, { code: 'IS99998', description: 'Sem referência', unit: 'un', quantity: '2' })
    // O UAU não aceita IP como item de contrato: nem ao criar, nem trocando o código depois
    expect((await call('POST', `/revisions/${d.revision.id}/items`, { code: 'IP00104', description: 'Terraplenagem', unit: 'vb', quantity: '1', referenceIds: [r1!.id] })).status).toBe(422)
    expect((await call('PATCH', `/revisions/${d.revision.id}/items/${orphan.data.id}`, { code: 'IP00104' })).status).toBe(422)
    const { data: withItems } = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}`)
    const novo = withItems.items.find((i) => i.id === created.data.id)!
    expect(novo.origin).toBe('manual')
    expect(novo.referenceIds.sort()).toEqual([r1!.id, r2!.id].sort())
    expect(buildQcMap(withItems).issues.map((i) => i.message).join()).toMatch(/sem insumo referência/)
    // IP manual resolve a pendência do insumo sem referência
    await call('PATCH', `/revisions/${d.revision.id}/items/${orphan.data.id}`, { planningCode: 'IP00001', planningDescription: 'Teste' })
    const { data: fixed } = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}`)
    expect(buildQcMap(fixed).issues.map((i) => i.message).join()).not.toMatch(/sem insumo referência/)
    // Identificação só muda em insumo criado no mapa
    expect((await call('PATCH', `/revisions/${d.revision.id}/items/${item.id}`, { description: 'Outro nome' })).status).toBe(409)

    // Desliga a referência do insumo 1:1 → referência sem uso; "preencher" cria o insumo de volta
    await call('PUT', `/revisions/${d.revision.id}/items/${item.id}/references`, { referenceIds: [] })
    const { data: unused } = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}`)
    expect(buildQcMap(unused).issues.map((i) => i.message).join()).toMatch(/referência não usado/)
    const filled = await call<{ created: number }>('POST', `/revisions/${d.revision.id}/items/fill-from-references`)
    expect(filled.data.created).toBe(1)

    const bad = await call('PUT', `/revisions/${d.revision.id}/references/${ref.id}/lines`, {
      links: [{ activityItemId: '00000000-0000-4000-8000-00000000abcd', quantity: '1' }],
    })
    expect(bad.status).toBe(422)
    const over = await call('PUT', `/revisions/${d.revision.id}/references/${ref.id}/lines`, {
      links: [{ activityItemId: link.activityItemId, share: '1.5' }],
    })
    expect(over.status).toBe(422)
  })

  it('lista o orçamento linha a linha com o comprometido e inclui linhas de outro IP no QC', async () => {
    const works = (await call<{ id: string; code: string }[]>('GET', '/works')).data
    const alpha = works.find((w) => w.code === '2041')!
    const lines = (await call<BudgetLineUsageDTO[]>('GET', `/works/${alpha.id}/budget-lines`)).data
    expect(lines.length).toBeGreaterThan(100)
    const pav = lines.filter((l) => l.packageCode === 'IP00105')
    expect(pav.every((l) => l.usage.length === 1 && l.usage[0]!.competitionCode === 'QC-0001')).toBe(true)
    expect(pav.every((l) => Number(l.balanceQuantity) === 0)).toBe(true)

    // inclui no QC de materiais linhas livres de outro IP (pintura interna)
    const mats = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data.find((c) => c.title.startsWith('Materiais'))!
    const { data: before } = await call<CompetitionDetailDTO>('GET', `/competitions/${mats.id}`)
    const free = lines.filter((l) => l.packageCode === 'IP00157').slice(0, 3)
    const r = await call<{ createdReferences: number; mergedReferences: number }>('POST', `/revisions/${before.revision.id}/lines`, { lineIds: free.map((l) => l.id), fillMap: true })
    expect(r.status).toBe(200)
    const { data: after } = await call<CompetitionDetailDTO>('GET', `/competitions/${mats.id}`)
    expect(after.links.length).toBe(before.links.length + 3)
    expect(after.links.some((l) => l.packageCode === 'IP00157')).toBe(true)
    expect(Number(after.revision.budgetAmount)).toBeGreaterThan(Number(before.revision.budgetAmount))
    // repetir as mesmas linhas → conflito
    expect((await call('POST', `/revisions/${before.revision.id}/lines`, { lineIds: free.map((l) => l.id) })).status).toBe(409)
    // remover um item criado
    const newItem = after.items.find((i) => !before.items.some((b) => b.id === i.id))!
    expect((await call('DELETE', `/revisions/${before.revision.id}/items/${newItem.id}`)).status).toBe(200)
  })

  it('IPs e insumos da obra; IP manual numa linha vale no orçamento e nos QCs em rascunho', async () => {
    const works = (await call<{ id: string; code: string }[]>('GET', '/works')).data
    const alpha = works.find((w) => w.code === '2041')!
    const ips = await call<{ source: string; items: { code: string; description: string }[] }>('GET', `/works/${alpha.id}/planning-codes`)
    expect(ips.status).toBe(200)
    expect(ips.data.source).toBe('catalog') // cadastro de insumos sincronizado (no modo demonstração, pela sincronização da semente)
    expect(ips.data.items.length).toBeGreaterThan(3)
    expect(ips.data.items.every((i) => i.code.startsWith('IP'))).toBe(true)
    // Consulta do cadastro: IPs e demais insumos, com busca e paginação
    const ipPage = await call<{ total: number; items: { code: string }[]; syncedAt: string | null }>('GET', '/materials?type=ip&limit=5')
    expect(ipPage.status).toBe(200)
    expect(ipPage.data.items.length).toBeLessThanOrEqual(5)
    expect(ipPage.data.total).toBe(ips.data.items.length)
    expect(ipPage.data.syncedAt).not.toBeNull()
    const cimento = await call<{ items: { code: string; description: string }[] }>('GET', '/materials?type=insumo&search=cimento')
    expect(cimento.data.items.length).toBeGreaterThan(0)
    expect(cimento.data.items.every((m) => !m.code.startsWith('IP') && /cimento/i.test(m.description))).toBe(true)
    const contractable = await call<{ total: number; items: { code: string }[] }>('GET', '/materials?type=im-is&limit=2000')
    expect(contractable.data.total).toBeGreaterThan(0)
    expect(contractable.data.items.every((m) => /^I[MS]/.test(m.code))).toBe(true)
    expect((await call('GET', '/materials?type=x')).status).toBe(422)
    const mats = await call<{ items: { code: string }[] }>('GET', `/works/${alpha.id}/work-materials`)
    expect(mats.data.items.some((m) => m.code.startsWith('IM'))).toBe(true)

    const all = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data
    const pav = all.find((c) => c.title.startsWith('Pavimentação'))!
    const { data: d } = await call<CompetitionDetailDTO>('GET', `/competitions/${pav.id}`)
    const link = d.links[0]!
    const target = ips.data.items.find((i) => i.code !== link.packageCode)!
    const r = await call('PUT', `/works/${alpha.id}/budget-lines/planning`, { lineKeys: [link.lineKey], code: target.code, description: target.description })
    expect(r.status).toBe(200)
    const line = (await call<BudgetLineUsageDTO[]>('GET', `/works/${alpha.id}/budget-lines`)).data.find((l) => l.lineKey === link.lineKey)!
    expect(line.packageCode).toBe(target.code)
    expect(line.packageManual).toBe(true)
    const { data: after } = await call<CompetitionDetailDTO>('GET', `/competitions/${pav.id}`)
    expect(after.links.find((l) => l.id === link.id)!.packageCode).toBe(target.code)
    // Voltar ao IP da planilha
    await call('PUT', `/works/${alpha.id}/budget-lines/planning`, { lineKeys: [link.lineKey], code: null })
    const back = (await call<BudgetLineUsageDTO[]>('GET', `/works/${alpha.id}/budget-lines`)).data.find((l) => l.lineKey === link.lineKey)!
    expect(back.packageCode).toBe(link.packageCode)
    expect(back.packageManual).toBe(false)
    // Em massa: todas as linhas de uma vez; com uma chave inexistente, nenhuma muda
    const all0 = (await call<BudgetLineUsageDTO[]>('GET', `/works/${alpha.id}/budget-lines`)).data
    const keys = [link.lineKey!, ...all0.filter((l) => l.lineKey !== link.lineKey).slice(0, 4).map((l) => l.lineKey)]
    const ipsOf = async () => (await call<BudgetLineUsageDTO[]>('GET', `/works/${alpha.id}/budget-lines`)).data.filter((l) => keys.includes(l.lineKey)).map((l) => l.packageCode)
    const original = await ipsOf()
    expect((await call('PUT', `/works/${alpha.id}/budget-lines/planning`, { lineKeys: [...keys, 'nao-existe'], code: 'IP1' })).status).toBe(404)
    expect(await ipsOf()).toEqual(original)
    expect((await call('PUT', `/works/${alpha.id}/budget-lines/planning`, { lineKeys: keys, code: target.code, description: target.description })).data).toEqual({ changed: 5 })
    expect(await ipsOf()).toEqual(keys.map(() => target.code))
    expect((await call<CompetitionDetailDTO>('GET', `/competitions/${pav.id}`)).data.links.find((l) => l.id === link.id)!.packageCode).toBe(target.code)
    await call('PUT', `/works/${alpha.id}/budget-lines/planning`, { lineKeys: keys, code: null })
    expect(await ipsOf()).toEqual(original)
  })

  it('nome dos Itens da EAP editável, salvo por obra e removível', async () => {
    const works = (await call<{ id: string; code: string }[]>('GET', '/works')).data
    const alpha = works.find((w) => w.code === '2041')!
    const before = (await call<BudgetStructureDTO>('GET', `/works/${alpha.id}/budget-structure`)).data
    const group = before.groups[0]!
    expect((await call('PUT', `/works/${alpha.id}/budget-groups`, { wbs: group.wbs, description: 'Infraestrutura geral' })).status).toBe(200)
    const after = (await call<BudgetStructureDTO>('GET', `/works/${alpha.id}/budget-structure`)).data
    expect(after.groups[0]).toMatchObject({ wbs: group.wbs, description: 'Infraestrutura geral', renamed: true })
    await call('PUT', `/works/${alpha.id}/budget-groups`, { wbs: group.wbs, description: null })
    const back = (await call<BudgetStructureDTO>('GET', `/works/${alpha.id}/budget-structure`)).data
    expect(back.groups[0]).toMatchObject({ description: group.description, renamed: false })
    expect((await call('PUT', `/works/${alpha.id}/budget-groups`, { wbs: '99.99', description: 'X' })).status).toBe(404)
  })

  it('administrador arquiva e desarquiva a obra; nada é apagado', async () => {
    const works = (await call<{ id: string; code: string; status: string }[]>('GET', '/works', undefined, ADMIN)).data
    const vila = works.find((w) => w.code === '2055')!
    // Só quem gerencia obras
    expect((await call('PUT', `/works/${vila.id}/archive`, { archived: true })).status).toBe(403)
    expect((await call('GET', '/works?arquivadas=1')).status).toBe(403)

    expect((await call('PUT', `/works/${vila.id}/archive`, { archived: true }, ADMIN)).status).toBe(200)
    const active = (await call<{ id: string }[]>('GET', '/works', undefined, ADMIN)).data
    expect(active.some((w) => w.id === vila.id)).toBe(false)
    const archived = (await call<{ id: string; archivedAt: string | null; status: string }[]>('GET', '/works?arquivadas=1', undefined, ADMIN)).data
    expect(archived.map((w) => w.id)).toEqual([vila.id])
    expect(archived[0]!.archivedAt).not.toBeNull()
    // A obra continua acessível pelo endereço, com orçamento e situação intactos
    expect((await call('GET', `/works/${vila.id}/overview`, undefined, ADMIN)).status).toBe(200)

    expect((await call('PUT', `/works/${vila.id}/archive`, { archived: false }, ADMIN)).status).toBe(200)
    const back = (await call<{ id: string; status: string; archivedAt: string | null }[]>('GET', '/works', undefined, ADMIN)).data.find((w) => w.id === vila.id)!
    expect([back.status, back.archivedAt]).toEqual([vila.status, null])
  })

  it('inclui linha com % escolhido e respeita o saldo livre entre QCs', async () => {
    const works = (await call<{ id: string; code: string }[]>('GET', '/works')).data
    const alpha = works.find((w) => w.code === '2041')!
    const lines = (await call<BudgetLineUsageDTO[]>('GET', `/works/${alpha.id}/budget-lines`)).data
    const target = lines.find((l) => l.packageCode === 'IP00157' && l.usage.length === 0 && Number(l.total) > 0)!
    const all = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data
    const mats = all.find((c) => c.title.startsWith('Materiais'))!
    const terra = all.find((c) => c.title.startsWith('Terraplenagem'))!
    const { data: m } = await call<CompetitionDetailDTO>('GET', `/competitions/${mats.id}`)
    const { data: t } = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}`)

    // 30% da linha neste QC
    expect((await call('POST', `/revisions/${m.revision.id}/lines`, { lineIds: [target.id], shares: { [target.id]: '0.3' } })).status).toBe(200)
    const after = (await call<BudgetLineUsageDTO[]>('GET', `/works/${alpha.id}/budget-lines`)).data.find((l) => l.id === target.id)!
    expect(after.committedShare).toBe('0.300000')
    expect(after.balanceShare).toBe('0.700000')
    expect(Number(after.committedValue)).toBeCloseTo(Number(target.total) * 0.3, 3)

    // outro QC não pode puxar mais que os 70% livres
    const over = await call('POST', `/revisions/${t.revision.id}/lines`, { lineIds: [target.id], shares: { [target.id]: '0.8' } })
    expect(over.status).toBe(422)
    // sem % informado, entra com o saldo livre
    expect((await call('POST', `/revisions/${t.revision.id}/lines`, { lineIds: [target.id] })).status).toBe(200)
    const { data: t2 } = await call<CompetitionDetailDTO>('GET', `/competitions/${terra.id}`)
    expect(t2.links.find((l) => l.lineKey === target.lineKey)!.share).toBe('0.700000')
  })

  it('importa orçamento do Excel como nova versão vigente sem afetar os QCs', async () => {
    const works = (await call<{ id: string; code: string; currentBudget: { version: number } }[]>('GET', '/works')).data
    const vila = works.find((w) => w.code === '2055')!
    const parsed = parseBudgetSheet([
      ['X', 'Item', 'Serviço', 'Código', 'Descrição', 'Unid', 'Quantidade', 'Custo Unit.', 'Custo Total', 'Vínculo PL', 'Classificação'],
      ['01', '01', 'Fundações', 'Item', 'Fundações'],
      ['01.01', '01.01', 'ESTACA', 'CPU9', 'ESTACA', 'm', 100, 50, 5000],
      [null, '01.01', 'ESTACA', 'IS9001', 'Perfuração de estaca', 'm', 100, 50, 5000, 'IP00900', 'Fundações profundas'],
    ])
    const body = { fileName: 'orcamento.xlsx', sheetName: 'Orçamento', ...parsed }
    expect((await call('POST', `/works/${vila.id}/budget-import`, body, ENG)).status).toBe(201)
    expect((await call('POST', `/works/${vila.id}/budget-import`, body, MGR)).status).toBe(403)
    const after = (await call<{ id: string; code: string; currentBudget: { version: number; source: string; total: string } }[]>('GET', '/works')).data.find((w) => w.code === '2055')!
    expect(after.currentBudget.version).toBe(vila.currentBudget.version + 1)
    expect(after.currentBudget.source).toBe('excel')
    expect(after.currentBudget.total).toBe('5000.0000')
    const lines = (await call<BudgetLineUsageDTO[]>('GET', `/works/${vila.id}/budget-lines`)).data
    expect(lines.map((l) => l.lineKey)).toEqual(['01.01|IS9001|IP00900'])
  })
})
