import type { BudgetLineUsageDTO } from '@shared/contracts'
import { formatBRL, formatPercent, formatQuantity } from '@/utils/format'

type Usage = BudgetLineUsageDTO['usage'][number]

/** Selo de quem comprometeu a linha; no AP de um QC o % já está no selo do QC */
export const usageLabel = (u: Usage) => (u.fromQc ? u.competitionCode : `${u.competitionCode} · ${formatPercent(u.share, 0)}`)

export function usageTitle(u: Usage, unit: string) {
  if (u.fromQc) {
    const over = Number(u.budgetValue) > 0 ? `; ${formatBRL(u.budgetValue)} além dela` : ''
    return `Assistente de pagamento · ${formatBRL(u.fromQc.amount)} na verba já comprometida pelo ${u.fromQc.code}${over}`
  }
  return `${u.category === 'payment' ? 'Assistente de pagamento · ' : ''}${formatQuantity(u.quantity)} ${unit} · verba ${formatBRL(u.budgetValue)}`
}
