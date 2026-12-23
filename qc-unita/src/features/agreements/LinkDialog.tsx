/**
 * Amarração da verba de um acordo, na dinâmica dos insumos referência do QC: para cada insumo do acordo,
 * as linhas do orçamento que o pagam (de qualquer insumo ou IP) e o % ou o valor reservado em cada uma.
 */
import { useMemo, useState } from 'react'
import { ListPlus, Search, Unlink, Wand2 } from 'lucide-react'
import type { AgreementDTO, AgreementItemDTO, BudgetLineUsageDTO, SaveAgreementInput } from '@shared/contracts'
import { Decimal } from '@shared/domain/decimal'
import { agreementKey } from '@shared/domain/payment/agreement'
import { Alert, Badge, Button, DecimalInput, Dialog, Input, Skeleton } from '@/components/ui'
import { useBudgetLines, useBudgetStructure } from '@/features/works/api'
import { freeShare, pulledValue } from '@/features/works/BudgetLinesTable'
import { BudgetTree } from '@/features/works/BudgetTree'
import { cn } from '@/utils/cn'
import { EMPTY, formatBRL, formatQuantity } from '@/utils/format'

const th = 'sticky top-0 z-10 border-b border-border bg-ink-50 px-3 py-2 text-left text-xs font-semibold text-text-muted whitespace-nowrap'
const td = 'border-b border-border px-3 py-2 align-top'
const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase()

type Link = SaveAgreementInput['items'][number]

