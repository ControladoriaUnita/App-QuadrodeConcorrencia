import { describe, expect, it } from 'vitest'
import { Decimal } from '../decimal'
import { buildQcMap, type QcMapSource } from '../competition/qc-map'
import { buildChosenContractDrafts, buildContractDraft, hasChosenQuotation, nextContractCode, unchosenItems, validateContractRequest } from './contract-request'

const D = Decimal.from

function source(): QcMapSource {
  const item = (id: string, code: string, quantity: string, pctMaterial = '0') => ({
    id, sortOrder: 1, materialId: `m-${id}`, code, description: `Insumo ${code}`, unit: 'm³',
    quantity, scopeDescription: `Escopo ${code}`, contractNotes: null, pctMaterial, pctEquipment: '0', pctRetention: '0.05',
    origin: 'reference' as const, planningCode: null, planningDescription: null, referenceIds: id === 'i1' ? ['r1'] : [], chosenSupplierId: null, outOfScopeQuantity: null,
  })
  const sup = (id: string, supplierId: string) => ({
    id, supplierId, sortOrder: 1, status: 'responded' as const, legalName: supplierId, tradeName: null, taxId: '1', contactName: null, phone: null,
    email: null, cndValidUntil: null, deliveryTerms: null, paymentTerms: null, readjustmentTerms: null, notes: null, strengths: null,
    weaknesses: null, proposalRef: null, proposalReceivedOn: null, proposalValidUntil: null, isPlaceholder: false,
  })
  return {
    competition: {
      id: 'c', code: 'QC-1', title: 'T', description: null, status: 'approved', packageCode: null, requestedOn: '2026-09-01', workId: 'w',
      workCode: '1', workName: 'W', budgetId: 'b', engineeringOwner: null, procurementOwner: null, engineeringOwnerName: null, procurementOwnerName: null,
      requestKind: null, origin: null, directorId: null, directorName: null,
    },
    revision: {
      id: 'r', number: 0, status: 'approved', reason: null, serviceStartOn: '2026-10-01', serviceEndOn: '2026-12-31', budgetAmount: '3000.0000',
      budgetUsedAmount: '0', budgetAdjustmentAmount: '0', engineeringNotes: null, procurementNotes: null, contractTypeId: 't',
      winnerSupplierId: 'S1', winnerJustification: 'x', submittedAt: null, decidedAt: null, frozenAt: null, snapshotHash: null, createdAt: '',
    },
    revisions: [],
    items: [item('i1', 'IM1', '100.0000', '1'), item('i2', 'IS2', '50.0000'), item('i3', 'IS3', '0.0000'), item('i4', 'IM4', '10.0000')],
    references: [{ id: 'r1', sortOrder: 1, materialId: 'm-i1', code: 'IM1', description: 'Insumo IM1', unit: 'm³' }],
    suppliers: [sup('cs1', 'S1'), sup('cs2', 'S2')],
    prices: [
      { competitionSupplierId: 'cs1', itemId: 'i1', unitPrice: '9.5000', notes: null },
      { competitionSupplierId: 'cs1', itemId: 'i2', unitPrice: '12.0000', notes: null },
      { competitionSupplierId: 'cs2', itemId: 'i4', unitPrice: '8.0000', notes: null },
    ],
    overrides: [],
    approvals: [],
    links: [
      { id: 'l1', referenceId: 'r1', activityItemId: 'a1', lineKey: 'k1', materialId: 'm-i1', packageCode: 'IP02', packageDescription: null, quantity: '60.0000', share: '1', budgetValue: '600', budgetUnitCost: '10', awardedUnitPrice: null, awardedTotal: null },
      { id: 'l2', referenceId: 'r1', activityItemId: 'a2', lineKey: 'k2', materialId: 'm-i1', packageCode: 'IP01', packageDescription: null, quantity: '40.0000', share: '1', budgetValue: '400', budgetUnitCost: '10', awardedUnitPrice: null, awardedTotal: null },
      { id: 'l3', referenceId: 'r1', activityItemId: 'a3', lineKey: 'k3', materialId: 'm-i1', packageCode: 'IP02', packageDescription: null, quantity: '0.0000', share: '0', budgetValue: '0', budgetUnitCost: '10', awardedUnitPrice: null, awardedTotal: null },
    ],
    contractTypes: [],
    people: [],
  }
}

