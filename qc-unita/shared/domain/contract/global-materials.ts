/**
 * Linha de "Materiais globais" da Solicitação de Contrato.
 *
 * Padrão para solicitações com % de material definido no QC: em cada linha, o valor de material é
 * a média ponderada entre o % de material do item e o valor total daquela linha (total × % material).
 * A linha de materiais globais soma esses valores ponderados; o restante de cada linha é serviço.
 * O total do contrato não muda: a linha só separa a parte de material.
 * Os IPs da linha vêm dos vínculos dos itens de origem, na proporção da quantidade de cada vínculo.
 */
import { Decimal } from '../decimal'

const SCALE = 4

/** Insumo do UAU que recebe a parte de material dos contratos globais ("Materiais para contratos globais", VB) */
export const GLOBAL_MATERIAL = { code: 'IM07922', description: 'Materiais para contratos globais', unit: 'VB' } as const

export interface GlobalMaterialItem {
  id: string
  totalPrice: Decimal | string
  pctMaterial: Decimal | string
  quantity: Decimal | string
  allocations: { packageCode: string | null; quantity: Decimal | string }[]
}

export interface GlobalMaterials {
  /** Σ (total da linha × % material) */
  total: Decimal
  /** Valor de material de cada linha (só as com % > 0) */
  byItem: Map<string, Decimal>
  /** Total da solicitação menos os materiais globais */
  service: Decimal
  /** Materiais globais por IP (vínculo de planejamento), maior primeiro */
  byPackage: { packageCode: string | null; amount: Decimal }[]
}

export function globalMaterials(items: GlobalMaterialItem[]): GlobalMaterials {
  const byItem = new Map<string, Decimal>()
  const pkg = new Map<string | null, Decimal>()
  for (const i of items) {
    const pct = Decimal.from(i.pctMaterial)
    if (!pct.isPositive()) continue
    const value = Decimal.from(i.totalPrice).times(pct).round(SCALE)
    if (value.isZero()) continue
    byItem.set(i.id, value)
    const qty = Decimal.from(i.quantity)
    const allocs = i.allocations.filter((a) => !Decimal.from(a.quantity).isZero())
    if (!allocs.length || qty.isZero()) {
      pkg.set(null, (pkg.get(null) ?? Decimal.ZERO).plus(value))
      continue
    }
    // Rateio pela quantidade de cada vínculo; o último fica com a sobra do arredondamento
    let rest = value
    allocs.forEach((a, k) => {
      const part = k === allocs.length - 1 ? rest : value.times(a.quantity).div(qty, SCALE)
      rest = rest.minus(part)
      pkg.set(a.packageCode, (pkg.get(a.packageCode) ?? Decimal.ZERO).plus(part))
    })
  }
  const total = Decimal.sum([...byItem.values()])
  const contract = Decimal.sum(items.map((i) => Decimal.from(i.totalPrice)))
  return {
    total,
    byItem,
    service: contract.minus(total),
    byPackage: [...pkg.entries()].map(([packageCode, amount]) => ({ packageCode, amount })).sort((a, b) => b.amount.compare(a.amount)),
  }
}

export interface ContractLineForErp {
  code: string
  description?: string
  kind: 'service' | 'material'
  unit?: string
  quantity: string
  unitPrice: string
  totalPrice: string
  pctMaterial: string
  /** Retenção técnica do serviço (0 a 1); incide no que fica no item, sem a parte de material */
  pctRetention?: string
  links: { planningCode: string; amount: string }[]
}

/**
 * Itens do contrato para o UAU com a linha de material dos contratos globais: em cada item com %
 * de material, a parte de material (total × %) sai do item (preço unitário e vínculos menores) e vai
 * para uma linha IM07922 (1 VB). Os vínculos da linha de material são o que saiu de cada IP, então o
 * total do contrato e o total vinculado a cada IP não mudam. Sem % de material, os itens vão como estão.
 */
export function withGlobalMaterialLine(items: ContractLineForErp[]): Omit<ContractLineForErp, 'totalPrice' | 'pctMaterial'>[] {
  const strip = ({ totalPrice: _t, pctMaterial: _p, ...rest }: ContractLineForErp) => rest
  let material = Decimal.ZERO
  const materialLinks = new Map<string, Decimal>()
  const out = items.map((i) => {
    const pct = Decimal.from(i.pctMaterial)
    const qty = Decimal.from(i.quantity)
    const total = Decimal.from(i.totalPrice)
    if (!pct.isPositive() || qty.isZero() || total.isZero()) return strip(i)
    const unitPrice = total.minus(total.times(pct)).div(qty, 4)
    const service = qty.times(unitPrice).round(2)
    const part = total.minus(service)
    if (!part.isPositive()) return strip(i)
    material = material.plus(part)
    // Vínculos do serviço na mesma proporção; item todo vinculado fecha exatamente no novo total
    const linked = Decimal.sum(i.links.map((l) => l.amount))
    const scaled = i.links.map((l) => Decimal.from(l.amount).times(service).div(total, 2))
    const target = linked.gte(total) ? service : Decimal.min(Decimal.sum(scaled), service)
    if (scaled.length) scaled[scaled.length - 1] = scaled[scaled.length - 1]!.plus(target.minus(Decimal.sum(scaled)))
    i.links.forEach((l, k) => {
      const ip = l.planningCode
      materialLinks.set(ip, (materialLinks.get(ip) ?? Decimal.ZERO).plus(Decimal.from(l.amount).minus(scaled[k]!)))
    })
    return { ...strip(i), unitPrice: unitPrice.toFixed(4), links: i.links.map((l, k) => ({ ...l, amount: scaled[k]!.toFixed(2) })).filter((l) => Decimal.from(l.amount).isPositive()) }
  })
  if (!material.isPositive()) return out
  return [
    ...out,
    {
      code: GLOBAL_MATERIAL.code,
      description: GLOBAL_MATERIAL.description,
      kind: 'material',
      unit: GLOBAL_MATERIAL.unit,
      quantity: '1',
      unitPrice: material.toFixed(2),
      links: [...materialLinks].filter(([, a]) => a.isPositive()).map(([planningCode, a]) => ({ planningCode, amount: a.toFixed(2) })),
    },
  ]
}
