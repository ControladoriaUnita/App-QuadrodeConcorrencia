import { useMemo, useState } from 'react'
import { REQUEST_KIND_LABEL, REQUEST_ORIGIN_LABEL } from '@shared/domain/approval/flows'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { AlertTriangle, ChevronDown, ClipboardList, FileSignature, Link2, FilePlus2, GitBranch, History, Lock, Paperclip, Send, ShieldCheck, Table2, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { buildQcMap } from '@shared/domain/competition/qc-map'
import { PageHeader } from '@/components/layout/PageHeader'
import { Alert, Badge, Button, ConfirmDialog, Dialog, Field, KpiStrip, Select, Skeleton, Tabs, Textarea, toneClasses } from '@/components/ui'
import { cn } from '@/utils/cn'
import { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useContracts, useCreateContract } from '@/features/contracts/api'
import { contractStatus } from '@/features/contracts/status'
import { ContractRequestPanel } from '@/features/contracts/ContractRequestPanel'
import { formatBRL, formatDateTime, formatPercent, formatRevision } from '@/utils/format'
import { DevActions } from '@/features/dev/DevActions'
import { AttachmentsPanel } from '@/features/attachments/AttachmentsPanel'
import { FlowPicker } from '@/features/approvals/FlowPicker'
import { useCompetition, useCreateRevision, useQcMutations } from './api'
import { QcPaymentsPanel } from '@/features/payments/QcPaymentsPanel'
import { ApprovalsPanel } from './ApprovalsPanel'
import { AuditPanel } from './AuditPanel'
import { LinksPanel } from './LinksPanel'
import { QcGrid } from './QcGrid'
import { RevisionForm } from './RevisionForm'
import { SuppliersPanel } from './SuppliersPanel'
import { budgetTone, competitionStatus, revisionStatus } from './status'

type TabKey = 'vinculos' | 'mapa' | 'fornecedores' | 'dados' | 'contrato' | 'anexos' | 'aprovacoes' | 'historico'
const today = () => new Date().toISOString().slice(0, 10)

export function CompetitionPage() {
  const { id = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const revisionParam = params.get('rev') ?? undefined
  const tab = (params.get('aba') as TabKey) ?? 'vinculos'
  const setTab = (k: TabKey) => setParams((p) => (p.set('aba', k), p), { replace: true })

  const q = useCompetition(id, revisionParam)
  const detail = q.data
  const map = useMemo(() => (detail ? buildQcMap(detail, { today: today() }) : null), [detail])
  const m = useQcMutations(id, detail?.revision.id ?? '')
  const newRevision = useCreateRevision(id)
  const { can } = useAuth()
  const navigate = useNavigate()
  const contracts = useContracts({ competitionId: id }, can('contract.read'))
  const createContract = useCreateContract()
  // Com cotação escolhida pode haver uma solicitação por empresa
  const activeContracts = contracts.data?.filter((x) => x.status !== 'cancelled') ?? []

  // QC de material termina em ordens de compra (GP); o que já tinha contrato segue nele
  const purchase = detail?.competition.requestKind === 'material' && !activeContracts.length
  const endTab = can(purchase ? 'payment.read' : 'contract.read')

  const [confirmSubmit, setConfirmSubmit] = useState(false)
  const [flowId, setFlowId] = useState('')
  const [revisionDialog, setRevisionDialog] = useState(false)
  const [reason, setReason] = useState('')

  const anyError = [m.addLines, m.removeItem, m.removeReference, m.setReferenceLines, m.addItem, m.fillFromReferences, m.setItemReferences, m.updateRevision, m.updateItem, m.addSupplier, m.updateSupplier, m.removeSupplier, m.upsertPrices, m.submit, m.decide, newRevision, createContract]
    .map((x) => x.error)
    .find(Boolean) as ApiError | undefined

  if (q.isLoading || !detail || !map) {
    if (q.error) return <Alert tone="error" title="Não foi possível carregar a concorrência">{(q.error as Error).message}</Alert>
    return (
      <div className="grid gap-4">
        <Skeleton className="h-16 w-1/2" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-20" />)}</div>
        <Skeleton className="h-96" />
      </div>
    )
  }

  const { competition: c, revision: r } = detail
  const rs = revisionStatus[r.status]
  /** R01 em diante: a revisão é do mapa (criar, trocar e enviar ficam na aba dele) */
  const isRevision = r.number > 0
  const winner = map.winner
  const lowest = map.lowestComplete
  const lowestSupplier = lowest && detail.suppliers.find((s) => s.id === lowest.competitionSupplierId)

  return (
    <div>
      <PageHeader
        backTo={`/obras/${c.workId}/concorrencias`}
        eyebrow={`Obra ${c.workCode} · ${c.workName}`}
        title={`${c.code} — ${c.title}`}
        meta={
          <>
            <Badge tone={competitionStatus[c.status].tone}>{competitionStatus[c.status].label}</Badge>
            <Badge tone={rs.tone}>{formatRevision(r.number)} · {rs.label}</Badge>
            {c.requestKind && <Badge tone="neutral">{REQUEST_KIND_LABEL[c.requestKind]}</Badge>}
            {c.origin && <Badge tone="neutral">Origem: {REQUEST_ORIGIN_LABEL[c.origin]}</Badge>}
            {c.directorName && <Badge tone="info">Diretor: {c.directorName}</Badge>}
          </>
        }
        description={
          <span className="flex flex-wrap items-center gap-1.5">
            <span>IPs de planejamento:</span>
            {[...new Set(detail.links.map((l) => l.packageCode).filter(Boolean))].sort().map((p) => (
              <Badge key={p} tone="neutral">{p}</Badge>
            ))}
            {r.reason && <span className="ml-2">· Motivo da revisão: {r.reason}</span>}
          </span>
        }
        actions={
          <>
            <DevActions
              entity="competition"
              id={c.id}
              label={`a concorrência ${c.code}`}
              reopen={r.status !== 'draft' && detail.revisions.every((x) => x.number <= r.number) ? `A ${formatRevision(r.number)} volta a rascunho e tudo nela pode ser editado. As aprovações dela são desfeitas: será preciso enviar de novo. Contratos já concluídos não mudam.` : null}
              remove="Saem todas as revisões, cotações, aprovações, contratos, aditivos, medições e anexos, e a verba usada volta ao orçamento. O que já está no UAU continua lá."
              onDeleted={() => navigate(`/obras/${c.workId}/concorrencias`)}
            />
            {activeContracts.map((ac) => (
              <Button
                key={ac.id}
                icon={<FileSignature className="size-4" />}
                title={`${contractStatus[ac.status].label} · ${ac.supplierName}`}
                onClick={() => setTab('contrato')}
              >
                Solicitação {ac.code}
              </Button>
            ))}
            {detail.can.createContract && (
              <Button
                variant={detail.can.submit ? 'secondary' : 'primary'}
                icon={<FileSignature className="size-4" />}
                loading={createContract.isPending}
                onClick={async () => {
                  await createContract.mutateAsync(c.id)
                  setTab('contrato')
                }}
              >
                Gerar solicitação de contrato
              </Button>
            )}
            {/* O 1º envio fica na aba "Solicitação de contrato"; o das revisões, no mapa */}
            {detail.can.submit && !isRevision && tab !== 'contrato' && endTab && (
              <Button icon={<Send className="size-4" />} onClick={() => setTab('contrato')}>
                {purchase ? 'Envio para aprovação' : 'Solicitação e envio'}
              </Button>
            )}
            {detail.can.submit && !isRevision && !endTab && (
              <Button variant="primary" icon={<Send className="size-4" />} onClick={() => setConfirmSubmit(true)}>
                Enviar para aprovação
              </Button>
            )}
          </>
        }
      />

      <div className="mb-3 grid gap-2">
        {r.frozenAt && (
          <CompactNotice tone="success" icon={<Lock className="size-4" />}>
            <span className="font-semibold">Revisão aprovada e congelada em {formatDateTime(r.frozenAt)}</span>
            <span className="text-ink-700"> · snapshot imutável (hash <code className="text-xs">{r.snapshotHash?.slice(0, 12)}…</code>); o ERP não altera esta revisão.</span>
          </CompactNotice>
        )}
        {r.status === 'draft' && map.issues.length > 0 && <IssuesBar issues={map.issues.map((i) => i.message)} />}
        {anyError && (
          <Alert tone="error" title={anyError.message}>
            {Array.isArray(anyError.details) && (
              <ul className="mt-1 list-disc pl-5">{(anyError.details as { message: string }[]).map((d) => <li key={d.message}>{d.message}</li>)}</ul>
            )}
            {anyError.correlationId && <span className="text-xs">Protocolo: {anyError.correlationId}</span>}
          </Alert>
        )}
      </div>

      <KpiStrip
        className="mb-3"
        items={[
          { label: 'Total orçado', value: formatBRL(map.budgetTotal), hint: `${detail.items.length} insumos` },
          { label: 'Verba disponível (orçado − utilizado ± ajustes)', value: formatBRL(map.available) },
          {
            label: 'Menor proposta completa',
            value: lowest ? formatBRL(lowest.total) : '—',
            hint: lowestSupplier ? `${lowestSupplier.tradeName || lowestSupplier.legalName} · ${formatPercent(lowest!.resultRatio, 1)}` : 'nenhuma completa',
            tone: lowest ? (lowest.result.isNegative() ? 'error' : 'success') : undefined,
          },
          {
            label: 'Melhor condição por item',
            value: formatBRL(map.mixTotal),
            hint: `resultado ${formatBRL(map.mixComparison.result)}`,
            tone: budgetTone[map.mixComparison.status],
          },
          {
            label: 'Vencedora indicada',
            emphasis: !!winner,
            value: winner ? formatBRL(winner.summary.total) : '—',
            hint: winner
              ? `${detail.suppliers.find((s) => s.id === winner.summary.competitionSupplierId)?.tradeName ?? ''} · ${formatPercent(winner.comparison.resultRatio, 1)}`
              : 'não definida',
            tone: winner ? budgetTone[winner.comparison.status] : undefined,
          },
        ]}
      />

      <div className="mb-3">
        <Tabs<TabKey>
          sticky
          value={tab}
          onChange={setTab}
          items={[
            {
              key: 'vinculos',
              label: 'Vínculos e insumos',
              icon: <Link2 className="size-4" />,
              count: map.unusedReferenceIds.length || undefined,
            },
            { key: 'mapa', label: 'Mapa de cotação', icon: <Table2 className="size-4" />, count: detail.items.length || undefined },
            { key: 'fornecedores', label: 'Fornecedores e condições', icon: <Users className="size-4" />, count: detail.suppliers.length },
            { key: 'dados', label: 'Dados do QC', icon: <ClipboardList className="size-4" /> },
            { key: 'anexos', label: 'Anexos', icon: <Paperclip className="size-4" /> },
            ...(endTab ? [{ key: 'contrato' as const, label: purchase ? 'Ordens de compra' : 'Solicitação de contrato', icon: <FileSignature className="size-4" />, count: activeContracts.length || undefined }] : []),
            { key: 'aprovacoes', label: 'Aprovações', icon: <ShieldCheck className="size-4" /> },
            ...(can('audit.read') ? [{ key: 'historico' as const, label: 'Histórico', icon: <History className="size-4" /> }] : []),
          ]}
        />
      </div>

      {tab === 'mapa' && (
        <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Revisão do mapa">
          <label className="flex items-center gap-2 text-sm text-text-muted">
            <GitBranch className="size-4" aria-hidden />
            <Select
              aria-label="Revisão"
              className="h-8 w-auto"
              value={r.id}
              onChange={(e) => setParams((p) => (p.set('rev', e.target.value), p))}
            >
              {detail.revisions.map((x) => (
                <option key={x.id} value={x.id}>{formatRevision(x.number)} — {revisionStatus[x.status].label}</option>
              ))}
            </Select>
          </label>
          {detail.can.createRevision && (
            <Button icon={<FilePlus2 className="size-4" />} onClick={() => setRevisionDialog(true)}>
              Nova revisão
            </Button>
          )}
          {detail.can.submit && isRevision && (
            <Button variant="primary" icon={<Send className="size-4" />} onClick={() => setConfirmSubmit(true)}>
              Enviar revisão para aprovação
            </Button>
          )}
        </div>
      )}
      {tab === 'mapa' && (
        <QcGrid
          detail={detail}
          map={map}
          today={today()}
          saving={m.addItem.isPending || m.setItemReferences.isPending || m.updateItem.isPending || m.fillFromReferences.isPending}
          onPrice={(competitionSupplierId, itemId, unitPrice) => m.upsertPrices.mutate({ prices: [{ competitionSupplierId, itemId, unitPrice }] })}
          onUpdateItem={(itemId, patch) => m.updateItem.mutate({ itemId, ...patch })}
          onAddItem={(input) => m.addItem.mutateAsync(input)}
          onFill={() => m.fillFromReferences.mutate()}
          onSaveItem={async (itemId, referenceIds, patch) => {
            if (referenceIds) await m.setItemReferences.mutateAsync({ itemId, referenceIds })
            if (patch) await m.updateItem.mutateAsync({ itemId, ...patch })
          }}
          onRemoveItem={(itemId) => m.removeItem.mutate(itemId)}
        />
      )}
      {tab === 'contrato' && endTab && purchase && (
        <QcPaymentsPanel
          competitionId={c.id}
          workId={c.workId}
          qcSubmit={{ can: detail.can.submit && !isRevision, pending: m.submit.isPending, issues: map.issues.length, onSubmit: () => setConfirmSubmit(true) }}
          dataForm={detail.can.edit ? <RevisionForm detail={detail} map={map} saving={m.updateRevision.isPending} onSave={(v) => m.updateRevision.mutate(v)} /> : undefined}
        />
      )}
      {tab === 'contrato' && endTab && !purchase && (
        <ContractRequestPanel
          competitionId={c.id}
          workId={c.workId}
          canCreate={detail.can.createContract}
          qcSubmit={{ can: detail.can.submit && !isRevision, pending: m.submit.isPending, issues: map.issues.length, onSubmit: () => setConfirmSubmit(true) }}
          autoCreate={r.status === 'draft'}
          dataForm={detail.can.edit ? <RevisionForm detail={detail} map={map} saving={m.updateRevision.isPending} onSave={(v) => m.updateRevision.mutate(v)} /> : undefined}
        />
      )}
      {tab === 'vinculos' && (
        <LinksPanel
          detail={detail}
          map={map}
          saving={m.setReferenceLines.isPending || m.removeReference.isPending}
          adding={m.addLines.isPending}
          onSaveLines={(referenceId, links) => m.setReferenceLines.mutate({ referenceId, links })}
          onAddLines={(selection, fillMap) => m.addLines.mutateAsync({ selection, fillMap })}
          onRemoveReference={(referenceId) => m.removeReference.mutate(referenceId)}
        />
      )}
      {tab === 'anexos' && (
        <AttachmentsPanel
          target={{ workId: c.workId, entityType: 'competition', entityId: c.id }}
          categories={['proposal', 'memorial', 'supplier_document', 'other']}
          defaultCategory="proposal"
          suppliers={detail.suppliers.map((s) => ({ id: s.id, name: s.tradeName || s.legalName }))}
          title="Anexos da concorrência"
          description="Propostas dos fornecedores, memoriais descritivos, projetos e documentos. Valem para todas as revisões do QC."
        />
      )}
      {tab === 'dados' && <RevisionForm detail={detail} map={map} saving={m.updateRevision.isPending} onSave={(v) => m.updateRevision.mutate(v)} />}
      {tab === 'fornecedores' && (
        <SuppliersPanel
          detail={detail}
          map={map}
          today={today()}
          adding={m.addSupplier.isPending}
          onAdd={(sid) => m.addSupplier.mutateAsync(sid)}
          onAddExternal={(b) => m.addExternalSupplier.mutateAsync(b)}
          onUpdate={(sid, patch) => m.updateSupplier.mutate({ id: sid, ...patch })}
          onRemove={(sid) => m.removeSupplier.mutateAsync(sid)}
        />
      )}
      {tab === 'aprovacoes' && <ApprovalsPanel detail={detail} map={map} deciding={m.decide.isPending} onDecide={(d) => m.decide.mutate(d)} />}
      {tab === 'historico' && <AuditPanel detail={detail} />}

      <ConfirmDialog
        open={confirmSubmit}
        title="Enviar para aprovação?"
        description="A revisão fica bloqueada para edição enquanto estiver em aprovação. As etapas vêm do fluxo escolhido e da alçada do valor; com desvio de custo ou quantidade em alguma linha do mapa, entram também as etapas de desvio."
        confirmLabel="Enviar"
        confirmDisabled={!flowId}
        loading={m.submit.isPending}
        onCancel={() => {
          setConfirmSubmit(false)
          setFlowId('')
        }}
        onConfirm={async () => {
          try {
            await m.submit.mutateAsync(flowId)
            setTab('aprovacoes')
          } finally {
            setConfirmSubmit(false)
            setFlowId('')
          }
        }}
      >
        {confirmSubmit && <FlowPicker request={detail.competition} value={flowId} onChange={setFlowId} />}
        {map.issues.length > 0 && (
          <Alert tone="warning" title="Há pendências">
            O envio será recusado até que sejam resolvidas.
          </Alert>
        )}
      </ConfirmDialog>

      <Dialog
        open={revisionDialog}
        onClose={() => setRevisionDialog(false)}
        title="Nova revisão"
        description={`A ${formatRevision(detail.revisions.length)} será criada a partir da ${r.status === 'draft' ? 'revisão atual' : 'última revisão aprovada/reprovada'}, com itens, fornecedores e preços copiados. A revisão anterior fica guardada, só para consulta.`}
        footer={
          <>
            <Button variant="ghost" className="mr-auto" onClick={() => setRevisionDialog(false)}>Cancelar</Button>
            <Button
              variant="primary"
              disabled={reason.trim().length < 5}
              loading={newRevision.isPending}
              onClick={async () => {
                const { revisionId } = await newRevision.mutateAsync(reason.trim())
                setRevisionDialog(false)
                setReason('')
                setParams((p) => (p.set('rev', revisionId), p.set('aba', 'mapa'), p))
              }}
            >
              Criar revisão
            </Button>
          </>
        }
      >
        <Field label="Motivo da revisão" required>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </Dialog>
    </div>
  )
}

/** Aviso de uma linha (substitui alertas altos no topo do QC). */
function CompactNotice({ tone, icon, children }: { tone: 'success' | 'warning'; icon: ReactNode; children: ReactNode }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2 overflow-hidden rounded-card border px-3 py-1.5 text-sm', toneClasses[tone], tone === 'success' ? 'border-success/30' : 'border-warning/30')}>
      <span className="shrink-0">{icon}</span>
      <p className="min-w-0 truncate">{children}</p>
    </div>
  )
}

/** Pendências para envio: uma linha resumida, expansível para a lista completa. */
function IssuesBar({ issues }: { issues: string[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={cn('min-w-0 overflow-hidden rounded-card border border-warning/30 text-sm', toneClasses.warning)}>
      <button type="button" className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <AlertTriangle className="size-4 shrink-0" aria-hidden />
        <span className="shrink-0 font-semibold">{issues.length} pendência(s) para envio à aprovação</span>
        {!open && <span className="min-w-0 truncate text-ink-700">· {issues.join(' · ')}</span>}
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs font-medium">
          {open ? 'Recolher' : 'Ver todas'}
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
        </span>
      </button>
      {open && (
        <ul className="list-disc border-t border-warning/20 py-2 pr-3 pl-10 text-ink-700">
          {issues.map((i) => <li key={i}>{i}</li>)}
        </ul>
      )}
    </div>
  )
}
