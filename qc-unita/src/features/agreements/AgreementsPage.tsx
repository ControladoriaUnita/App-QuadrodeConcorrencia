/**
 * Acordos corporativos da obra: os acordos vigentes do UAU com insumo no orçamento, a verba amarrada
 * a cada um (reservada nas linhas do orçamento, com o selo AC-…) e os GPs que a consomem.
 */
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Link2, Plus } from 'lucide-react'
import type { AgreementDTO } from '@shared/contracts'
import { Decimal } from '@shared/domain/decimal'
import { Alert, Badge, Button, Card, CardHeader, DecimalInput, Dialog, EmptyState, KpiStrip, Skeleton } from '@/components/ui'
import { usePaymentOrders } from '@/features/payments/api'
import { DELIVERY_STATUS, PAYMENT_STATUS } from '@/features/payments/status'
import { workPath } from '@/features/works/currentWork'
import { useWorkModel, WorkHeader, WorkPageSkeleton } from '@/features/works/WorkHeader'
import { cn } from '@/utils/cn'
import { EMPTY, formatBRL, formatDate } from '@/utils/format'
import { useAgreementMutations, useAgreements } from './api'

const th = 'border-b border-border bg-ink-50 px-3 py-2 text-left text-xs font-semibold text-text-muted whitespace-nowrap'
const td = 'border-b border-border px-3 py-2 align-top'
const sum = (lines: AgreementDTO['lines'], k: 'amount' | 'used') => Decimal.sum(lines.map((l) => l[k]))
const sameUnit = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase()

