/**
 * Medições dos contratos gravados no UAU.
 *
 * Fluxo: escolher o contrato → (antes da 1ª medição) dizer como medir: no total ou por pavimento de
 * uma estrutura da obra → lançar a medição do período numa grade (pavimentos × serviços), em
 * quantidade ou % do contratado, com saldo e valor ao vivo → salvar o rascunho ou salvar e gravar no
 * UAU. No UAU cada linha vira um acompanhamento do contrato e a medição fica em aberto; aprovação e
 * pagamento seguem lá.
 */
import { Fragment, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { Building2, Pencil, Plus, Send, Server, Trash2 } from 'lucide-react'
import type { ContractRequestDTO, MeasurementDTO, SaveMeasurementInput, WorkStructureDTO } from '@shared/contracts'
import { Decimal } from '@shared/domain/decimal'
import { Alert, Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, Field, Input, KpiStrip, SegmentedControl, Select, Skeleton } from '@/components/ui'
import type { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { cn } from '@/utils/cn'
import { formatBRL, formatDate, formatPercent, formatQuantity } from '@/utils/format'
import { useContract, useContracts } from '@/features/contracts/api'
import { useWorkModel, WorkHeader, WorkPageSkeleton } from '@/features/works/WorkHeader'
import { useMeasurementMutations, useMeasurements, useStructures } from './api'

export function MeasurementsPage() {
  const { workId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const { q, data, ov } = useWorkModel(workId)
  const contracts = useContracts({ workId })
  const inErp = (contracts.data ?? []).filter((c) => c.erpContractId && c.status !== 'cancelled')
  const contractId = params.get('contrato') ?? inErp[0]?.id ?? ''

  if (q.error) return <Alert tone="error" title="Não foi possível carregar a obra">{(q.error as Error).message}</Alert>
  if (!data || !ov) return <WorkPageSkeleton />

  return (
    <div>
      <WorkHeader section="Medições" data={data} ov={ov} strip={false} />
      {contracts.isLoading ? (
        <Skeleton className="h-24" />
      ) : !inErp.length ? (
        <Card>
          <EmptyState title="Nenhum contrato no UAU" description="A medição é feita sobre contratos já gravados no UAU (“Enviar ao UAU” na solicitação concluída)." />
        </Card>
      ) : (
        <div className="grid gap-3">
          <Field label="Contrato" className="max-w-2xl">
            <Select value={contractId} onChange={(e) => setParams({ contrato: e.target.value }, { replace: true })}>
              {inErp.map((c) => (
                <option key={c.id} value={c.id}>UAU nº {c.erpContractId} · {c.supplierName} · {c.code}</option>
              ))}
            </Select>
          </Field>
          {contractId && <ContractMeasurements key={contractId} workId={workId} contractId={contractId} />}
        </div>
      )}
    </div>
  )
}

type Item = ContractRequestDTO['items'][number]
type Floor = { sequence: string; tower: string; name: string }

const ZERO = Decimal.from(0)
const qty = (d: Decimal) => formatQuantity(d.toFixed(4))
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
const nextDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/** Pavimentos (itens da estrutura) com a torre (nível pai) de cada um */
function floorsOf(s: WorkStructureDTO | undefined): Floor[] {
  if (!s) return []
  return s.entries
    .filter((e) => e.kind === 'item')
    .map((e) => {
      const parent = e.sequence.split('.').slice(0, -1).join('.')
      const tower = s.entries.find((t) => t.kind === 'level' && t.sequence === parent)
      return { sequence: e.sequence, tower: tower?.itemDescription ?? '', name: e.itemDescription }
    })
}

/** Quantidade já medida de cada item, somando as medições dadas */
function measuredByItem(ms: MeasurementDTO[]) {
  const out = new Map<string, Decimal>()
  for (const x of ms) for (const l of x.lines) out.set(l.contractItemId, (out.get(l.contractItemId) ?? ZERO).plus(l.quantity))
  return out
}

function ContractMeasurements({ workId, contractId }: { workId: string; contractId: string }) {
  const contract = useContract(contractId)
  const list = useMeasurements(contractId)
  const structures = useStructures(workId)
  const m = useMeasurementMutations(contractId)
  const canManage = useAuth().can('contract.manage')
  const [editor, setEditor] = useState<{ editing: MeasurementDTO | null } | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'send' | 'remove'; m: MeasurementDTO } | null>(null)
  // Erro do envio feito pelo editor ("Salvar e enviar"): a medição já ficou salva e aparece na lista
  const [sendError, setSendError] = useState<string | null>(null)

  const c = contract.data
  if (contract.error) return <Alert tone="error">{(contract.error as Error).message}</Alert>
  if (!c || list.isLoading) return <Skeleton className="h-40" />

  const measurements = list.data ?? []
  const services = c.items.filter((i) => /^IS/i.test(i.code))
  const sent = (structures.data ?? []).filter((s) => s.sentAt)
  const structure = sent.find((s) => s.id === c.structureId)
  const floors = floorsOf(structure)
  const floorLabel = (seq: string | null) => {
    const f = floors.find((x) => x.sequence === seq)
    return f ? `${f.tower ? `${f.tower} · ` : ''}${f.name}` : (seq ?? '')
  }
  const itemOf = (id: string) => c.items.find((i) => i.id === id)
  const valueOf = (x: MeasurementDTO) => Decimal.sum(x.lines.map((l) => { const it = itemOf(l.contractItemId); return it ? Decimal.from(l.quantity).times(it.unitPrice) : ZERO }))
  const contracted = Decimal.sum(services.map((i) => Decimal.from(i.quantity).times(i.unitPrice)))
  const measured = Decimal.sum(measurements.map(valueOf))
  const drafts = measurements.filter((x) => x.erpNumber === null).length
  const error = [m.remove, m.send, m.setStructure].map((x) => x.error).find(Boolean) as ApiError | undefined

  if (editor) {
    return <MeasurementEditor c={c} services={services} structure={structure} floors={floors} measurements={measurements} editing={editor.editing} onClose={(err) => { setEditor(null); setSendError(err ?? null) }} />
  }

  return (
    <>
      <KpiStrip
        items={[
          { label: 'Fornecedor', value: c.supplier.tradeName || c.supplier.legalName, hint: `Contrato UAU nº ${c.erpContractId}` },
          { label: 'Serviços contratados', value: formatBRL(contracted), hint: `${services.length} serviço(s) (IS)` },
          { label: 'Medido', value: formatBRL(measured), hint: contracted.isPositive() ? `${formatPercent(measured.div(contracted).toFixed(6), 1)} do contratado` : undefined },
          { label: 'Saldo a medir', value: formatBRL(contracted.minus(measured)), emphasis: true },
          { label: 'Medições', value: String(measurements.length), hint: drafts ? `${drafts} fora do UAU` : undefined, tone: drafts ? 'warning' : undefined },
        ]}
      />
      {(sendError || error) && <Alert tone="error" className="whitespace-pre-line">{sendError ? `A medição foi salva, mas o envio ao UAU falhou: ${sendError}` : error!.message}</Alert>}
      {!services.length && <Alert tone="warning">Este contrato não tem itens de serviço (IS). Material é medido pela entrega, direto no UAU.</Alert>}

      <Card>
        <CardHeader
          title="Como medir"
          description={structure ? `Por pavimento, na estrutura “${structure.description}” (${floors.length} pavimento(s)).` : 'No total: cada serviço é medido no período, sem pavimento.'}
        />
        <CardBody className="flex flex-wrap items-end gap-3 py-3">
          {measurements.length ? (
            <p className="text-sm text-text-muted">O contrato já tem medição: a forma de medir não muda mais.</p>
          ) : (
            <>
              <Field label="Medir" className="min-w-80">
                <Select value={c.structureId ?? ''} disabled={!canManage || m.setStructure.isPending} onChange={(e) => m.setStructure.mutate(e.target.value || null)}>
                  <option value="">No total (sem pavimento)</option>
                  {sent.map((s) => <option key={s.id} value={s.id}>Por pavimento — {s.description}</option>)}
                </Select>
              </Field>
              <p className="pb-2 text-sm text-text-muted">
                {sent.length ? 'Escolha antes da primeira medição; depois fica fixo.' : 'Para medir por pavimento, grave antes a estrutura da obra no UAU (Contratos › Estruturas).'}
              </p>
            </>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Medições"
          description="O rascunho fica só no app. “Enviar ao UAU” grava os acompanhamentos e a medição em aberto; aprovação e pagamento seguem no UAU."
          actions={canManage && services.length > 0 && (
            <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditor({ editing: null })}>Nova medição</Button>
          )}
        />
        {!measurements.length ? (
          <EmptyState title="Nenhuma medição" description="Use “Nova medição” para lançar o que foi executado no período." />
        ) : (
          <div className="overflow-auto">
            <table className="tabular w-full text-sm">
              <thead className="text-xs text-text-muted">
                <tr className="border-b border-border">
                  <th className="px-4 py-2 text-left">Nº</th>
                  <th className="px-4 py-2 text-left">Período</th>
                  <th className="px-4 py-2 text-left">O que foi medido</th>
                  <th className="px-4 py-2 text-right">Valor</th>
                  <th className="px-4 py-2 text-left">Situação</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {measurements.map((x) => {
                  const started = x.lines.some((l) => l.trackingCode)
                  return (
                    <tr key={x.id} className="border-b border-border align-top last:border-0">
                      <td className="px-4 py-2 font-semibold">{x.number}</td>
                      <td className="px-4 py-2 whitespace-nowrap">{formatDate(x.periodStart)} a {formatDate(x.periodEnd)}</td>
                      <td className="px-4 py-2 text-text-muted">
                        {x.lines.map((l, i) => {
                          const it = itemOf(l.contractItemId)
                          return (
                            <div key={i}>
                              <span className="text-text">{it?.code ?? '?'}</span> · {formatQuantity(l.quantity)} {it?.unit}
                              {l.sequence && <> em {floorLabel(l.sequence)}</>}
                            </div>
                          )
                        })}
                        {x.notes && <div className="mt-1 italic">{x.notes}</div>}
                      </td>
                      <td className="px-4 py-2 text-right font-semibold whitespace-nowrap">{formatBRL(valueOf(x))}</td>
                      <td className="px-4 py-2">
                        {x.erpNumber !== null ? (
                          <Badge tone="success" icon={<Server className="size-3" />}>No UAU · nº {x.erpNumber}</Badge>
                        ) : started ? (
                          <Badge tone="warning" title="Parte dos acompanhamentos já está no UAU; envie de novo para terminar">Envio incompleto</Badge>
                        ) : (
                          <Badge>Rascunho</Badge>
                        )}
                      </td>
                      <td className="px-4 py-2">
                        {canManage && x.erpNumber === null && (
                          <div className="flex justify-end gap-1">
                            {!started && (
                              <>
                                <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditor({ editing: x })}>Editar</Button>
                                <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm({ kind: 'remove', m: x })}>Excluir</Button>
                              </>
                            )}
                            <Button size="sm" icon={<Send className="size-4" />} onClick={() => setConfirm({ kind: 'send', m: x })}>{started ? 'Terminar envio' : 'Enviar ao UAU'}</Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirm?.kind === 'send'}
        title={`Gravar a medição ${confirm?.m.number ?? ''} no UAU?`}
        description={confirm ? `Grava ${confirm.m.lines.length} acompanhamento(s) e a medição em aberto no contrato nº ${c.erpContractId}, total de ${formatBRL(valueOf(confirm.m))}. Depois disso ela não muda pelo app.` : undefined}
        confirmLabel="Enviar ao UAU"
        loading={m.send.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void m.send.mutateAsync(confirm!.m.id).finally(() => setConfirm(null)).catch(() => {})}
      />
      <ConfirmDialog
        open={confirm?.kind === 'remove'}
        title="Excluir a medição?"
        description={confirm ? `Medição ${confirm.m.number} (rascunho, ainda fora do UAU).` : undefined}
        confirmLabel="Excluir"
        tone="danger"
        loading={m.remove.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void m.remove.mutateAsync(confirm!.m.id).finally(() => setConfirm(null)).catch(() => {})}
      />
    </>
  )
}

function MeasurementEditor({ c, services, structure, floors, measurements, editing, onClose }: {
  c: ContractRequestDTO
  services: Item[]
  structure: WorkStructureDTO | undefined
  floors: Floor[]
  measurements: MeasurementDTO[]
  editing: MeasurementDTO | null
  /** err: a medição foi salva, mas o envio ao UAU falhou */
  onClose: (err?: string) => void
}) {
  const m = useMeasurementMutations(c.id)
  const keyOf = (itemId: string, seq: string | null) => `${itemId}|${seq ?? ''}`
  const others = measurements.filter((x) => x.id !== editing?.id)
  // Sugere o período seguinte à última medição (nunca antes do início do contrato)
  const lastEnd = others.map((x) => x.periodEnd).sort().at(-1)
  const suggestedStart = lastEnd && nextDay(lastEnd) > c.startOn ? nextDay(lastEnd) : c.startOn
  const [periodStart, setPeriodStart] = useState(editing?.periodStart ?? suggestedStart)
  const [periodEnd, setPeriodEnd] = useState(editing?.periodEnd ?? (today() > suggestedStart ? today() : suggestedStart))
  const [notes, setNotes] = useState(editing?.notes ?? '')
  const [mode, setMode] = useState<'qty' | 'pct'>('qty')
  const [cells, setCells] = useState<Record<string, string>>(() =>
    Object.fromEntries((editing?.lines ?? []).map((l) => [keyOf(l.contractItemId, l.sequence), formatQuantity(l.quantity)])),
  )
  const [confirmSend, setConfirmSend] = useState(false)

  const before = measuredByItem(others)
  /** Quantidade da célula (digitada, ou % do contratado); null = vazia; 'bad' = inválida */
  const qtyOf = (item: Item, raw: string | undefined): Decimal | null | 'bad' => {
    if (!raw?.trim()) return null
    const d = Decimal.tryParseBR(raw)
    if (!d?.isPositive()) return 'bad'
    return mode === 'qty' ? d : Decimal.from(item.quantity).times(d).div(100, 4)
  }
  const rows = structure ? floors.map((f) => f.sequence) : [null]
  const parsed = services.flatMap((i) => rows.map((seq) => ({ item: i, sequence: seq, q: qtyOf(i, cells[keyOf(i.id, seq)]) })))
  const lines = parsed.flatMap((p) => (p.q && p.q !== 'bad' ? [{ item: p.item, sequence: p.sequence, quantity: p.q }] : []))
  const periodTotal = (i: Item) => Decimal.sum(lines.filter((l) => l.item.id === i.id).map((l) => l.quantity))
  const balanceBefore = (i: Item) => Decimal.from(i.quantity).minus(before.get(i.id) ?? ZERO)
  const balanceAfter = (i: Item) => balanceBefore(i).minus(periodTotal(i))
  const total = Decimal.sum(lines.map((l) => l.quantity.times(l.item.unitPrice)))

  const problems = [
    periodStart < c.startOn && `O período começa antes do início do contrato (${formatDate(c.startOn)}): o UAU não aceita.`,
    periodEnd < periodStart && 'O fim do período vem antes do início.',
    parsed.some((p) => p.q === 'bad') && 'Há valores inválidos na grade (use números maiores que zero).',
    ...services.filter((i) => balanceAfter(i).isNegative()).map((i) => `${i.code} passa do contratado em ${qty(balanceAfter(i).abs())} ${i.unit}.`),
  ].filter((x): x is string => !!x)
  const canSave = !problems.length && lines.length > 0 && !!periodStart && !!periodEnd
  const saveError = [m.create, m.update, m.send].map((x) => x.error).find(Boolean) as ApiError | undefined
  const busy = m.create.isPending || m.update.isPending || m.send.isPending

  const save = async (): Promise<string> => {
    const body: SaveMeasurementInput = {
      periodStart,
      periodEnd,
      notes: notes.trim() || null,
      lines: lines.map((l) => ({
        contractItemId: l.item.id,
        quantity: l.quantity.toFixed(4),
        percent: mode === 'pct' ? l.quantity.div(l.item.quantity).toFixed(6) : null,
        sequence: l.sequence,
      })),
    }
    if (editing) {
      await m.update.mutateAsync({ id: editing.id, ...body })
      return editing.id
    }
    return (await m.create.mutateAsync(body)).id
  }

  const cell = (i: Item, seq: string | null) => {
    const k = keyOf(i.id, seq)
    const v = cells[k] ?? ''
    const q = qtyOf(i, v)
    return (
      <div className="flex items-center gap-1.5">
        <Input
          className={cn('h-8 w-24 text-right', q === 'bad' && 'border-error')}
          inputMode="decimal"
          aria-label={`${i.code}${seq ? ` no pavimento ${seq}` : ''}`}
          placeholder={mode === 'pct' ? '%' : i.unit}
          value={v}
          onChange={(e) => setCells((s) => ({ ...s, [k]: e.target.value }))}
        />
        {mode === 'pct' && q && q !== 'bad' && <span className="text-xs whitespace-nowrap text-text-muted">= {qty(q)} {i.unit}</span>}
      </div>
    )
  }

  return (
    <Card>
      <CardHeader
        title={editing ? `Editar medição ${editing.number}` : 'Nova medição'}
        description={`Contrato UAU nº ${c.erpContractId} · ${c.supplier.tradeName || c.supplier.legalName}${structure ? ` · por pavimento (${structure.description})` : ''}`}
      />
      <CardBody className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-[11rem_11rem_1fr]">
          <Field label="Início do período" required hint={`Contrato desde ${formatDate(c.startOn)}`}>
            <Input type="date" min={c.startOn} value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
          </Field>
          <Field label="Fim do período" required>
            <Input type="date" min={periodStart} value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
          </Field>
          <Field label="Observação (vai para a medição no UAU)">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">Lançar em</span>
          <SegmentedControl
            label="Lançar em"
            value={mode}
            onChange={(k) => { setMode(k); setCells({}) }}
            items={[{ key: 'qty', label: 'Quantidade' }, { key: 'pct', label: '% do contratado' }]}
          />
          <span className="text-xs text-text-muted">
            {structure ? 'Preencha só os pavimentos executados no período; o resto fica em branco.' : 'Preencha só os serviços executados no período.'}
          </span>
        </div>

        <div className="overflow-auto rounded-card border border-border">
          {structure ? (
            <table className="tabular w-full text-sm">
              <thead className="bg-ink-50 text-xs text-text-muted">
                <tr>
                  <th className="sticky left-0 z-10 bg-ink-50 px-3 py-2 text-left align-bottom">
                    <span className="inline-flex items-center gap-1"><Building2 className="size-3.5" /> Pavimento</span>
                  </th>
                  {services.map((i) => (
                    <th key={i.id} className="px-3 py-2 text-left align-bottom font-normal">
                      <div className="min-w-40 max-w-64">
                        <p className="font-semibold text-text">{i.code}</p>
                        <p className="line-clamp-2" title={i.description}>{i.description}</p>
                        <p className="mt-1">Saldo: {qty(balanceBefore(i))} de {formatQuantity(i.quantity)} {i.unit}</p>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {floors.map((f, n) => (
                  <Fragment key={f.sequence}>
                    {f.tower && f.tower !== floors[n - 1]?.tower && (
                      <tr className="border-t border-border bg-ink-50/60">
                        <td colSpan={services.length + 1} className="px-3 py-1 text-xs font-semibold">{f.tower}</td>
                      </tr>
                    )}
                    <tr className="border-t border-border">
                      <td className="sticky left-0 z-10 bg-surface px-3 py-1.5 whitespace-nowrap">
                        {f.name} <span className="text-xs text-text-muted">{f.sequence}</span>
                      </td>
                      {services.map((i) => <td key={i.id} className="px-3 py-1.5">{cell(i, f.sequence)}</td>)}
                    </tr>
                  </Fragment>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-border bg-ink-50 text-xs">
                <tr>
                  <td className="sticky left-0 z-10 bg-ink-50 px-3 py-2 font-semibold">Neste período</td>
                  {services.map((i) => (
                    <td key={i.id} className="px-3 py-2 whitespace-nowrap">
                      <span className="font-semibold">{qty(periodTotal(i))} {i.unit}</span>
                      <span className="text-text-muted"> · {formatBRL(periodTotal(i).times(i.unitPrice))}</span>
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="sticky left-0 z-10 bg-ink-50 px-3 py-2 font-semibold">Saldo depois</td>
                  {services.map((i) => (
                    <td key={i.id} className={cn('px-3 py-2 font-semibold whitespace-nowrap', balanceAfter(i).isNegative() && 'text-error')}>
                      {qty(balanceAfter(i))} {i.unit}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          ) : (
            <table className="tabular w-full text-sm">
              <thead className="bg-ink-50 text-xs text-text-muted">
                <tr>
                  <th className="px-3 py-2 text-left">Serviço</th>
                  <th className="px-3 py-2 text-right">Contratado</th>
                  <th className="px-3 py-2 text-right">Já medido</th>
                  <th className="px-3 py-2 text-left">Medir agora</th>
                  <th className="px-3 py-2 text-right">Valor</th>
                  <th className="px-3 py-2 text-right">Saldo depois</th>
                </tr>
              </thead>
              <tbody>
                {services.map((i) => (
                  <tr key={i.id} className="border-t border-border">
                    <td className="min-w-56 px-3 py-1.5"><span className="font-semibold">{i.code}</span> · {i.description}</td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">{formatQuantity(i.quantity)} {i.unit}</td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">{qty(before.get(i.id) ?? ZERO)} {i.unit}</td>
                    <td className="px-3 py-1.5">{cell(i, null)}</td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">{formatBRL(periodTotal(i).times(i.unitPrice))}</td>
                    <td className={cn('px-3 py-1.5 text-right font-semibold whitespace-nowrap', balanceAfter(i).isNegative() && 'text-error')}>
                      {qty(balanceAfter(i))} {i.unit}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {problems.length > 0 && (
          <Alert tone="warning" title="Corrija antes de salvar">
            <ul className="list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          </Alert>
        )}
        {saveError && <Alert tone="error" className="whitespace-pre-line">{saveError.message}</Alert>}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <p className="text-sm">
            <span className="text-text-muted">Total da medição: </span>
            <span className="tabular text-lg font-semibold">{formatBRL(total)}</span>
            <span className="text-text-muted"> · {lines.length} linha(s)</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => onClose()} disabled={busy}>Cancelar</Button>
            <Button disabled={!canSave} loading={m.create.isPending || m.update.isPending} onClick={() => void save().then(() => onClose()).catch(() => {})}>
              Salvar rascunho
            </Button>
            <Button variant="primary" icon={<Send className="size-4" />} disabled={!canSave || busy} onClick={() => setConfirmSend(true)}>
              Salvar e enviar ao UAU
            </Button>
          </div>
        </div>
      </CardBody>

      <ConfirmDialog
        open={confirmSend}
        title="Salvar e gravar a medição no UAU?"
        description={`${lines.length} acompanhamento(s) e a medição em aberto no contrato nº ${c.erpContractId}, total de ${formatBRL(total)}. Depois disso ela não muda pelo app.`}
        confirmLabel="Enviar ao UAU"
        loading={busy}
        onCancel={() => setConfirmSend(false)}
        onConfirm={() =>
          void save()
            .then((id) => m.send.mutateAsync(id).then(() => onClose(), (e: ApiError) => onClose(e.message)))
            .catch(() => setConfirmSend(false))
        }
      />
    </Card>
  )
}
