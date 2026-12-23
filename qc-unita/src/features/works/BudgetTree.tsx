/**
 * Orçamento na estrutura da planilha "Orçamento": Item → composição (CPU/CPO) → insumos,
 * com as composições auxiliares abertas (nó da auxiliar → seus insumos) dentro da composição,
 * com as mesmas colunas (Item · Código · Descrição · Unid · Quantidade · Custo Unit. · Custo Total ·
 * Vínculo PL · Classificação) e, à direita, o comprometido em concorrências e o saldo livre.
 * Níveis recolhíveis como o agrupamento do Excel; lista virtualizada (orçamentos com milhares de linhas).
 *
 * Modo seletor (`selectable`): a MESMA tela serve para escolher os insumos de uma concorrência.
 * Cada insumo marcado recebe o "% a consumir" (verba puxada = custo total × %). Em Item e composição,
 * a caixa marca todos os insumos abaixo e o % digitado vale para todos eles (limitado ao livre de cada um).
 *
 * "Selecionar" abre as caixas de marcação (Item e composição marcam os insumos abaixo que estão em tela):
 * no orçamento, as linhas marcadas recebem o IP de uma vez; no seletor, entram no QC com o % livre.
 *
 * Filtros por coluna como no Excel (▾ no cabeçalho, regras em `budgetFilters.ts`): valem para todas
 * as linhas (Item, composição, auxiliar e insumo) e a árvore mantém os ancestrais das que passam. Com `planning`, a coluna Vínculo PL vira
 * um seletor do IP (lista de IPs da obra), gravado na hora. Com `onRenameGroup`, o nome dos Itens
 * da EAP fica editável (a planilha não traz esses nomes).
 */
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, ChevronsDownUp, FilterX, Link2, ListChecks, Pencil, Percent, Search } from 'lucide-react'
import type { BudgetLineUsageDTO, BudgetStructureDTO, PlanningCodeDTO } from '@shared/contracts'
import { Decimal } from '@shared/domain/decimal'
import { buildBudgetTree } from '@shared/domain/budget/structure'
import { Badge, Button, Combobox, DecimalInput, Dialog, Field, Input, Select } from '@/components/ui'
import { cn } from '@/utils/cn'
import { EMPTY, formatBRL, formatCoefficient, formatDecimal, formatPercent, formatQuantity } from '@/utils/format'
import { usageLabel, usageTitle } from './usageText'
import { freeShare, pulledValue } from './BudgetLinesTable'
import { withAuxCompositions, type AuxRow, type TreeRowWithAux } from './budgetAux'
import { BUDGET_COLUMNS, filterOptions, itemOfRows, passesFilters, type BudgetColumn, type BudgetFilters, type ColumnFilterValue } from './budgetFilters'
import { ColumnFilter } from './ColumnFilter'
import { planningOptions } from './planning'
import { useColumnWidths } from './columnWidths'

type Row = TreeRowWithAux<BudgetLineUsageDTO>
type LineRow = Extract<Row, { kind: 'line' }>
type Depth = 'items' | 'compositions' | 'all'

const ROW_H = 34
const OVERSCAN = 12
// Classes literais (o Tailwind só gera o que encontra escrito por extenso)
// Colunas: Item · Código · Descrição · Unid · Quantidade · Custo Unit. · Custo Total · Vínculo PL · Classificação · Comprometido · Livre
// (larguras pelo conteúdo real: códigos inteiros; a descrição fica com o espaço que sobra)
const COLS = 'grid-cols-[8.75rem_5.75rem_minmax(12.5rem,1fr)_4rem_6.5rem_6.75rem_7.5rem_6.5rem_8rem_12.25rem_6.75rem]'
const SELECT_COLS = 'grid-cols-[8.75rem_5.75rem_minmax(12.5rem,1fr)_4rem_6.5rem_6.75rem_7.5rem_6.5rem_8rem_12.25rem_6.75rem_6.5rem_8.5rem]'
// As mesmas larguras padrão, para quando o usuário ajusta alguma coluna (o modelo vai em style e vence a classe)
const COL_SIZES = ['8.75rem', '5.75rem', 'minmax(12.5rem,1fr)', '4rem', '6.5rem', '6.75rem', '7.5rem', '6.5rem', '8rem', '12.25rem', '6.75rem']
const SELECT_COL_SIZES = ['8.75rem', '5.75rem', 'minmax(12.5rem,1fr)', '4rem', '6.5rem', '6.75rem', '7.5rem', '6.5rem', '8rem', '12.25rem', '6.75rem', '6.5rem', '8.5rem']
/** Recuo de cada nível da EAP na coluna Item */
const indentOf = (level: number) => ({ paddingLeft: `${0.5 + level * 0.6}rem` })
const tone = { contracted: 'success', in_approval: 'warning', quoting: 'primary', payment: 'info', agreement: 'info' } as const
/** Coluna das caixas de marcação, antes das demais (só com "Selecionar" ligado) */
const MARK_COL = '2.25rem'
/** Colunas do seletor fixas à direita (como "congelar painéis"): sempre visíveis ao rolar para o lado */
const PIN_SHARE = 'sticky right-[8.5rem] z-[1] grid h-full items-center bg-primary-soft shadow-[-1px_0_0_var(--color-border)]'
const PIN_VALUE = 'sticky right-0 z-[1] flex h-full items-center justify-end bg-primary-soft'

