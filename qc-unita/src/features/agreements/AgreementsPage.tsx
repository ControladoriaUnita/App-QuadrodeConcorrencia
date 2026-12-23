/**
 * Acordos corporativos da obra: os acordos vigentes do UAU, a verba do orçamento amarrada
 * a cada um (reservada nas linhas do orçamento, com o selo AC-…) e os GPs que a consomem.
 */
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Link2, Plus } from 'lucide-react'
import type { AgreementDTO } from '@shared/contracts'
import { Decimal } from '@shared/domain/decimal'
import { Alert, Badge, Button, Card, CardHeader, EmptyState, KpiStrip, Skeleton } from '@/components/ui'
import { usePaymentOrders } from '@/features/payments/api'
import { DELIVERY_STATUS, PAYMENT_STATUS } from '@/features/payments/status'
import { workPath } from '@/features/works/currentWork'
import { useWorkModel, WorkHeader, WorkPageSkeleton } from '@/features/works/WorkHeader'
import { cn } from '@/utils/cn'
import { formatBRL, formatDate } from '@/utils/format'
import { useAgreementMutations, useAgreements } from './api'
import { LinkDialog } from './LinkDialog'

const th = 'border-b border-border bg-ink-50 px-3 py-2 text-left text-xs font-semibold text-text-muted whitespace-nowrap'
const td = 'border-b border-border px-3 py-2 align-top'
const sum = (lines: AgreementDTO['lines'], k: 'amount' | 'used') => Decimal.sum(lines.map((l) => l[k]))
const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase()

