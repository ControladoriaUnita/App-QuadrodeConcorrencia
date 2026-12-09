/**
 * Link de cotação (aba Fornecedores): o comprador envia a cada fornecedor um link para ele preencher
 * o unitário (ou "Não possuo") dos insumos do mapa. Os preços entram direto no mapa.
 * O endereço completo do link só aparece logo depois de gerado (no banco fica só o hash).
 */
import { useState } from 'react'
import { Ban, Check, Copy, Link2, Send } from 'lucide-react'
import type { CompetitionDetailDTO, QcSupplierDTO, QuoteInviteDTO, QuoteInviteStatus } from '@shared/contracts'
import { Alert, Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, Input, type Tone } from '@/components/ui'
import { formatDate } from '@/utils/format'
import { useQuoteInvites, useQuoteMutations } from './quote-api'

const STATUS: Record<QuoteInviteStatus, { label: string; tone: Tone }> = {
  sent: { label: 'Link enviado', tone: 'info' },
  opened: { label: 'Abriu o link', tone: 'warning' },
  submitted: { label: 'Respondeu', tone: 'success' },
  expired: { label: 'Prazo vencido', tone: 'neutral' },
}

const plusDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
const dateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : null)

export function QuoteLinksCard({ detail }: { detail: CompetitionDetailDTO }) {
  const competitionId = detail.competition.id
  const invites = useQuoteInvites(competitionId)
  const m = useQuoteMutations(competitionId)
  const editable = detail.can.editPrices
  const suppliers = detail.suppliers.filter((s) => !s.isPlaceholder)
  const [deadlineDraft, setDeadlineDraft] = useState<string | null>(null)
  const [revoking, setRevoking] = useState<QuoteInviteDTO | null>(null)
  const savedDeadline = invites.data?.deadline ?? null
  const deadline = deadlineDraft ?? savedDeadline ?? plusDays(7)
  const bySupplier = new Map((invites.data?.invites ?? []).map((i) => [i.supplierId, i]))

  if (suppliers.length === 0) return null

  return (
    <Card>
      <CardHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Link2 className="size-4 text-primary" />
            Link de cotação
          </span>
        }
        description="Cada fornecedor recebe por e-mail um link para informar o preço unitário de cada insumo do mapa (ou “Não possuo”), as condições e a proposta em PDF. Os preços entram direto no mapa."
        actions={
          <label className="flex items-center gap-2 text-sm text-text-muted">
            Data limite
            <Input
              type="date"
              className="w-40"
              aria-label="Data limite da cotação"
              value={deadline}
              min={new Date().toISOString().slice(0, 10)}
              disabled={!editable}
              onChange={(e) => setDeadlineDraft(e.target.value)}
              onBlur={() => {
                // Com links já enviados, a data nova vale para todos
                if (savedDeadline && deadlineDraft && deadlineDraft !== savedDeadline) m.setDeadline.mutate(deadlineDraft, { onSuccess: () => setDeadlineDraft(null) })
              }}
            />
          </label>
        }
      />
      <CardBody className="grid gap-3">
        {invites.data?.emailMode === 'log' && (
          <Alert tone="info">Modo demonstração: os e-mails ficam registrados no servidor e não são enviados de verdade.</Alert>
        )}
        {m.setDeadline.error && <Alert tone="error">{m.setDeadline.error.message}</Alert>}
        {!editable && detail.revision.status === 'draft' && <p className="text-sm text-text-muted">Você só consulta os links: enviar e cancelar é de quem edita as propostas.</p>}
        {detail.revision.status !== 'draft' && <p className="text-sm text-text-muted">O QC saiu do rascunho: os links continuam abrindo, mas só para consulta.</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-semibold tracking-wide text-text-muted uppercase">
                <th className="py-2 pr-3">Fornecedor</th>
                <th className="py-2 pr-3">E-mail</th>
                <th className="py-2 pr-3">Situação</th>
                <th className="py-2 text-right">Link</th>
              </tr>
            </thead>
            <tbody>
              {suppliers.map((s) => (
                <SupplierRow
                  key={s.id}
                  s={s}
                  invite={bySupplier.get(s.supplierId) ?? null}
                  deadline={deadline}
                  editable={editable && detail.revision.status === 'draft'}
                  onRevoke={setRevoking}
                  create={m.create}
                />
              ))}
            </tbody>
          </table>
        </div>
      </CardBody>
      <ConfirmDialog
        open={!!revoking}
        title="Cancelar o link?"
        description={`O link enviado para ${revoking?.email} deixa de abrir. Os preços que o fornecedor já enviou continuam no mapa.`}
        confirmLabel="Cancelar link"
        tone="danger"
        onCancel={() => setRevoking(null)}
        onConfirm={async () => {
          if (revoking) await m.revoke.mutateAsync(revoking.id)
          setRevoking(null)
        }}
      />
    </Card>
  )
}

