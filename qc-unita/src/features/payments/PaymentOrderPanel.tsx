/**
 * Situação do GP no UAU, lida na hora: a ordem de compra (OC), quanto dela falta entregar por insumo e
 * os processos em que o UAU a dividiu, com nota e pagamento. Só consulta.
 */
import { RefreshCw } from 'lucide-react'
import { Alert, Badge, Button, Skeleton } from '@/components/ui'
import { cn } from '@/utils/cn'
import { EMPTY, formatBRL, formatDate, formatQuantity } from '@/utils/format'
import { usePaymentOrder } from './api'
import { DELIVERY_STATUS, INSTALLMENT_STATUS } from './status'

const th = 'border-b border-border bg-ink-50 px-3 py-2 text-right text-xs font-semibold text-text-muted whitespace-nowrap'
const td = 'border-b border-border px-3 py-2 text-right align-top'

export function PaymentOrderPanel({ paymentId }: { paymentId: string }) {
  const q = usePaymentOrder(paymentId)
  const o = q.data
  const tracked = o && o.delivery !== 'missing' && o.delivery !== 'untracked'
  return (
    <section aria-label="Situação no UAU" className="grid gap-3 rounded-card border border-border p-3">
      <header className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold">Situação no UAU</h4>
        {o && <Badge tone={DELIVERY_STATUS[o.delivery].tone}>{DELIVERY_STATUS[o.delivery].label}</Badge>}
        {o?.orderNumber && <span className="text-sm text-text-muted">Ordem de compra nº {o.orderNumber}</span>}
        {tracked && <span className="text-sm">Saldo da OC: <strong>{formatBRL(o.pendingAmount)}</strong></span>}
        <Button size="sm" variant="ghost" className="ml-auto" icon={<RefreshCw className="size-4" />} loading={q.isFetching} onClick={() => q.refetch()}>Atualizar</Button>
      </header>
      {q.isLoading && <Skeleton className="h-16" />}
      {q.error && <Alert tone="error" title={(q.error as Error).message} />}
      {o?.delivery === 'missing' && <p className="text-sm text-text-muted">O UAU não devolveu este processo. Confira se ele foi excluído lá.</p>}
      {o?.delivery === 'untracked' && <p className="text-sm text-text-muted">Este GP não controla estoque nem acompanha entrega, então o UAU não guarda saldo a entregar.</p>}
      {tracked && (
        <div className="overflow-auto">
          <table className="tabular w-full border-separate border-spacing-0 text-sm" aria-label="Saldo da ordem de compra">
            <thead>
              <tr>
                <th className={cn(th, 'text-left')}>Insumo</th>
                {['Pedido', 'Entregue', 'Saldo da OC', 'Saldo (R$)'].map((h) => <th key={h} className={th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {o.items.map((i) => (
                <tr key={i.code}>
                  <td className={cn(td, 'text-left')}><span className="font-medium">{i.code}</span> {i.description}</td>
                  <td className={td}>{formatQuantity(i.ordered)} {i.unit}</td>
                  <td className={td}>{formatQuantity(i.delivered)} {i.unit}</td>
                  <td className={cn(td, 'font-medium')}>{formatQuantity(i.pending)} {i.unit}</td>
                  <td className={td}>{formatBRL(i.pendingAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!!o?.processes.length && (
        <ul className="grid gap-1 text-sm" aria-label="Processos da ordem de compra">
          {o.processes.flatMap((p) => p.installments.map((x, k) => (
            <li key={`${p.number}-${k}`} className="flex flex-wrap items-center gap-x-3">
              <span className="font-medium">Processo nº {p.number}</span>
              {tracked && <span className="text-text-muted">{p.pending ? 'a entregar' : 'entregue'}</span>}
              <span>{formatBRL(x.amount)}</span>
              <span className="text-text-muted">vence {x.dueOn ? formatDate(x.dueOn) : EMPTY}{x.invoice ? ` · nota ${x.invoice}` : ''}</span>
              <Badge tone={INSTALLMENT_STATUS[x.status].tone}>{INSTALLMENT_STATUS[x.status].label}</Badge>
            </li>
          )))}
        </ul>
      )}
    </section>
  )
}
