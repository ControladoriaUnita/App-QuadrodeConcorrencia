/**
 * Medições dos contratos gravados no UAU: o período e a quantidade de cada serviço, digitada ou como %
 * do contratado — por pavimento quando o contrato tem estrutura (torres e pavimentos) amarrada.
 * "Enviar ao UAU" grava o acompanhamento de cada linha e a medição em aberto; aprovação e pagamento
 * seguem no UAU.
 */
import { useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { Plus, Send, Server, Trash2 } from 'lucide-react'
import type { ContractRequestDTO, MeasurementDTO, SaveMeasurementInput } from '@shared/contracts'
import { Decimal } from '@shared/domain/decimal'
import { Alert, Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui'
import type { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { cn } from '@/utils/cn'
import { formatDate, formatPercent, formatQuantity } from '@/utils/format'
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
      <WorkHeader section="Medições" data={data} ov={ov} />
      {contracts.isLoading ? (
        <Skeleton className="h-24" />
      ) : !inErp.length ? (
        <Card>
          <EmptyState title="Nenhum contrato no UAU" description="A medição é feita sobre contratos já gravados no UAU (“Enviar ao UAU” na solicitação concluída)." />
        </Card>
      ) : (
        <div className="grid gap-3">
          <Field label="Contrato" className="max-w-xl">
            <Select value={contractId} onChange={(e) => setParams({ contrato: e.target.value }, { replace: true })}>
              {inErp.map((c) => (
                <option key={c.id} value={c.id}>UAU nº {c.erpContractId} · {c.code} · {c.supplierName}</option>
              ))}
            </Select>
          </Field>
          {contractId && <ContractMeasurements key={contractId} workId={workId} contractId={contractId} />}
        </div>
      )}
    </div>
  )
}

type Line = { quantity: string; percent: string; sequence: string }
const emptyLine: Line = { quantity: '', percent: '', sequence: '' }

function ContractMeasurements({ workId, contractId }: { workId: string; contractId: string }) {
  const contract = useContract(contractId)
  const list = useMeasurements(contractId)
  const structures = useStructures(workId)
  const m = useMeasurementMutations(contractId)
  const canManage = useAuth().can('contract.manage')
  // Linhas por item; com estrutura, uma linha por pavimento medido
  const [form, setForm] = useState<{ periodStart: string; periodEnd: string; notes: string; lines: Record<string, Line[]> } | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'send' | 'remove'; m: MeasurementDTO } | null>(null)

  const c = contract.data
  if (contract.error) return <Alert tone="error">{(contract.error as Error).message}</Alert>
  if (!c) return <Skeleton className="h-40" />

  const services = c.items.filter((i) => /^IS/i.test(i.code))
  const sent = (structures.data ?? []).filter((s) => s.sentAt)
  const structure = sent.find((s) => s.id === c.structureId)
  // Pavimentos (itens) com o nome da torre (nível pai) na frente
  const floors = (structure?.entries ?? [])
    .filter((e) => e.kind === 'item')
    .map((e) => {
      const tower = structure!.entries.find((t) => t.kind === 'level' && t.sequence === e.sequence.split('.').slice(0, -1).join('.'))
      return { sequence: e.sequence, label: `${tower ? `${tower.itemDescription} · ` : ''}${e.itemDescription}` }
    })
  const floorLabel = (seq: string | null) => (seq ? floors.find((f) => f.sequence === seq)?.label ?? seq : '')
  const itemOf = (id: string) => c.items.find((i) => i.id === id)
  const measuredBefore = (itemId: string) =>
    Decimal.sum((list.data ?? []).flatMap((x) => x.lines.filter((l) => l.contractItemId === itemId).map((l) => l.quantity)))
  const error = [m.create, m.remove, m.send, m.setStructure].map((x) => x.error).find(Boolean) as ApiError | undefined

  const rowsOf = (itemId: string) => form?.lines[itemId] ?? [emptyLine]
  const setLine = (itemId: string, row: number, patch: Partial<Line>) =>
    setForm((f) => f && { ...f, lines: { ...f.lines, [itemId]: rowsOf(itemId).map((l, i) => (i === row ? { ...l, ...patch } : l)) } })
  const addRow = (itemId: string) => setForm((f) => f && { ...f, lines: { ...f.lines, [itemId]: [...rowsOf(itemId), emptyLine] } })
  const removeRow = (itemId: string, row: number) =>
    setForm((f) => f && { ...f, lines: { ...f.lines, [itemId]: rowsOf(itemId).filter((_, i) => i !== row) } })
  const fromPercent = (item: ContractRequestDTO['items'][number], pct: string) => {
    const p = Number(pct.replace(',', '.'))
    return p > 0 ? Decimal.from(item.quantity).times(String(p / 100)).toFixed(4) : ''
  }

  const save = async () => {
    if (!form) return
    const lines: SaveMeasurementInput['lines'] = Object.entries(form.lines).flatMap(([contractItemId, rows]) =>
      rows
        .filter((l) => Number(l.quantity.replace(',', '.')) > 0)
        .map((l) => ({
          contractItemId,
          quantity: l.quantity.replace(',', '.'),
          percent: l.percent ? String(Number(l.percent.replace(',', '.')) / 100) : null,
          sequence: structure && l.sequence ? l.sequence : null,
        })),
    )
    await m.create.mutateAsync({ periodStart: form.periodStart, periodEnd: form.periodEnd, notes: form.notes.trim() || null, lines })
    setForm(null)
  }

  return (
    <>
      {error && <Alert tone="error">{error.message}</Alert>}
      {form ? (
        <Card>
          <CardHeader
            title="Nova medição"
            description={
              structure
                ? `Meça cada serviço por pavimento da estrutura “${structure.description}”: a quantidade ou o percentual do contratado. Só itens de serviço (IS).`
                : 'Informe a quantidade medida no período ou o percentual do contratado. Só itens de serviço (IS): material é medido pela entrega, no UAU.'
            }
            actions={
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setForm(null)}>Cancelar</Button>
                <Button size="sm" variant="primary" loading={m.create.isPending} onClick={() => void save().catch(() => {})}>Salvar</Button>
              </div>
            }
          />
          <CardBody className="grid gap-3">
            <div className="grid gap-2 sm:grid-cols-[10rem_10rem_1fr]">
              <Field label="Início do período" required>
                <Input type="date" value={form.periodStart} onChange={(e) => setForm({ ...form, periodStart: e.target.value })} />
              </Field>
              <Field label="Fim do período" required>
                <Input type="date" value={form.periodEnd} onChange={(e) => setForm({ ...form, periodEnd: e.target.value })} />
              </Field>
              <Field label="Observação">
                <Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </Field>
            </div>
            {!services.length ? (
              <Alert tone="warning">Este contrato não tem itens de serviço (IS) para medir.</Alert>
            ) : (
              <div className="overflow-auto">
                <table className="tabular w-full text-sm">
                  <thead className="text-xs text-text-muted">
                    <tr>
                      <th className="px-2 py-1 text-left">Serviço</th>
                      <th className="px-2 py-1 text-right">Contratado</th>
                      <th className="px-2 py-1 text-right">Já medido</th>
                      <th className="px-2 py-1 text-left">Quantidade</th>
                      <th className="px-2 py-1 text-left">%</th>
                      {structure && <th className="px-2 py-1 text-left">Torre / pavimento</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {services.map((i) =>
                      rowsOf(i.id).map((l, row) => (
                        <tr key={`${i.id}-${row}`} className={cn(row === 0 && 'border-t border-border')}>
                          <td className="min-w-56 px-2 py-1">{row === 0 && `${i.code} · ${i.description}`}</td>
                          <td className="px-2 py-1 text-right">{row === 0 && `${formatQuantity(i.quantity)} ${i.unit ?? ''}`}</td>
                          <td className="px-2 py-1 text-right">{row === 0 && formatQuantity(measuredBefore(i.id).toFixed(4))}</td>
                          <td className="px-2 py-1">
                            <Input className="h-8 w-28" inputMode="decimal" aria-label={`Quantidade de ${i.code}`} value={l.quantity} onChange={(e) => setLine(i.id, row, { quantity: e.target.value, percent: '' })} />
                          </td>
                          <td className="px-2 py-1">
                            <Input className="h-8 w-20" inputMode="decimal" aria-label={`Percentual de ${i.code}`} value={l.percent} onChange={(e) => setLine(i.id, row, { percent: e.target.value, quantity: fromPercent(i, e.target.value) })} />
                          </td>
                          {structure && (
                            <td className="px-2 py-1">
                              <div className="flex items-center gap-1">
                                <Select className="h-8 min-w-48" aria-label={`Pavimento de ${i.code}`} value={l.sequence} onChange={(e) => setLine(i.id, row, { sequence: e.target.value })}>
                                  <option value="">Escolha o pavimento</option>
                                  {floors.map((f) => <option key={f.sequence} value={f.sequence}>{f.label}</option>)}
                                </Select>
                                {row > 0 && <Button size="sm" variant="ghost" aria-label="Tirar pavimento" icon={<Trash2 className="size-4" />} onClick={() => removeRow(i.id, row)} />}
                                {row === rowsOf(i.id).length - 1 && (
                                  <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => addRow(i.id)}>Pavimento</Button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardHeader
            title={`Medições do contrato UAU nº ${c.erpContractId}`}
            description="A medição vai ao UAU em aberto; aprovação e pagamento seguem no UAU."
            actions={canManage && (
              <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setForm({ periodStart: '', periodEnd: '', notes: '', lines: {} })}>
                Nova medição
              </Button>
            )}
          />
          <div className="flex flex-wrap items-end gap-3 border-b border-border px-5 pb-3">
            <Field
              label="Estrutura do contrato"
              className="min-w-64"
              hint={
                list.data?.length
                  ? 'Definida: o contrato já tem medição.'
                  : sent.length
                    ? 'Torres e pavimentos usados nas medições deste contrato.'
                    : 'Nenhuma estrutura desta obra gravada no UAU (menu Contratos › Estruturas).'
              }
            >
              <Select
                value={c.structureId ?? ''}
                disabled={!canManage || !!list.data?.length || m.setStructure.isPending}
                onChange={(e) => m.setStructure.mutate(e.target.value || null)}
              >
                <option value="">Sem estrutura</option>
                {sent.map((s) => <option key={s.id} value={s.id}>{s.description}</option>)}
              </Select>
            </Field>
          </div>
          {list.isLoading ? (
            <div className="p-5"><Skeleton className="h-9" /></div>
          ) : !list.data?.length ? (
            <EmptyState title="Nenhuma medição" description="Use “Nova medição” para medir os serviços do período." />
          ) : (
            <ul className="divide-y divide-border">
              {list.data.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">Medição {x.number}</span>
                      <span className="text-sm text-text-muted">{formatDate(x.periodStart)} a {formatDate(x.periodEnd)}</span>
                      {x.erpNumber !== null ? <Badge tone="info" icon={<Server className="size-3" />}>UAU nº {x.erpNumber}</Badge> : x.lines.some((l) => l.trackingCode) ? <Badge tone="warning">Envio incompleto</Badge> : <Badge>Rascunho</Badge>}
                    </div>
                    <p className="text-sm text-text-muted">
                      {x.lines.map((l) => `${itemOf(l.contractItemId)?.code ?? '?'}: ${formatQuantity(l.quantity)}${l.percent ? ` (${formatPercent(l.percent, 1)})` : ''}${l.sequence ? ` em ${floorLabel(l.sequence)}` : ''}`).join(' · ')}
                    </p>
                  </div>
                  {canManage && x.erpNumber === null && (
                    <div className="flex gap-1">
                      {!x.lines.some((l) => l.trackingCode) && (
                        <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm({ kind: 'remove', m: x })}>Excluir</Button>
                      )}
                      <Button size="sm" icon={<Send className="size-4" />} onClick={() => setConfirm({ kind: 'send', m: x })}>Enviar ao UAU</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <ConfirmDialog
        open={confirm?.kind === 'send'}
        title="Gravar a medição no UAU?"
        description="Grava o acompanhamento de cada serviço no período e cria a medição em aberto no UAU. Depois disso ela não muda pelo app."
        confirmLabel="Enviar ao UAU"
        loading={m.send.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void m.send.mutateAsync(confirm!.m.id).finally(() => setConfirm(null)).catch(() => {})}
      />
      <ConfirmDialog
        open={confirm?.kind === 'remove'}
        title="Excluir a medição?"
        description={confirm ? `Medição ${confirm.m.number}` : undefined}
        confirmLabel="Excluir"
        tone="danger"
        loading={m.remove.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void m.remove.mutateAsync(confirm!.m.id).finally(() => setConfirm(null)).catch(() => {})}
      />
    </>
  )
}