describe('Solicitação de contrato', () => {
  it('usa só os itens cotados pela vencedora, ao preço dela, com vínculos agrupados por IP', () => {
    const src = source()
    const draft = buildContractDraft(src, buildQcMap(src))
    expect(draft.items.map((i) => i.code)).toEqual(['IM1', 'IS2'])
    expect(draft.excluded.map((e) => e.code)).toEqual(['IM4'])
    expect(draft.total.toDb()).toBe('1550.0000') // 100 × 9,50 + 50 × 12,00
    const im1 = draft.items[0]!
    expect(im1.specification).toBe('Escopo IM1')
    expect(im1.allocations.map((a) => [a.packageCode, a.quantity.toDb()])).toEqual([['IP01', '40.0000'], ['IP02', '60.0000']])
    expect(im1.references.map((r) => [r.code, r.packageCodes, r.budget.toDb()])).toEqual([['IM1', ['IP01', 'IP02'], '1000.0000']])
    // Sem referência e sem IP manual: vínculo sem IP
    expect(draft.items[1]!.allocations.map((a) => [a.packageCode, a.quantity.toDb()])).toEqual([[null, '50.0000']])
    // Distribuição ponderada pelo valor contratado: 950 de material em 1.550
    expect(draft.distribution.pctMaterial.toFixed(6)).toBe('0.612903')
    expect(draft.distribution.pctService.toFixed(6)).toBe('0.387097')
  })

  it('cotação escolhida: uma solicitação por empresa, só com os insumos escolhidos para ela', () => {
    const src = source()
    expect(hasChosenQuotation(src)).toBe(false)
    const choose = (itemId: string, cs: string) => (src.items.find((i) => i.id === itemId)!.chosenSupplierId = cs)
    choose('i1', 'cs1')
    choose('i4', 'cs2')
    choose('i2', 'cs2') // escolhida sem preço: fica de fora e é informada
    expect(hasChosenQuotation(src)).toBe(true)
    src.revision.winnerSupplierId = null // a vencedora indicada não é usada
    const map = buildQcMap(src)
    const drafts = buildChosenContractDrafts(src, map)
    expect(drafts.map((d) => [d.supplierId, d.items.map((i) => i.code), d.excluded.map((e) => e.code), d.total.toDb()])).toEqual([
      ['S1', ['IM1'], [], '950.0000'],
      ['S2', ['IM4'], ['IS2'], '80.0000'],
    ])
    expect(unchosenItems(src, map)).toEqual([])
    src.items.find((i) => i.id === 'i2')!.chosenSupplierId = null
    expect(unchosenItems(src, buildQcMap(src)).map((i) => i.code)).toEqual(['IS2']) // IS3 não tem quantidade
  })

  it('exige vencedora participante', () => {
    const src = source()
    src.revision.winnerSupplierId = 'X'
    expect(() => buildContractDraft(src, buildQcMap(src))).toThrow()
  })

  it('pendências: tipo, datas, critérios de medição e materiais com faturamento direto', () => {
    const base = {
      contractTypeId: 't', startOn: '2026-10-01', endOn: '2026-12-31', supplierId: 's', secondSupplierId: null,
      directBilling: false, directBillingMaterials: null, measurementCriteria: 'Mensal', supplierCndValidUntil: '2027-01-01',
    }
    expect(validateContractRequest(base, [{ quantity: D(1) }], '2026-10-06')).toEqual([])
    const issues = validateContractRequest(
      { ...base, endOn: '2026-09-01', directBilling: true, measurementCriteria: ' ', secondSupplierId: 's', supplierCndValidUntil: '2026-10-01' },
      [{ quantity: D(1) }],
      '2026-10-06',
    ).map((i) => i.field)
    expect(issues).toEqual(['endOn', 'secondSupplierId', 'directBillingMaterials', 'measurementCriteria', 'supplier'])
    // Adiantamento: exige a data e não passa do total do contrato
    const adv = (advanceAmount: string, advanceOn: string | null) =>
      validateContractRequest({ ...base, advanceAmount, advanceOn, totalAmount: '1000.0000' }, [{ quantity: D(1) }], '2026-10-06').map((i) => i.message)
    expect(adv('500', '2026-10-10')).toEqual([])
    expect(adv('1000.01', null)).toEqual(['O adiantamento não pode passar do total do contrato.', 'Informe a data do adiantamento.'])
  })

  it('número da solicitação: maior existente + 1 (não a contagem)', () => {
    expect(nextContractCode('2041', [])).toBe('SC-2041-001')
    // Com um número faltando na sequência, a contagem repetiria o SC-2041-003
    expect(nextContractCode('2041', ['SC-2041-001', 'SC-2041-003'])).toBe('SC-2041-004')
  })
})