export function AgreementsPage() {
  const { workId = '' } = useParams()
  const { q, data, ov } = useWorkModel(workId)
  const list = useAgreements(workId)
  const m = useAgreementMutations(workId)
  const orders = usePaymentOrders(workId, !!list.data?.items.some((a) => a.payments.some((p) => p.erpNumber !== null)))
  const navigate = useNavigate()
  const [editing, setEditing] = useState<AgreementDTO | null>(null)
  const [showAll, setShowAll] = useState(false)

  if (q.error) return <Alert tone="error" title="Não foi possível carregar a obra">{(q.error as Error).message}</Alert>
  if (!data || !ov) return <WorkPageSkeleton />
  const every = list.data?.items ?? []
  const outside = every.filter((a) => !a.lines.length && !a.payments.length && !a.items.some((i) => i.inBudget))
  const items = showAll ? every : every.filter((a) => !outside.includes(a))
  const all = items.flatMap((a) => a.lines)
  const tied = sum(all, 'amount')
  const used = sum(all, 'used')

  return (
    <div>
      <WorkHeader section="Acordos corporativos" data={data} ov={ov} strip={false} />
      <KpiStrip
        className="mb-3"
        items={[
          { label: 'Acordos da obra', value: String(items.length), hint: `${items.filter((a) => !a.block).length} vigente(s)` },
          { label: 'Verba amarrada', value: formatBRL(tied) },
          { label: 'Em processos (GP)', value: formatBRL(used) },
          { label: 'Saldo dos acordos', value: formatBRL(tied.minus(used)) },
        ]}
      />
      {list.error && <Alert tone="error" title={(list.error as Error).message} />}
      {list.data?.warning && <Alert tone="warning" title="Não deu para consultar os acordos no UAU">{list.data.warning} Aparecem só os que já têm verba amarrada.</Alert>}
      {m.createPayment.error && <Alert tone="error" title={(m.createPayment.error as Error).message} />}
      {orders.error && <Alert tone="warning" title="Não deu para consultar a situação dos GPs no UAU">{(orders.error as Error).message}</Alert>}
      {outside.length > 0 && (
        <label className="mb-3 inline-flex items-center gap-2 text-sm text-ink-700">
          <input type="checkbox" className="size-4 accent-primary" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
          Mostrar também {outside.length} acordo(s) vigente(s) sem insumo igual no orçamento
        </label>
      )}
      {list.isLoading ? (
        <Card><div className="grid gap-2 p-5" role="status" aria-label="Consultando os acordos no UAU">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9" />)}</div></Card>
      ) : !items.length && !list.error ? (
        <Card><EmptyState title="Nenhum acordo para esta obra" description="Aparecem aqui os acordos vigentes no UAU com algum insumo do orçamento da obra. Os que excluem a obra ficam de fora." /></Card>
      ) : (
        <div className="grid gap-3">
          {items.map((a) => {
            const { lines } = a
            const left = sum(lines, 'amount').minus(sum(lines, 'used'))
            return (
              <Card key={a.number} role="region" aria-label={`Acordo ${a.number}`}>
                <CardHeader
                  title={`AC-${a.number} · ${a.object}`}
                  description={`${a.supplier.name}${a.endsOn ? ` · válido até ${formatDate(a.endsOn)}` : ''} · ${a.items.length} insumo(s), ${a.items.filter((i) => i.inBudget).length} igual(is) no orçamento`}
                  actions={
                    <span className="flex flex-wrap items-center gap-1">
                      <Badge tone={a.block ? 'warning' : 'success'}>{a.block ?? 'Vigente'}</Badge>
                      {list.data?.canManage && (
                        <>
                          <Button size="sm" variant="ghost" icon={<Link2 className="size-4" />} onClick={() => { m.save.reset(); setEditing(a) }}>Amarrar verba</Button>
                          <Button
                            size="sm"
                            variant="primary"
                            icon={<Plus className="size-4" />}
                            loading={m.createPayment.isPending && m.createPayment.variables === a.number}
                            disabled={m.createPayment.isPending || !!a.block || !lines.some((l) => Decimal.from(l.amount).gt(l.used))}
                            onClick={async () => {
                              const gp = await m.createPayment.mutateAsync(a.number).catch(() => null)
                              if (gp) navigate(`${workPath.payments(workId)}?p=${gp.id}`)
                            }}
                          >
                            Gerar processo
                          </Button>
                        </>
                      )}
                    </span>
                  }
                />
                {!lines.length ? (
                  <p className="px-4 pb-4 text-sm text-text-muted">Sem verba amarrada nesta obra.</p>
                ) : (
                  <div className="overflow-auto">
                    <table className="tabular w-full border-separate border-spacing-0 text-sm" aria-label={`Verbas do acordo ${a.number}`}>
                      <thead>
                        <tr>
                          <th className={th}>Insumo do acordo</th>
                          <th className={th}>Pago pela linha do orçamento</th>
                          {['Preço do acordo', 'Verba amarrada', 'Em processos', 'Saldo'].map((h) => <th key={h} className={cn(th, 'text-right whitespace-nowrap')}>{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {lines.map((l) => {
                          const rest = Decimal.from(l.amount).minus(l.used)
                          return (
                            <tr key={l.key}>
                              <td className={td}><span className="font-medium">{l.agreementCode}</span> {l.agreementDescription}</td>
                              <td className={td}>
                                <span className="font-medium">{l.code}</span> {l.description} {!same(l.code, l.agreementCode) && <Badge tone="info">Outro insumo</Badge>}
                                <p className={cn('text-xs', l.missing ? 'text-warning' : 'text-text-muted')}>{l.missing ? 'Fora do orçamento vigente' : `${l.activityWbs} · ${l.packageCode ?? 'sem IP'}`}</p>
                              </td>
                              <td className={cn(td, 'text-right whitespace-nowrap')}>{formatBRL(l.unitPrice)} / {l.agreementUnit}</td>
                              <td className={cn(td, 'text-right whitespace-nowrap')}>{formatBRL(l.amount)}</td>
                              <td className={cn(td, 'text-right whitespace-nowrap')}>{formatBRL(l.used)}</td>
                              <td className={cn(td, 'text-right whitespace-nowrap font-medium', rest.isNegative() && 'text-error')}>{formatBRL(rest)}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="font-semibold">
                          <td className={td} colSpan={3}>Total</td>
                          <td className={cn(td, 'text-right whitespace-nowrap')}>{formatBRL(sum(lines, 'amount'))}</td>
                          <td className={cn(td, 'text-right whitespace-nowrap')}>{formatBRL(sum(lines, 'used'))}</td>
                          <td className={cn(td, 'text-right whitespace-nowrap', left.isNegative() && 'text-error')}>{formatBRL(left)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
                {a.payments.length > 0 && (
                  <ul className="grid gap-1 p-4 text-sm" aria-label={`Processos do acordo ${a.number}`}>
                    {a.payments.map((p) => {
                      const o = orders.data?.[p.id]
                      return (
                        <li key={p.id} className="flex flex-wrap items-center gap-3">
                          <Link className="font-semibold text-primary hover:underline" to={`${workPath.payments(workId)}?p=${p.id}`}>{p.code}</Link>
                          <Badge tone={PAYMENT_STATUS[p.status].tone}>{PAYMENT_STATUS[p.status].label}</Badge>
                          <span>{formatBRL(p.total)}</span>
                          {p.erpNumber !== null && <span className="text-text-muted">UAU nº {p.erpNumber}{o?.orderNumber ? ` · OC ${o.orderNumber}` : ''}</span>}
                          {o && <Badge tone={DELIVERY_STATUS[o.delivery].tone}>{DELIVERY_STATUS[o.delivery].label}</Badge>}
                          {o && o.delivery !== 'missing' && o.delivery !== 'untracked' && <span className="text-text-muted">saldo da OC {formatBRL(o.pendingAmount)}</span>}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </Card>
            )
          })}
        </div>
      )}
      {editing && (
        <LinkDialog
          workId={workId}
          agreement={editing}
          saving={m.save.isPending}
          error={m.save.error as Error | null}
          onClose={() => setEditing(null)}
          onSave={(items) => m.save.mutateAsync({ number: editing.number, items })}
        />
      )}
    </div>
  )
}
