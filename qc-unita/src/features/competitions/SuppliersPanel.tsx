/**
 * Fornecedores participantes e condições comerciais (prazo, pagamento, reajuste, pontos +/−).
 * Sem mínimo de participantes: quadros internos usam só o "Sem Fornecedor".
 */
import { useState } from 'react'
import { AlertTriangle, ExternalLink, Plus, Trash2, UserPlus } from 'lucide-react'
import { isValidCnpj, type CompetitionDetailDTO, type QcSupplierDTO, type UpdateSupplierTermsInput } from '@shared/contracts'
import type { QcMap } from '@shared/domain/competition/qc-map'
import { Badge, Button, Card, CardBody, CardHeader, Combobox, ConfirmDialog, EmptyState, Field, Input, Select, Textarea } from '@/components/ui'
import { businessDaysFromStored, digitsOnly, VALIDITY_PAST_MESSAGE, validityInPast } from '@shared/domain/quote/proposal-terms'
import { todayInBrasilia } from '@shared/domain/quote/quote-portal'
import { cn } from '@/utils/cn'
import { formatBRL, formatDate, formatTaxId } from '@/utils/format'
import { useSuppliers } from './api'
import { supplierStatus } from './status'
import { QuoteLinksCard } from './QuoteLinksCard'

interface Props {
  detail: CompetitionDetailDTO
  map: QcMap
  today: string
  adding: boolean
  onAdd: (supplierId: string) => Promise<unknown>
  /** Convite fora do UAU: só CNPJ e e-mail */
  onAddExternal: (b: { taxId: string; email: string }) => Promise<unknown>
  onUpdate: (id: string, patch: UpdateSupplierTermsInput) => void
  onRemove: (id: string) => Promise<unknown>
}

/** App de cadastro de fornecedores, onde a obra pede o cadastro de quem está fora do UAU (sem ele, o botão não aparece) */
const SIGNUP_URL = ((import.meta.env.VITE_SUPPLIER_SIGNUP_URL as string | undefined) ?? '').trim()

export function SuppliersPanel({ detail, map, today, adding, onAdd, onAddExternal, onUpdate, onRemove }: Props) {
  const [search, setSearch] = useState('')
  const catalog = useSuppliers(search)
  const [removing, setRemoving] = useState<QcSupplierDTO | null>(null)
  const participating = new Set(detail.suppliers.map((s) => s.supplierId))
  /** Insumos da cotação escolhida que saem junto com o fornecedor */
  const chosenWith = (s: { id: string } | null) => (s ? detail.items.filter((i) => i.chosenSupplierId === s.id).length : 0)
  const options = (catalog.data ?? []).map((s) => ({
    value: s.id,
    label: s.tradeName && s.tradeName !== s.legalName ? `${s.tradeName} — ${s.legalName}` : s.legalName,
    hint: s.isPlaceholder ? 'Quadros internos, sem fornecedor externo' : formatTaxId(s.taxId),
    aside: participating.has(s.id) ? 'já participa' : undefined,
    disabled: participating.has(s.id),
  }))

  return (
    <div className="grid grid-cols-1 gap-3">
      {detail.can.edit && (
        <Card>
          <CardBody className="flex flex-wrap items-end gap-3">
            <Field label="Convidar fornecedor" hint="Digite o nome ou o CNPJ; a lista abre abaixo. Para quadros internos, escolha “Sem Fornecedor”." className="min-w-72 flex-1">
              <Combobox
                options={options}
                value={null}
                onChange={(id) => void onAdd(id)}
                onQueryChange={setSearch}
                loading={catalog.isFetching && !catalog.data}
                disabled={adding}
                placeholder="Buscar fornecedor por nome ou CNPJ…"
                emptyText="Nenhum fornecedor encontrado"
                maxResults={50}
                aria-label="Convidar fornecedor"
              />
            </Field>
            {adding && <Button variant="primary" icon={<Plus className="size-4" />} loading>Adicionando</Button>}
          </CardBody>
          <ExternalInvite onAdd={onAddExternal} />
        </Card>
      )}

      <QuoteLinksCard detail={detail} />

      {detail.suppliers.length === 0 ? (
        <Card>
          <EmptyState title="Nenhum fornecedor convidado" description="Convide os fornecedores que vão cotar. Para quadros internos, use o “Sem Fornecedor”." />
        </Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
          {detail.suppliers.map((s) => (
            <SupplierCard
              // Remonta quando o fornecedor responde pelo link (situação e condições novas)
              key={`${s.id}-${detail.revision.id}-${s.status}-${s.proposalReceivedOn}`}
              s={s}
              total={map.summaryBySupplier.get(s.id)?.total.toFixed() ?? null}
              rank={map.summaryBySupplier.get(s.id)?.rank ?? null}
              cndExpired={!!s.cndValidUntil && s.cndValidUntil < today}
              editable={detail.can.editPrices}
              removable={detail.can.edit}
              onSave={(patch) => onUpdate(s.id, patch)}
              onRemove={() => setRemoving(s)}
            />
          ))}
        </div>
      )}

      <ConfirmDialog
        open={!!removing}
        title="Remover fornecedor?"
        description={`Os preços lançados por ${removing?.tradeName || removing?.legalName} nesta revisão serão excluídos${
          chosenWith(removing) ? ` e ${chosenWith(removing)} insumo(s) da cotação escolhida ficarão sem empresa` : ''
        }. A alteração fica registrada na auditoria.`}
        confirmLabel="Remover"
        tone="danger"
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          if (removing) await onRemove(removing.id)
          setRemoving(null)
        }}
      />
    </div>
  )
}

