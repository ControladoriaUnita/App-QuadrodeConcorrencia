/**
 * Lançar / editar um processo do Gerador de Processos: tipo, fornecedor, estoque e entrega,
 * itens (linhas do orçamento vigente, com o IP da linha, quantidade e valor) e parcelas (vencimento,
 * valor, nota fiscal e código de barras). Mostra o saldo de cada linha e avisa quando o valor passa
 * dele (deixa salvar). No GP gerado por um QC de material, fornecedor e insumos são os aprovados no
 * quadro, com o saldo dele no lugar do saldo da linha. No GP de um acordo corporativo, só as linhas
 * com verba amarrada, ao preço do acordo. Validação pelo mesmo schema da API.
 */
import { useMemo, useState } from 'react'
import { ListTree, Plus, Trash2 } from 'lucide-react'
import type { PaymentDTO, PaymentInstallmentDTO, SavePaymentInput } from '@shared/contracts'
import { PAYMENT_KINDS, savePaymentSchema } from '@shared/contracts'
import { Decimal } from '@shared/domain/decimal'
import { agreementCode, agreementKey, agreementWarnings } from '@shared/domain/payment/agreement'
import { INVOICE_KINDS, INVOICE_SCOPES, PAYMENT_KIND, paymentCode } from '@shared/domain/payment/payment'
import { amountsByKey } from '@shared/domain/payment/qc-purchase'
import { Alert, Button, Combobox, DecimalInput, Dialog, Field, Input, Select, Textarea } from '@/components/ui'
import type { ApiError } from '@/lib/api'
import { useSuppliers } from '@/features/competitions/api'
import { pulledValue } from '@/features/works/BudgetLinesTable'
import { BudgetTree } from '@/features/works/BudgetTree'
import { useBudgetLines, useBudgetStructure } from '@/features/works/api'
import { cn } from '@/utils/cn'
import { EMPTY, formatBRL, formatQuantity } from '@/utils/format'
import { useQcPayments } from './api'

interface Props {
  workId: string
  /** null = novo processo */
  payment: PaymentDTO | null
  saving: boolean
  error: ApiError | null
  onClose: () => void
  onSave: (input: SavePaymentInput) => Promise<unknown>
}

interface ItemRow { lineKey: string; quantity: string | null; amount: string | null }

const today = () => new Date().toISOString().slice(0, 10)
const newInstallment = (amount: string | null = null): PaymentInstallmentDTO => ({ dueOn: today(), amount: amount ?? '', invoice: null, barcode: null })