export interface BudgetTreeSelection {
  /** Insumos escolhidos → % a consumir (canônico, 0..1) */
  value: Map<string, string>
  onChange: (next: Map<string, string>) => void
  /** Insumos que não podem ser escolhidos (ex.: já estão no QC) */
  disabledIds?: Set<string>
  /** Deixa escolher além do saldo livre, até 100% da linha (Gerador de processos: estouro só é avisado) */
  allowOver?: boolean
}

/** Escolha manual do IP de uma ou várias linhas (tela do orçamento) */
export interface BudgetTreePlanning {
  options: PlanningCodeDTO[]
  loading?: boolean
  warning?: string | null
  onSet: (lines: BudgetLineUsageDTO[], planning: { code: string; description: string | null } | null) => Promise<unknown>
}

interface Props {
  structure: BudgetStructureDTO
  lines: BudgetLineUsageDTO[]
  maxHeight?: string
  selection?: BudgetTreeSelection
  initialOnlyBalance?: boolean
  planning?: BudgetTreePlanning
  /** Renomeia um Item da EAP (null volta ao nome da planilha) */
  onRenameGroup?: (wbs: string, description: string | null) => Promise<unknown>
}


export function BudgetTree({ structure, lines, maxHeight = 'calc(100dvh - 15rem)', selection, initialOnlyBalance = false, planning, onRenameGroup }: Props) {
  const selectable = !!selection
  // Larguras ajustadas das colunas do orçamento (as do seletor ficam à parte)
  const widths = useColumnWidths(selectable ? 'qc.budget.cols.select' : 'qc.budget.cols')
  const [search, setSearch] = useState('')
  const [pkg, setPkg] = useState('')
  const [onlyBalance, setOnlyBalance] = useState(initialOnlyBalance)
  const [onlySelected, setOnlySelected] = useState(false)
  const [bulk, setBulk] = useState<string | null>(null)
  const [filters, setFilters] = useState<BudgetFilters>({})
  const [editingLines, setEditingLines] = useState<BudgetLineUsageDTO[] | null>(null)
  const [marking, setMarking] = useState(false)
  /** Linhas marcadas no orçamento (no seletor, as marcadas são as de `selection`) */
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const setFilter = (k: BudgetColumn) => (f: ColumnFilterValue | undefined) =>
    setFilters((s) => {
      const n = { ...s }
      if (f) n[k] = f
      else delete n[k]
      return n
    })
  const [depth, setDepthState] = useState<Depth>('all')
  /** Recolhidos / expandidos manualmente (sobre o nível escolhido) */
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(600)
  const scroller = useRef<HTMLDivElement>(null)

  const packages = useMemo(() => {
    const m = new Map<string, string>()
    for (const l of lines) if (l.packageCode && !m.has(l.packageCode)) m.set(l.packageCode, l.packageDescription ?? l.packageCode)
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [lines])

  const tree = useMemo(() => withAuxCompositions(buildBudgetTree(structure, lines)), [structure, lines])
  const byKey = useMemo(() => new Map(tree.map((r) => [r.key, r])), [tree])
  /** Insumos abaixo de cada Item/composição/auxiliar (para marcar em bloco) */
  const linesUnder = useMemo(() => {
    const m = new Map<string, LineRow[]>()
    for (const r of tree) {
      if (r.kind !== 'line') continue
      for (let p = r.parentKey; p; p = byKey.get(p)!.parentKey) m.set(p, [...(m.get(p) ?? []), r])
    }
    return m
  }, [tree, byKey])
  /** Nível da EAP de cada linha (coluna Item) e os valores de cada filtro de lista */
  const itemOf = useMemo(() => itemOfRows(tree), [tree])
  const options = useMemo(() => filterOptions(tree, itemOf), [tree, itemOf])
  const columnFilters = Object.keys(filters).length
  const filtering = !!(search.trim() || pkg || onlyBalance || onlySelected || columnFilters)

  /**
   * Linhas visíveis: filtro mantém os ancestrais; sem filtro, respeita os níveis recolhidos.
   * `matched` = linhas que passaram no filtro (null sem filtro), para os totais do rodapé.
   */
  const { visible, matched } = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (filtering) {
      const keep = new Set<string>()
      const hits = new Set<string>()
      const text = (r: Row) =>
        r.kind === 'line'
          ? `${r.line.code} ${r.line.description} ${r.line.packageCode ?? ''} ${r.line.packageDescription ?? ''}`
          : r.kind === 'aux'
            ? `${r.code} ${r.description}`
            : `${r.wbs} ${r.kind === 'activity' ? (r.code ?? '') : ''} ${r.description}`
      // Toda linha da árvore é candidata; os filtros só de insumo (IP, saldo, marcados) deixam os
      // níveis acima aparecerem apenas como ancestrais
      const lineOnly = !!(pkg || onlyBalance || onlySelected)
      for (const r of tree) {
        if (r.kind === 'line') {
          const l = r.line
          if (pkg && l.packageCode !== pkg) continue
          if (onlyBalance && !Decimal.from(l.balanceShare).isPositive()) continue
          if (onlySelected && !selection?.value.has(l.id)) continue
        } else if (lineOnly) continue
        if (columnFilters && !passesFilters(r, filters, itemOf)) continue
        // busca casa na própria linha ou em qualquer ancestral (auxiliar/composição/Item)
        let hit = !q || text(r).toLowerCase().includes(q)
        for (let p = r.parentKey; !hit && p; p = byKey.get(p)!.parentKey) hit = text(byKey.get(p)!).toLowerCase().includes(q)
        if (!hit) continue
        hits.add(r.key)
        keep.add(r.key)
        for (let p = r.parentKey; p && !keep.has(p); p = byKey.get(p)!.parentKey) keep.add(p)
      }
      return { visible: tree.filter((r) => keep.has(r.key)), matched: hits }
    }
    const out: Row[] = []
    const shown = new Set<string>()
    for (const r of tree) {
      if (r.parentKey && !(shown.has(r.parentKey) && childVisible(byKey.get(r.parentKey)!, r))) continue
      shown.add(r.key)
      out.push(r)
    }
    return { visible: out, matched: null }
  }, [tree, byKey, itemOf, search, pkg, onlyBalance, onlySelected, filtering, collapsed, expanded, depth, filters, onlySelected && selection?.value]) // eslint-disable-line react-hooks/exhaustive-deps

  const allLines = tree.filter((r): r is LineRow => r.kind === 'line')
  /**
   * Rodapé: soma das linhas de cima do que está em tela (sem filtro, os Itens de 1º nível; com filtro,
   * as que passaram sem um ancestral que também passou), para não contar o mesmo valor duas vezes
   * e incluir composições sem insumos (custo da planilha).
   */
  const footer = useMemo(() => {
    const isTop = (r: Row) => {
      if (!matched) return !r.parentKey
      if (!matched.has(r.key)) return false
      for (let p = r.parentKey; p; p = byKey.get(p)!.parentKey) if (matched.has(p)) return false
      return true
    }
    const tops = tree.filter(isTop)
    return {
      total: Decimal.sum(tops.map((r) => r.total)),
      committed: Decimal.sum(tops.map((r) => r.committed)),
      count: matched ? visible.filter((r) => r.kind === 'line').length : lines.length,
    }
  }, [tree, byKey, matched, visible, lines.length])

  // ------------------------------------------------------------------ seleção
  const canPick = (l: BudgetLineUsageDTO) => !selection?.disabledIds?.has(l.id) && (!!selection?.allowOver || freeShare(l).isPositive())
  const capOf = (l: BudgetLineUsageDTO) => (selection?.allowOver ? Decimal.from(1) : freeShare(l))
  const update = (fn: (m: Map<string, string>) => void) => {
    if (!selection) return
    const next = new Map(selection.value)
    fn(next)
    selection.onChange(next)
  }
  const setLines = (rows: LineRow[], on: boolean, share?: string) =>
    update((m) => {
      for (const { line: l } of rows) {
        if (!on) m.delete(l.id)
        else if (canPick(l)) m.set(l.id, share ? Decimal.min(Decimal.from(share), capOf(l)).toFixed(6) : (m.get(l.id) ?? (freeShare(l).isPositive() ? freeShare(l) : capOf(l)).toFixed(6)))
      }
    })
  const selectedUnder = (key: string) => {
    const ls = linesUnder.get(key) ?? []
    const pickable = ls.filter((r) => canPick(r.line))
    const chosen = ls.filter((r) => selection?.value.has(r.line.id))
    const pulled = Decimal.sum(chosen.map((r) => pulledValue(r.line, selection!.value.get(r.line.id)!)))
    return { ls, pickable, chosen, pulled }
  }
  const isMarked = (l: BudgetLineUsageDTO) => (selection ? selection.value.has(l.id) : picked.has(l.id))
  /** Caixa de marcação de um conjunto de linhas (com filtro, só as que estão em tela) */
  const markOf = (rows: LineRow[]): Mark => {
    const able = rows.filter((r) => (!matched || matched.has(r.key)) && (!selection || isMarked(r.line) || canPick(r.line)))
    const on = able.filter((r) => isMarked(r.line)).length
    return {
      checked: on > 0 && on === able.length,
      partial: on > 0 && on < able.length,
      disabled: !able.length,
      onCheck: (check) => {
        if (selection) return setLines(able, check)
        setPicked((s) => {
          const n = new Set(s)
          for (const { line } of able) if (check) n.add(line.id)
          else n.delete(line.id)
          return n
        })
      },
    }
  }
  const pickedLines = allLines.filter((r) => picked.has(r.line.id)).map((r) => r.line)
  const pulledTotal = selection ? Decimal.sum(allLines.filter((r) => selection.value.has(r.line.id)).map((r) => pulledValue(r.line, selection.value.get(r.line.id)!))) : Decimal.ZERO

  /** Filho aparece se o pai está aberto: pelo nível escolhido ou por expansão manual (auxiliar: aberta por padrão) */
  function childVisible(parent: Row, child: Row): boolean {
    if (collapsed.has(parent.key)) return false
    if (child.kind === 'group' || parent.kind === 'aux') return true
    if (child.kind === 'activity') return depth !== 'items' || expanded.has(parent.key)
    return depth === 'all' || expanded.has(parent.key)
  }
  const isOpen = (r: Row) =>
    !collapsed.has(r.key) &&
    (r.kind === 'aux' ||
      (r.kind === 'group' ? depth !== 'items' || expanded.has(r.key) || !tree.some((c) => c.parentKey === r.key && c.kind === 'activity') : depth === 'all' || expanded.has(r.key)))
  const setDepth = (d: Depth) => {
    setDepthState(d)
    setCollapsed(new Set())
    setExpanded(new Set())
    scroller.current?.scrollTo({ top: 0 })
  }
  const toggle = (r: Row) => {
    const open = isOpen(r)
    setCollapsed((s) => {
      const n = new Set(s)
      if (open) n.add(r.key)
      else n.delete(r.key)
      return n
    })
    setExpanded((s) => {
      const n = new Set(s)
      if (open) n.delete(r.key)
      else n.add(r.key)
      return n
    })
  }

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
  const end = Math.min(visible.length, Math.ceil((scrollTop + viewport) / ROW_H) + OVERSCAN)
  const cols = selectable ? SELECT_COLS : COLS
  const sizes = selectable ? SELECT_COL_SIZES : COL_SIZES
  const grid = marking ? `${MARK_COL} ${widths.template(sizes) ?? sizes.join(' ')}` : widths.template(sizes)

  const hd = 'px-2 py-2 text-xs font-semibold text-text-muted whitespace-nowrap'
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3">
        <div className="relative min-w-60 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-400" aria-hidden />
          <Input aria-label="Buscar no orçamento" placeholder="Item, composição, código ou insumo" className="h-9 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select aria-label="Vínculo PL" className="h-9 w-auto max-w-80" value={pkg} onChange={(e) => setPkg(e.target.value)}>
          <option value="">Todos os vínculos PL ({packages.length})</option>
          {packages.map(([code, desc]) => (
            <option key={code} value={code}>{code} — {desc}</option>
          ))}
        </Select>
        <label className="inline-flex items-center gap-2 text-sm text-ink-700">
          <input type="checkbox" className="size-4 accent-primary" checked={onlyBalance} onChange={(e) => setOnlyBalance(e.target.checked)} />
          Somente com saldo
        </label>
        {selectable && (
          <label className="inline-flex items-center gap-2 text-sm text-ink-700">
            <input type="checkbox" className="size-4 accent-primary" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} />
            Somente marcados
          </label>
        )}
        <div className="inline-flex overflow-hidden rounded-control border border-border text-sm" role="group" aria-label="Nível de detalhe">
          <ChevronsDownUp className="mx-2 size-4 self-center text-ink-400" aria-hidden />
          {([['items', 'Itens'], ['compositions', 'Composições'], ['all', 'Insumos']] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              disabled={filtering}
              aria-pressed={depth === k}
              onClick={() => setDepth(k)}
              className={cn('border-l border-border px-3 py-1.5 font-medium hover:bg-ink-100 disabled:opacity-50', depth === k ? 'bg-primary-soft text-primary' : 'text-ink-700')}
            >
              {label}
            </button>
          ))}
        </div>
        {columnFilters > 0 && (
          <Button size="sm" variant="ghost" icon={<FilterX className="size-4" />} onClick={() => setFilters({})}>
            Limpar filtros ({columnFilters})
          </Button>
        )}
        {(selectable || planning) && (
          <Button
            size="sm"
            variant={marking ? 'primary' : 'secondary'}
            icon={<ListChecks className="size-4" />}
            aria-pressed={marking}
            onClick={() => {
              setMarking(!marking)
              setPicked(new Set())
            }}
          >
            {marking ? 'Encerrar seleção' : 'Selecionar'}
          </Button>
        )}
        {selectable && (
          <div className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface pl-2">
            <Percent className="size-3.5 text-ink-400" aria-hidden />
            <DecimalInput aria-label="Percentual para aplicar aos insumos marcados" className="h-8 w-20" scale="ratio" max="1" placeholder="% todos" value={bulk} onCommit={setBulk} />
            <Button
              size="sm"
              variant="ghost"
              disabled={!bulk || !selection.value.size}
              onClick={() => setLines(allLines.filter((r) => selection.value.has(r.line.id)), true, bulk ?? undefined)}
            >
              Aplicar aos marcados
            </Button>
          </div>
        )}
      </div>

      {marking && planning && (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-primary-soft/50 px-5 py-2 text-sm" role="status">
          <span className="font-medium text-primary">
            {pickedLines.length
              ? `${pickedLines.length.toLocaleString('pt-BR')} insumo(s) selecionado(s) · ${formatBRL(Decimal.sum(pickedLines.map((l) => Decimal.from(l.total))))}`
              : 'Marque os insumos. A caixa de um Item ou composição marca todos os insumos abaixo que estão em tela.'}
          </span>
          <Button size="sm" variant="ghost" className="ml-auto" disabled={!pickedLines.length} onClick={() => setPicked(new Set())}>Limpar</Button>
          <Button size="sm" variant="primary" icon={<Link2 className="size-4" />} disabled={!pickedLines.length} onClick={() => setEditingLines(pickedLines)}>
            Vincular ao IP
          </Button>
        </div>
      )}

      <div
        ref={(el) => {
          scroller.current = el
          if (el && el.clientHeight !== viewport) setViewport(el.clientHeight)
        }}
        className="overflow-auto"
        style={{ maxHeight }}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div className="tabular min-w-max text-sm" role="table" aria-label="Orçamento da obra" aria-rowcount={visible.length}>
          <div role="row" className={cn('sticky top-0 z-10 grid border-b border-border bg-ink-50', cols)} style={{ gridTemplateColumns: grid }}>
            {marking && <span role="columnheader" className="grid place-items-center"><MarkBox mark={markOf(allLines)} label="todas as linhas" /></span>}
            {BUDGET_COLUMNS.map(({ key: k, label, numeric }, n) => (
              <span key={k} role="columnheader" className={cn(hd, 'relative flex items-center', numeric && 'justify-end')}>
                <span className="truncate">{label}</span>
                <ColumnFilter label={label} numeric={numeric} values={numeric ? undefined : options[k]} filter={filters[k]} onChange={setFilter(k)} align={numeric ? 'right' : 'left'} />
                <span
                  aria-hidden
                  title="Arraste para mudar a largura · duplo clique volta ao padrão"
                  className="absolute top-0 -right-1.5 z-[2] h-full w-3 cursor-col-resize touch-none hover:bg-primary/30"
                  {...widths.handle(n)}
                />
              </span>
            ))}
            {selectable && <span role="columnheader" className={cn(hd, PIN_SHARE, 'text-right text-primary')}>% a consumir</span>}
            {selectable && <span role="columnheader" className={cn(hd, PIN_VALUE, 'text-right text-primary')}>Verba puxada</span>}
          </div>
          <div style={{ height: visible.length * ROW_H, position: 'relative' }}>
            {visible.slice(start, end).map((r, i) => (
              <TreeRow
                key={r.key}
                r={r}
                cols={cols}
                grid={grid}
                top={(start + i) * ROW_H}
                open={filtering || isOpen(r)}
                onToggle={() => toggle(r)}
                mark={marking ? markOf(r.kind === 'line' ? [r] : (linesUnder.get(r.key) ?? [])) : undefined}
                onEditPlanning={planning ? (l) => setEditingLines([l]) : undefined}
                onRenameGroup={onRenameGroup}
                select={
                  selection &&
                  (r.kind === 'line'
                    ? {
                        kind: 'line',
                        share: selection.value.get(r.line.id),
                        disabled: !canPick(r.line),
                        onCheck: (on) => setLines([r], on),
                        onShare: (v) => setLines([r], true, v),
                      }
                    : { kind: 'block', ...selectedUnder(r.key), onCheck: (on) => setLines(linesUnder.get(r.key) ?? [], on), onShare: (v) => setLines(linesUnder.get(r.key) ?? [], true, v) })
                }
              />
            ))}
          </div>
          {visible.length === 0 && <p className="px-5 py-8 text-center text-sm text-text-muted">Nenhuma linha encontrada.</p>}
        </div>
      </div>
      {planning && editingLines && (
        <LinePlanningDialog lines={editingLines} planning={planning} onClose={() => setEditingLines(null)} onSaved={() => setPicked(new Set())} />
      )}
      <div className="tabular flex flex-wrap items-center justify-end gap-x-6 gap-y-1 border-t border-border bg-ink-50 px-5 py-2 text-sm">
        <span className="text-text-muted">{footer.count.toLocaleString('pt-BR')} insumo(s){filtering && ' filtrados'}</span>
        <span>Custo total <strong>{formatBRL(footer.total)}</strong></span>
        <span>Comprometido <strong>{formatBRL(footer.committed)}</strong> ({formatPercent(footer.total.isZero() ? null : footer.committed.div(footer.total, 6), 1)})</span>
        <span>Livre <strong className="text-success">{formatBRL(footer.total.minus(footer.committed))}</strong></span>
        {selectable && (
          <span className="text-primary">
            {selection.value.size.toLocaleString('pt-BR')} marcado(s) · verba puxada <strong>{formatBRL(pulledTotal)}</strong>
          </span>
        )}
      </div>
    </div>
  )
}