export function AgreementsPage() {
  const { workId = '' } = useParams()
  const { q, data, ov } = useWorkModel(workId)
  const list = useAgreements(workId)
  const m = useAgreementMutations(workId)
  const orders = usePaymentOrders(workId, !!list.data?.items.some((a) => a.payments.some((p) => p.erpNumber !== null)))
  const navigate = useNavigate()
  const [editing, setEditing] = useState<AgreementDTO | null>(null)

  if (q.error) return <Alert tone="error" title="Não foi possível carregar a obra">{(q.error as Error).message}</Alert>
  if (!data || !ov) return <WorkPageSkeleton />
  const items = list.data?.items ?? []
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
      {list.isLoading ? (
        <Card><div className="grid gap-2 p-5" role="status" aria-label="Consultando os acordos no UAU">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9" />)}</div></Card>
      ) : !items.length && !list.error ? (
        <Card><EmptyState title="Nenhum acordo para esta obra" description="Aparecem aqui os acordos vigentes no UAU com algum insumo do orçamento da obra, menos os que excluem a obra." /></Card>
      ) : (
        <div className="grid gap-3">
          {items.map((a) => {
            const lines = a.lines.filter((l) => Decimal.from(l.amount).isPositive() || Decimal.from(l.used).isPositive())
            const left = sum(lines, 'amount').minus(sum(lines, 'used'))
            return (
              <Card key={a.number} role="region" aria-label={`Acordo ${a.number}`}>
                <CardHeader
                  title={`AC-${a.number} · ${a.object}`}
                  description={`${a.supplier.name}${a.endsOn ? ` · válido até ${formatDate(a.endsOn)}` : ''} · ${new Set(a.lines.map((l) => l.code)).size} insumo(s) no orçamento`}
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
                          <th className={th}>Insumo</th>
                          <th className={th}>Linha do orçamento</th>
                          {['Preço do acordo', 'Verba amarrada', 'Em processos', 'Saldo'].map((h) => <th key={h} className={cn(th, 'text-right whitespace-nowrap')}>{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {lines.map((l) => {
                          const rest = Decimal.from(l.amount).minus(l.used)
                          return (
                            <tr key={l.lineKey}>
                              <td className={td}><span className="font-medium">{l.code}</span> {l.description}</td>
                              <td className={td}>{l.missing ? <span className="text-warning">Fora do orçamento vigente</span> : `${l.activityWbs} · ${l.packageCode ?? 'sem IP'}`}</td>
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

function LinkDialog({ agreement: a, saving, error, onClose, onSave }: {
  agreement: AgreementDTO
  saving: boolean
  error: Error | null
  onClose: () => void
  onSave: (items: { lineKey: string; amount: string }[]) => Promise<unknown>
}) {
  const [amounts, setAmounts] = useState(() => new Map(a.lines.filter((l) => Decimal.from(l.amount).isPositive()).map((l) => [l.lineKey, l.amount])))
  const set = (entries: [string, string | null][]) =>
    setAmounts((old) => {
      const next = new Map(old)
      for (const [k, v] of entries) if (v && Decimal.from(v).isPositive()) next.set(k, v)
      else next.delete(k)
      return next
    })
  return (
    <Dialog
      open
      onClose={onClose}
      width="min(98vw, 80rem)"
      title={`Amarrar verba ao AC-${a.number} · ${a.object}`}
      description="A verba informada fica reservada na linha do orçamento para este acordo, e os processos (GP) abatem dela. Deixe em branco o que não será comprado pelo acordo."
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={onClose}>Cancelar</Button>
          <span className="self-center text-sm">Total <strong>{formatBRL(Decimal.sum(amounts.values()))}</strong></span>
          <Button
            variant="primary"
            loading={saving}
            onClick={async () => {
              try {
                await onSave([...amounts].map(([lineKey, amount]) => ({ lineKey, amount })))
                onClose()
              } catch {
                /* a recusa da API aparece no topo do diálogo */
              }
            }}
          >
            Salvar verbas
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {error && <Alert tone="error" title={error.message} />}
        {a.block && <Alert tone="warning" title={a.block}>Só dá para reduzir a verba já amarrada.</Alert>}
        {!a.block && (
          <Button className="justify-self-start" disabled={!a.lines.some((l) => Decimal.from(l.free).isPositive())} onClick={() => set(a.lines.filter((l) => Decimal.from(l.free).isPositive()).map((l) => [l.lineKey, l.free]))}>
            Usar todo o saldo livre
          </Button>
        )}
        <div className="overflow-auto">
          <table className="tabular w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className={th}>Insumo</th>
                <th className={th}>Linha do orçamento</th>
                {['Orçado', 'Preço do acordo', 'Verba da linha', 'Saldo livre', 'Verba no acordo (R$)'].map((h) => <th key={h} className={cn(th, 'text-right whitespace-nowrap')}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {a.lines.map((l) => {
                const value = amounts.get(l.lineKey) ?? null
                const over = !l.missing && value && Decimal.from(value).gt(l.free)
                return (
                  <tr key={l.lineKey}>
                    <td className={td}>
                      <span className="font-medium">{l.code}</span> {l.description}
                      {!sameUnit(l.unit, l.agreementUnit) && <p className="text-xs font-medium text-warning">Unidade diferente: {l.unit} no orçamento, {l.agreementUnit} no acordo. Confira a quantidade no processo.</p>}
                    </td>
                    <td className={td}>
                      {l.missing ? <span className="text-warning">Fora do orçamento vigente</span> : <>{l.activityWbs} · {l.packageCode ?? 'sem IP'}<p className="text-xs text-text-muted">{l.activityDescription}</p></>}
                    </td>
                    <td className={cn(td, 'text-right whitespace-nowrap')}>{l.missing ? EMPTY : formatBRL(l.unitCost)}</td>
                    <td className={cn(td, 'text-right whitespace-nowrap', !l.missing && sameUnit(l.unit, l.agreementUnit) && Decimal.from(l.unitPrice).gt(l.unitCost) && 'font-medium text-warning')}>{formatBRL(l.unitPrice)}</td>
                    <td className={cn(td, 'text-right whitespace-nowrap')}>{formatBRL(l.total)}</td>
                    <td className={cn(td, 'text-right whitespace-nowrap')}>{formatBRL(l.free)}</td>
                    <td className={cn(td, 'w-44')}>
                      <DecimalInput value={value} onCommit={(v) => set([[l.lineKey, v]])} placeholder="0,00" aria-label={`Verba de ${l.code} ${l.activityWbs}`} className="border-border bg-surface" />
                      {over && <p className="text-xs font-medium text-error">Passa do saldo em {formatBRL(Decimal.from(value).minus(l.free))}.</p>}
                      {Decimal.from(l.used).isPositive() && <p className="text-xs text-text-muted">{formatBRL(l.used)} já em processos</p>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Dialog>
  )
}
