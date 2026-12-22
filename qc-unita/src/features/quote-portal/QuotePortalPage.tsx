/**
 * Página do fornecedor no link de cotação (/cotacao/:token), sem login da Unità.
 *  1. Pede o código de 6 dígitos enviado ao e-mail do convite.
 *  2. Preenche o unitário de cada insumo do mapa ou marca "Não possuo", as condições comerciais e
 *     anexa o arquivo da proposta (os dois obrigatórios para quem cota algum item). Pode corrigir e reenviar até a data limite.
 * Nunca mostra o orçamento da Unità nem os preços dos concorrentes.
 */
import { useMemo, useRef, useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { FileText, KeyRound, Mail, Paperclip, Send } from 'lucide-react'
import type { QuotePortalDataDTO, QuotePortalTermsDTO } from '@shared/contracts'
import { businessDaysFromStored, digitsOnly, VALIDITY_PAST_MESSAGE, validityInPast } from '@shared/domain/quote/proposal-terms'
import { hasOffer, proposalErrors, quoteSubmissionErrors, quoteTotal, REQUIRED_TERMS, todayInBrasilia, type QuoteLine } from '@shared/domain/quote/quote-portal'
import logoWhite from '@/assets/brand/logo-unita-white.png'
import { Alert, Button, Card, CardBody, CardHeader, DecimalInput, Field, Input, Spinner, Textarea } from '@/components/ui'
import { cn } from '@/utils/cn'
import { formatBRL, formatDate, formatDateTime, formatQuantity } from '@/utils/format'
import { usePortalData, usePortalMutations, usePortalState } from './api'

export function QuotePortalPage() {
  const { token = '' } = useParams()
  const state = usePortalState(token)

  return (
    <div className="min-h-full bg-background">
      <header className="border-b-[3px] border-primary bg-ink-900">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
          <img src={logoWhite} alt="Unità Engenharia" className="h-7" />
          <span className="text-sm font-medium text-ink-200">Suprimentos · Cotação</span>
        </div>
      </header>
      <main className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-4 px-4 py-6">
        {state.isLoading ? (
          <div className="flex justify-center py-16 text-primary">
            <Spinner />
          </div>
        ) : state.error ? (
          <Card>
            <CardBody>
              <Alert tone="error" title="Não foi possível abrir a cotação">
                {state.error.message}
              </Alert>
            </CardBody>
          </Card>
        ) : state.data!.stage === 'needs_code' ? (
          <CodeStep token={token} />
        ) : (
          <QuoteForm token={token} />
        )}
      </main>
    </div>
  )
}

function Heading({ title, work, supplier, deadline }: { title: string; work: string; supplier: string; deadline: string }) {
  return (
    <div className="grid gap-1">
      <p className="text-xs font-semibold tracking-wider text-primary uppercase">Pedido de cotação · Unità Engenharia</p>
      <h1 className="text-xl font-semibold text-text">{title}</h1>
      <p className="text-sm text-text-muted">
        Obra {work} · {supplier} · respostas até <b className="text-text">{formatDate(deadline)}</b>
      </p>
    </div>
  )
}

function CodeStep({ token }: { token: string }) {
  const state = usePortalState(token).data!
  const m = usePortalMutations(token)
  const [sent, setSent] = useState(false)
  const [code, setCode] = useState('')

  const ask = () => m.sendCode.mutate(undefined, { onSuccess: () => setSent(true) })
  const enter = (e: FormEvent) => {
    e.preventDefault()
    m.verify.mutate(code.trim())
  }

  return (
    <>
      <Heading title={state.competitionTitle} work={state.workName} supplier={state.supplierName} deadline={state.deadline} />
      <Card className="max-w-lg">
        <CardHeader title="Confirme seu acesso" description={`Para abrir a cotação, enviaremos um código de 6 dígitos para ${state.emailHint}.`} />
        <CardBody className="grid gap-4">
          {!sent ? (
            <Button variant="primary" icon={<Mail className="size-4" />} loading={m.sendCode.isPending} onClick={ask}>
              Enviar código por e-mail
            </Button>
          ) : (
            <form className="grid gap-3" onSubmit={enter}>
              <Alert tone="success">Código enviado para {state.emailHint}. Confira também a caixa de spam. Ele vale por 10 minutos.</Alert>
              <Field label="Código de acesso">
                <Input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  autoFocus
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  className="tabular text-lg tracking-[0.4em]"
                />
              </Field>
              <Button type="submit" variant="primary" icon={<KeyRound className="size-4" />} loading={m.verify.isPending} disabled={code.length !== 6}>
                Abrir a cotação
              </Button>
              <Button variant="ghost" size="sm" loading={m.sendCode.isPending} onClick={ask}>
                Reenviar código
              </Button>
            </form>
          )}
          {m.sendCode.error && <Alert tone="error">{m.sendCode.error.message}</Alert>}
          {m.verify.error && <Alert tone="error">{m.verify.error.message}</Alert>}
        </CardBody>
      </Card>
    </>
  )
}

type LineState = { unitPrice: string | null; unavailable: boolean; notes: string }

const emptyTerms: Record<keyof QuotePortalTermsDTO, string> = {
  deliveryTerms: '', paymentTerms: '', readjustmentTerms: '', notes: '', proposalRef: '', proposalValidUntil: '',
}

function QuoteForm({ token }: { token: string }) {
  const q = usePortalData(token, true)
  // Envio feito nesta visita: o formulário remonta com os dados novos, o aviso de sucesso fica aqui
  const firstSubmitted = useRef<string | null | undefined>(undefined)
  if (q.data && firstSubmitted.current === undefined) firstSubmitted.current = q.data.submittedAt
  if (q.isLoading) {
    return (
      <div className="flex justify-center py-16 text-primary">
        <Spinner />
      </div>
    )
  }
  if (q.error || !q.data) return <Alert tone="error">{q.error?.message ?? 'Não foi possível carregar a cotação.'}</Alert>
  // Remonta o formulário quando o servidor devolve um envio novo
  return <QuoteFormBody key={q.data.submittedAt ?? 'novo'} token={token} data={q.data} justSent={!!q.data.submittedAt && q.data.submittedAt !== firstSubmitted.current} />
}

function QuoteFormBody({ token, data, justSent }: { token: string; data: QuotePortalDataDTO; justSent: boolean }) {
  const m = usePortalMutations(token)
  const editable = data.canEdit
  const [lines, setLines] = useState<Record<string, LineState>>(() =>
    Object.fromEntries(data.items.map((i) => [i.id, { unitPrice: i.unitPrice, unavailable: i.unavailable, notes: i.notes ?? '' }])),
  )
  const [terms, setTerms] = useState(() => {
    const t = Object.fromEntries(Object.keys(emptyTerms).map((k) => [k, data.terms[k as keyof QuotePortalTermsDTO] ?? ''])) as typeof emptyTerms
    // Prazo guardado antes da regra de dias úteis (texto) aparece só com o número
    return { ...t, deliveryTerms: businessDaysFromStored(t.deliveryTerms) }
  })
  const [today] = useState(() => todayInBrasilia(new Date()))

  const [tried, setTried] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const asLines: QuoteLine[] = data.items.map((i) => ({ itemId: i.id, unitPrice: lines[i.id]!.unitPrice, unavailable: lines[i.id]!.unavailable }))
  const validityPast = validityInPast(terms.proposalValidUntil, today)
  const errors = [
    ...quoteSubmissionErrors(
      data.items.map((i) => i.id),
      asLines,
    ),
    ...(validityPast ? [VALIDITY_PAST_MESSAGE] : []),
    ...proposalErrors(asLines, terms, data.attachments.length),
  ]
  const required = hasOffer(asLines)
  const termError = (k: keyof typeof REQUIRED_TERMS) => (tried && required && !terms[k].trim() ? 'Preencha este campo.' : null)
  const total = useMemo(() => quoteTotal(data.items, asLines), [data.items, lines]) // eslint-disable-line react-hooks/exhaustive-deps
  const answered = asLines.filter((l) => l.unavailable || l.unitPrice !== null).length
  const missing = (id: string) => tried && !lines[id]!.unavailable && lines[id]!.unitPrice === null

  const setLine = (id: string, patch: Partial<LineState>) => setLines((ls) => ({ ...ls, [id]: { ...ls[id]!, ...patch } }))
  const setTerm = (k: keyof typeof emptyTerms) => (e: { target: { value: string } }) => setTerms((t) => ({ ...t, [k]: e.target.value }))
  const nul = (v: string) => (v.trim() === '' ? null : v.trim())

  const submit = () => {
    setTried(true)
    if (errors.length) return
    m.submit.mutate(
      {
        prices: data.items.map((i) => ({
          itemId: i.id,
          unitPrice: lines[i.id]!.unavailable ? null : lines[i.id]!.unitPrice,
          unavailable: lines[i.id]!.unavailable,
          notes: nul(lines[i.id]!.notes),
        })),
        terms: {
          deliveryTerms: nul(terms.deliveryTerms),
          paymentTerms: nul(terms.paymentTerms),
          readjustmentTerms: nul(terms.readjustmentTerms),
          notes: nul(terms.notes),
          proposalRef: nul(terms.proposalRef),
          proposalValidUntil: nul(terms.proposalValidUntil),
        },
      },
    )
  }

  return (
    <>
      <Heading title={`${data.competition.code} · ${data.competition.title}`} work={data.workName} supplier={data.supplierName} deadline={data.deadline} />
      {data.competition.description && <p className="text-sm whitespace-pre-line text-ink-700">{data.competition.description}</p>}

      {justSent && data.submittedAt && (
        <Alert tone="success" title="Cotação enviada">
          Recebemos sua cotação em {formatDateTime(data.submittedAt)}. Você pode corrigir e reenviar até {formatDate(data.deadline)}.
        </Alert>
      )}
      {!justSent && data.submittedAt && (
        <Alert tone="info">Última cotação enviada em {formatDateTime(data.submittedAt)}. {editable ? 'Se mudar algo, envie de novo.' : ''}</Alert>
      )}
      {data.lockedReason && <Alert tone="warning">{data.lockedReason}</Alert>}

      <Card>
        <CardHeader
          title="Itens da cotação"
          description="Informe o preço unitário (R$) de cada item. Se sua empresa não fornece o item, marque “Não possuo”."
          actions={<span className="text-sm text-text-muted tabular">{answered} de {data.items.length} respondidos</span>}
        />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead>
              <tr className="border-y border-border bg-ink-50 text-left text-xs font-semibold tracking-wide text-text-muted uppercase">
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2">Descrição</th>
                <th className="px-3 py-2">Un.</th>
                <th className="px-3 py-2 text-right">Quant.</th>
                <th className="w-40 px-3 py-2 text-right">Unitário (R$)</th>
                <th className="px-3 py-2 text-center">Não possuo</th>
                <th className="px-3 py-2 text-right">Total (R$)</th>
                <th className="px-3 py-2">Observação</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => {
                const l = lines[i.id]!
                const lineTotal = !l.unavailable && l.unitPrice !== null ? quoteTotal([i], [{ itemId: i.id, unitPrice: l.unitPrice, unavailable: false }]) : null
                return (
                  <tr key={i.id} className={cn('border-b border-border last:border-0', missing(i.id) && 'bg-error-soft')}>
                    <td className="px-3 py-2 text-text-muted tabular">{i.code}</td>
                    <td className="px-3 py-2">{i.description}</td>
                    <td className="px-3 py-2">{i.unit}</td>
                    <td className="px-3 py-2 text-right tabular">{formatQuantity(i.quantity)}</td>
                    <td className="px-3 py-2">
                      <DecimalInput
                        value={l.unavailable ? null : l.unitPrice}
                        disabled={!editable || l.unavailable}
                        placeholder={l.unavailable ? 'não possui' : '0,00'}
                        aria-label={`Preço unitário de ${i.description}`}
                        className="border-border bg-surface"
                        onCommit={(v) => setLine(i.id, { unitPrice: v })}
                      />
                    </td>
                    <td className="px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={l.unavailable}
                        disabled={!editable}
                        aria-label={`Não possuo ${i.description}`}
                        onChange={(e) => setLine(i.id, { unavailable: e.target.checked, unitPrice: e.target.checked ? null : l.unitPrice })}
                      />
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap tabular">{lineTotal ? formatBRL(lineTotal.toFixed(2)) : l.unavailable ? <span className="text-xs text-text-muted">Não possui</span> : '—'}</td>
                    <td className="px-3 py-2">
                      <Input
                        value={l.notes}
                        disabled={!editable}
                        maxLength={1000}
                        placeholder="Marca, modelo, prazo…"
                        aria-label={`Observação de ${i.description}`}
                        onChange={(e) => setLine(i.id, { notes: e.target.value })}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-border bg-ink-50 font-semibold">
                <td colSpan={6} className="px-3 py-2 text-right">Total da proposta</td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular" data-testid="total-proposta">{formatBRL(total.toFixed(2))}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>

      <Card>
        <CardHeader title="Condições comerciais" description={required ? 'Os campos com * são obrigatórios.' : undefined} />
        <CardBody className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Prazo de execução (dias úteis)" required={required} error={termError('deliveryTerms')}>
            <Input
              inputMode="numeric"
              placeholder="Ex.: 20"
              value={terms.deliveryTerms}
              onChange={(e) => setTerms((t) => ({ ...t, deliveryTerms: digitsOnly(e.target.value) }))}
              disabled={!editable}
              maxLength={4}
              className="tabular"
            />
          </Field>
          <Field label="Condição de pagamento" required={required} error={termError('paymentTerms')}>
            <Input value={terms.paymentTerms} onChange={setTerm('paymentTerms')} disabled={!editable} maxLength={2000} />
          </Field>
          <Field label="Forma de reajuste" required={required} error={termError('readjustmentTerms')}>
            <Input value={terms.readjustmentTerms} onChange={setTerm('readjustmentTerms')} disabled={!editable} maxLength={2000} />
          </Field>
          <Field label="Nº da proposta" hint="Sem número? Escreva S/N" required={required} error={termError('proposalRef') && 'Preencha este campo. Sem número? Escreva S/N.'}>
            <Input value={terms.proposalRef} onChange={setTerm('proposalRef')} disabled={!editable} maxLength={100} />
          </Field>
          <Field label="Validade da proposta" hint="A partir de hoje" required={required} error={validityPast ? VALIDITY_PAST_MESSAGE : termError('proposalValidUntil')}>
            <Input
              type="date"
              min={today}
              value={terms.proposalValidUntil}
              onChange={setTerm('proposalValidUntil')}
              disabled={!editable}
              className={cn(validityPast && 'border-error')}
            />
          </Field>
          <Field label="Observações gerais" className="sm:col-span-2 lg:col-span-3">
            <Textarea rows={3} value={terms.notes} onChange={setTerm('notes')} disabled={!editable} maxLength={4000} />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={required ? 'Arquivo da proposta *' : 'Arquivo da proposta'} description={`Anexe a proposta da sua empresa em qualquer formato, até 20 MB.${required ? ' Obrigatório para enviar a cotação.' : ''}`} />
        <CardBody className="grid gap-3">
          {data.attachments.length > 0 ? (
            <ul className="grid gap-1 text-sm">
              {data.attachments.map((a) => (
                <li key={a.id} className="inline-flex items-center gap-2">
                  <FileText className="size-4 text-primary" />
                  {a.fileName}
                  <span className="text-text-muted">· {formatDateTime(a.uploadedAt)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={cn('text-sm', tried && required ? 'text-error' : 'text-text-muted')}>Nenhum arquivo anexado.</p>
          )}
          {editable && (
            <div>
              <input
                ref={fileRef}
                type="file"
                className="hidden"
                aria-label="Arquivo da proposta"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) m.upload.mutate(f)
                }}
              />
              <Button variant="secondary" icon={<Paperclip className="size-4" />} loading={m.upload.isPending} onClick={() => fileRef.current?.click()}>
                Anexar arquivo
              </Button>
            </div>
          )}
          {m.upload.error && <Alert tone="error">{m.upload.error.message}</Alert>}
        </CardBody>
      </Card>

      {editable && (
        <div className="grid gap-3">
          {tried && errors.length > 0 && (
            <Alert tone="error" title="Confira a cotação">
              {errors.join(' ')}
            </Alert>
          )}
          {m.submit.error && <Alert tone="error">{m.submit.error.message}</Alert>}
          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="text-sm text-text-muted">Total {formatBRL(total.toFixed(2))}</span>
            <Button variant="primary" icon={<Send className="size-4" />} loading={m.submit.isPending} onClick={submit}>
              {data.submittedAt ? 'Reenviar cotação' : 'Enviar cotação'}
            </Button>
          </div>
        </div>
      )}
      <p className="pb-6 text-center text-xs text-text-muted">Unità Engenharia · Este link é pessoal. Em caso de dúvida, fale com o comprador que enviou a cotação.</p>
    </>
  )
}