type RowSelect =
  | { kind: 'line'; share: string | undefined; disabled: boolean; onCheck: (on: boolean) => void; onShare: (v: string) => void }
  | { kind: 'block'; ls: LineRow[]; pickable: LineRow[]; chosen: LineRow[]; pulled: Decimal; onCheck: (on: boolean) => void; onShare: (v: string) => void }

interface Mark {
  checked: boolean
  partial: boolean
  disabled: boolean
  onCheck: (on: boolean) => void
}

function MarkBox({ mark, label }: { mark: Mark; label: string }) {
  return (
    <input
      type="checkbox"
      className="size-4 accent-primary disabled:opacity-40"
      aria-label={`Selecionar ${label}`}
      checked={mark.checked}
      disabled={mark.disabled}
      ref={(el) => {
        if (el) el.indeterminate = mark.partial
      }}
      onChange={(e) => mark.onCheck(e.target.checked)}
    />
  )
}

function TreeRow({ r, cols, grid, top, open, onToggle, select, mark, onEditPlanning, onRenameGroup }: {
  r: Row
  cols: string
  grid?: string
  top: number
  open: boolean
  onToggle: () => void
  select?: RowSelect
  mark?: Mark
  onEditPlanning?: (l: BudgetLineUsageDTO) => void
  onRenameGroup?: (wbs: string, description: string | null) => Promise<unknown>
}) {
  const cell = 'min-w-0 truncate px-2'
  const indent = indentOf(r.level)
  const chevron = (
    <button type="button" onClick={onToggle} aria-expanded={open} aria-label={open ? 'Recolher' : 'Expandir'} className="mr-1 shrink-0 rounded p-0.5 text-ink-500 hover:bg-ink-200">
      {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
    </button>
  )
  const label = r.kind === 'line' ? `${r.line.code} ${r.line.activityWbs}` : r.kind === 'aux' ? `${r.code} ${r.activityWbs}` : r.wbs
  const base = cn('absolute inset-x-0 grid items-center border-b border-border', cols)
  const style = { top, height: ROW_H, gridTemplateColumns: grid }
  const checked = mark?.checked || (select?.kind === 'line' ? select.share !== undefined : !!select && select.chosen.length > 0)

  const lead = mark && <span className="grid place-items-center"><MarkBox mark={mark} label={label} /></span>
  const tail = select && <SelectCells r={r} select={select} label={label} />

  if (r.kind === 'group') {
    return (
      <div role="row" style={style} className={cn(base, 'font-semibold', r.level === 0 ? 'bg-ink-100 text-text' : 'bg-ink-50 text-ink-800')}>
        {lead}
        <span className={cn(cell, 'flex items-center')} style={indent}>{chevron}<span className="text-xs tabular-nums">{r.wbs}</span></span>
        <span className={cn(cell, 'text-xs text-text-muted')}>Item</span>
        {onRenameGroup ? <GroupName wbs={r.wbs} name={r.description} onRename={onRenameGroup} /> : <span className={cell} title={r.description}>{r.description}</span>}
        <span />
        <span />
        <span />
        <span className={cn(cell, 'text-right')}>{formatBRL(r.total)}</span>
        <span />
        <span className={cn(cell, 'text-xs font-normal text-text-muted')}>{r.lines} insumo(s)</span>
        <Aggregate total={r.total} committed={r.committed} />
        <Free total={r.total} committed={r.committed} />
        {tail}
      </div>
    )
  }
  if (r.kind === 'activity') {
    // Total = soma dos dependentes; em amarelo quando difere do custo da composição na planilha
    const diverges = !!r.sheetTotal && !r.sheetTotal.minus(r.total).abs().lte('0.05')
    return (
      <div role="row" style={style} className={cn(base, 'bg-surface font-medium text-text')}>
        {lead}
        <span className={cn(cell, 'flex items-center')} style={indent}>{r.lines > 0 ? chevron : <span className="w-5" />}<span className="text-xs tabular-nums">{r.wbs}</span></span>
        <span className={cn(cell, 'text-xs')}>{r.code ?? EMPTY}</span>
        <span className={cell} title={r.description}>{r.description}</span>
        <span className={cn(cell, 'text-xs')}>{r.unit ?? ''}</span>
        <span className={cn(cell, 'text-right')}>{r.quantity ? formatQuantity(r.quantity) : ''}</span>
        <span className={cn(cell, 'text-right')}>{r.unitCost ? formatDecimal(r.unitCost, 2) : ''}</span>
        <span className={cn(cell, 'text-right', diverges && 'text-warning')} title={diverges ? `No orçamento de origem (quant. × custo unit.): ${formatBRL(r.sheetTotal)}` : undefined}>{formatBRL(r.total)}</span>
        <span />
        <span />
        <Aggregate total={r.total} committed={r.committed} />
        <Free total={r.total} committed={r.committed} />
        {tail}
      </div>
    )
  }
  if (r.kind === 'aux') return <AuxTreeRow r={r} style={style} base={base} lead={lead} tail={tail} chevron={chevron} />
  const l = r.line
  const free = Decimal.from(l.balanceShare)
  const dimmed = select?.kind === 'line' && select.disabled && !checked
  return (
    <div
      role="row"
      style={style}
      className={cn(base, 'bg-surface text-ink-700 hover:bg-primary-soft/30', checked && 'bg-primary-soft/50', dimmed && 'opacity-55')}
    >
      {lead}
      <span />
      <span className={cn(cell, 'text-xs font-medium text-text')}>{l.code}</span>
      <span className={cn(cell, 'pl-5')} title={l.description}>{l.description}</span>
      <span className={cn(cell, 'text-xs')}>{l.unit}</span>
      <span className={cn(cell, 'text-right')}>{formatQuantity(l.quantity)}</span>
      <span className={cn(cell, 'text-right')}>{formatDecimal(l.unitCost, 2)}</span>
      <span className={cn(cell, 'text-right text-text')}>{formatBRL(l.total)}</span>
      {onEditPlanning ? (
        <button
          type="button"
          onClick={() => onEditPlanning(l)}
          title={l.packageManual ? 'IP escolhido à mão — clique para trocar' : 'Escolher o vínculo de planejamento (IP)'}
          className={cn('group/ip mx-1 flex min-w-0 items-center gap-1 rounded px-1 text-left text-xs font-medium hover:bg-ink-100', l.packageManual && 'text-primary')}
        >
          <span className="truncate">{l.packageCode ?? EMPTY}</span>
          {l.packageManual && <Badge tone="primary" className="px-1 py-0 text-[9px]">M</Badge>}
          <Pencil className="size-3 shrink-0 text-ink-400 opacity-0 group-hover/ip:opacity-100" aria-hidden />
        </button>
      ) : (
        <span className={cn(cell, 'text-xs font-medium')}>{l.packageCode ?? EMPTY}{l.packageManual && <Badge tone="primary" className="ml-1 px-1 py-0 text-[9px]">M</Badge>}</span>
      )}
      <span className={cn(cell, 'text-xs')} title={l.packageDescription ?? undefined}>{l.packageDescription ?? EMPTY}</span>
      <span className={cn(cell, 'flex gap-1')} title={l.usage.map((u) => `${u.competitionCode}: ${usageTitle(u, l.unit)}`).join('\n') || undefined}>
        {l.usage.length ? (
          l.usage.map((u) => (
            <Badge key={`${u.competitionId}|${u.category}`} tone={tone[u.category]} title={usageTitle(u, l.unit)}>
              {usageLabel(u)}
            </Badge>
          ))
        ) : (
          <span className="text-xs text-text-muted">—</span>
        )}
      </span>
      <span
        className={cn(cell, 'text-right text-xs font-medium', free.isNegative() ? 'text-error' : free.isZero() ? 'text-text-muted' : 'text-success')}
        title={`${formatPercent(free, free.eq(1) || free.isZero() ? 0 : 1)} da linha livre`}
      >
        {formatBRL(Decimal.from(l.total).minus(l.committedValue))}
      </span>
      {tail}
    </div>
  )
}

/**
 * Composição auxiliar aberta dentro do serviço: na coluna Quantidade vai o coeficiente
 * (quantidade da auxiliar por unidade do serviço), como na tabela de origem.
 */
function AuxTreeRow({ r, style, base, lead, tail, chevron }: { r: AuxRow; style: CSSProperties; base: string; lead: ReactNode; tail: ReactNode; chevron: ReactNode }) {
  const cell = 'min-w-0 truncate px-2'
  return (
    <div role="row" style={style} className={cn(base, 'bg-ink-50/60 text-ink-800')}>
      {lead}
      <span className={cn(cell, 'flex items-center gap-1')} style={indentOf(r.level)}>
        {chevron}
        <Badge tone="neutral" className="px-1.5 text-[10px]" title="Composição auxiliar">AUX</Badge>
      </span>
      <span className={cn(cell, 'text-xs font-medium text-text')}>{r.code}</span>
      <span className={cn(cell, 'pl-5 font-medium')} title={r.description}>{r.description}</span>
      <span className={cn(cell, 'text-xs')}>{r.unit ?? ''}</span>
      <span className={cn(cell, 'text-right')} title="Coeficiente: quantidade da auxiliar por unidade do serviço">{formatCoefficient(r.coefficient)}</span>
      <span className={cn(cell, 'text-right')}>{formatDecimal(r.unitCost, 2)}</span>
      <span className={cn(cell, 'text-right font-medium text-text')}>{formatBRL(r.total)}</span>
      <span />
      <span className={cn(cell, 'text-xs text-text-muted')}>{r.lines} insumo(s)</span>
      <Aggregate total={r.total} committed={r.committed} />
      <Free total={r.total} committed={r.committed} />
      {tail}
    </div>
  )
}

/** Colunas "% a consumir" e "Verba puxada" do modo seletor. */
function SelectCells({ r, select, label }: { r: Row; select: RowSelect; label: string }) {
  const box = 'h-7 border-border bg-surface text-xs'
  if (select.kind === 'line' && r.kind === 'line') {
    const share = select.share
    const free = freeShare(r.line)
    const over = share !== undefined && Decimal.from(share).gt(free)
    return (
      <>
        <span className={cn(PIN_SHARE, 'px-1')} title={over ? `Máximo livre: ${formatPercent(free, 1)}` : undefined}>
          {share !== undefined || !select.disabled ? (
            <DecimalInput
              aria-label={`% a consumir de ${label}`}
              scale="ratio"
              suffix="%"
              max="1"
              className={cn(box, share === undefined && 'border-dashed bg-transparent', over && 'border-error bg-error-soft')}
              placeholder={share === undefined ? formatPercent(free, free.eq(1) ? 0 : 1) : undefined}
              title={share === undefined ? `Digite o % para puxar a verba desta linha (livre: ${formatPercent(free, 1)})` : 'Vazio ou 0 tira a linha do QC'}
              value={share ?? null}
              onCommit={(v) => (v && Decimal.from(v).isPositive() ? select.onShare(v) : select.onCheck(false))}
            />
          ) : (
            <span className="block w-full px-2 text-right text-xs text-text-muted">{EMPTY}</span>
          )}
        </span>
        <span className={cn(PIN_VALUE, 'truncate px-2 text-xs font-medium text-text')} title={share !== undefined ? `${formatQuantity(Decimal.from(r.line.quantity).times(share).round(4))} ${r.line.unit}` : undefined}>
          {share !== undefined ? formatBRL(pulledValue(r.line, share)) : EMPTY}
        </span>
      </>
    )
  }
  if (select.kind !== 'block') return null
  const base = Decimal.sum(select.chosen.map((x) => x.total))
  const ratio = base.isZero() ? null : select.pulled.div(base, 6)
  return (
    <>
      <span className={cn(PIN_SHARE, 'px-1')}>
        {select.pickable.length > 0 || select.chosen.length > 0 ? (
          <DecimalInput
            aria-label={`% a consumir em todos os insumos de ${label}`}
            scale="ratio"
            suffix="%"
            max="1"
            className={box}
            placeholder={ratio ? formatPercent(ratio, 0) : '%'}
            value={null}
            title="% para todos os insumos abaixo; 0 tira todos"
            onCommit={(v) => v !== null && (Decimal.from(v).isPositive() ? select.onShare(v) : select.onCheck(false))}
          />
        ) : (
          <span className="block w-full px-2 text-right text-xs text-text-muted">{EMPTY}</span>
        )}
      </span>
      <span className={cn(PIN_VALUE, 'truncate px-2 text-xs font-semibold text-primary')} title={`${select.chosen.length} de ${select.ls.length} insumo(s) marcados`}>
        {select.chosen.length ? formatBRL(select.pulled) : EMPTY}
      </span>
    </>
  )
}

/** Comprometido de um Item/composição: % da verba e barra. */
function Aggregate({ total, committed }: { total: Decimal; committed: Decimal }): ReactNode {
  if (committed.isZero()) return <span className="px-2 text-xs font-normal text-text-muted">—</span>
  const ratio = total.isZero() ? Decimal.ZERO : committed.div(total, 6)
  const pct = Math.min(100, Math.max(0, Number(ratio.times(100).toFixed(1))))
  return (
    <span className="flex items-center gap-2 px-2 text-xs font-normal" title={formatBRL(committed)}>
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink-200">
        <span className="block h-full bg-primary" style={{ width: `${pct}%` }} />
      </span>
      <span className="w-11 text-right">{formatPercent(ratio, 0)}</span>
    </span>
  )
}

function Free({ total, committed }: { total: Decimal; committed: Decimal }) {
  const free = total.minus(committed)
  return <span className={cn('truncate px-2 text-right text-xs font-normal', free.isNegative() ? 'text-error' : 'text-text-muted')}>{formatBRL(free)}</span>
}

/** Escolha do IP de uma ou várias linhas do orçamento (lista de IPs da obra) */
function LinePlanningDialog({ lines, planning, onClose, onSaved }: { lines: BudgetLineUsageDTO[]; planning: BudgetTreePlanning; onClose: () => void; onSaved: () => void }) {
  const line = lines[0]!
  const many = lines.length > 1
  const manual = lines.some((l) => l.packageManual)
  const [code, setCode] = useState<string | null>(many ? null : line.packageCode)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const options = useMemo(() => planningOptions(planning.options, many ? null : { code: line.packageCode, description: line.packageDescription }), [planning.options, line, many])
  const save = async (value: { code: string; description: string | null } | null) => {
    setSaving(true)
    setError(null)
    try {
      await planning.onSet(lines, value)
      onSaved()
      onClose()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      width="min(94vw, 34rem)"
      title={many ? 'Vínculo de planejamento em massa' : 'Vínculo de planejamento da linha'}
      description={many ? `${lines.length.toLocaleString('pt-BR')} insumos selecionados recebem o mesmo IP.` : `${line.activityWbs} · ${line.code} — ${line.description}`}
      footer={
        <>
          {manual && (
            <Button variant="ghost" className="mr-auto" disabled={saving} onClick={() => save(null)}>Voltar ao IP do orçamento</Button>
          )}
          <Button variant="ghost" className={manual ? undefined : 'mr-auto'} onClick={onClose}>Cancelar</Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!code || (!many && code === line.packageCode)}
            onClick={() => save({ code: code!, description: planning.options.find((o) => o.code === code)?.description ?? null })}
          >
            Salvar
          </Button>
        </>
      }
    >
      <Field label="IP" hint={planning.warning ?? 'Vale para as próximas versões do orçamento e para os QCs em rascunho.'} error={error}>
        <Combobox options={options} value={code} onChange={setCode} loading={planning.loading} placeholder="Buscar IP por código ou descrição…" aria-label="IP da linha" />
      </Field>
    </Dialog>
  )
}

/** Nome de um Item da EAP editável no lugar: lápis para editar, Enter salva, Esc cancela; vazio volta ao nome do de-para */
function GroupName({ wbs, name, onRename }: { wbs: string; name: string; onRename: (wbs: string, description: string | null) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(name)
  const [saving, setSaving] = useState(false)
  const save = async () => {
    const next = text.trim()
    if (next === name) return setEditing(false)
    setSaving(true)
    try {
      await onRename(wbs, next || null)
      setEditing(false)
    } finally {
      setSaving(false)
    }
  }
  if (editing) {
    return (
      <span className="min-w-0 px-1">
        <input
          autoFocus
          aria-label={`Nome do item ${wbs}`}
          value={text}
          disabled={saving}
          placeholder="Vazio = nome do de-para"
          onChange={(e) => setText(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save()
            if (e.key === 'Escape') {
              setText(name)
              setEditing(false)
            }
          }}
          className="h-7 w-full rounded-control border border-primary bg-surface px-2 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={() => {
        setText(name)
        setEditing(true)
      }}
      title="Renomear o item"
      className="group/name mx-1 flex min-w-0 items-center gap-1.5 rounded px-1 text-left hover:bg-ink-200/60"
    >
      <span className="truncate">{name}</span>
      <Pencil className="size-3 shrink-0 text-ink-400 opacity-0 group-hover/name:opacity-100" aria-hidden />
    </button>
  )
}
