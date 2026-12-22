/**
 * Regras do link de cotação (portal do fornecedor, sem login).
 *
 *  - O link vale até o fim da data limite (23:59:59 de Brasília) que o comprador definiu.
 *  - O fornecedor só altera a cotação enquanto a revisão corrente do QC está em rascunho e ele
 *    ainda participa dela; depois disso o link mostra o que foi enviado, só para leitura.
 *  - Ao enviar, cada insumo precisa de um unitário OU da marcação "Não possuo" (nunca os dois).
 *  - Quem cota ao menos um insumo também precisa das condições comerciais e do arquivo da proposta.
 */
import type { QuoteInviteStatus, QuotePortalTermsDTO, RevisionStatus } from '../../contracts'
import { Decimal } from '../decimal'
import { lineTotal } from '../competition/best-condition'

/** Brasília não tem horário de verão desde 2019: fim do dia = 23:59:59.999 em -03:00 */
export function deadlineEnd(deadline: string): Date {
  return new Date(`${deadline}T23:59:59.999-03:00`)
}

export function beforeDeadline(deadline: string, now: Date): boolean {
  return now.getTime() <= deadlineEnd(deadline).getTime()
}

/** Data de hoje em Brasília (aaaa-mm-dd), para validar a data limite escolhida pelo comprador */
export function todayInBrasilia(now: Date): string {
  return new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 10)
}

export interface PortalLockInput {
  deadline: string
  revisionStatus: RevisionStatus
  /** O fornecedor ainda participa da revisão corrente */
  inRevision: boolean
  now: Date
}

/** null = pode alterar; senão, o motivo mostrado ao fornecedor */
export function portalLockReason(i: PortalLockInput): string | null {
  if (!i.inRevision) return 'Sua empresa não participa mais desta concorrência.'
  if (i.revisionStatus !== 'draft') return 'A concorrência já está em análise pela Unità. Não é mais possível alterar a cotação.'
  if (!beforeDeadline(i.deadline, i.now)) return `O prazo para enviar a cotação terminou em ${i.deadline.split('-').reverse().join('/')}.`
  return null
}

export function inviteStatus(i: { deadline: string; verifiedAt: string | null; submittedAt: string | null }, now: Date): QuoteInviteStatus {
  if (i.submittedAt) return 'submitted'
  if (!beforeDeadline(i.deadline, now)) return 'expired'
  return i.verifiedAt ? 'opened' : 'sent'
}

export function maskEmail(email: string): string {
  const [user, domain] = email.split('@')
  if (!user || !domain) return email
  return `${user.slice(0, 2)}${'•'.repeat(Math.max(1, user.length - 2))}@${domain}`
}

export interface QuoteLine {
  itemId: string
  unitPrice: string | null
  unavailable: boolean
}

/** Erros da cotação enviada (vazio = pode gravar). itemIds = insumos do mapa, na ordem. */
export function quoteSubmissionErrors(itemIds: string[], lines: QuoteLine[]): string[] {
  const errors: string[] = []
  const known = new Set(itemIds)
  const byItem = new Map<string, QuoteLine>()
  for (const l of lines) {
    if (!known.has(l.itemId)) {
      errors.push('A cotação tem um insumo que não está mais na concorrência. Recarregue a página.')
      return errors
    }
    byItem.set(l.itemId, l)
  }
  let missing = 0
  let both = 0
  for (const id of itemIds) {
    const l = byItem.get(id)
    const hasPrice = !!l?.unitPrice && l.unitPrice.trim() !== ''
    if (l?.unavailable && hasPrice) both++
    else if (!l?.unavailable && !hasPrice) missing++
  }
  if (both) errors.push(`${both} insumo(s) com preço e "Não possuo" ao mesmo tempo. Escolha um dos dois.`)
  if (missing) errors.push(`Falta o preço de ${missing} insumo(s). Informe o unitário ou marque "Não possuo".`)
  return errors
}

/** Condições comerciais obrigatórias no envio (as observações gerais são livres) */
export const REQUIRED_TERMS = {
  deliveryTerms: 'Prazo de execução',
  paymentTerms: 'Condição de pagamento',
  readjustmentTerms: 'Forma de reajuste',
  proposalRef: 'Nº da proposta',
  proposalValidUntil: 'Validade da proposta',
} as const satisfies Partial<Record<keyof QuotePortalTermsDTO, string>>

/** Quem marcou "Não possuo" em tudo está recusando a cotação: não tem proposta para anexar */
export const hasOffer = (lines: QuoteLine[]) => lines.some((l) => !l.unavailable)

/** O que falta além dos preços: condições comerciais e o arquivo da proposta (vazio = pode gravar) */
export function proposalErrors(lines: QuoteLine[], terms: Partial<Record<keyof QuotePortalTermsDTO, string | null>>, attachments: number): string[] {
  if (!hasOffer(lines)) return []
  const missing = (Object.keys(REQUIRED_TERMS) as (keyof typeof REQUIRED_TERMS)[]).filter((k) => !terms[k]?.trim()).map((k) => REQUIRED_TERMS[k])
  return [
    ...(missing.length ? [`Preencha as condições comerciais: ${missing.join(', ')}.`] : []),
    ...(attachments ? [] : ['Anexe o arquivo da proposta.']),
  ]
}

/** Total da proposta: Σ unitário × quantidade dos insumos cotados (mesma conta do mapa) */
export function quoteTotal(items: { id: string; quantity: string }[], lines: QuoteLine[]): Decimal {
  const qty = new Map(items.map((i) => [i.id, i.quantity]))
  return Decimal.sum(
    lines.filter((l) => !l.unavailable && l.unitPrice).map((l) => lineTotal(Decimal.from(l.unitPrice!), Decimal.from(qty.get(l.itemId) ?? '0'))),
  )
}