function SupplierCard({
  s, total, rank, cndExpired, editable, removable, onSave, onRemove,
}: {
  s: QcSupplierDTO
  total: string | null
  rank: number | null
  cndExpired: boolean
  editable: boolean
  removable: boolean
  onSave: (patch: UpdateSupplierTermsInput) => void
  onRemove: () => void
}) {
  const [form, setForm] = useState({
    status: s.status,
    // Dias úteis, só o número (valor antigo em texto vira o número)
    deliveryTerms: businessDaysFromStored(s.deliveryTerms),
    paymentTerms: s.paymentTerms ?? '',
    readjustmentTerms: s.readjustmentTerms ?? '',
    notes: s.notes ?? '',
    strengths: s.strengths ?? '',
    weaknesses: s.weaknesses ?? '',
    proposalRef: s.proposalRef ?? '',
    proposalReceivedOn: s.proposalReceivedOn ?? '',
    proposalValidUntil: s.proposalValidUntil ?? '',
  })
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const nul = (v: string) => (v.trim() === '' ? null : v)
  const [today] = useState(() => todayInBrasilia(new Date()))
  // Validade nova no passado não vale; a já gravada (proposta antiga) pode ficar
  const validityPast = form.proposalValidUntil !== (s.proposalValidUntil ?? '') && validityInPast(form.proposalValidUntil, today)
  const dirty =
    form.status !== s.status ||
    (form.deliveryTerms || null) !== (businessDaysFromStored(s.deliveryTerms) || null) ||
    (['paymentTerms', 'readjustmentTerms', 'notes', 'strengths', 'weaknesses', 'proposalRef', 'proposalReceivedOn', 'proposalValidUntil'] as const).some(
      (k) => (form[k] || null) !== (s[k] || null),
    )

  return (
    <Card>
      <CardHeader
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            {s.tradeName || s.legalName}
            {rank && <Badge tone={rank === 1 ? 'primary' : 'neutral'}>{rank}º menor preço</Badge>}
            <Badge tone={supplierStatus[s.status].tone}>{supplierStatus[s.status].label}</Badge>
            {s.outsideErp && (
              <Badge tone="warning" title="Sem cadastro no UAU: cota normalmente, mas o contrato só vai ao UAU depois do cadastro.">
                Fora do UAU
              </Badge>
            )}
          </span>
        }
        description={
          <span className="tabular">
            {s.isPlaceholder
              ? 'Quadro interno, sem fornecedor externo'
              : // Convidado só pelo CNPJ: o nome já é o CNPJ
                s.legalName === formatTaxId(s.taxId)
                ? `CNPJ ${s.legalName}`
                : `${s.legalName} · ${formatTaxId(s.taxId)}`}{' '}
            · Total {formatBRL(total)}
          </span>
        }
        actions={
          <span className="flex items-center gap-1">
            {s.outsideErp && SIGNUP_URL && (
              <a
                href={SIGNUP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-control border border-border px-2.5 py-1 text-xs font-medium whitespace-nowrap text-text hover:bg-ink-50"
              >
                <ExternalLink className="size-3.5" />
                Solicitar cadastro
              </a>
            )}
            {removable && (
              <Button variant="ghost" size="sm" aria-label={`Remover fornecedor ${s.tradeName || s.legalName}`} icon={<Trash2 className="size-4" />} onClick={onRemove} />
            )}
          </span>
        }
      />
      <CardBody className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm sm:col-span-2">
          <dt className="text-text-muted">Contato</dt>
          <dd>{[s.contactName, s.phone, s.email].filter(Boolean).join(' · ') || '—'}</dd>
          <dt className="text-text-muted">Validade CND</dt>
          <dd className="inline-flex items-center gap-1">
            {formatDate(s.cndValidUntil)}
            {cndExpired && (
              <Badge tone="warning" icon={<AlertTriangle className="size-3" />}>
                Vencida
              </Badge>
            )}
          </dd>
        </dl>
        <Field label="Situação">
          <Select value={form.status} onChange={set('status')} disabled={!editable}>
            {Object.entries(supplierStatus).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
          </Select>
        </Field>
        <Field label="Nº da proposta">
          <Input value={form.proposalRef} onChange={set('proposalRef')} disabled={!editable} />
        </Field>
        <Field label="Recebida em">
          <Input type="date" value={form.proposalReceivedOn} onChange={set('proposalReceivedOn')} disabled={!editable} />
        </Field>
        <Field label="Validade da proposta" hint="A partir de hoje" error={validityPast ? VALIDITY_PAST_MESSAGE : null}>
          <Input
            type="date"
            min={today}
            value={form.proposalValidUntil}
            onChange={set('proposalValidUntil')}
            disabled={!editable}
            className={cn(validityPast && 'border-error')}
          />
        </Field>
        <Field label="Prazo de execução (dias úteis)">
          <Input
            inputMode="numeric"
            placeholder="Ex.: 20"
            maxLength={4}
            className="tabular"
            value={form.deliveryTerms}
            onChange={(e) => setForm((f) => ({ ...f, deliveryTerms: digitsOnly(e.target.value) }))}
            disabled={!editable}
          />
        </Field>
        <Field label="Condição de pagamento">
          <Input value={form.paymentTerms} onChange={set('paymentTerms')} disabled={!editable} />
        </Field>
        <Field label="Forma de reajuste">
          <Input value={form.readjustmentTerms} onChange={set('readjustmentTerms')} disabled={!editable} />
        </Field>
        <Field label="Observações">
          <Input value={form.notes} onChange={set('notes')} disabled={!editable} />
        </Field>
        <Field label="Pontos positivos">
          <Textarea rows={2} value={form.strengths} onChange={set('strengths')} disabled={!editable} />
        </Field>
        <Field label="Pontos negativos">
          <Textarea rows={2} value={form.weaknesses} onChange={set('weaknesses')} disabled={!editable} />
        </Field>
        {editable && (
          <div className="flex justify-end sm:col-span-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!dirty || validityPast}
              onClick={() =>
                onSave({
                  status: form.status,
                  deliveryTerms: nul(form.deliveryTerms),
                  paymentTerms: nul(form.paymentTerms),
                  readjustmentTerms: nul(form.readjustmentTerms),
                  notes: nul(form.notes),
                  strengths: nul(form.strengths),
                  weaknesses: nul(form.weaknesses),
                  proposalRef: nul(form.proposalRef),
                  proposalReceivedOn: nul(form.proposalReceivedOn),
                  proposalValidUntil: nul(form.proposalValidUntil),
                })
              }
            >
              Salvar condições
            </Button>
          </div>
        )}
      </CardBody>
    </Card>
  )
}

/** Convite a fornecedor fora do UAU: CNPJ e e-mail; o link de cotação sai para esse e-mail. */
function ExternalInvite({ onAdd }: { onAdd: (b: { taxId: string; email: string }) => Promise<unknown> }) {
  const [open, setOpen] = useState(false)
  const [taxId, setTaxId] = useState('')
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  if (!open) {
    return (
      <div className="border-t border-border px-4 py-2.5">
        <Button variant="ghost" size="sm" icon={<UserPlus className="size-4" />} onClick={() => setOpen(true)}>
          Fornecedor fora do UAU? Convidar por CNPJ e e-mail
        </Button>
      </div>
    )
  }
  const submit = async () => {
    if (!isValidCnpj(taxId.replace(/\D/g, ''))) return setError('CNPJ inválido: confira os 14 números.')
    setSaving(true)
    setError(null)
    try {
      await onAdd({ taxId, email })
      setTaxId('')
      setEmail('')
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível convidar o fornecedor.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <form
      className="flex flex-wrap items-end gap-3 border-t border-border px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <Field label="CNPJ" required className="w-52">
        <Input value={taxId} onChange={(e) => setTaxId(e.target.value)} inputMode="numeric" placeholder="00.000.000/0000-00" autoFocus />
      </Field>
      <Field label="E-mail" required className="min-w-64 flex-1">
        <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="contato@fornecedor.com.br" />
      </Field>
      <Button type="submit" variant="primary" icon={<Plus className="size-4" />} loading={saving} disabled={!taxId.trim() || !email.trim()}>
        Convidar
      </Button>
      <Button variant="ghost" onClick={() => setOpen(false)}>
        Cancelar
      </Button>
      <p className={cn('basis-full text-xs', error ? 'text-error' : 'text-text-muted')} role={error ? 'alert' : undefined}>
        {error ??
          'O fornecedor entra no QC pelo CNPJ e recebe o link de cotação no e-mail. Ele cota normalmente; o contrato só vai ao UAU depois que a obra pedir o cadastro dele.'}
      </p>
    </form>
  )
}
