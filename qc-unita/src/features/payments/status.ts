import type { PaymentOrderDTO, PaymentStatus } from '@shared/contracts'
import type { Tone } from '@/components/ui'

export const PAYMENT_STATUS: Record<PaymentStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Rascunho', tone: 'neutral' },
  submitted: { label: 'Em aprovação', tone: 'warning' },
  approved: { label: 'Aprovado', tone: 'success' },
  rejected: { label: 'Reprovado', tone: 'error' },
  cancelled: { label: 'Cancelado', tone: 'neutral' },
}

/** Situação real no UAU, pela entrega da OC */
export const DELIVERY_STATUS: Record<PaymentOrderDTO['delivery'], { label: string; tone: Tone }> = {
  waiting: { label: 'Aguardando entrega', tone: 'warning' },
  partial: { label: 'Entregue em parte', tone: 'warning' },
  done: { label: 'Entregue', tone: 'success' },
  untracked: { label: 'Sem controle de entrega', tone: 'neutral' },
  missing: { label: 'Não encontrado no UAU', tone: 'error' },
}

export const INSTALLMENT_STATUS: Record<PaymentOrderDTO['processes'][number]['installments'][number]['status'], { label: string; tone: Tone }> = {
  open: { label: 'A pagar', tone: 'neutral' },
  issuing: { label: 'Em emissão', tone: 'warning' },
  bank: { label: 'Emitido ao banco', tone: 'warning' },
  paid: { label: 'Pago', tone: 'success' },
}
