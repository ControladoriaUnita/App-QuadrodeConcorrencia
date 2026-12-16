/**
 * Estruturas da obra (torres e pavimentos): montadas no app e gravadas no UAU (Estrutura), para a
 * medição apontar onde o serviço foi feito. Depois de gravada no UAU, a estrutura não muda pelo app.
 * Estrutura gravada pode ser vinculada aos contratos da obra no UAU (até a primeira medição de cada um).
 */
import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { Link2, Pencil, Plus, Send, Server, Trash2 } from 'lucide-react'
import type { SaveStructureInput, WorkStructureDTO } from '@shared/contracts'
import { Alert, Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui'
import type { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useContracts } from '@/features/contracts/api'
import { useWorkModel, WorkHeader, WorkPageSkeleton } from '@/features/works/WorkHeader'
import { useLinkStructure, useStructureMutations, useStructures } from './api'

type Entry = SaveStructureInput['entries'][number]
const blank = (): Entry => ({ sequence: '', kind: 'item', itemCode: '', itemDescription: '' })

export function StructuresPage() {
  const { workId = '' } = useParams()
  const { q, data, ov } = useWorkModel(workId)
  const list = useStructures(workId)
  const m = useStructureMutations(workId)
  const canManage = useAuth().can('contract.manage')
  const [editing, setEditing] = useState<{ id: string | null; description: string; entries: Entry[] } | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'send' | 'remove'; s: WorkStructureDTO } | null>(null)
  const contracts = useContracts({ workId })
  const inErp = (contracts.data ?? []).filter((c) => c.erpContractId && c.status !== 'cancelled')
  const link = useLinkStructure(workId)
  // Vínculo de uma estrutura gravada com os contratos: ids marcados
  const [linking, setLinking] = useState<{ s: WorkStructureDTO; ids: Set<string> } | null>(null)

  if (q.error) return <Alert tone="error" title="Não foi possível carregar a obra">{(q.error as Error).message}</Alert>
  if (!data || !ov) return <WorkPageSkeleton />

  const error = [m.create, m.update, m.remove, m.send].map((x) => x.error).find(Boolean) as ApiError | undefined
  const save = async () => {
    if (!editing) return
    const body = { description: editing.description, entries: editing.entries }
    if (editing.id) await m.update.mutateAsync({ id: editing.id, ...body })
    else await m.create.mutateAsync(body)
    setEditing(null)
  }
  const setEntry = (i: number, patch: Partial<Entry>) =>
    setEditing((e) => e && { ...e, entries: e.entries.map((x, n) => (n === i ? { ...x, ...patch } : x)) })

  return (
    <div>
      <WorkHeader section="Estruturas" data={data} ov={ov} />
      {error && <Alert tone="error" className="mb-3">{error.message}</Alert>}

      {editing ? (
        <Card>
          <CardHeader
            title={editing.id ? 'Editar estrutura' : 'Nova estrutura'}
            description="Nível = torre (ou bloco); item = pavimento (ou unidade) dentro dele. A sequência ordena e aninha: 01, 01.01, 01.02…"
            actions={
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancelar</Button>
                <Button size="sm" variant="primary" loading={m.create.isPending || m.update.isPending} onClick={() => void save().catch(() => {})}>Salvar</Button>
              </div>
            }
          />
          <CardBody className="grid gap-3">
            <Field label="Descrição" required>
              <Input value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            </Field>
            <div className="grid grid-cols-[6rem_8rem_8rem_1fr_2rem] gap-2 text-xs font-semibold text-text-muted">
              <span>Sequência</span>
              <span>Tipo</span>
              <span>Código do item</span>
              <span>Descrição do item</span>
              <span />
            </div>
            {editing.entries.map((e, i) => (
              <div key={i} className="grid grid-cols-[6rem_8rem_8rem_1fr_2rem] items-center gap-2">
                <Input className="h-9" aria-label="Sequência" value={e.sequence} onChange={(x) => setEntry(i, { sequence: x.target.value })} />
                <Select className="h-9" aria-label="Tipo" value={e.kind} onChange={(x) => setEntry(i, { kind: x.target.value as Entry['kind'] })}>
                  <option value="level">Nível</option>
                  <option value="item">Item</option>
                </Select>
                <Input className="h-9" aria-label="Código do item" value={e.itemCode} onChange={(x) => setEntry(i, { itemCode: x.target.value })} />
                <Input className="h-9" aria-label="Descrição do item" value={e.itemDescription} onChange={(x) => setEntry(i, { itemDescription: x.target.value })} />
                <button type="button" className="rounded-control p-1.5 text-ink-500 hover:bg-error-soft hover:text-error" aria-label="Remover linha" onClick={() => setEditing({ ...editing, entries: editing.entries.filter((_, n) => n !== i) })}>
                  <Trash2 className="size-4" />
                </button>
              </div>
            ))}
            <div>
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing({ ...editing, entries: [...editing.entries, blank()] })}>Adicionar linha</Button>
            </div>
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardHeader
            title="Estruturas da obra"
            description="Torres e pavimentos gravados no UAU, para apontar a medição de cada serviço."
            actions={canManage && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing({ id: null, description: '', entries: [{ ...blank(), sequence: '01', kind: 'level' }] })}>Nova estrutura</Button>}
          />
          {list.isLoading ? (
            <div className="grid gap-2 p-5"><Skeleton className="h-9" /></div>
          ) : !list.data?.length ? (
            <EmptyState title="Nenhuma estrutura" description="Crie a estrutura da obra (torres e pavimentos) e envie ao UAU." />
          ) : (
            <ul className="divide-y divide-border">
              {list.data.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{s.description}</span>
                      {s.sentAt ? <Badge tone="info" icon={<Server className="size-3" />}>UAU nº {s.erpCode}</Badge> : s.erpCode !== null ? <Badge tone="warning">Envio incompleto</Badge> : <Badge>Rascunho</Badge>}
                    </div>
                    <p className="truncate text-sm text-text-muted">
                      {s.entries.map((e) => `${e.sequence} ${e.itemDescription}`).join(' · ')}
                    </p>
                    {s.sentAt && (
                      <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-text-muted">
                        <Link2 className="size-3.5" aria-hidden />
                        {inErp.filter((c) => c.structureId === s.id).map((c) => (
                          <Badge key={c.id}>UAU nº {c.erpContractId} · {c.supplierName}</Badge>
                        ))}
                        {!inErp.some((c) => c.structureId === s.id) && <span>Nenhum contrato vinculado</span>}
                      </div>
                    )}
                  </div>
                  {canManage && s.sentAt && inErp.length > 0 && (
                    <Button size="sm" icon={<Link2 className="size-4" />} onClick={() => { link.reset(); setLinking({ s, ids: new Set(inErp.filter((c) => c.structureId === s.id).map((c) => c.id)) }) }}>
                      Vincular a contratos
                    </Button>
                  )}
                  {canManage && !s.sentAt && (
                    <div className="flex gap-1">
                      {s.erpCode === null && (
                        <>
                          <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing({ id: s.id, description: s.description, entries: s.entries.map(({ sent: _, ...e }) => e) })}>Editar</Button>
                          <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm({ kind: 'remove', s })}>Excluir</Button>
                        </>
                      )}
                      <Button size="sm" icon={<Send className="size-4" />} onClick={() => setConfirm({ kind: 'send', s })}>Enviar ao UAU</Button>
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
        title="Gravar a estrutura no UAU?"
        description="Cadastra os itens de estrutura, cria a estrutura e grava as linhas no UAU. Depois disso ela não muda pelo app."
        confirmLabel="Enviar ao UAU"
        loading={m.send.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void m.send.mutateAsync(confirm!.s.id).finally(() => setConfirm(null)).catch(() => {})}
      />
      <ConfirmDialog
        open={!!linking}
        title={`Vincular “${linking?.s.description ?? ''}” a contratos`}
        description="A medição do contrato passa a ser feita pelos pavimentos ou apartamentos desta estrutura. O vínculo só muda enquanto o contrato não tiver medição."
        confirmLabel="Salvar vínculos"
        loading={link.isPending}
        onCancel={() => setLinking(null)}
        onConfirm={() => {
          if (!linking) return
          const changes = inErp
            .filter((c) => linking.ids.has(c.id) !== (c.structureId === linking.s.id))
            .map((c) => ({ contractId: c.id, structureId: linking.ids.has(c.id) ? linking.s.id : null }))
          void link.mutateAsync(changes).then(() => setLinking(null), () => {})
        }}
      >
        {linking && (
          <div className="grid gap-2">
            {inErp.map((c) => {
              const other = c.structureId && c.structureId !== linking.s.id ? list.data?.find((x) => x.id === c.structureId) : null
              return (
                <label key={c.id} className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-primary"
                    checked={linking.ids.has(c.id)}
                    onChange={(e) => {
                      const ids = new Set(linking.ids)
                      if (e.target.checked) ids.add(c.id)
                      else ids.delete(c.id)
                      setLinking({ ...linking, ids })
                    }}
                  />
                  <span>
                    UAU nº {c.erpContractId} · {c.supplierName} · {c.code}
                    {other && <span className="block text-xs text-warning">Hoje vinculado a “{other.description}”: marcar troca a estrutura.</span>}
                  </span>
                </label>
              )
            })}
            {link.error && <Alert tone="error" className="whitespace-pre-line">{(link.error as ApiError).message}</Alert>}
          </div>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm?.kind === 'remove'}
        title="Excluir a estrutura?"
        description={confirm?.s.description}
        confirmLabel="Excluir"
        tone="danger"
        loading={m.remove.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void m.remove.mutateAsync(confirm!.s.id).finally(() => setConfirm(null)).catch(() => {})}
      />
    </div>
  )
}
