/**
 * QC de material: o quadro aprovado vira um saldo de compra (por fornecedor e insumo) e cada AP
 * gerado abate dele, em vez de virar contrato.
 */
import { buildChosenContractDrafts, buildContractDraft, hasChosenQuotation } from '../contract/contract-request'
import type { QcMap, QcMapSource } from '../competition/qc-map'
import { Decimal } from '../decimal'
import { rebalance } from '../planning/links'

export interface PurchaseItem {
  /** Código + descrição: o id do insumo muda a cada revisão do QC, e o saldo atravessa as revisões */
  key: string
  code: string
  description: string
  unit: string
  quantity: Decimal
  unitPrice: Decimal
  /** Linhas do orçamento de onde o insumo vem, com o IP e a verba (peso do rateio) */
  lines: { lineKey: string; packageCode: string | null; manual: boolean; weight: Decimal }[]
}

export interface PurchaseRow {
  qcKey: string
  lineKey: string
  code: string
  description: string
  unit: string
  packageCode: string | null
  quantity: string
  amount: string
}

type Amounts = Map<string, { quantity: Decimal; amount: Decimal }>

export function purchasesOf(source: QcMapSource, map: QcMap): { supplierId: string; items: PurchaseItem[] }[] {
  const winner = source.suppliers.some((s) => s.supplierId === source.revision.winnerSupplierId)
  const drafts = hasChosenQuotation(source) ? buildChosenContractDrafts(source, map) : winner ? [buildContractDraft(source, map)] : []
  const raw = new Map(source.items.map((i) => [i.id, i]))
  return drafts
    .filter((d) => d.items.length)
    .map((d) => {
      const items = new Map<string, PurchaseItem>()
      for (const i of d.items) {
        const { referenceIds, planningCode } = raw.get(i.competitionItemId)!
        const links = source.links.filter((l) => referenceIds.includes(l.referenceId))
        const lines = links.map((l) => ({ lineKey: l.lineKey ?? '', packageCode: planningCode ?? l.packageCode, manual: !!planningCode, weight: Decimal.max(Decimal.ZERO, Decimal.from(l.budgetValue)) }))
        if (!lines.length) lines.push({ lineKey: '', packageCode: planningCode, manual: true, weight: Decimal.ZERO })
        const key = `${i.code}|${i.description}`
        const same = items.get(key)
        if (!same) {
          items.set(key, { key, code: i.code, description: i.description, unit: i.unit, quantity: i.quantity, unitPrice: i.unitPrice, lines })
          continue
        }
        // Mesmo insumo em duas linhas do mapa: soma, com o preço médio
        const quantity = same.quantity.plus(i.quantity)
        same.unitPrice = same.quantity.times(same.unitPrice).plus(i.totalPrice).div(quantity, 4)
        same.quantity = quantity
        same.lines.push(...lines)
      }
      return { supplierId: d.supplierId, items: [...items.values()] }
    })
}

/** Quantidade e valor por insumo do QC */
export function amountsByKey(rows: { qcKey?: string | null; quantity: string; amount: string }[]): Amounts {
  const out: Amounts = new Map()
  for (const r of rows) {
    if (!r.qcKey) continue
    const e = out.get(r.qcKey) ?? { quantity: Decimal.ZERO, amount: Decimal.ZERO }
    out.set(r.qcKey, { quantity: e.quantity.plus(r.quantity), amount: e.amount.plus(r.amount) })
  }
  return out
}

/** Linhas do AP para um insumo do QC: quantidade e valor rateados pela verba de cada linha do orçamento */
export function purchaseRows(item: PurchaseItem, quantity: Decimal, amount: Decimal, currentIp: Map<string, string | null>): PurchaseRow[] {
  const weights = item.lines.map((l) => l.weight)
  const quantities = rebalance(weights, quantity)
  const amounts = rebalance(weights, amount)
  let exact = Decimal.ZERO
  let rounded = Decimal.ZERO
  return item.lines
    .map((l, k) => {
      // Centavos pelo acumulado: a soma das linhas fecha com o valor do insumo
      exact = exact.plus(amounts[k]!)
      const value = exact.round(2).minus(rounded)
      rounded = rounded.plus(value)
      return {
        qcKey: item.key, lineKey: l.lineKey, code: item.code, description: item.description, unit: item.unit,
        packageCode: l.manual ? l.packageCode : (currentIp.get(l.lineKey) ?? l.packageCode),
        quantity: quantities[k]!.toDb(), amount: value.toDb(),
      }
    })
    .filter((r, _, all) => all.length === 1 || Decimal.from(r.quantity).isPositive() || Decimal.from(r.amount).isPositive())
}

/** O AP cabe no que o QC aprovou? (quantidade no saldo e preço até o aprovado, com 1 centavo de arredondamento) */
export function withinPurchase(items: PurchaseItem[], ap: Amounts, used: Amounts): boolean {
  const byKey = new Map(items.map((i) => [i.key, i]))
  return [...ap].every(([key, a]) => {
    const i = byKey.get(key)
    if (!i) return false
    const total = a.quantity.plus(used.get(key)?.quantity ?? Decimal.ZERO)
    return !total.gt(i.quantity) && !a.amount.gt(a.quantity.times(i.unitPrice).round(2).plus('0.01'))
  })
}