export function LinkDialog({ workId, agreement: a, saving, error, onClose, onSave }: {
  workId: string
  agreement: AgreementDTO
  saving: boolean
  error: Error | null
  onClose: () => void
  onSave: (items: Link[]) => Promise<unknown>
}) {
  // Saldo das linhas sem este acordo e os GPs dele
  const budget = useBudgetLines(workId, { excludeCompetitionId: a.id ?? undefined })
  const [links, setLinks] = useState(() => new Map<string, Link>(a.lines.map((l) => [l.key, { agreementCode: l.agreementCode, lineKey: l.lineKey, amount: l.amount }])))
  const [search, setSearch] = useState('')
  const [onlyLinked, setOnlyLinked] = useState(false)
  const [picking, setPicking] = useState<AgreementItemDTO | null>(null)

  const lineBy = useMemo(() => new Map((budget.data ?? []).map((l) => [l.lineKey, l])), [budget.data])
  const usedBy = useMemo(() => new Map(a.lines.map((l) => [l.key, l.used])), [a.lines])
  /** Na ordem de abertura (vinculados, depois os que estão no orçamento), para a lista não pular ao editar */
  const items = useMemo(() => {
    const rank = (i: AgreementItemDTO) => (a.lines.some((l) => same(l.agreementCode, i.code)) ? 0 : i.inBudget ? 1 : 2)
    return [...a.items].sort((x, y) => rank(x) - rank(y) || x.description.localeCompare(y.description, 'pt-BR'))
  }, [a])
  const all = [...links.values()]
  const onLine = (lineKey: string) => Decimal.sum(all.filter((l) => l.lineKey === lineKey).map((l) => l.amount))
  const freeOf = (l: BudgetLineUsageDTO) => Decimal.from(l.total).minus(l.committedValue)
  const patch = (fn: (m: Map<string, Link>) => void) => setLinks((old) => { const next = new Map(old); fn(next); return next })
  const setAmount = (key: string, amount: string) => patch((m) => m.set(key, { ...m.get(key)!, amount }))

  /** Linhas do mesmo insumo do acordo ainda sem vínculo e com saldo */
  const equal = items.flatMap((i) => (i.inBudget ? (budget.data ?? []) : []).flatMap((l) => {
    const left = l.lineKey && same(l.code, i.code) && !links.has(agreementKey(i.code, l.lineKey)) ? freeOf(l).minus(onLine(l.lineKey)).round(2) : Decimal.ZERO
    return left.isPositive() ? [{ agreementCode: i.code, lineKey: l.lineKey!, amount: left.toDb() }] : []
  }))
  const terms = search.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = items.filter((i) => terms.every((t) => `${i.code} ${i.description}`.toLowerCase().includes(t)) && (!onlyLinked || all.some((l) => same(l.agreementCode, i.code))))

  return (
    <Dialog
      open
      onClose={onClose}
      width="min(98vw, 100rem)"
      title={`Amarrar verba ao AC-${a.number} · ${a.object}`}
      description="Para cada insumo do acordo, escolha as linhas do orçamento que vão pagá-lo, do mesmo insumo ou de qualquer outro. A verba fica reservada na linha, e os processos (GP) abatem dela."
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={onClose}>Cancelar</Button>
          <span className="tabular self-center text-sm">{links.size} vínculo(s) · total <strong>{formatBRL(Decimal.sum(all.map((l) => l.amount)))}</strong></span>
          <Button
            variant="primary"
            loading={saving}
            onClick={async () => {
              try {
                await onSave(all)
                onClose()
              } catch {
                /* a recusa da API aparece no topo do diálogo */
              }
            }}
          >
            Salvar verbas
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {error && <Alert tone="error" title={error.message} />}
        {budget.error && <Alert tone="error" title="Não foi possível carregar o orçamento">{(budget.error as Error).message}</Alert>}
        {a.block && <Alert tone="warning" title={a.block}>Só dá para reduzir a verba já amarrada.</Alert>}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-72">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-400" aria-hidden />
            <Input className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar insumo do acordo" aria-label="Buscar insumo do acordo" />
          </div>
          <label className="inline-flex items-center gap-2 text-sm text-ink-700">
            <input type="checkbox" className="size-4 accent-primary" checked={onlyLinked} onChange={(e) => setOnlyLinked(e.target.checked)} />
            Só os vinculados
          </label>
          {!a.block && (
            <Button className="ml-auto" size="sm" icon={<Wand2 className="size-4" />} disabled={!equal.length} onClick={() => patch((m) => equal.forEach((l) => m.set(agreementKey(l.agreementCode, l.lineKey), l)))}>
              Vincular insumos iguais ({equal.length})
            </Button>
          )}
        </div>
        {budget.isLoading ? (
          <div className="grid gap-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-9" />)}</div>
        ) : (
          <div className="max-h-[60vh] overflow-auto">
            <table className="tabular w-full border-separate border-spacing-0 text-sm" aria-label="Insumos do acordo e linhas do orçamento">
              <thead>
                <tr>
                  <th className={th}>Insumo do orçamento que paga</th>
                  <th className={th}>EAP · IP</th>
                  {['Linha no orçamento', 'Saldo livre', '% da linha', 'Verba no acordo (R$)', 'Qtd. estimada'].map((h) => <th key={h} className={cn(th, 'text-right')}>{h}</th>)}
                  <th className={th} />
                </tr>
              </thead>
              {shown.map((i) => {
                const own = [...links].filter(([, l]) => same(l.agreementCode, i.code))
                return (
                  <tbody key={i.code} aria-label={`Insumo ${i.code} do acordo`}>
                    <tr className="bg-ink-50/60">
                      <td colSpan={5} className={td}>
                        <span className="font-semibold">{i.code}</span> {i.description || 'Sem descrição no cadastro'}
                        <span className="ml-2 text-xs text-text-muted">acordo a {formatBRL(i.unitPrice)} / {i.unit}</span>
                        {!own.length && <Badge className="ml-2" tone={i.inBudget ? 'primary' : 'neutral'}>{i.inBudget ? 'Há linha igual no orçamento' : 'Sem linha igual no orçamento'}</Badge>}
                      </td>
                      <td className={cn(td, 'text-right font-semibold whitespace-nowrap')}>{own.length ? formatBRL(Decimal.sum(own.map(([, l]) => l.amount))) : EMPTY}</td>
                      <td colSpan={2} className={cn(td, 'text-right')}>
                        {!a.block && <Button size="sm" variant="ghost" icon={<ListPlus className="size-4" />} disabled={!budget.data} aria-label={`Vincular linhas ao ${i.code}`} onClick={() => setPicking(i)}>Vincular linhas</Button>}
                      </td>
                    </tr>
                    {own.map(([key, link]) => {
                      const l = lineBy.get(link.lineKey)
                      const used = usedBy.get(key) ?? '0'
                      const over = l ? onLine(link.lineKey).minus(freeOf(l)) : Decimal.ZERO
                      const expensive = l && same(l.unit, i.unit) && Decimal.from(i.unitPrice).gt(l.unitCost)
                      return (
                        <tr key={key}>
                          <td className={cn(td, 'pl-8')}>
                            {l ? <><span className="font-medium">{l.code}</span> {l.description} {!same(l.code, i.code) && <Badge tone="info">Outro insumo</Badge>}</> : <span className="text-warning">Fora do orçamento vigente ({link.lineKey})</span>}
                            {expensive && <p className="text-xs font-medium text-warning">Orçado a {formatBRL(l.unitCost)}: o acordo está acima.</p>}
                          </td>
                          <td className={td}>{l ? <>{l.activityWbs} · {l.packageCode ?? 'sem IP'}<p className="text-xs text-text-muted">{l.activityDescription}</p></> : EMPTY}</td>
                          <td className={cn(td, 'text-right whitespace-nowrap')}>{l ? <>{formatBRL(l.total)}<p className="text-xs text-text-muted">{formatQuantity(l.quantity)} {l.unit}</p></> : EMPTY}</td>
                          <td className={cn(td, 'text-right whitespace-nowrap')}>{l ? formatBRL(freeOf(l)) : EMPTY}</td>
                          <td className={cn(td, 'w-28')}>
                            {l && Decimal.from(l.total).isPositive() && (
                              <DecimalInput value={Decimal.from(link.amount).div(l.total, 6).toFixed(6)} scale="ratio" suffix="%" allowEmpty={false} aria-label={`% da linha ${l.code} ${l.activityWbs} para ${i.code}`} className="border-border bg-surface" onCommit={(v) => v !== null && setAmount(key, pulledValue(l, v).round(2).toDb())} />
                            )}
                          </td>
                          <td className={cn(td, 'w-44')}>
                            <DecimalInput value={link.amount} onCommit={(v) => setAmount(key, v ?? '0')} placeholder="0,00" aria-label={`Verba de ${l?.code ?? 'linha'} ${l?.activityWbs ?? ''} para ${i.code}`} className="border-border bg-surface" />
                            {over.isPositive() && <p className="text-xs font-medium text-error">A linha passa do saldo em {formatBRL(over)}.</p>}
                            {Decimal.from(used).isPositive() && <p className="text-xs text-text-muted">{formatBRL(used)} já em processos</p>}
                          </td>
                          <td className={cn(td, 'text-right whitespace-nowrap')}>{formatQuantity(Decimal.from(link.amount).div(i.unitPrice, 2))} {i.unit}</td>
                          <td className={cn(td, 'text-right')}>
                            <Button size="sm" variant="ghost" icon={<Unlink className="size-4" />} aria-label={`Desvincular ${l?.code ?? 'linha'} de ${i.code}`} disabled={Decimal.from(used).isPositive()} title={Decimal.from(used).isPositive() ? 'Já tem processo (GP) nesta linha' : undefined} onClick={() => patch((m) => m.delete(key))} />
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                )
              })}
            </table>
            {!shown.length && <p className="p-4 text-sm text-text-muted">Nenhum insumo do acordo com esse filtro.</p>}
          </div>
        )}
      </div>
      {picking && budget.data && (
        <PickDialog
          workId={workId}
          item={picking}
          lines={budget.data.map((l) => {
            // O que já foi reservado neste diálogo sai do saldo oferecido
            const here = l.lineKey ? onLine(l.lineKey) : Decimal.ZERO
            return here.isPositive() && Decimal.from(l.total).isPositive() ? { ...l, balanceShare: Decimal.from(l.balanceShare).minus(here.div(l.total, 6)).toFixed(6) } : l
          })}
          linked={new Set(budget.data.filter((l) => !l.lineKey || links.has(agreementKey(picking.code, l.lineKey))).map((l) => l.id))}
          onClose={() => setPicking(null)}
          onPick={(picked) => {
            patch((m) => {
              for (const l of budget.data ?? []) {
                const share = picked.get(l.id)
                if (share && l.lineKey) m.set(agreementKey(picking.code, l.lineKey), { agreementCode: picking.code, lineKey: l.lineKey, amount: pulledValue(l, share).round(2).toDb() })
              }
            })
            setPicking(null)
          }}
        />
      )}
    </Dialog>
  )
}

/** Orçamento inteiro da obra para escolher as linhas que pagam o insumo do acordo */
function PickDialog({ workId, item, lines, linked, onClose, onPick }: {
  workId: string
  item: AgreementItemDTO
  lines: BudgetLineUsageDTO[]
  linked: Set<string>
  onClose: () => void
  onPick: (picked: Map<string, string>) => void
}) {
  const structure = useBudgetStructure(workId, true)
  const [picked, setPicked] = useState<Map<string, string>>(new Map())
  const total = Decimal.sum(lines.filter((l) => picked.has(l.id)).map((l) => pulledValue(l, picked.get(l.id)!)))
  return (
    <Dialog
      open
      onClose={onClose}
      width="min(98vw, 110rem)"
      title={`Linhas do orçamento para ${item.code} · ${item.description}`}
      description={`Escolha as linhas que vão pagar este insumo do acordo (${formatBRL(item.unitPrice)} / ${item.unit}) e o % de cada uma. Pode ser qualquer insumo ou IP. As já vinculadas aparecem esmaecidas.`}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={onClose}>Cancelar</Button>
          <span className="tabular self-center text-sm text-text-muted">{picked.size} linha(s) · verba {formatBRL(total)}</span>
          <Button variant="primary" disabled={!picked.size} onClick={() => onPick(picked)}>Vincular ao {item.code}</Button>
        </>
      }
    >
      {structure.isLoading ? (
        <div className="grid gap-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-9" />)}</div>
      ) : (
        <div className="-mx-6 border-y border-border">
          <BudgetTree
            structure={structure.data ?? { budgetId: '', groups: [], activities: [] }}
            lines={lines}
            selection={{ value: picked, onChange: setPicked, disabledIds: linked, allowOver: true }}
            initialOnlyBalance={lines.some((l) => freeShare(l).isPositive())}
            maxHeight="55vh"
          />
        </div>
      )}
    </Dialog>
  )
}
