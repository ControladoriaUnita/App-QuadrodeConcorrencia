/**
 * Aba "Ordens de compra" do QC de material: no lugar do contrato, o quadro aprovado vira um saldo por
 * fornecedor e insumo, e cada GP gerado abate dele. Antes da aprovação, só os dados e o envio do QC.
 */
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { Decimal } from '@shared/domain/decimal'
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Skeleton } from '@/components/ui'
import { QcSubmitBar, type QcSubmitAction } from '@/features/contracts/QcSubmitBar'
import { workPath } from '@/features/works/currentWork'
import { cn } from '@/utils/cn'
import { formatBRL, formatQuantity } from '@/utils/format'
import { useCreateQcPayment, useQcPayments } from './api'
import { PAYMENT_STATUS } from './status'

const th = 'border-b border-border bg-ink-50 px-3 py-2 text-left text-xs font-semibold text-text-muted whitespace-nowrap'
const td = 'border-b border-border px-3 py-2 align-top'

export function QcPaymentsPanel({ competitionId, workId, qcSubmit, dataForm }: { competitionId: string; workId: string; qcSubmit: QcSubmitAction; dataForm?: ReactNode }) {
  const q = useQcPayments(competitionId)
  const create = useCreateQcPayment(competitionId)
  const navigate = useNavigate()
  if (q.error) return <Alert tone="error" title={(q.error as Error).message} />
  if (!q.data) return <Skeleton className="h-64" />
  const { suppliers, payments, canManage } = q.data

  return (
    <div className="grid gap-3">
      <QcSubmitBar action={qcSubmit}>Este QC é de material: depois de aprovado, gera ordens de compra, não contrato.</QcSubmitBar>
      {create.error && <Alert tone="error" title={(create.error as Error).message} />}
      {!suppliers.length && (
        <Card>
          <EmptyState title="Saldo disponível depois da aprovação" description="Com o QC aprovado, aparece aqui o saldo de cada fornecedor vencedor. Cada entrega ou nota vira uma ordem de compra, até o saldo acabar." />
        </Card>
      )}
      {suppliers.map((s) => {
        const left = Decimal.sum(s.items.map((i) => Decimal.max(Decimal.ZERO, Decimal.from(i.quantity).minus(i.usedQuantity)).times(i.unitPrice)))
        return (
          <Card key={s.id}>
            <CardHeader
              title={s.name}
              description={`Aprovado no QC ${formatBRL(Decimal.sum(s.items.map((i) => Decimal.from(i.quantity).times(i.unitPrice))))} · em ordem de compra ${formatBRL(Decimal.sum(s.items.map((i) => i.usedAmount)))} · saldo ${formatBRL(left)}`}
              actions={canManage && (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus className="size-4" />}
                  loading={create.isPending && create.variables === s.id}
                  disabled={create.isPending || !left.isPositive()}
                  onClick={async () => {
                    const ap = await create.mutateAsync(s.id).catch(() => null)
                    if (ap) navigate(`${workPath.payments(workId)}?p=${ap.id}`)
                  }}
                >
                  Gerar ordem de compra
                </Button>
              )}
            />
            <div className="overflow-auto">
              <table className="tabular w-full border-separate border-spacing-0 text-sm" aria-label={`Saldo de ${s.name}`}>
                <thead>
                  <tr>
                    <th className={th}>Insumo</th>
                    {['Preço aprovado', 'Aprovado', 'Em ordem de compra', 'Saldo', 'Saldo (R$)'].map((h) => <th key={h} className={cn(th, 'text-right')}>{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {s.items.map((i) => {
                    const rest = Decimal.from(i.quantity).minus(i.usedQuantity)
                    return (
                      <tr key={i.key}>
                        <td className={td}><span className="font-medium">{i.code}</span> {i.description}</td>
                        <td className={cn(td, 'text-right')}>{formatBRL(i.unitPrice)}</td>
                        <td className={cn(td, 'text-right')}>{formatQuantity(i.quantity)} {i.unit}</td>
                        <td className={cn(td, 'text-right')}>{formatQuantity(i.usedQuantity)} {i.unit}</td>
                        <td className={cn(td, 'text-right font-medium', rest.isNegative() && 'text-error')}>{formatQuantity(rest.toDb())} {i.unit}</td>
                        <td className={cn(td, 'text-right')}>{formatBRL(rest.times(i.unitPrice))}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )
      })}
      {payments.length > 0 && (
        <Card>
          <CardHeader title="Ordens de compra deste QC" description="Ficam no Gerador de processos (GP). Canceladas e reprovadas devolvem o saldo." />
          <ul className="grid gap-1 p-4 text-sm">
            {payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3">
                <Link className="font-semibold text-primary hover:underline" to={`${workPath.payments(workId)}?p=${p.id}`}>{p.code}</Link>
                <Badge tone={PAYMENT_STATUS[p.status].tone}>{PAYMENT_STATUS[p.status].label}</Badge>
                <span>{suppliers.find((s) => s.id === p.supplierId)?.name}</span>
                <span>{formatBRL(p.total)}</span>
                {p.erpNumber && <span className="text-text-muted">UAU nº {p.erpNumber}</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {!suppliers.length && dataForm}
    </div>
  )
}
