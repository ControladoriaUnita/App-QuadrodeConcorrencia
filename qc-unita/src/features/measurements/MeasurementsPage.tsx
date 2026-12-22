/**
 * Medições dos contratos de serviço da obra, lidos do UAU (itens, preços, o já medido e a estrutura
 * ligada ao contrato lá).
 *
 * Fluxo: escolher o contrato → lançar a medição do período numa grade (pavimentos × serviços), em
 * quantidade ou % do contratado, com saldo e valor ao vivo → enviar para aprovação (fluxo "Medição de
 * contrato") → aprovada, "Enviar ao UAU" grava os anexos, os acompanhamentos e a medição em aberto.
 * Aprovação final e pagamento seguem no UAU.
 */
import { Fragment, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { Building2, Check, CornerUpLeft, Pencil, Plus, Send, Server, Trash2, Upload, X } from 'lucide-react'
import type { MeasurementContractDTO, MeasurementContractItemDTO, MeasurementDTO, MeasurementStatus, SaveMeasurementInput, StructureEntryDTO } from '@shared/contracts'
import { Decimal } from '@shared/domain/decimal'
import { Alert, Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, Field, Input, KpiStrip, SegmentedControl, Select, Skeleton, Textarea, type Tone } from '@/components/ui'
import type { ApiError } from '@/lib/api'
import { cn } from '@/utils/cn'
import { formatBRL, formatDate, formatPercent, formatQuantity } from '@/utils/format'
import { AttachmentsPanel } from '@/features/attachments/AttachmentsPanel'
import { DevActions } from '@/features/dev/DevActions'
import { useWorkModel, WorkHeader, WorkPageSkeleton } from '@/features/works/WorkHeader'
import { useMeasurementContract, useMeasurementContracts, useMeasurementMutations } from './api'

const STATUS: Record<MeasurementStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Rascunho', tone: 'neutral' },
  submitted: { label: 'Em aprovação', tone: 'warning' },
  approved: { label: 'Aprovada', tone: 'success' },
  rejected: { label: 'Reprovada', tone: 'error' },
}

