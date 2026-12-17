import { useState } from 'react'
import { Check, CircleDashed, MinusCircle, Undo2, X } from 'lucide-react'
import type { CompetitionDetailDTO, DecideApprovalInput } from '@shared/contracts'
import { previousStep } from '@shared/domain/approval/approval-flow'
import type { QcMap } from '@shared/domain/competition/qc-map'
import { Alert, Badge, Button, Card, CardBody, CardHeader, EmptyState, Field, Textarea } from '@/components/ui'
import { cn } from '@/utils/cn'
import { formatBRL, formatDateTime } from '@/utils/format'
import { approvalStatus } from './status'

const icons = { pending: CircleDashed, approved: Check, rejected: X, skipped: MinusCircle }
const iconTone = {
  pending: 'bg-ink-100 text-ink-500',
  approved: 'bg-success-soft text-success',
  rejected: 'bg-error-soft text-error',
  skipped: 'bg-ink-100 text-ink-400',
}

export function ApprovalsPanel({
  detail,
  map,
  deciding,
  onDecide,
}: {
  detail: CompetitionDetailDTO
  map: QcMap
  deciding: boolean
  onDecide: (d: DecideApprovalInput) => void
}) {
  const [comment, setComment] = useState('')
  const current = detail.approvals.find((a) => a.status === 'pending')
  const previous = previousStep(detail.approvals)
  const nameOf = new Map(detail.suppliers.map((s) => [s.id, s.tradeName || s.legalName]))

  if (!detail.approvals.length) {
    return (
      <Card>
        <EmptyState
          title="Fluxo de aprovação ainda não iniciado"
          description="Ao enviar a revisão, as etapas são geradas conforme a alçada (Suprimentos → Engenharia → Gerente/Coordenador → Diretoria acima de R$ 500 mil)."
        />
      </Card>
    )
  }

  return (
    <div className="grid gap-3 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader title="Etapas" description={`Revisão ${String(detail.revision.number).padStart(2, '0')} · aprovação sequencial`} />
        <CardBody>
          <ol className="relative grid gap-5">
            {detail.approvals.map((a, i) => {
              const Icon = icons[a.status]
              return (
                <li key={a.stepOrder} className="relative flex gap-4">
                  {i < detail.approvals.length - 1 && <span aria-hidden className="absolute top-9 left-4 h-[calc(100%-1rem)] w-px bg-border" />}
                  <span className={cn('z-[1] flex size-8 shrink-0 items-center justify-center rounded-full', iconTone[a.status], a === current && 'ring-2 ring-primary/30')}>
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-text">{a.stepName}</p>
                      <Badge tone={a === current ? 'primary' : approvalStatus[a.status].tone}>{a === current ? 'Aguardando' : approvalStatus[a.status].label}</Badge>
                      {a.status === 'pending' && a.comment && <Badge tone="warning">Devolvido</Badge>}
                      {a.decidedById && a.directorUserId && a.decidedById !== a.directorUserId && (
                        <Badge tone="info" title="Decidido por outro diretor; o dono do pedido será avisado por e-mail">por outro diretor</Badge>
                      )}
                    </div>
                    <p className="text-xs text-text-muted">
                      Papel: {a.roleName}
                      {a.directorName && ` · ${a.directorName}`}
                      {a.decidedAt && ` · ${a.decidedByName ?? '—'} em ${formatDateTime(a.decidedAt)}`}
                    </p>
                    {a.comment && <p className="mt-1 rounded-control bg-ink-50 px-3 py-2 text-sm text-ink-700">{a.status === 'pending' && 'Motivo da devolução: '}“{a.comment}”</p>}
                  </div>
                </li>
              )
            })}
          </ol>
        </CardBody>
      </Card>

      <div className="grid content-start gap-3">
        {map.chosen.suppliers.length > 0 && (
          // Com cotação escolhida o que se aprova é a divisão: uma solicitação de contrato por empresa
          <Card>
            <CardHeader title="Cotação escolhida" description="Divisão aprovada: uma solicitação de contrato por empresa" />
            <CardBody>
              <table className="w-full text-sm" aria-label="Divisão da cotação escolhida">
                <tbody>
                  {map.chosen.suppliers.map((s) => (
                    <tr key={s.competitionSupplierId} className="border-b border-border last:border-0">
                      <td className="py-1.5 pr-2 text-text">{nameOf.get(s.competitionSupplierId) ?? '—'}</td>
                      <td className="py-1.5 pr-2 text-right text-text-muted">{s.items} insumo(s)</td>
                      <td className="py-1.5 text-right font-semibold tabular-nums">{formatBRL(s.total)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td className="pt-2 font-semibold" colSpan={2}>
                      Total (base da alçada)
                    </td>
                    <td className="pt-2 text-right font-semibold tabular-nums">{formatBRL(map.chosen.total)}</td>
                  </tr>
                </tfoot>
              </table>
              {map.chosen.chosenItems < map.chosen.activeItems && (
                <Alert tone="warning" className="mt-3">
                  Falta escolher {map.chosen.activeItems - map.chosen.chosenItems} de {map.chosen.activeItems} insumos.
                </Alert>
              )}
            </CardBody>
          </Card>
        )}

        <Card>
          <CardHeader title="Sua decisão" />
          <CardBody className="grid gap-4">
            {detail.can.decide && current ? (
              <>
                <p className="text-sm text-ink-600">
                  Etapa atual: <span className="font-semibold text-text">{current.stepName}</span>
                </p>
                <Field label="Comentário" hint={previous ? 'Obrigatório para reprovar ou devolver.' : 'Obrigatório para reprovar.'}>
                  <Textarea rows={4} value={comment} onChange={(e) => setComment(e.target.value)} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="danger"
                    icon={<X className="size-4" />}
                    disabled={!comment.trim()}
                    loading={deciding}
                    onClick={() => onDecide({ stepOrder: current.stepOrder, decision: 'rejected', comment })}
                  >
                    Reprovar
                  </Button>
                  {previous && (
                    <Button
                      icon={<Undo2 className="size-4" />}
                      disabled={!comment.trim()}
                      loading={deciding}
                      title={`Volta para a etapa “${previous.stepName}” decidir de novo`}
                      onClick={() => onDecide({ stepOrder: current.stepOrder, decision: 'returned', comment })}
                    >
                      Devolver
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    icon={<Check className="size-4" />}
                    loading={deciding}
                    onClick={() => onDecide({ stepOrder: current.stepOrder, decision: 'approved', comment: comment || null })}
                  >
                    Aprovar
                  </Button>
                </div>
              </>
            ) : (
              <Alert tone="info">
                {current
                  ? `Aguardando decisão ${current.directorName ? `de ${current.directorName}` : `do papel “${current.roleName}”`}.`
                  : detail.revision.status === 'approved'
                    ? 'Fluxo concluído. A revisão está congelada.'
                    : 'Fluxo encerrado.'}
              </Alert>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  )
}
