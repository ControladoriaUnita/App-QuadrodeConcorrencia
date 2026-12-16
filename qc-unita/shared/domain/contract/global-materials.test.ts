import { describe, expect, it } from 'vitest'
import { globalMaterials, withGlobalMaterialLine } from './global-materials'

describe('Materiais globais da solicitação', () => {
  it('soma, linha a linha, o total × % material; o total do contrato não muda', () => {
    const g = globalMaterials([
      { id: 'a', totalPrice: '1000.0000', pctMaterial: '0.3', quantity: '10', allocations: [{ packageCode: 'IP01', quantity: '6' }, { packageCode: 'IP02', quantity: '4' }] },
      { id: 'b', totalPrice: '500.0000', pctMaterial: '0.5', quantity: '5', allocations: [{ packageCode: 'IP02', quantity: '5' }] },
      { id: 'c', totalPrice: '200.0000', pctMaterial: '0', quantity: '1', allocations: [] },
    ])
    expect(g.total.toDb()).toBe('550.0000')
    expect(g.service.toDb()).toBe('1150.0000')
    expect([...g.byItem.keys()]).toEqual(['a', 'b'])
    expect(g.byItem.get('a')!.toDb()).toBe('300.0000')
    // IP01 = 300 × 6/10; IP02 = 300 × 4/10 + 250
    expect(g.byPackage.map((p) => [p.packageCode, p.amount.toDb()])).toEqual([['IP02', '370.0000'], ['IP01', '180.0000']])
  })

  it('sem % de material não há linha (total zero)', () => {
    const g = globalMaterials([{ id: 'a', totalPrice: '100', pctMaterial: '0', quantity: '1', allocations: [] }])
    expect(g.total.isZero()).toBe(true)
    expect(g.byPackage).toEqual([])
  })

  it('item sem vínculo entra como "sem IP" e o rateio fecha no valor do item', () => {
    const g = globalMaterials([
      { id: 'a', totalPrice: '100.0000', pctMaterial: '1', quantity: '3', allocations: [{ packageCode: 'IP01', quantity: '1' }, { packageCode: 'IP02', quantity: '1' }, { packageCode: 'IP03', quantity: '1' }] },
      { id: 'b', totalPrice: '10.0000', pctMaterial: '0.1', quantity: '1', allocations: [] },
    ])
    const sum = g.byPackage.reduce((s, p) => s + Number(p.amount.toDb()), 0)
    expect(sum).toBeCloseTo(101, 4)
    expect(g.byPackage.find((p) => p.packageCode === null)!.amount.toDb()).toBe('1.0000')
  })
})

describe('Linha de material dos contratos globais no envio ao UAU (IM07922)', () => {
  const line = (o: Partial<Parameters<typeof withGlobalMaterialLine>[0][number]>) => ({
    code: 'IS00001', kind: 'service' as const, quantity: '10', unitPrice: '100', totalPrice: '1000', pctMaterial: '0', links: [], ...o,
  })
  const total = (xs: ReturnType<typeof withGlobalMaterialLine>) => xs.reduce((s, i) => s + Number(i.quantity) * Number(i.unitPrice), 0)
  const byIp = (xs: ReturnType<typeof withGlobalMaterialLine>) => {
    const m = new Map<string, number>()
    for (const i of xs) for (const l of i.links) m.set(l.planningCode, Math.round(((m.get(l.planningCode) ?? 0) + Number(l.amount)) * 100) / 100)
    return m
  }

  it('sem % de material os itens vão como estão, sem linha IM07922', () => {
    const out = withGlobalMaterialLine([line({ links: [{ planningCode: 'IP01', amount: '1000' }] })])
    expect(out).toEqual([{ code: 'IS00001', kind: 'service', quantity: '10', unitPrice: '100', links: [{ planningCode: 'IP01', amount: '1000' }] }])
  })

  it('a parte de material sai do item e vai na linha IM07922 (1 VB); total e vínculo por IP não mudam', () => {
    const items = [
      line({ links: [{ planningCode: 'IP01', amount: '600' }, { planningCode: 'IP02', amount: '400' }], pctMaterial: '0.3' }),
      line({ code: 'IS00002', quantity: '3', unitPrice: '33.3333', totalPrice: '100', pctMaterial: '0.25', links: [{ planningCode: 'IP02', amount: '100' }] }),
      line({ code: 'IS00003', quantity: '1', unitPrice: '50', totalPrice: '50', links: [] }),
    ]
    const out = withGlobalMaterialLine(items)
    const mat = out.at(-1)!
    expect(mat).toMatchObject({ code: 'IM07922', kind: 'material', quantity: '1' })
    expect(out[0]).toMatchObject({ unitPrice: '70.0000', links: [{ planningCode: 'IP01', amount: '420.00' }, { planningCode: 'IP02', amount: '280.00' }] })
    expect(Number(mat.unitPrice)).toBeCloseTo(300 + 25, 2)
    expect(total(out)).toBeCloseTo(1150, 2)
    expect(byIp(out)).toEqual(new Map([['IP01', 600], ['IP02', 500]]))
    // vínculos do serviço nunca passam do novo total do item
    for (const i of out) expect(i.links.reduce((s, l) => s + Number(l.amount), 0)).toBeLessThanOrEqual(Number(i.quantity) * Number(i.unitPrice) + 0.005)
  })

  it('parte do item sem IP continua sem vínculo na linha de material', () => {
    const out = withGlobalMaterialLine([line({ pctMaterial: '0.5', links: [{ planningCode: 'IP01', amount: '400' }] })])
    expect(out.at(-1)!.links).toEqual([{ planningCode: 'IP01', amount: '200.00' }])
    expect(out[0]!.links).toEqual([{ planningCode: 'IP01', amount: '200.00' }])
  })
})
