/**
 * Acordo corporativo (UAU) na obra: a verba amarrada fica reservada nas linhas do orçamento e os GPs
 * do acordo abatem dela. O acordo não tem quantidade prevista: o saldo é só em R$.
 */
import { Decimal } from '../decimal'

export const agreementCode = (number: number) => `AC-${number}`

/** Um insumo do acordo pode usar várias linhas do orçamento, e uma linha pode atender a vários insumos dele */
export const agreementKey = (code: string, lineKey: string) => `${code.trim().toUpperCase()}|${lineKey}`

export interface AgreementTerms {
  startsOn: string | null
  endsOn: string | null
  /** Ativo e confirmado no UAU */
  active: boolean
  excludedWorks: string[]
}

/** Por que a obra não pode usar o acordo hoje (null = vigente) */
export function agreementBlock(a: AgreementTerms, workCode: string, today: string): string | null {
  if (a.excludedWorks.some((w) => w.trim().toUpperCase() === workCode.trim().toUpperCase())) return 'Obra excluída do acordo no UAU'
  if (!a.active) return 'Inativo ou sem confirmação no UAU'
  if (a.startsOn && today < a.startsOn) return 'Ainda não começou'
  if (a.endsOn && today > a.endsOn) return 'Vencido'
  return null
}

const ACTIVE = ['draft', 'submitted', 'approved']

/** R$ já lançado em GPs do acordo, por insumo do acordo e linha do orçamento (agreementKey) */
export function agreementUsed(payments: { id: string; agreementId: string | null; status: string; items: { code: string; lineKey: string; amount: string }[] }[], agreementId: string, exceptId?: string) {
  const out = new Map<string, Decimal>()
  for (const p of payments) {
    if (p.agreementId !== agreementId || p.id === exceptId || !ACTIVE.includes(p.status)) continue
    for (const i of p.items) {
      const key = agreementKey(i.code, i.lineKey)
      out.set(key, (out.get(key) ?? Decimal.ZERO).plus(i.amount))
    }
  }
  return out
}

/** O que o item do GP passa do acordo (não trava: o GP sempre vai para a alçada, que precisa ver isto) */
export function agreementWarnings(item: { quantity: string; amount: string }, line: { unitPrice: string; amount: string; used: string } | undefined): string[] {
  if (!line) return ['Linha sem verba amarrada ao acordo.']
  const left = Decimal.from(line.amount).minus(line.used)
  // 1 centavo de arredondamento
  const limit = Decimal.from(item.quantity || '0').times(line.unitPrice).round(2).plus('0.01')
  return [
    Decimal.from(item.amount || '0').gt(left) && 'Passa da verba amarrada ao acordo.',
    Decimal.from(item.amount || '0').gt(limit) && 'Acima do preço do acordo.',
  ].filter((m): m is string => !!m)
}
