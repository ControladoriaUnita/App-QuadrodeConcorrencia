import type { PaymentStatus } from '@shared/contracts'
import type { Tone } from '@/components/ui'

export const PAYMENT_STATUS: Record<PaymentStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Rascunho', tone: 'neutral' },
  submitted: { label: 'Em aprovação', tone: 'warning' },
  approved: { label: 'Aprovado', tone: 'success' },
  rejected: { label: 'Reprovado', tone: 'error' },
  cancelled: { label: 'Cancelado', tone: 'neutral' },
}