export function MeasurementsPage() {
  const { workId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const { q, data, ov } = useWorkModel(workId)
  const contracts = useMeasurementContracts(workId)
  const list = contracts.data ?? []
  const number = Number(params.get('contrato') ?? list[0]?.number ?? 0)

  if (q.error) return <Alert tone="error" title="Não foi possível carregar a obra">{(q.error as Error).message}</Alert>
  if (!data || !ov) return <WorkPageSkeleton />

  return (
    <div>
      <WorkHeader section="Medições" data={data} ov={ov} strip={false} />
      {contracts.error ? (
        <Alert tone="error" title="Não foi possível ler os contratos no UAU">{(contracts.error as Error).message}</Alert>
      ) : contracts.isLoading ? (
        <Skeleton className="h-24" />
      ) : !list.length ? (
        <Card>
          <EmptyState title="Nenhum contrato de serviço no UAU" description="A medição é feita sobre os contratos da obra no UAU que têm itens de serviço (IS)." />
        </Card>
      ) : (
        <div className="grid gap-3">
          <Field label="Contrato (UAU)" className="max-w-2xl">
            <Select value={String(number)} onChange={(e) => setParams({ contrato: e.target.value }, { replace: true })}>
              {list.map((c) => (
                <option key={c.number} value={c.number}>nº {c.number} · {c.supplierName} · {c.object}</option>
              ))}
            </Select>
          </Field>
          {number > 0 && <ContractMeasurements key={number} workId={workId} number={number} openId={params.get('m')} />}
        </div>
      )}
    </div>
  )
}

type Item = MeasurementContractItemDTO
/** Unidade medida: pavimento (estrutura de 2 níveis) ou apartamento (3 níveis, com o pavimento em floor) */
type Floor = { sequence: string; tower: string; towerSeq: string; floor: string | null; floorSeq: string | null; name: string }
const unitLabel = (f: Floor) => [f.tower, f.floor, f.name].filter(Boolean).join(' · ')

const ZERO = Decimal.from(0)
const qty = (d: Decimal) => formatQuantity(d.toFixed(4))
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
const nextDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/**
 * Unidades medidas (itens da estrutura) com a torre e o pavimento de cada uma.
 * 2 níveis (torre › pavimento): o item é o pavimento. 3 níveis (torre › pavimento › apartamento): o
 * item é o apartamento e o pavimento é o nível pai.
 */
function floorsOf(entries: StructureEntryDTO[]): Floor[] {
  const levels = new Map(entries.filter((e) => e.kind === 'level').map((e) => [e.sequence, e.itemDescription]))
  return entries
    .filter((e) => e.kind === 'item')
    .map((e) => {
      const parts = e.sequence.split('.')
      const ancestors = parts.slice(1).map((_, k) => parts.slice(0, k + 1).join('.')).filter((q) => levels.has(q))
      const tower = ancestors[0]
      const floor = ancestors.length > 1 ? ancestors.at(-1)! : null
      return { sequence: e.sequence, tower: tower ? levels.get(tower)! : '', towerSeq: tower ?? '', floor: floor ? levels.get(floor)! : null, floorSeq: floor, name: e.itemDescription }
    })
}

/** Já medido por item: o que está no UAU + as medições do app ainda fora dele (menos a ignorada) */
function measuredByItem(c: MeasurementContractDTO, ms: MeasurementDTO[], skipId: string | null = null) {
  const out = new Map(c.items.map((i) => [i.item, Decimal.from(i.measured)]))
  for (const x of ms) if (x.id !== skipId && x.erpNumber === null) for (const l of x.lines) out.set(l.item, (out.get(l.item) ?? ZERO).plus(l.quantity))
  return out
}

function ContractMeasurements({ workId, number, openId }: { workId: string; number: number; openId: string | null }) {
  const q = useMeasurementContract(workId, number)
  const m = useMeasurementMutations(workId, number)
  const [editor, setEditor] = useState<{ editing: MeasurementDTO | null } | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'send' | 'remove'; m: MeasurementDTO } | null>(null)
  const [deciding, setDeciding] = useState<{ decision: 'approved' | 'rejected' | 'returned'; m: MeasurementDTO } | null>(null)
  const [comment, setComment] = useState('')
  const [planningMonth, setPlanningMonth] = useState('')
  const [selected, setSelected] = useState<string | null>(openId)

  if (q.error) return <Alert tone="error" className="whitespace-pre-line">{(q.error as Error).message}</Alert>
  if (!q.data) return <Skeleton className="h-40" />

  const { contract: c, measurements, canManage } = q.data
  const floors = c.structure ? floorsOf(c.structure.entries) : []
  const floorLabel = (seq: string | null) => {
    const f = floors.find((x) => x.sequence === seq)
    return f ? unitLabel(f) : (seq ?? '')
  }
  const itemOf = (n: number) => c.items.find((i) => i.item === n)
  const supplierName = (id: string | null) => (id && c.suppliers.find((s) => s.id === id)?.name) || c.supplierName
  const contracted = Decimal.sum(c.items.map((i) => Decimal.from(i.quantity).times(i.unitPrice)))
  const measured = Decimal.sum([...measuredByItem(c, measurements)].map(([n, d]) => d.times(itemOf(n)?.unitPrice ?? 0)))
  const pending = measurements.filter((x) => x.erpNumber === null).length
  const error = [m.remove, m.send, m.submit].map((x) => x.error).find(Boolean) as ApiError | undefined
  const open = measurements.find((x) => x.id === selected) ?? null

  if (editor) {
    return <MeasurementEditor workId={workId} c={c} floors={floors} measurements={measurements} editing={editor.editing} onClose={() => setEditor(null)} />
  }

  return (
    <>
      <KpiStrip
        items={[
          { label: 'Fornecedor', value: c.supplierName, hint: `Contrato UAU nº ${c.number}` },
          { label: 'Serviços contratados', value: formatBRL(contracted), hint: `${c.items.length} serviço(s) (IS)` },
          { label: 'Medido', value: formatBRL(measured), hint: contracted.isPositive() ? `${formatPercent(measured.div(contracted).toFixed(6), 1)} do contratado (UAU + app)` : undefined },
          { label: 'Saldo a medir', value: formatBRL(contracted.minus(measured)), emphasis: true },
          { label: 'Medições no app', value: String(measurements.length), hint: pending ? `${pending} fora do UAU` : undefined, tone: pending ? 'warning' : undefined },
        ]}
      />
      {c.structureWarning && <Alert tone="warning">{c.structureWarning}</Alert>}
      {error && <Alert tone="error" className="whitespace-pre-line">{error.message}</Alert>}
      {m.send.data && <Alert tone="success" title={`Medição gravada no UAU com o nº ${m.send.data.erpNumber}.`} />}

      <Card>
        <CardHeader
          title="Medições"
          description={`${c.structure ? `Por ${floors.some((f) => f.floor) ? 'apartamento' : 'pavimento'}, na estrutura ligada ao contrato no UAU (${floors.length} unidade(s)).` : 'No total: o contrato não tem estrutura ligada no UAU.'} A medição passa pela aprovação no app; aprovada, “Enviar ao UAU” grava os acompanhamentos e a medição em aberto.`}
          actions={canManage && (
            <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditor({ editing: null })}>Nova medição</Button>
          )}
        />
        {!measurements.length ? (
          <EmptyState title="Nenhuma medição no app" description="Use “Nova medição” para lançar o que foi executado no período." />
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
                    <tr key={x.id} className={cn('cursor-pointer border-b border-border align-top last:border-0 hover:bg-ink-50/60', x.id === selected && 'bg-primary-soft/40')} onClick={() => setSelected(x.id === selected ? null : x.id)}>
                      <td className="px-4 py-2 font-semibold">{x.number}</td>
                      <td className="px-4 py-2 whitespace-nowrap">{formatDate(x.periodStart)} a {formatDate(x.periodEnd)}</td>
                      <td className="px-4 py-2 text-text-muted">
                        {x.lines.map((l, i) => (
                          <div key={i}>
                            <span className="text-text">{l.code}</span> · {formatQuantity(l.quantity)} {itemOf(l.item)?.unit}
                            {l.sequence && <> em {floorLabel(l.sequence)}</>}
                          </div>
                        ))}
                        {c.suppliers.length > 0 && <div className="mt-1">Fornecedor: {supplierName(x.supplierId)}</div>}
                        {x.notes && <div className="mt-1 italic">{x.notes}</div>}
                      </td>
                      <td className="px-4 py-2 text-right font-semibold whitespace-nowrap">{formatBRL(x.total)}</td>
                      <td className="px-4 py-2">
                        {x.erpNumber !== null ? (
                          <Badge tone="success" icon={<Server className="size-3" />}>No UAU · nº {x.erpNumber}</Badge>
                        ) : started ? (
                          <Badge tone="warning" title="Parte dos acompanhamentos já está no UAU; envie de novo para terminar">Envio incompleto</Badge>
                        ) : (
                          <Badge tone={STATUS[x.status].tone}>{STATUS[x.status].label}</Badge>
                        )}
                      </td>
                      <td className="px-4 py-2" onClick={(e) => e.stopPropagation()}>
                        {(started || x.erpNumber !== null) && (
                          <DevActions entity="measurement" id={x.id} label={`a medição ${x.number}`} remove="A medição sai só daqui: o que já foi gravado no UAU continua lá, e medir de novo pode duplicar." />
                        )}
                        <div className="flex flex-wrap justify-end gap-1">
                          {x.can.edit && <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditor({ editing: x })}>Editar</Button>}
                          {x.can.submit && <Button size="sm" icon={<Upload className="size-4" />} loading={m.submit.isPending} onClick={() => m.submit.mutate(x.id)}>Enviar para aprovação</Button>}
                          {x.can.decide && (
                            <>
                              <Button size="sm" variant="primary" icon={<Check className="size-4" />} onClick={() => setDeciding({ decision: 'approved', m: x })}>Aprovar</Button>
                              <Button size="sm" variant="ghost" icon={<CornerUpLeft className="size-4" />} onClick={() => setDeciding({ decision: 'returned', m: x })}>Devolver</Button>
                              <Button size="sm" variant="ghost" icon={<X className="size-4" />} onClick={() => setDeciding({ decision: 'rejected', m: x })}>Reprovar</Button>
                            </>
                          )}
                          {x.can.send && <Button size="sm" variant="primary" icon={<Send className="size-4" />} onClick={() => { setPlanningMonth(x.periodEnd.slice(0, 7)); setConfirm({ kind: 'send', m: x }) }}>{started ? 'Terminar envio' : 'Enviar ao UAU'}</Button>}
                          {x.can.remove && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm({ kind: 'remove', m: x })}>Excluir</Button>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {open && (
        <Card>
          <CardHeader title={`Medição ${open.number}`} description={`Lançada por ${open.createdByName ?? '—'} em ${formatDate(open.createdAt)}`} />
          <CardBody className="grid gap-4">
            {open.approvals.length > 0 && (
              <ol className="grid gap-1 text-sm" aria-label="Aprovação">
                {open.approvals.map((a) => (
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
            <AttachmentsPanel
              target={{ workId, entityType: 'contract_measurement', entityId: open.id }}
              categories={['other']}
              defaultCategory="other"
              title="Anexos (fotos, planilha de medição)"
              description="Vão ao UAU, no contrato, junto com a medição."
            />
          </CardBody>
        </Card>
      )}

      <ConfirmDialog
        open={confirm?.kind === 'send'}
        title={`Gravar a medição ${confirm?.m.number ?? ''} no UAU?`}
        description={confirm ? `Grava os anexos, ${confirm.m.lines.length} acompanhamento(s) e a medição em aberto no contrato nº ${c.number}, total de ${formatBRL(confirm.m.total)}. Depois disso ela não muda pelo app.` : undefined}
        confirmLabel="Enviar ao UAU"
        loading={m.send.isPending}
        confirmDisabled={!/^\d{4}-\d{2}$/.test(planningMonth)}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void m.send.mutateAsync({ id: confirm!.m.id, planningMonth }).finally(() => setConfirm(null)).catch(() => {})}
      >
        <Field label="Mês PL (planejamento)" required hint="Mês do planejamento em que os acompanhamentos entram no UAU.">
          <Input type="month" value={planningMonth} onChange={(e) => setPlanningMonth(e.target.value)} />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm?.kind === 'remove'}
        title="Excluir a medição?"
        description={confirm ? `Medição ${confirm.m.number} (ainda fora do UAU).` : undefined}
        confirmLabel="Excluir"
        tone="danger"
        loading={m.remove.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void m.remove.mutateAsync(confirm!.m.id).finally(() => setConfirm(null)).catch(() => {})}
      />
      <ConfirmDialog
        open={!!deciding}
        title={deciding?.decision === 'approved' ? `Aprovar a medição ${deciding.m.number}?` : deciding?.decision === 'returned' ? 'Devolver à etapa anterior?' : `Reprovar a medição ${deciding?.m.number ?? ''}?`}
        confirmLabel={deciding?.decision === 'approved' ? 'Aprovar' : deciding?.decision === 'returned' ? 'Devolver' : 'Reprovar'}
        tone={deciding?.decision === 'approved' ? 'primary' : 'danger'}
        loading={m.decide.isPending}
        confirmDisabled={deciding?.decision !== 'approved' && comment.trim().length < 3}
        onCancel={() => setDeciding(null)}
        onConfirm={async () => {
          await m.decide.mutateAsync({ id: deciding!.m.id, decision: deciding!.decision, comment: comment.trim() || null })
          setDeciding(null)
          setComment('')
        }}
      >
        {m.decide.error && <Alert tone="error" title={(m.decide.error as Error).message} />}
        <Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={deciding?.decision === 'approved' ? 'Comentário (opcional)' : 'Motivo (obrigatório)'} aria-label="Comentário" />
      </ConfirmDialog>
    </>
  )
}

function MeasurementEditor({ workId, c, floors, measurements, editing, onClose }: {
  workId: string
  c: MeasurementContractDTO
  floors: Floor[]
  measurements: MeasurementDTO[]
  editing: MeasurementDTO | null
  onClose: () => void
}) {
  const m = useMeasurementMutations(workId, c.number)
  const services = c.items
  const structure = c.structure
  const keyOf = (item: number, seq: string | null) => `${item}|${seq ?? ''}`
  const others = measurements.filter((x) => x.id !== editing?.id)
  // Sugere o período seguinte à última medição do app (o UAU recusa período antes do início do contrato)
  const lastEnd = others.map((x) => x.periodEnd).sort().at(-1)
  const suggestedStart = lastEnd ? nextDay(lastEnd) : today()
  const [periodStart, setPeriodStart] = useState(editing?.periodStart ?? suggestedStart)
  const [periodEnd, setPeriodEnd] = useState(editing?.periodEnd ?? (today() > suggestedStart ? today() : suggestedStart))
  const [notes, setNotes] = useState(editing?.notes ?? '')
  const [supplierId, setSupplierId] = useState(editing?.supplierId ?? c.suppliers[0]?.id ?? null)
  const [mode, setMode] = useState<'qty' | 'pct'>('qty')
  const [cells, setCells] = useState<Record<string, string>>(() =>
    Object.fromEntries((editing?.lines ?? []).map((l) => [keyOf(l.item, l.sequence), formatQuantity(l.quantity)])),
  )
  // Com estrutura: mapa da torre (padrão) ou tabela; o mapa mede um serviço por vez
  const [view, setView] = useState<'map' | 'table'>('map')
  const [serviceId, setServiceId] = useState(services[0]?.item ?? 0)
  const [active, setActive] = useState<string | null>(null)
  const apartments = floors.some((f) => f.floor)
  const unitWord = apartments ? 'apartamento' : 'pavimento'

  const before = measuredByItem(c, measurements, editing?.id ?? null)
  // Já medido por serviço e unidade (pavimento/apartamento), nas outras medições
  const beforeAt = new Map<string, Decimal>()
  for (const x of others) for (const l of x.lines) if (l.sequence) beforeAt.set(keyOf(l.item, l.sequence), (beforeAt.get(keyOf(l.item, l.sequence)) ?? ZERO).plus(l.quantity))
  /** Quantidade da célula (digitada, ou % do contratado); null = vazia; 'bad' = inválida */
  const qtyOf = (item: Item, raw: string | undefined): Decimal | null | 'bad' => {
    if (!raw?.trim()) return null
    const d = Decimal.tryParseBR(raw)
    if (!d?.isPositive()) return 'bad'
    return mode === 'qty' ? d : Decimal.from(item.quantity).times(d).div(100, 4)
  }
  const rows = structure ? floors.map((f) => f.sequence) : [null]
  const parsed = services.flatMap((i) => rows.map((seq) => ({ item: i, sequence: seq, q: qtyOf(i, cells[keyOf(i.item, seq)]) })))
  const lines = parsed.flatMap((p) => (p.q && p.q !== 'bad' ? [{ item: p.item, sequence: p.sequence, quantity: p.q }] : []))
  const periodTotal = (i: Item) => Decimal.sum(lines.filter((l) => l.item.item === i.item).map((l) => l.quantity))
  const balanceBefore = (i: Item) => Decimal.from(i.quantity).minus(before.get(i.item) ?? ZERO)
  const balanceAfter = (i: Item) => balanceBefore(i).minus(periodTotal(i))
  const total = Decimal.sum(lines.map((l) => l.quantity.times(l.item.unitPrice)))

  const problems = [
    periodEnd < periodStart && 'O fim do período vem antes do início.',
    parsed.some((p) => p.q === 'bad') && 'Há valores inválidos na grade (use números maiores que zero).',
    ...services.filter((i) => balanceAfter(i).isNegative()).map((i) => `${i.code} passa do contratado em ${qty(balanceAfter(i).abs())} ${i.unit}.`),
  ].filter((x): x is string => !!x)
  const canSave = !problems.length && lines.length > 0 && !!periodStart && !!periodEnd
  const saveError = [m.create, m.update, m.submit].map((x) => x.error).find(Boolean) as ApiError | undefined
  const busy = m.create.isPending || m.update.isPending || m.submit.isPending

  const save = async (): Promise<string> => {
    const body: SaveMeasurementInput = {
      periodStart,
      periodEnd,
      notes: notes.trim() || null,
      supplierId,
      lines: lines.map((l) => ({
        item: l.item.item,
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
    const k = keyOf(i.item, seq)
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
        description={`Contrato UAU nº ${c.number} · ${c.supplierName}${structure ? ` · por ${unitWord}` : ''}`}
      />
      <CardBody className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-[11rem_11rem_1fr]">
          <Field label="Início do período" required>
            <Input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
          </Field>
          <Field label="Fim do período" required>
            <Input type="date" min={periodStart} value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
          </Field>
          <Field label="Observação (vai para a medição no UAU)">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          {c.suppliers.length > 0 && (
            <Field label="Fornecedor desta medição" required className="sm:col-span-3 sm:max-w-xl" hint="Contrato com múltiplos fornecedores: a medição vai para o UAU em nome do escolhido.">
              <Select value={supplierId ?? ''} onChange={(e) => setSupplierId(e.target.value)}>
                {c.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.erpId ? '' : ' (fora do UAU)'}</option>)}
              </Select>
            </Field>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">Lançar em</span>
          <SegmentedControl
            label="Lançar em"
            value={mode}
            onChange={(k) => { setMode(k); setCells({}) }}
            items={[{ key: 'qty', label: 'Quantidade' }, { key: 'pct', label: '% do contratado' }]}
          />
          {structure && (
            <SegmentedControl label="Visão" value={view} onChange={setView} items={[{ key: 'map', label: 'Mapa da torre' }, { key: 'table', label: 'Tabela' }]} />
          )}
          <span className="text-xs text-text-muted">
            {structure
              ? view === 'map'
                ? `Escolha o serviço e clique no ${unitWord} executado para lançar.`
                : `Preencha só os ${unitWord}s executados no período; o resto fica em branco.`
              : 'Preencha só os serviços executados no período.'}
          </span>
        </div>

        {structure && view === 'map' ? (
          <StructureMap
            services={services}
            floors={floors}
            serviceId={serviceId}
            onService={(id) => { setServiceId(id); setActive(null) }}
            active={active}
            onActive={setActive}
            mode={mode}
            valueOf={(itemId, seq) => cells[keyOf(itemId, seq)] ?? ''}
            onValue={(itemId, seq, v) => setCells((s) => ({ ...s, [keyOf(itemId, seq)]: v }))}
            qtyOf={qtyOf}
            beforeAt={(itemId, seq) => beforeAt.get(keyOf(itemId, seq)) ?? ZERO}
            periodTotal={periodTotal}
            balanceBefore={balanceBefore}
            balanceAfter={balanceAfter}
          />
        ) : (
        <div className="overflow-auto rounded-card border border-border">
          {structure ? (
            <table className="tabular w-full text-sm">
              <thead className="bg-ink-50 text-xs text-text-muted">
                <tr>
                  <th className="sticky left-0 z-10 bg-ink-50 px-3 py-2 text-left align-bottom">
                    <span className="inline-flex items-center gap-1"><Building2 className="size-3.5" /> Pavimento</span>
                  </th>
                  {services.map((i) => (
                    <th key={i.item} className="px-3 py-2 text-left align-bottom font-normal">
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
                        {f.floor ? `${f.floor} · ` : ''}{f.name} <span className="text-xs text-text-muted">{f.sequence}</span>
                      </td>
                      {services.map((i) => <td key={i.item} className="px-3 py-1.5">{cell(i, f.sequence)}</td>)}
                    </tr>
                  </Fragment>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-border bg-ink-50 text-xs">
                <tr>
                  <td className="sticky left-0 z-10 bg-ink-50 px-3 py-2 font-semibold">Neste período</td>
                  {services.map((i) => (
                    <td key={i.item} className="px-3 py-2 whitespace-nowrap">
                      <span className="font-semibold">{qty(periodTotal(i))} {i.unit}</span>
                      <span className="text-text-muted"> · {formatBRL(periodTotal(i).times(i.unitPrice))}</span>
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="sticky left-0 z-10 bg-ink-50 px-3 py-2 font-semibold">Saldo depois</td>
                  {services.map((i) => (
                    <td key={i.item} className={cn('px-3 py-2 font-semibold whitespace-nowrap', balanceAfter(i).isNegative() && 'text-error')}>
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
                  <tr key={i.item} className="border-t border-border">
                    <td className="min-w-56 px-3 py-1.5"><span className="font-semibold">{i.code}</span> · {i.description}</td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">{formatQuantity(i.quantity)} {i.unit}</td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">{qty(before.get(i.item) ?? ZERO)} {i.unit}</td>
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
        )}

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
            <Button
              variant="primary"
              icon={<Upload className="size-4" />}
              disabled={!canSave || busy}
              loading={m.submit.isPending}
              onClick={() => void save().then((id) => m.submit.mutateAsync(id)).then(() => onClose()).catch(() => {})}
            >
              Salvar e enviar para aprovação
            </Button>
          </div>
        </div>
      </CardBody>

    </Card>
  )
}

/**
 * Mapa da estrutura para lançar a medição: cada torre é um prédio com os pavimentos empilhados (o mais
 * alto em cima). Estrutura de 3 níveis mostra os apartamentos lado a lado em cada pavimento. Mede um
 * serviço por vez: clica na unidade e digita a quantidade (ou o %). A cor mostra o já medido mais o
 * lançado agora contra a parte de cada unidade (contratado ÷ nº de unidades).
 */
function StructureMap({ services, floors, serviceId, onService, active, onActive, mode, valueOf, onValue, qtyOf, beforeAt, periodTotal, balanceBefore, balanceAfter }: {
  services: Item[]
  floors: Floor[]
  serviceId: number
  onService: (item: number) => void
  active: string | null
  onActive: (seq: string | null) => void
  mode: 'qty' | 'pct'
  valueOf: (item: number, seq: string) => string
  onValue: (item: number, seq: string, v: string) => void
  qtyOf: (item: Item, raw: string | undefined) => Decimal | null | 'bad'
  beforeAt: (item: number, seq: string) => Decimal
  periodTotal: (i: Item) => Decimal
  balanceBefore: (i: Item) => Decimal
  balanceAfter: (i: Item) => Decimal
}) {
  const svc = services.find((s) => s.item === serviceId) ?? services[0]
  if (!svc) return null
  const apartments = floors.some((f) => f.floor)
  const unitWord = apartments ? 'apartamento' : 'pavimento'
  const share = floors.length ? Decimal.from(svc.quantity).div(floors.length, 6) : ZERO

  // Torres na ordem da estrutura; em cada uma, os pavimentos de cima para baixo
  const towers: { name: string; floors: { name: string; units: Floor[] }[] }[] = []
  for (const f of floors) {
    let t = towers.find((x) => x.name === (f.towerSeq || '-'))
    if (!t) towers.push((t = { name: f.towerSeq || '-', floors: [] }))
    const floorKey = f.floorSeq ?? f.sequence
    let fl = t.floors.find((x) => x.name === floorKey)
    if (!fl) t.floors.push((fl = { name: floorKey, units: [] }))
    fl.units.push(f)
  }

  const block = (f: Floor) => {
    const raw = valueOf(svc.item, f.sequence)
    const q = qtyOf(svc, raw)
    const now = q && q !== 'bad' ? q : ZERO
    const prev = beforeAt(svc.item, f.sequence)
    const ratio = share.isPositive() ? prev.plus(now).div(share, 4) : ZERO
    const tone = q === 'bad' ? 'border-error bg-error-soft' : ratio.gte(1) ? 'border-success/50 bg-success-soft' : ratio.isPositive() ? 'border-warning/50 bg-warning-soft' : 'border-border bg-surface'
    const title = `${unitLabel(f)} · já medido ${qty(prev)} ${svc.unit}${now.isPositive() ? ` · agora ${qty(now)} ${svc.unit}` : ''}`
    if (active === f.sequence) {
      return (
        <div key={f.sequence} className={cn('flex min-w-24 flex-1 flex-col gap-0.5 rounded-control border-2 border-primary p-1', tone)}>
          {apartments && <span className="truncate text-[11px] font-medium">{f.name}</span>}
          <Input
            autoFocus
            className="h-7 text-right"
            inputMode="decimal"
            aria-label={`${svc.code} em ${unitLabel(f)}`}
            placeholder={mode === 'pct' ? '%' : svc.unit}
            value={raw}
            onChange={(e) => onValue(svc.item, f.sequence, e.target.value)}
            onBlur={() => onActive(null)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') onActive(null) }}
          />
          {mode === 'pct' && now.isPositive() && <span className="text-right text-[11px] text-text-muted">= {qty(now)} {svc.unit}</span>}
        </div>
      )
    }
    return (
      <button
        key={f.sequence}
        type="button"
        title={title}
        aria-label={`Lançar ${svc.code} em ${unitLabel(f)}`}
        onClick={() => onActive(f.sequence)}
        className={cn('flex min-h-11 min-w-24 flex-1 flex-col justify-center rounded-control border px-2 py-1 text-left transition-colors hover:border-primary', tone)}
      >
        {apartments && <span className="truncate text-[11px] font-medium text-text">{f.name}</span>}
        <span className="tabular truncate text-xs">
          {now.isPositive() ? (
            <span className="font-semibold text-primary">+{qty(now)} {svc.unit}</span>
          ) : prev.isPositive() ? (
            <span className="text-text-muted">{qty(prev)} {svc.unit} medido</span>
          ) : (
            <span className="text-ink-400">—</span>
          )}
        </span>
      </button>
    )
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Serviço">
        {services.map((i) => {
          const sel = i.item === svc.item
          const p = periodTotal(i)
          return (
            <button
              key={i.item}
              type="button"
              role="radio"
              aria-checked={sel}
              onClick={() => onService(i.item)}
              className={cn('max-w-72 rounded-control border px-3 py-1.5 text-left text-xs transition-colors', sel ? 'border-primary bg-primary-soft' : 'border-border bg-surface hover:border-ink-400')}
            >
              <span className="block font-semibold text-text">{i.code}{p.isPositive() && <span className="ml-1 font-normal text-primary">+{qty(p)} {i.unit}</span>}</span>
              <span className="block truncate text-text-muted" title={i.description}>{i.description}</span>
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
        <span className="font-medium text-text">{svc.code}: saldo {qty(balanceBefore(svc))} de {formatQuantity(svc.quantity)} {svc.unit} · neste período {qty(periodTotal(svc))} {svc.unit} · depois <span className={cn('font-semibold', balanceAfter(svc).isNegative() ? 'text-error' : 'text-text')}>{qty(balanceAfter(svc))} {svc.unit}</span></span>
        <span className="inline-flex items-center gap-1"><span className="size-3 rounded-sm border border-border bg-surface" /> nada medido</span>
        <span className="inline-flex items-center gap-1"><span className="size-3 rounded-sm border border-warning/50 bg-warning-soft" /> parcial</span>
        <span className="inline-flex items-center gap-1"><span className="size-3 rounded-sm border border-success/50 bg-success-soft" /> 100%</span>
        <span>(100% = contratado ÷ {floors.length} {unitWord}s)</span>
      </div>

      <div className="flex flex-wrap items-end gap-6 overflow-auto rounded-card border border-border bg-ink-50/50 p-4">
        {towers.map((t) => {
          const towerName = t.floors[0]?.units[0]?.tower || 'Estrutura'
          return (
            <div key={t.name} className="min-w-64 flex-1" role="group" aria-label={towerName}>
              <div className="rounded-t-lg bg-ink-700 px-3 py-1.5 text-center text-xs font-semibold text-white">
                <Building2 className="mr-1 inline size-3.5" aria-hidden />{towerName}
              </div>
              <div className="grid gap-1 border-x-4 border-ink-700 bg-surface p-1.5">
                {[...t.floors].reverse().map((fl) => {
                  const first = fl.units[0]!
                  return (
                    <div key={fl.name} className="flex items-stretch gap-1">
                      <div className="flex w-28 shrink-0 items-center text-xs font-medium text-ink-700" title={first.floor ?? first.name}>
                        <span className="truncate">{apartments ? first.floor : first.name}</span>
                      </div>
                      <div className="flex flex-1 flex-wrap gap-1">{fl.units.map(block)}</div>
                    </div>
                  )
                })}
              </div>
              <div className="h-1.5 rounded-b bg-ink-700" />
            </div>
          )
        })}
      </div>
    </div>
  )
}
