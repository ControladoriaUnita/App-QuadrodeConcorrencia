/**
 * Assistente de Pagamentos: processo de pagamento da obra, ligado a linhas do orçamento.
 *
 *   draft ──submit──▶ submitted ──etapas do fluxo "payment"──▶ approved ──Enviar ao UAU──▶ (nº do processo)
 *                                                         └──▶ rejected
 *
 * Cada item consome, em R$, a verba de uma linha do orçamento vigente (com o IP da linha). Passar do
 * saldo da linha é permitido e sinalizado. As parcelas somam o total dos itens.
 */
import { Decimal } from '../decimal'

export type PaymentKind = 'general' | 'planned' | 'asset' | 'site_cash'

/** Tipo escolhido pela obra → TipoProcesso e TipoItem do ProcessoPagamento/GerarProcesso */
export const PAYMENT_KIND: Record<PaymentKind, { label: string; processType: number; itemType: number }> = {
  general: { label: 'Composições e insumos', processType: 1, itemType: 0 },
  planned: { label: 'Insumos planejados', processType: 1, itemType: 1 },
  asset: { label: 'Patrimônio vinculado ao planejamento', processType: 11, itemType: 0 },
  site_cash: { label: 'Adiantamento de caixa de obra', processType: 13, itemType: 0 },
}

/** Espécie da nota fiscal no UAU */
export const INVOICE_KINDS = { NF: 'Nota fiscal', CT: 'Conhecimento de transporte', RE: 'Recibo', CF: 'Cupom fiscal', OU: 'Outros' } as const
export type InvoiceKind = keyof typeof INVOICE_KINDS
/** Tipo da nota no UAU: 0 estadual, 1 municipal, 2 mista */
export const INVOICE_SCOPES = { state: 'Estadual (produto)', city: 'Municipal (serviço)', mixed: 'Mista' } as const
export type InvoiceScope = keyof typeof INVOICE_SCOPES
export const INVOICE_SCOPE_CODE: Record<InvoiceScope, number> = { state: 0, city: 1, mixed: 2 }

export const paymentCode = (number: number) => `AP-${String(number).padStart(3, '0')}`

export interface PaymentLike {
  supplierId: string | null
  controlStock: boolean
  trackDelivery: boolean
  deliveryOn: string | null
  items: { code: string; amount: string; quantity: string }[]
  installments: { dueOn: string; amount: string }[]
}

export const paymentTotal = (items: { amount: string }[]) => Decimal.sum(items.map((i) => Decimal.from(i.amount)))

export const STOCK_OR_DELIVERY = 'Escolha só um: controlar estoque ou acompanhar entrega.'

/** Pendências que impedem o envio para aprovação */
export function paymentIssues(p: PaymentLike): string[] {
  const total = paymentTotal(p.items)
  const parcels = Decimal.sum(p.installments.map((i) => Decimal.from(i.amount)))
  return [
    !p.supplierId && 'Escolha o fornecedor.',
    !p.items.length && 'Inclua ao menos um item.',
    ...p.items.filter((i) => !Decimal.from(i.amount).isPositive()).map((i) => `Informe o valor do item ${i.code}.`),
    ...p.items.filter((i) => !Decimal.from(i.quantity).isPositive()).map((i) => `Informe a quantidade do item ${i.code}.`),
    !p.installments.length && 'Inclua ao menos uma parcela.',
    ...p.installments.filter((i) => !Decimal.from(i.amount).isPositive()).map((i) => `A parcela de ${i.dueOn.split('-').reverse().join('/')} está sem valor.`),
    p.installments.length > 0 && !parcels.eq(total) && `As parcelas somam ${parcels.toFixed(2)} e os itens ${total.toFixed(2)}: os dois precisam fechar.`,
    p.controlStock && p.trackDelivery && STOCK_OR_DELIVERY,
    // O UAU recusa o processo sem DataPrevisaoEntrega, mesmo sem acompanhar entrega
    !p.deliveryOn && 'Informe a data prevista de entrega.',
  ].filter((m): m is string => !!m)
}