function SupplierRow({
  s,
  invite,
  deadline,
  editable,
  onRevoke,
  create,
}: {
  s: QcSupplierDTO
  invite: QuoteInviteDTO | null
  deadline: string
  editable: boolean
  onRevoke: (i: QuoteInviteDTO) => void
  create: ReturnType<typeof useQuoteMutations>['create']
}) {
  const name = s.tradeName || s.legalName
  const [email, setEmail] = useState(invite?.email ?? s.email ?? '')
  const [result, setResult] = useState<{ url: string; emailSent: boolean; emailError: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const send = async () => {
    setBusy(true)
    setError(null)
    setCopied(false)
    try {
      const r = await create.mutateAsync({ competitionSupplierId: s.id, email: email.trim(), deadline })
      setResult({ url: r.url, emailSent: r.emailSent, emailError: r.emailError })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!result) return
    try {
      await navigator.clipboard.writeText(result.url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const st = invite ? STATUS[invite.status] : null
  return (
    <>
      <tr className="border-b border-border align-top last:border-0">
        <td className="py-2 pr-3 font-medium">{name}</td>
        <td className="py-2 pr-3">
          <Input
            type="email"
            className="w-64"
            value={email}
            disabled={!editable}
            aria-label={`E-mail de cotação de ${name}`}
            placeholder="e-mail do fornecedor"
            onChange={(e) => setEmail(e.target.value)}
          />
        </td>
        <td className="py-2 pr-3">
          {st ? (
            <div className="grid gap-0.5">
              <Badge tone={st.tone}>{st.label}</Badge>
              <span className="text-xs text-text-muted">
                {invite!.submittedAt
                  ? `Enviou em ${dateTime(invite!.submittedAt)}${invite!.submitCount > 1 ? ` (${invite!.submitCount} envios)` : ''}`
                  : invite!.lastAccessAt
                    ? `Último acesso ${dateTime(invite!.lastAccessAt)}`
                    : invite!.sentAt
                      ? `E-mail em ${dateTime(invite!.sentAt)}`
                      : 'E-mail não enviado'}
                {` · até ${formatDate(invite!.deadline)}`}
              </span>
            </div>
          ) : (
            <span className="text-text-muted">Sem link</span>
          )}
        </td>
        <td className="py-2 text-right whitespace-nowrap">
          {editable && (
            <div className="inline-flex gap-1">
              <Button size="sm" variant={invite ? 'secondary' : 'primary'} icon={<Send className="size-4" />} loading={busy} disabled={!email.trim()} onClick={send}>
                {invite ? 'Reenviar link' : 'Enviar link'}
              </Button>
              {invite && <Button size="sm" variant="ghost" aria-label={`Cancelar link de ${name}`} icon={<Ban className="size-4" />} onClick={() => onRevoke(invite)} />}
            </div>
          )}
        </td>
      </tr>
      {(result || error) && (
        <tr className="border-b border-border">
          <td colSpan={4} className="pb-3">
            {error && <Alert tone="error">{error}</Alert>}
            {result && (
              <Alert tone={result.emailSent ? 'success' : 'warning'} title={result.emailSent ? `Link enviado para ${email}` : 'Link gerado, mas o e-mail não saiu'}>
                {result.emailError && <p className="mb-2">{result.emailError} Copie o link e envie ao fornecedor.</p>}
                <div className="flex flex-wrap items-center gap-2">
                  <Input readOnly value={result.url} aria-label={`Link de cotação de ${name}`} className="min-w-0 flex-1" onFocus={(e) => e.target.select()} />
                  <Button size="sm" variant="secondary" icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />} onClick={copy}>
                    {copied ? 'Copiado' : 'Copiar link'}
                  </Button>
                </div>
                <p className="mt-1 text-xs">O link completo só aparece agora. Depois, para mandar de novo, use “Reenviar link” (o anterior deixa de abrir).</p>
              </Alert>
            )}
          </td>
        </tr>
      )}
    </>
  )
}
