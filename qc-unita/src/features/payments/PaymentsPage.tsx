/**
 * Gerador de Processos da obra: processos de pagamento ligados às linhas do orçamento, com o
 * plano de aprovação (fluxo "Gerador de processos") e o envio ao UAU depois de aprovados.
 * O valor de cada item aparece nas linhas do orçamento com o selo GP-… (consumo da verba).
 */
import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Ban, Check, CornerUpLeft, Pencil, Plus, Send, Trash2, Upload, X } from 'lucide-react'
import type { PaymentDTO } from '@shared/contracts'
import { previousStep } from '@shared/domain/approval/approval-flow'
import { Decimal } from '@shared/domain/decimal'
import { agreementCode, agreementKey, agreementWarnings } from '@shared/domain/payment/agreement'
import { INVOICE_KINDS, PAYMENT_KIND } from '@shared/domain/payment/payment'
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Input, KpiStrip, Skeleton, Textarea } from '@/components/ui'
import type { ApiError } from '@/lib/api'
import { cn } from '@/utils/cn'
import { EMPTY, formatBRL, formatDate, formatQuantity } from '@/utils/format'
import { useWorkModel, WorkHeader, WorkPageSkeleton } from '@/features/works/WorkHeader'
import { workPath } from '@/features/works/currentWork'
import { usePaymentMutations, usePaymentOrders, usePayments } from './api'
import { PaymentDialog } from './PaymentDialog'
import { PaymentOrderPanel } from './PaymentOrderPanel'
import { DELIVERY_STATUS, PAYMENT_STATUS } from './status'

const th = 'sticky top-0 z-10 border-b border-border bg-ink-50 px-3 py-2 text-left text-xs font-semibold text-text-muted whitespace-nowrap'
const td = 'border-b border-border px-3 py-2 align-top'