export function PaymentDialog({ workId, payment, saving, error, onClose, onSave }: Props) {
  // O saldo das linhas sem o próprio processo (senão ele consumiria a verba duas vezes na tela)
  const lines = useBudgetLines(workId, { excludeCompetitionId: payment?.id })
  const suppliers = useSuppliers()
  const fromQc = !!payment?.competition
  const agreement = payment?.agreement ?? null
  const terms = new Map(agreement?.lines.map((l) => [l.key, l]))
  const balance = useQcPayments(payment?.competition?.id ?? '', payment?.id)
  const qcItems = balance.data?.suppliers.find((s) => s.id === payment?.supplier?.id)?.items ?? []

  const [kind, setKind] = useState<SavePaymentInput['kind']>(payment?.kind ?? 'general')
  const [supplierId, setSupplierId] = useState(payment?.supplier?.id ?? '')
  const [controlStock, setControlStock] = useState(payment?.controlStock ?? false)
  const [trackDelivery, setTrackDelivery] = useState(payment?.trackDelivery ?? false)
  const [deliveryOn, setDeliveryOn] = useState(payment?.deliveryOn ?? '')
  const [notes, setNotes] = useState(payment?.notes ?? '')
  const [items, setItems] = useState<ItemRow[]>(() =>
    fromQc
      ? [...amountsByKey(payment!.items)].map(([lineKey, a]) => ({ lineKey, quantity: a.quantity.toDb(), amount: a.amount.toDb() }))
      : (payment?.items.map((i) => ({ lineKey: agreement ? agreementKey(i.code, i.lineKey) : i.lineKey, quantity: i.quantity, amount: i.amount })) ?? []))
  const [installments, setInstallments] = useState<PaymentInstallmentDTO[]>(payment?.installments ?? [newInstallment()])
  const [touched, setTouched] = useState(false)
  /** Orçamento completo aberto para escolher os insumos: id da linha → % (0..1) */
  const [picking, setPicking] = useState<Map<string, string> | null>(null)
  const structure = useBudgetStructure(workId, picking !== null)

  const byKey = useMemo(() => new Map((lines.data ?? []).map((l) => [l.lineKey, l])), [lines.data])
  const lineOptions = useMemo(
    () => agreement
      ? agreement.lines.filter((l) => !items.some((i) => i.lineKey === l.key)).map((l) => ({
          value: l.key,
          label: `${l.agreementCode} — ${l.agreementDescription}`,
          hint: `pago por ${l.code} — ${l.description} · saldo ${formatBRL(Decimal.from(l.amount).minus(l.used))}`,
          keywords: `${l.code} ${l.description}`,
        }))
      : (lines.data ?? [])
        .filter((l) => !items.some((i) => i.lineKey === l.lineKey))
        .map((l) => ({
          value: l.lineKey,
          label: `${l.code} — ${l.description}`,
          hint: `${l.activityWbs} · ${l.packageCode ?? 'sem IP'} · saldo ${formatBRL(Decimal.from(l.total).minus(l.committedValue))}`,
          keywords: `${l.code} ${l.packageCode ?? ''} ${l.activityWbs} ${l.activityDescription}`,
        })),
    [lines.data, items, agreement],
  )
  const supplierOptions = useMemo(
    () => (suppliers.data ?? []).map((s) => ({ value: s.id, label: s.legalName, hint: s.erpId ? `UAU ${s.erpId}` : 'sem código no UAU', keywords: `${s.taxId} ${s.tradeName ?? ''}` })),
    [suppliers.data],
  )

  const input = {
    kind,
    supplierId: supplierId || null,
    controlStock,
    trackDelivery,
    deliveryOn: deliveryOn || null,
    notes: notes.trim() || null,
    items: items.map((i) => ({ lineKey: i.lineKey, quantity: i.quantity ?? '', amount: i.amount ?? '' })),
    installments: installments.map((i) => ({ ...i, amount: i.amount || '' })),
  }
  const parsed = savePaymentSchema.safeParse(input)
  const total = Decimal.sum(items.map((i) => Decimal.from(i.amount || '0')))
  const parcels = Decimal.sum(installments.map((i) => Decimal.from(i.amount || '0')))
  const supplier = suppliers.data?.find((s) => s.id === supplierId)
  const setItem = (k: number, patch: Partial<ItemRow>) => setItems((list) => list.map((x, j) => (j === k ? { ...x, ...patch } : x)))
  const setParcel = (k: number, patch: Partial<PaymentInstallmentDTO>) => setInstallments((list) => list.map((x, j) => (j === k ? { ...x, ...patch } : x)))
  // Itens ↔ seleção do orçamento: o "% a consumir" da árvore vira o valor (custo total × %) e a quantidade proporcional
  const all = lines.data ?? []
  const sharesOf = (list: ItemRow[]) =>
    new Map(list.flatMap((i) => {
      const l = byKey.get(i.lineKey)
      return l && Decimal.from(l.total).isPositive() ? [[l.id, Decimal.from(i.amount || '0').div(l.total).toFixed(6)] as [string, string]] : []
    }))
  const applyPicked = (picked: Map<string, string>) => {
    const before = sharesOf(items)
    const kept = items.filter((i) => { const l = byKey.get(i.lineKey); return !l || picked.has(l.id) })
    const next = kept.map((i) => {
      const l = byKey.get(i.lineKey)
      const share = l && picked.get(l.id)
      // % mexido na árvore → recalcula; senão mantém o que foi digitado aqui
      return l && share && share !== before.get(l.id) ? { ...i, amount: pulledValue(l, share).toFixed(2), quantity: Decimal.from(l.quantity).times(share).toFixed(4) } : i
    })
    for (const [id, share] of picked) {
      const l = all.find((x) => x.id === id)
      if (l?.lineKey && !next.some((i) => i.lineKey === l.lineKey)) next.push({ lineKey: l.lineKey, amount: pulledValue(l, share).toFixed(2), quantity: Decimal.from(l.quantity).times(share).toFixed(4) })
    }
    setItems(next)
  }

  return (
    <Dialog
      open
      onClose={onClose}
      width="min(96vw, 64rem)"
      title={payment ? `Editar ${paymentCode(payment.number)}` : 'Novo processo de pagamento'}
      description={fromQc ? `Itens aprovados no ${payment!.competition!.code}. Ajuste as quantidades para a entrega ou nota da vez; o que ficar de fora continua no saldo do QC.` : agreement ? `Itens com verba amarrada ao ${agreementCode(agreement.number)}. Ajuste as quantidades para a compra da vez; o que ficar de fora continua no saldo do acordo.` : 'Cada item consome a verba de uma linha do orçamento da obra. Salve como rascunho e envie para aprovação quando estiver completo.'}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={onClose}>Cancelar</Button>
          <Button
            variant="primary"
            loading={saving}
            onClick={async () => {
              setTouched(true)
              if (!parsed.success) return
              try {
                await onSave(parsed.data)
                onClose()
              } catch {
                /* a recusa da API aparece no topo do diálogo */
              }
            }}
          >
            Salvar rascunho
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {error && <Alert tone="error" title={error.message} />}
        {touched && !parsed.success && <Alert tone="error" title="Confira os campos">{parsed.error.issues[0]?.message}</Alert>}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tipo do processo">
            <Select value={kind} onChange={(e) => setKind(e.target.value as SavePaymentInput['kind'])}>
              {PAYMENT_KINDS.map((k) => <option key={k} value={k}>{PAYMENT_KIND[k].label}</option>)}
            </Select>
          </Field>
          <Field
            label="Fornecedor"
            hint={supplier && !supplier.erpId ? 'Sem código no UAU: o processo pode ser aprovado, mas só vai ao UAU depois do cadastro lá.' : undefined}
          >
            <Combobox disabled={fromQc || !!agreement} options={supplierOptions} value={supplierId || null} onChange={setSupplierId} loading={suppliers.isLoading} placeholder="Busque pelo nome ou CNPJ" />
          </Field>
        </div>

        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          {/* Um exclui o outro; processo antigo com os dois marcados deixa desmarcar qualquer um */}
          <label className={cn('inline-flex items-center gap-2 text-sm', trackDelivery && !controlStock && 'text-text-muted')}>
            <input type="checkbox" checked={controlStock} disabled={trackDelivery && !controlStock} onChange={(e) => setControlStock(e.target.checked)} /> Controlar estoque
          </label>
          <label className={cn('inline-flex items-center gap-2 text-sm', controlStock && !trackDelivery && 'text-text-muted')}>
            <input type="checkbox" checked={trackDelivery} disabled={controlStock && !trackDelivery} onChange={(e) => setTrackDelivery(e.target.checked)} /> Acompanha entrega
          </label>
          <Field label="Previsão de entrega" required className="w-44">
            <Input type="date" value={deliveryOn} onChange={(e) => setDeliveryOn(e.target.value)} />
          </Field>
        </div>

        <section className="grid gap-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-ink-700">{fromQc ? 'Itens (insumos do QC)' : 'Itens (linhas do orçamento)'}</p>
            <span className="text-sm">Total <strong>{formatBRL(total)}</strong></span>
          </div>
          {fromQc && items.map((it, k) => {
            const i = qcItems.find((x) => x.key === it.lineKey)
            const free = i && Decimal.from(i.quantity).minus(i.usedQuantity)
            const over = i && (Decimal.from(it.quantity || '0').gt(free!) || Decimal.from(it.amount || '0').gt(Decimal.from(it.quantity || '0').times(i.unitPrice).round(2).plus('0.01')))
            return (
              <div key={it.lineKey} className="grid items-end gap-2 rounded-control border border-border p-2 sm:grid-cols-[1fr_8rem_9rem_auto]">
                <div className="text-sm">
                  <p className="font-medium">{it.lineKey.replace('|', ' — ')}</p>
                  <p className="text-xs text-text-muted">{i ? `Aprovado a ${formatBRL(i.unitPrice)} · saldo ${formatQuantity(free!.toDb())} ${i.unit}` : balance.isLoading ? 'Carregando o saldo do QC…' : 'Fora do aprovado no QC'}</p>
                  {over && <p className="text-xs font-medium text-warning">Passa do saldo ou do preço aprovado no QC: o GP irá para a alçada.</p>}
                </div>
                <Field label="Quantidade">
                  <DecimalInput value={it.quantity} fractionDigits={4} trimZeros onCommit={(v) => setItem(k, { quantity: v, ...(i && { amount: Decimal.from(v || '0').times(i.unitPrice).toFixed(2) }) })} placeholder="0" aria-label={`Quantidade de ${it.lineKey.split('|')[0]}`} className="border-border bg-surface" />
                </Field>
                <Field label="Valor (R$)">
                  <DecimalInput value={it.amount} onCommit={(v) => setItem(k, { amount: v })} placeholder="0,00" aria-label={`Valor de ${it.lineKey.split('|')[0]}`} className="border-border bg-surface" />
                </Field>
                <Button variant="ghost" icon={<Trash2 className="size-4" />} aria-label="Remover item" onClick={() => setItems((list) => list.filter((_, j) => j !== k))} />
              </div>
            )
          })}
          {fromQc && (
            <Combobox
              options={qcItems.filter((i) => !items.some((x) => x.lineKey === i.key)).map((i) => ({ value: i.key, label: `${i.code} — ${i.description}`, hint: `saldo ${formatQuantity(Decimal.from(i.quantity).minus(i.usedQuantity).toDb())} ${i.unit}` }))}
              value={null}
              onChange={(key) => setItems((list) => [...list, { lineKey: key, quantity: null, amount: null }])}
              loading={balance.isLoading}
              placeholder="Incluir outro insumo aprovado no QC"
              aria-label="Incluir insumo do QC"
            />
          )}
          {!fromQc && items.map((it, k) => {
            const t = terms.get(it.lineKey)
            // A chave do acordo é insumo|linha (agreementKey)
            const l = byKey.get(agreement ? it.lineKey.slice(it.lineKey.indexOf('|') + 1) : it.lineKey)
            const free = l ? Decimal.from(l.total).minus(l.committedValue) : null
            const over = !t && free && it.amount && Decimal.from(it.amount).gt(free)
            return (
              <div key={it.lineKey} className="grid items-end gap-2 rounded-control border border-border p-2 sm:grid-cols-[1fr_8rem_9rem_auto]">
                <div className="text-sm">
                  <p className="font-medium">{t ? `${t.agreementCode} — ${t.agreementDescription}` : l ? `${l.code} — ${l.description}` : payment?.items.find((x) => x.lineKey === it.lineKey)?.description ?? it.lineKey}</p>
                  <p className="text-xs text-text-muted">
                    {t ? `Pago por ${t.code} — ${t.description} · ${l ? `${l.activityWbs} · IP ${l.packageCode ?? EMPTY} · ` : ''}acordo a ${formatBRL(t.unitPrice)} / ${t.agreementUnit} · saldo ${formatBRL(Decimal.from(t.amount).minus(t.used))}` : l ? `${l.activityWbs} · IP ${l.packageCode ?? EMPTY} · verba ${formatBRL(l.total)} · saldo ${formatBRL(free!)}` : 'Linha fora do orçamento vigente'}
                  </p>
                  {t && agreementWarnings({ quantity: it.quantity ?? '', amount: it.amount ?? '' }, t).map((w) => <p key={w} className="text-xs font-medium text-warning">{w}</p>)}
                  {over && <p className="text-xs font-medium text-error">Passa do saldo da linha em {formatBRL(Decimal.from(it.amount!).minus(free!))}.</p>}
                </div>
                <Field label="Quantidade">
                  <DecimalInput value={it.quantity} fractionDigits={4} trimZeros onCommit={(v) => setItem(k, { quantity: v, ...(t && { amount: Decimal.from(v || '0').times(t.unitPrice).toFixed(2) }) })} placeholder="0" aria-label="Quantidade" className="border-border bg-surface" />
                </Field>
                <Field label="Valor (R$)">
                  <DecimalInput value={it.amount} onCommit={(v) => setItem(k, { amount: v })} placeholder="0,00" aria-label="Valor" className="border-border bg-surface" />
                </Field>
                <Button variant="ghost" icon={<Trash2 className="size-4" />} aria-label="Remover item" onClick={() => setItems((list) => list.filter((_, j) => j !== k))} />
              </div>
            )
          })}
          {!fromQc && <div className="flex flex-wrap gap-2">
            {!agreement && <Button icon={<ListTree className="size-4" />} disabled={!lines.data} onClick={() => setPicking(sharesOf(items))}>
              Escolher no orçamento
            </Button>}
            <Combobox
              className="min-w-64 flex-1"
              options={lineOptions}
              value={null}
              onChange={(lineKey) => setItems((list) => [...list, { lineKey, quantity: agreement ? null : '1', amount: null }])}
              loading={lines.isLoading}
              placeholder={agreement ? 'Incluir outro insumo amarrado ao acordo' : 'Ou busque a linha (código, IP ou EAP)'}
              aria-label="Incluir linha do orçamento"
            />
          </div>}
        </section>

        <section className="grid gap-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-ink-700">Parcelas</p>
            <span className={parcels.eq(total) ? 'text-sm' : 'text-sm font-medium text-error'}>
              Soma {formatBRL(parcels)}{!parcels.eq(total) && ` · falta ${formatBRL(total.minus(parcels))}`}
            </span>
          </div>
          {installments.map((p, k) => (
            <div key={k} className="grid gap-2 rounded-control border border-border p-2">
              <div className="grid items-end gap-2 sm:grid-cols-[10rem_9rem_1fr_auto]">
                <Field label="Vencimento">
                  <Input type="date" value={p.dueOn} onChange={(e) => setParcel(k, { dueOn: e.target.value })} />
                </Field>
                <Field label="Valor (R$)">
                  <DecimalInput value={p.amount || null} onCommit={(v) => setParcel(k, { amount: v ?? '' })} placeholder="0,00" aria-label="Valor da parcela" className="border-border bg-surface" />
                </Field>
                <Field label="Código de barras (opcional)">
                  <Input value={p.barcode ?? ''} onChange={(e) => setParcel(k, { barcode: e.target.value.trim() || null })} />
                </Field>
                <Button variant="ghost" icon={<Trash2 className="size-4" />} aria-label="Remover parcela" disabled={installments.length === 1} onClick={() => setInstallments((list) => list.filter((_, j) => j !== k))} />
              </div>
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={!!p.invoice}
                  onChange={(e) => setParcel(k, { invoice: e.target.checked ? { number: null, series: null, kind: 'NF', scope: 'state', electronic: true, key: null } : null })}
                />
                Nota fiscal nesta parcela
              </label>
              {p.invoice && (
                <div className="grid gap-2 sm:grid-cols-[7rem_5rem_9rem_10rem_1fr]">
                  <Field label="Número">
                    <Input inputMode="numeric" value={p.invoice.number ?? ''} onChange={(e) => setParcel(k, { invoice: { ...p.invoice!, number: e.target.value.trim() || null } })} />
                  </Field>
                  <Field label="Série">
                    <Input value={p.invoice.series ?? ''} onChange={(e) => setParcel(k, { invoice: { ...p.invoice!, series: e.target.value.trim() || null } })} />
                  </Field>
                  <Field label="Espécie">
                    <Select value={p.invoice.kind} onChange={(e) => setParcel(k, { invoice: { ...p.invoice!, kind: e.target.value as keyof typeof INVOICE_KINDS } })}>
                      {Object.entries(INVOICE_KINDS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                    </Select>
                  </Field>
                  <Field label="Tipo">
                    <Select value={p.invoice.scope} onChange={(e) => setParcel(k, { invoice: { ...p.invoice!, scope: e.target.value as keyof typeof INVOICE_SCOPES } })}>
                      {Object.entries(INVOICE_SCOPES).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                    </Select>
                  </Field>
                  <Field label="Chave da NF-e (44 dígitos)">
                    <Input inputMode="numeric" value={p.invoice.key ?? ''} onChange={(e) => setParcel(k, { invoice: { ...p.invoice!, key: e.target.value.replace(/\D/g, '') || null, electronic: true } })} />
                  </Field>
                </div>
              )}
            </div>
          ))}
          <Button
            variant="ghost"
            className="justify-self-start"
            icon={<Plus className="size-4" />}
            onClick={() => setInstallments((list) => [...list, newInstallment(total.minus(parcels).isPositive() ? total.minus(parcels).toFixed(2) : null)])}
          >
            Incluir parcela
          </Button>
        </section>

        <Field label="Observação (opcional)">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        </Field>
      </div>
      {picking && (
        <Dialog
          open
          onClose={() => setPicking(null)}
          width="min(98vw, 96rem)"
          title="Escolher insumos no orçamento"
          description="Digite o “% a consumir” na linha: o valor do item é o custo total da linha × %. Depois ajuste valor e quantidade no processo. Pode passar do saldo: o app só avisa."
          footer={
            <>
              <Button variant="ghost" className="mr-auto" onClick={() => setPicking(null)}>Cancelar</Button>
              <Button variant="primary" onClick={() => { applyPicked(picking); setPicking(null) }}>Usar {picking.size} insumo(s)</Button>
            </>
          }
        >
          {structure.isLoading || !lines.data ? (
            <p className="p-4 text-sm text-text-muted">Carregando o orçamento…</p>
          ) : (
            <BudgetTree
              structure={structure.data ?? { budgetId: '', groups: [], activities: [] }}
              lines={lines.data}
              selection={{ value: picking, onChange: setPicking, allowOver: true, disabledIds: new Set(lines.data.filter((l) => !l.lineKey).map((l) => l.id)) }}
              maxHeight="calc(100dvh - 26rem)"
            />
          )}
        </Dialog>
      )}
    </Dialog>
  )
}
