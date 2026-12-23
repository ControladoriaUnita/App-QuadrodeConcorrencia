/**
 * Estruturas de contrato da obra: torres, pavimentos, halls e áreas comuns montados no app (à mão ou pelo
 * gerador) e gravados no UAU. A ligação com o contrato é feita na tela do contrato no UAU, que não tem
 * API para isso; a partir daí a medição do app já abre pelos pavimentos.
 */
import { memo, useCallback, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Building2, Eye, Pencil, Plus, Send, Server, Trash2 } from 'lucide-react'
import { saveStructureSchema, type StructureEntryDTO, type WorkStructureDTO } from '@shared/contracts'
import { towerEntries } from '@shared/domain/structure/tower'
import { Alert, Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui'
import { useAuth } from '@/lib/auth'
import { useWorkModel, WorkHeader, WorkPageSkeleton } from '@/features/works/WorkHeader'
import { useStructureMutations, useStructures } from './api'

const GRID = 'grid grid-cols-[8rem_8rem_10rem_1fr_2.25rem] items-center gap-2'

export function StructuresPage() {
  const { workId = '' } = useParams()
  const { q, data, ov } = useWorkModel(workId)
  const list = useStructures(workId)
  const m = useStructureMutations(workId)
  const canManage = useAuth().can('contract.manage')
  const [editing, setEditing] = useState<WorkStructureDTO | 'new' | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'send' | 'remove'; s: WorkStructureDTO } | null>(null)

  if (q.error) return <Alert tone="error" title="Não foi possível carregar a obra">{(q.error as Error).message}</Alert>
  if (!data || !ov) return <WorkPageSkeleton />
  const error = (list.error ?? m.send.error ?? m.remove.error) as Error | null

  return (
    <div>
      <WorkHeader section="Estruturas de contrato" data={data} ov={ov} strip={false} />
      {error && <Alert tone="error" title={error.message} />}
      {editing ? (
        <Editor
          key={editing === 'new' ? 'new' : editing.id}
          structure={editing === 'new' ? null : editing}
          readOnly={!canManage || (editing !== 'new' && !!editing.sentAt)}
          saving={m.save.isPending}
          error={m.save.error as Error | null}
          onClose={() => setEditing(null)}
          onSave={(b) => m.save.mutateAsync({ id: editing === 'new' ? null : editing.id, ...b })}
        />
      ) : (
        <Card>
          <CardHeader
            title="Estruturas da obra"
            description="Torres, pavimentos, halls e áreas comuns para medir os contratos. Depois de enviar ao UAU, ligue a estrutura ao contrato na tela do contrato lá; a medição do app passa a abrir por ela."
            actions={canManage && <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => { m.save.reset(); setEditing('new') }}>Nova estrutura</Button>}
          />
          {list.isLoading ? (
            <div className="grid gap-2 p-5"><Skeleton className="h-9" /></div>
          ) : !list.data?.length ? (
            !list.error && <EmptyState title="Nenhuma estrutura criada pelo app" description="Crie a estrutura da obra e envie ao UAU. As criadas direto no UAU não aparecem aqui." />
          ) : (
            <ul className="divide-y divide-border">
              {list.data.map((s) => {
                const sent = s.entries.filter((e) => e.sent).length
                const sending = m.send.isPending && m.send.variables === s.id
                return (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{s.description}</span>
                        {s.sentAt
                          ? <Badge tone="success" icon={<Server className="size-3" />}>UAU nº {s.erpCode}</Badge>
                          : s.erpCode !== null
                            ? <Badge tone="warning">{sending ? 'Enviando' : 'Envio incompleto'} · {sent} de {s.entries.length} · UAU nº {s.erpCode}</Badge>
                            : <Badge>Rascunho</Badge>}
                      </div>
                      <p className="truncate text-sm text-text-muted">
                        {s.entries.filter((e) => !e.sequence.includes('.')).map((e) => e.itemDescription).join(', ')} · {s.entries.filter((e) => e.kind === 'item').length} unidade(s) de medição
                      </p>
                    </div>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" disabled={sending} icon={canManage && !s.sentAt ? <Pencil className="size-4" /> : <Eye className="size-4" />} onClick={() => { m.save.reset(); setEditing(s) }}>{canManage && !s.sentAt ? 'Editar' : 'Ver linhas'}</Button>
                      {canManage && s.erpCode === null && <Button size="sm" variant="ghost" disabled={sending} icon={<Trash2 className="size-4" />} onClick={() => setConfirm({ kind: 'remove', s })}>Excluir</Button>}
                      {canManage && !s.sentAt && <Button size="sm" loading={sending} disabled={m.send.isPending} icon={<Send className="size-4" />} onClick={() => setConfirm({ kind: 'send', s })}>{s.erpCode === null ? 'Enviar ao UAU' : 'Continuar envio'}</Button>}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      )}

      <ConfirmDialog
        open={confirm?.kind === 'send'}
        title="Gravar a estrutura no UAU?"
        description={`Cria “${confirm?.s.description ?? ''}” no UAU com ${confirm?.s.entries.length ?? 0} linha(s). Depois disso ela não muda pelo app. Estruturas grandes levam alguns minutos: deixe a tela aberta.`}
        confirmLabel="Enviar ao UAU"
        onCancel={() => setConfirm(null)}
        onConfirm={() => { m.send.mutate(confirm!.s.id); setConfirm(null) }}
      />
      <ConfirmDialog
        open={confirm?.kind === 'remove'}
        title="Excluir a estrutura?"
        description={confirm?.s.description}
        confirmLabel="Excluir"
        tone="danger"
        onCancel={() => setConfirm(null)}
        onConfirm={() => { m.remove.mutate(confirm!.s.id); setConfirm(null) }}
      />
    </div>
  )
}

type Row = StructureEntryDTO & { key: number }
let nextKey = 0
const toRow = (e: StructureEntryDTO): Row => ({ ...e, key: ++nextKey })

function Editor({ structure, readOnly, saving, error, onClose, onSave }: {
  structure: WorkStructureDTO | null
  readOnly: boolean
  saving: boolean
  error: Error | null
  onClose: () => void
  onSave: (b: { description: string; entries: StructureEntryDTO[] }) => Promise<unknown>
}) {
  const [description, setDescription] = useState(structure?.description ?? '')
  const [rows, setRows] = useState<Row[]>(() => (structure?.entries ?? []).map(toRow))
  const [touched, setTouched] = useState(false)
  const [tower, setTower] = useState({ towers: '1', floors: '', halls: '0', commonAreas: '0', groundFloor: false, roof: false })
  const change = useCallback((key: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r))), [])
  const remove = useCallback((key: number) => setRows((list) => list.filter((r) => r.key !== key)), [])
  const parsed = saveStructureSchema.safeParse({ description, entries: rows })
  const int = (v: string) => (/^\d{1,2}$/.test(v.trim()) ? Number(v) : -1)
  const plan = { towers: int(tower.towers), floors: int(tower.floors), halls: int(tower.halls), commonAreas: int(tower.commonAreas), groundFloor: tower.groundFloor, roof: tower.roof }
  const canGenerate = plan.towers > 0 && plan.floors > 0 && plan.halls >= 0 && plan.commonAreas >= 0
  const number = (k: 'towers' | 'floors' | 'halls' | 'commonAreas', label: string) => (
    <Field label={label} className="w-36"><Input inputMode="numeric" value={tower[k]} onChange={(e) => setTower({ ...tower, [k]: e.target.value })} /></Field>
  )

  return (
    <Card>
      <CardHeader
        title={readOnly ? structure?.description ?? '' : structure ? 'Editar estrutura' : 'Nova estrutura'}
        description={`Nível agrupa (torre); item é onde se mede. ${rows.length} linha(s).`}
        actions={
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={onClose}>{readOnly ? 'Voltar' : 'Cancelar'}</Button>
            {!readOnly && (
              <Button size="sm" variant="primary" loading={saving} onClick={async () => {
                setTouched(true)
                if (!parsed.success) return
                try {
                  await onSave(parsed.data)
                  onClose()
                } catch {
                  /* a recusa da API aparece no topo do cartão */
                }
              }}>Salvar</Button>
            )}
          </div>
        }
      />
      <CardBody className="grid gap-4">
        {error && <Alert tone="error" title={error.message} />}
        {touched && !parsed.success && (
          <Alert tone="error" title="Confira a estrutura">
            {[...new Set(parsed.error.issues.map((i) => (i.path[0] === 'entries' && typeof i.path[1] === 'number' ? `Linha ${i.path[1] + 1}: ${i.message}` : i.message)))].slice(0, 5).join(' · ')}
          </Alert>
        )}
        {!readOnly && (
          <>
            <Field label="Descrição" required>
              <Input value={description} disabled={structure?.erpCode != null} maxLength={120} placeholder="Ex.: P077C - Torre 1" onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <section className="grid gap-2 rounded-control border border-border bg-ink-50 p-3" aria-label="Gerar torres">
              <p className="text-sm font-medium text-ink-700">Gerar torres no padrão do UAU (PVT-01, HALL-01, AC-01)</p>
              <div className="flex flex-wrap items-end gap-3">
                {number('towers', 'Torres')}
                {number('floors', 'Pavimentos')}
                {number('halls', 'Halls')}
                {number('commonAreas', 'Áreas comuns')}
                <label className="inline-flex h-10 items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={tower.groundFloor} onChange={(e) => setTower({ ...tower, groundFloor: e.target.checked })} /> Térreo</label>
                <label className="inline-flex h-10 items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={tower.roof} onChange={(e) => setTower({ ...tower, roof: e.target.checked })} /> Cobertura</label>
                <Button icon={<Building2 className="size-4" />} disabled={!canGenerate} onClick={() => setRows((list) => [...list, ...towerEntries(plan, list).map(toRow)])}>Gerar linhas</Button>
              </div>
              <p className="text-xs text-text-muted">Quantidades por torre, todas logo abaixo dela. Cada clique acrescenta torres depois das que já estão na lista. O item é único no UAU para todas as obras: se o código já existir lá, vale a descrição de lá.</p>
            </section>
          </>
        )}
        <div className="overflow-x-auto">
          <div className="grid min-w-[44rem] gap-2">
            {rows.length > 0 && (
              <div className={`${GRID} text-xs font-semibold text-text-muted`}>
                <span>Sequência</span><span>Tipo</span><span>Código do item</span><span>Descrição do item</span><span />
              </div>
            )}
            {rows.map((r) => <EntryRow key={r.key} row={r} disabled={readOnly || !!r.sent} onChange={change} onRemove={remove} />)}
          </div>
        </div>
        {!readOnly && (
          <div className="flex gap-2">
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setRows((list) => [...list, toRow({ sequence: '', kind: 'item', itemCode: '', itemDescription: '' })])}>Adicionar linha</Button>
            {rows.some((r) => !r.sent) && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setRows((list) => list.filter((r) => r.sent))}>Limpar linhas</Button>}
          </div>
        )}
      </CardBody>
    </Card>
  )
}

/** memo: a estrutura passa de 800 linhas, e digitar numa não pode redesenhar todas */
const EntryRow = memo(function EntryRow({ row: r, disabled, onChange, onRemove }: { row: Row; disabled: boolean; onChange: (key: number, patch: Partial<Row>) => void; onRemove: (key: number) => void }) {
  const depth = r.sequence.split('.').length - 1
  return (
    <div className={GRID}>
      <Input className="h-9" aria-label="Sequência" disabled={disabled} value={r.sequence} onChange={(e) => onChange(r.key, { sequence: e.target.value })} />
      <Select className="h-9" aria-label="Tipo" disabled={disabled} value={r.kind} onChange={(e) => onChange(r.key, { kind: e.target.value as Row['kind'] })}>
        <option value="level">Nível</option>
        <option value="item">Item</option>
      </Select>
      <Input className="h-9" aria-label="Código do item" disabled={disabled} maxLength={20} value={r.itemCode} onChange={(e) => onChange(r.key, { itemCode: e.target.value })} />
      <div style={{ paddingLeft: `${depth}rem` }}>
        <Input className="h-9" aria-label="Descrição do item" disabled={disabled} maxLength={120} value={r.itemDescription} onChange={(e) => onChange(r.key, { itemDescription: e.target.value })} />
      </div>
      {!disabled && (
        <button type="button" className="rounded-control p-1.5 text-ink-500 hover:bg-error-soft hover:text-error" aria-label={`Remover linha ${r.sequence}`} onClick={() => onRemove(r.key)}>
          <Trash2 className="size-4" />
        </button>
      )}
    </div>
  )
})