export function PaymentsPage() {
  const { workId = '' } = useParams()
  const { q, data, ov } = useWorkModel(workId)
  const list = usePayments(workId)
  const orders = usePaymentOrders(workId, !!list.data?.items.some((p) => p.erpNumber !== null))
  const m = usePaymentMutations(workId)
  const [editing, setEditing] = useState<PaymentDTO | 'new' | null>(null)
  // ?p=<id> abre o processo direto (link de "Minhas aprovações")
  const [openId, setOpenId] = useState<string | null>(useSearchParams()[0].get('p'))

  if (q.error) return <Alert tone="error" title="Não foi possível carregar a obra">{(q.error as Error).message}</Alert>
  if (!data || !ov) return <WorkPageSkeleton />

  const items = list.data?.items ?? []
  const active = items.filter((p) => p.status !== 'cancelled' && p.status !== 'rejected')
  const reserved = active.filter((p) => p.competition || p.agreement)
  const sum = (ps: PaymentDTO[]) => formatBRL(Decimal.sum(ps.map((p) => p.total)))
  const open = items.find((p) => p.id === openId) ?? null
  const saveError = ((editing === 'new' ? m.create.error : m.update.error) as ApiError | null) ?? null

  return (
    <div>
      <WorkHeader
        section="Gerador de processos"
        data={data}
        ov={ov}
        strip={false}
        actions={
          list.data?.canManage && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => { m.create.reset(); setEditing('new') }}>
              Novo processo
            </Button>
          )
        }
      />
      <KpiStrip
        className="mb-3"
        items={[
          { label: 'Verba comprometida', value: sum(active), hint: reserved.length ? `${sum(reserved)} já reservados por QCs e acordos` : `${active.length} processo(s)` },
          { label: 'Em aprovação', value: sum(items.filter((p) => p.status === 'submitted')) },
          { label: 'Aprovados', value: sum(items.filter((p) => p.status === 'approved')) },
          { label: 'No UAU', value: sum(items.filter((p) => p.erpNumber !== null)) },
        ]}
      />
      {orders.error && <Alert tone="warning" title="Não deu para consultar a situação dos GPs no UAU">{(orders.error as Error).message}</Alert>}
      {list.error && <Alert tone="error" title={(list.error as Error).message} />}
      <Card>
        <CardHeader title="Processos" description="Clique num processo para ver os itens, as parcelas e a aprovação." />
        {list.isLoading ? (
          <div className="grid gap-2 p-5">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-9" />)}</div>
        ) : !items.length ? (
          <EmptyState title="Nenhum processo" description="Lance o primeiro processo de pagamento da obra." />
        ) : (
          <div className="overflow-auto">
            <table className="tabular w-full border-separate border-spacing-0 text-sm">
              <thead>
                <tr>
                  <th className={th}>Processo</th>
                  <th className={th}>Tipo</th>
                  <th className={th}>Fornecedor</th>
                  <th className={th}>Situação</th>
                  <th className={cn(th, 'text-right')}>Total</th>
                  <th className={th}>UAU</th>
                  <th className={th}>Situação no UAU</th>
                  <th className={cn(th, 'text-right')}>Saldo da OC</th>
                </tr>
              </thead>
              <tbody>
                {items.map((p) => {
                  const o = orders.data?.[p.id]
                  return (
                  <tr
                    key={p.id}
                    tabIndex={0}
                    aria-expanded={openId === p.id}
                    onClick={() => setOpenId(openId === p.id ? null : p.id)}
                    onKeyDown={(e) => e.key === 'Enter' && setOpenId(openId === p.id ? null : p.id)}
                    className={cn('cursor-pointer hover:bg-primary-soft/40', openId === p.id && 'bg-primary-soft/30')}
                  >
                    <td className={cn(td, 'font-semibold')}>{p.code}{(p.competition || p.agreement) && <span className="ml-2 text-xs font-normal text-text-muted">{p.competition?.code ?? agreementCode(p.agreement!.number)}</span>}</td>
                    <td className={td}>{PAYMENT_KIND[p.kind].label}</td>
                    <td className={td}>{p.supplier?.legalName ?? EMPTY}</td>
                    <td className={td}><Badge tone={PAYMENT_STATUS[p.status].tone}>{PAYMENT_STATUS[p.status].label}</Badge></td>
                    <td className={cn(td, 'text-right')}>{formatBRL(p.total)}</td>
                    <td className={td}>{p.erpNumber ? `Processo nº ${p.erpNumber}${o?.orderNumber ? ` · OC ${o.orderNumber}` : ''}` : EMPTY}</td>
                    <td className={td}>
                      {o ? <Badge tone={DELIVERY_STATUS[o.delivery].tone}>{DELIVERY_STATUS[o.delivery].label}</Badge> : p.erpNumber && orders.isLoading ? <span className="text-text-muted">Consultando…</span> : EMPTY}
                    </td>
                    <td className={cn(td, 'text-right')}>{o && o.delivery !== 'missing' && o.delivery !== 'untracked' ? formatBRL(o.pendingAmount) : EMPTY}</td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {open && <PaymentDetail key={open.id} workId={workId} payment={open} onEdit={() => { m.update.reset(); setEditing(open) }} onClosed={() => setOpenId(null)} />}

      {editing && (
        <PaymentDialog
          workId={workId}
          payment={editing === 'new' ? null : editing}
          saving={m.create.isPending || m.update.isPending}
          error={saveError}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            if (editing === 'new') setOpenId((await m.create.mutateAsync(input)).id)
            else await m.update.mutateAsync({ id: editing.id, ...input })
          }}
        />
      )}
    </div>
  )
}

function PaymentDetail({ workId, payment: p, onEdit, onClosed }: { workId: string; payment: PaymentDTO; onEdit: () => void; onClosed: () => void }) {
  const m = usePaymentMutations(workId)
  const [deciding, setDeciding] = useState<'approved' | 'rejected' | 'returned' | null>(null)
  const [comment, setComment] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const [removing, setRemoving] = useState(false)
  const [delivery, setDelivery] = useState('')
  const errors = [m.submit.error, m.send.error, m.remove.error].filter(Boolean) as ApiError[]
  const details = (e: ApiError) => (Array.isArray(e.details) ? (e.details as string[]) : [])

  return (
    <Card className="mt-3">
      <CardHeader
        title={`${p.code} · ${PAYMENT_KIND[p.kind].label}`}
        description={`Lançado por ${p.createdByName ?? EMPTY} em ${formatDate(p.createdAt)}${p.erpNumber ? ` · no UAU como processo nº ${p.erpNumber}` : ''}`}
        actions={
          <span className="flex flex-wrap gap-1">
            {p.can.edit && <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={onEdit}>Editar</Button>}
            {p.can.edit && p.status === 'draft' && (
              <Button size="sm" variant="primary" icon={<Upload className="size-4" />} loading={m.submit.isPending} onClick={() => m.submit.mutate(p.id)}>{p.competition ? 'Concluir GP' : 'Enviar para aprovação'}</Button>
            )}
            {p.can.decide && (
              <>
                <Button size="sm" variant="primary" icon={<Check className="size-4" />} onClick={() => setDeciding('approved')}>Aprovar</Button>
                {previousStep(p.approvals) && <Button size="sm" variant="ghost" icon={<CornerUpLeft className="size-4" />} onClick={() => setDeciding('returned')}>Devolver</Button>}
                <Button size="sm" variant="ghost" icon={<X className="size-4" />} onClick={() => setDeciding('rejected')}>Reprovar</Button>
              </>
            )}
            {p.can.send && !p.deliveryOn && (
              // Processo aprovado antes de a previsão de entrega ser obrigatória: o UAU recusa sem ela
              <Input type="date" className="h-8 w-40" aria-label="Previsão de entrega" title="Previsão de entrega (obrigatória no UAU)" value={delivery} onChange={(e) => setDelivery(e.target.value)} />
            )}
            {p.can.send && (
              <Button size="sm" variant="primary" icon={<Send className="size-4" />} loading={m.send.isPending} disabled={!p.deliveryOn && !delivery} onClick={() => m.send.mutate({ id: p.id, deliveryOn: p.deliveryOn ? null : delivery })}>
                Enviar ao UAU
              </Button>
            )}
            {p.can.cancel && p.status !== 'draft' && <Button size="sm" variant="ghost" icon={<Ban className="size-4" />} onClick={() => setCancelling(true)}>Cancelar</Button>}
            {p.can.remove && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setRemoving(true)}>Excluir</Button>}
          </span>
        }
      />
      <div className="grid gap-4 p-4">
        {errors.map((e, k) => (
          <Alert key={k} tone="error" title={e.message}>
            {details(e).length > 0 && <ul className="list-disc pl-5">{details(e).map((d) => <li key={d}>{d}</li>)}</ul>}
          </Alert>
        ))}
        {m.send.data && <Alert tone="success" title={`Processo gravado no UAU com o nº ${m.send.data.erpNumber}.`} />}
        {p.status === 'cancelled' && p.cancelReason && <Alert tone="info" title="Cancelado">{p.cancelReason}</Alert>}

        {p.competition && (
          <p className="text-sm text-text-muted">
            Gerado pelo <Link className="font-medium text-primary hover:underline" to={`${workPath.competition(workId, p.competition.id)}?aba=contrato`}>{p.competition.code}</Link>.
            {(p.status === 'draft' || p.status === 'rejected') && ' Dentro do saldo e dos preços aprovados no QC, “Concluir GP” já libera o envio ao UAU; acima deles, o GP vai para a alçada.'}
            {p.status === 'approved' && !p.approvals.length && ' Vale a aprovação do QC.'}
          </p>
        )}

        {p.agreement && (
          <p className="text-sm text-text-muted">
            Gerado pelo <Link className="font-medium text-primary hover:underline" to={workPath.agreements(workId)}>acordo corporativo nº {p.agreement.number}</Link> ({p.agreement.object}). Passa sempre pela alçada.
          </p>
        )}

        {p.erpNumber !== null && <PaymentOrderPanel paymentId={p.id} />}

        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-text-muted">Fornecedor</dt><dd>{p.supplier ? `${p.supplier.legalName}${p.supplier.erpId ? ` · UAU ${p.supplier.erpId}` : ' · sem código no UAU'}` : EMPTY}</dd></div>
          <div><dt className="text-xs text-text-muted">Estoque</dt><dd>{p.controlStock ? 'Controla estoque' : 'Não controla'}</dd></div>
          <div><dt className="text-xs text-text-muted">Entrega</dt><dd>{p.trackDelivery ? 'Acompanha' : 'Não acompanha'} · previsão {p.deliveryOn ? formatDate(p.deliveryOn) : EMPTY}</dd></div>
          {p.notes && <div className="sm:col-span-3"><dt className="text-xs text-text-muted">Observação</dt><dd>{p.notes}</dd></div>}
        </dl>

        <table className="tabular w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className={th}>Insumo</th>
              <th className={th}>IP</th>
              <th className={cn(th, 'text-right')}>Quantidade</th>
              <th className={cn(th, 'text-right')}>Valor</th>
            </tr>
          </thead>
          <tbody>
            {p.items.map((i) => {
              const link = p.agreement?.lines.find((l) => l.key === agreementKey(i.code, i.lineKey))
              return (
              <tr key={`${i.qcKey ?? i.code}|${i.lineKey}`}>
                <td className={td}><span className="font-medium">{i.code}</span> {i.description}
                  {link && link.code !== link.agreementCode && <p className="text-xs text-text-muted">Pago pela verba de {link.code} — {link.description}</p>}
                  {p.agreement && agreementWarnings(i, link).map((w) => <p key={w} className="text-xs font-medium text-warning">{w}</p>)}
                </td>
                <td className={td}>{i.packageCode ?? EMPTY}</td>
                <td className={cn(td, 'text-right')}>{formatQuantity(i.quantity)} {i.unit}</td>
                <td className={cn(td, 'text-right')}>{formatBRL(i.amount)}</td>
              </tr>
              )
            })}
          </tbody>
        </table>

        <ul className="grid gap-1 text-sm">
          {p.installments.map((i, k) => (
            <li key={k} className="flex flex-wrap gap-x-3">
              <span className="font-medium">Parcela {k + 1}</span>
              <span>{formatDate(i.dueOn)}</span>
              <span>{formatBRL(i.amount)}</span>
              {i.invoice && <span className="text-text-muted">{INVOICE_KINDS[i.invoice.kind]} {i.invoice.number ?? ''}{i.invoice.series ? ` série ${i.invoice.series}` : ''}</span>}
              {i.barcode && <span className="text-text-muted">com código de barras</span>}
            </li>
          ))}
        </ul>

        {p.approvals.length > 0 && (
          <ol className="grid gap-1 text-sm" aria-label="Aprovação">
            {p.approvals.map((a) => (
              <li key={a.stepOrder} className="flex flex-wrap items-center gap-2">
                <span className="text-text-muted">{a.stepOrder}.</span>
                <span className="font-medium">{a.stepName}</span>
                <span className="text-text-muted">({a.roleName})</span>
                <Badge tone={a.status === 'approved' ? 'success' : a.status === 'rejected' ? 'error' : 'neutral'}>
                  {a.status === 'approved' ? 'Aprovado' : a.status === 'rejected' ? 'Reprovado' : a.status === 'skipped' ? 'Não se aplica' : 'Pendente'}
                </Badge>
                {a.decidedByName && <span className="text-text-muted">{a.decidedByName} · {a.decidedAt ? formatDate(a.decidedAt) : ''}</span>}
                {a.comment && <span className="text-text-muted">“{a.comment}”</span>}
              </li>
            ))}
          </ol>
        )}
      </div>

      <ConfirmDialog
        open={!!deciding}
        title={deciding === 'approved' ? `Aprovar ${p.code}?` : deciding === 'returned' ? `Devolver ${p.code} à etapa anterior?` : `Reprovar ${p.code}?`}
        confirmLabel={deciding === 'approved' ? 'Aprovar' : deciding === 'returned' ? 'Devolver' : 'Reprovar'}
        tone={deciding === 'approved' ? 'primary' : 'danger'}
        loading={m.decide.isPending}
        confirmDisabled={deciding !== 'approved' && comment.trim().length < 3}
        onCancel={() => setDeciding(null)}
        onConfirm={async () => {
          await m.decide.mutateAsync({ id: p.id, decision: deciding!, comment: comment.trim() || null })
          setDeciding(null)
          setComment('')
        }}
      >
        {m.decide.error && <Alert tone="error" title={(m.decide.error as Error).message} />}
        <Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={deciding === 'approved' ? 'Comentário (opcional)' : 'Motivo (obrigatório)'} aria-label="Comentário" />
      </ConfirmDialog>

      <ConfirmDialog
        open={cancelling}
        title={`Cancelar ${p.code}?`}
        description="O processo deixa de consumir a verba das linhas. Não há volta."
        confirmLabel="Cancelar processo"
        tone="danger"
        loading={m.cancel.isPending}
        confirmDisabled={reason.trim().length < 5}
        onCancel={() => setCancelling(false)}
        onConfirm={async () => {
          await m.cancel.mutateAsync({ id: p.id, reason: reason.trim() })
          setCancelling(false)
        }}
      >
        {m.cancel.error && <Alert tone="error" title={(m.cancel.error as Error).message} />}
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo do cancelamento" aria-label="Motivo do cancelamento" />
      </ConfirmDialog>

      <ConfirmDialog
        open={removing}
        title={`Excluir ${p.status === 'draft' ? 'o rascunho ' : ''}${p.code}?`}
        description={`Sai do app e a verba das linhas volta a ficar livre.${p.erpNumber !== null ? ` O processo nº ${p.erpNumber} continua no UAU: cancele lá também.` : ''} Não há como desfazer.`}
        confirmLabel="Excluir"
        tone="danger"
        loading={m.remove.isPending}
        onCancel={() => setRemoving(false)}
        onConfirm={async () => {
          await m.remove.mutateAsync(p.id)
          setRemoving(false)
          onClosed()
        }}
      />
    </Card>
  )
}
