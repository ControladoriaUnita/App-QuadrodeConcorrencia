/** Faixa com o 1º envio do QC para aprovação, na aba final do QC (contrato ou pagamentos) */
import type { ReactNode } from 'react'
import { Send, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui'

export interface QcSubmitAction {
  can: boolean
  pending: boolean
  /** Pendências do mapa (o envio é recusado enquanto houver) */
  issues: number
  onSubmit: () => void
}

export function QcSubmitBar({ action, children }: { action: QcSubmitAction; children: ReactNode }) {
  if (!action.can) return null
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-card border border-primary/30 bg-primary-soft/40 px-4 py-2.5">
      <ShieldCheck className="size-5 shrink-0 text-primary" aria-hidden />
      <p className="min-w-0 flex-1 text-sm text-ink-700">
        <span className="font-semibold text-text">Mapa montado? Envie o QC para aprovação por aqui.</span>{' '}
        {children}
        {action.issues > 0 && <span className="text-warning"> · {action.issues} pendência(s) no QC</span>}
      </p>
      <Button variant="primary" icon={<Send className="size-4" />} loading={action.pending} onClick={action.onSubmit}>
        Enviar QC para aprovação
      </Button>
    </div>
  )
}
