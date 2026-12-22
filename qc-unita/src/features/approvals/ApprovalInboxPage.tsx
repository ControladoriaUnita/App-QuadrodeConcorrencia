/** Fila do aprovador: QCs, aditivos, distratos, processos de pagamento e medições na vez dele, e contratos dos QCs em que ele decidiu a última etapa (envio ao UAU). */
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import type { ApprovalInboxDTO } from '@shared/contracts'
import { PageHeader } from '@/components/layout/PageHeader'
import { Alert, Card, CardHeader, EmptyState, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { cn } from '@/utils/cn'
import { EMPTY, formatBRL, formatDate, formatRevision } from '@/utils/format'
import { addendumTitle } from '@/features/contracts/addendum-model'
import { workPath } from '@/features/works/currentWork'

const th = 'sticky top-0 z-10 border-b border-border bg-ink-50 px-3 py-2 text-left text-xs font-semibold text-text-muted whitespace-nowrap'
const td = 'border-b border-border px-3 py-2 whitespace-nowrap'

export function ApprovalInboxPage() {
  const navigate = useNavigate()
  // Chave sob 'competitions': decidir um QC ou enviar um contrato já invalida a fila
  const q = useQuery({ queryKey: ['competitions', 'approval-inbox'], queryFn: () => api<ApprovalInboxDTO>('/approvals/inbox') })

  const row = (open: () => void) => ({ tabIndex: 0, onClick: open, onKeyDown: (e: React.KeyboardEvent) => e.key === 'Enter' && open(), className: 'cursor-pointer hover:bg-primary-soft/40' })
  const loading = <div className="grid gap-2 p-5">{Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-9" />)}</div>

  return (
    <div>
      <PageHeader eyebrow="Aprovações" title="Minhas aprovações" description="Concorrências, aditivos, distratos, pagamentos e medições na sua alçada e contratos aprovados por você que ainda não foram para o UAU." />
      {q.error && <Alert tone="error" title={(q.error as Error).message} />}
      <div className="grid gap-4">
        <Card>
          <CardHeader title="Concorrências aguardando sua decisão" />
          {q.isLoading ? loading : !q.data?.competitions.length ? (
            <EmptyState title="Nenhuma concorrência na sua vez" />
          ) : (
            <div className="overflow-auto">
              <table className="tabular w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th className={th}>Concorrência</th>
                    <th className={th}>Obra</th>
                    <th className={th}>Etapa</th>
                    <th className={cn(th, 'text-right')}>Vencedora</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.competitions.map((c) => (
                    <tr key={c.id} {...row(() => navigate(`${workPath.competition(c.workId, c.id)}?aba=aprovacoes`))}>
                      <td className={td}>
                        <span className="font-semibold">{c.code}</span> <span className="text-ink-700">{c.title}</span>
                        <span className="ml-1 text-xs text-text-muted">{formatRevision(c.revisionNumber)}</span>
                      </td>
                      <td className={td}>{c.workCode} · {c.workName}</td>
                      <td className={td}>{c.stepName}</td>
                      <td className={cn(td, 'text-right')}>{c.winnerTotal ? formatBRL(c.winnerTotal) : EMPTY}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Aditivos e distratos" description="Aditivos e distratos de contratos na sua vez de decidir." />
          {q.isLoading ? loading : !q.data?.addenda.length ? (
            <EmptyState title="Nenhum aditivo ou distrato na sua vez" />
          ) : (
            <div className="overflow-auto">
              <table className="tabular w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th className={th}>Pedido</th>
                    <th className={th}>Obra</th>
                    <th className={th}>Contratado</th>
                    <th className={th}>Etapa</th>
                    <th className={cn(th, 'text-right')}>Valor</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.addenda.map((a) => (
                    <tr key={a.id} {...row(() => navigate(`${workPath.contract(a.workId, a.contractId)}?aba=aditivos`))}>
                      <td className={cn(td, 'font-semibold')}>{a.contractCode} · {addendumTitle(a)}</td>
                      <td className={td}>{a.workCode}</td>
                      <td className={td}>{a.supplierName}</td>
                      <td className={td}>{a.stepName}</td>
                      <td className={cn(td, 'text-right')}>{formatBRL(a.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Assistente de pagamentos" description="Processos de pagamento na sua vez de decidir." />
          {q.isLoading ? loading : !q.data?.payments.length ? (
            <EmptyState title="Nenhum pagamento na sua vez" />
          ) : (
            <div className="overflow-auto">
              <table className="tabular w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th className={th}>Processo</th>
                    <th className={th}>Obra</th>
                    <th className={th}>Fornecedor</th>
                    <th className={th}>Etapa</th>
                    <th className={cn(th, 'text-right')}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.payments.map((p) => (
                    <tr key={p.id} {...row(() => navigate(`${workPath.payments(p.workId)}?p=${p.id}`))}>
                      <td className={cn(td, 'font-semibold')}>{p.code}</td>
                      <td className={td}>{p.workCode}</td>
                      <td className={td}>{p.supplierName ?? EMPTY}</td>
                      <td className={td}>{p.stepName}</td>
                      <td className={cn(td, 'text-right')}>{formatBRL(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Medições de contratos" description="Medições na sua vez de decidir." />
          {q.isLoading ? loading : !q.data?.measurements.length ? (
            <EmptyState title="Nenhuma medição na sua vez" />
          ) : (
            <div className="overflow-auto">
              <table className="tabular w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th className={th}>Medição</th>
                    <th className={th}>Obra</th>
                    <th className={th}>Etapa</th>
                    <th className={cn(th, 'text-right')}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.measurements.map((m) => (
                    <tr key={m.id} {...row(() => navigate(`${workPath.measurements(m.workId)}?contrato=${m.contractNumber}&m=${m.id}`))}>
                      <td className={cn(td, 'font-semibold')}>Contrato {m.contractNumber} · medição {m.number}</td>
                      <td className={td}>{m.workCode}</td>
                      <td className={td}>{m.stepName}</td>
                      <td className={cn(td, 'text-right')}>{formatBRL(m.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Contratos para enviar ao UAU" description="Contratos concluídos de concorrências em que você aprovou a última etapa." />
          {q.isLoading ? loading : !q.data?.contracts.length ? (
            <EmptyState title="Nenhum contrato aguardando envio" />
          ) : (
            <div className="overflow-auto">
              <table className="tabular w-full border-separate border-spacing-0 text-sm">
                <thead>
                  <tr>
                    <th className={th}>Solicitação</th>
                    <th className={th}>Concorrência</th>
                    <th className={th}>Contratado</th>
                    <th className={th}>Vigência</th>
                    <th className={cn(th, 'text-right')}>Contrato inicial</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.contracts.map((c) => (
                    <tr key={c.id} {...row(() => navigate(workPath.contract(c.workId, c.id)))}>
                      <td className={cn(td, 'font-semibold')}>{c.code}</td>
                      <td className={td}>
                        <span className="font-medium">{c.competitionCode}</span> <span className="text-ink-700">{c.competitionTitle}</span>
                      </td>
                      <td className={td}>{c.supplierName}</td>
                      <td className={td}>{formatDate(c.startOn)} → {formatDate(c.endOn)}</td>
                      <td className={cn(td, 'text-right')}>{formatBRL(c.totalAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}
