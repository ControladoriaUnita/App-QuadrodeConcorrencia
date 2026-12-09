/**
 * Envio de e-mail do QC pelo Microsoft 365 (Graph, app-only com Mail.Send), no registro próprio
 * do QC no Entra (variáveis MAIL_*). Sem as variáveis:
 *  - modo demonstração: o e-mail fica numa caixa de saída em memória (e no log) — os testes leem dela;
 *  - produção (DATA_SOURCE=supabase): o envio falha com uma mensagem clara.
 */
import { AppError } from '../../application/context'

export interface EmailMessage {
  to: string[]
  subject: string
  html: string
}

export interface Mailer {
  mode: 'graph' | 'log'
  send(m: EmailMessage): Promise<void>
}

const TIMEOUT_MS = 20_000

interface GraphMailConfig {
  tenantId: string
  clientId: string
  clientSecret: string
  sender: string
}

function graphConfig(): GraphMailConfig | null {
  const tenantId = process.env.MAIL_TENANT_ID?.trim()
  const clientId = process.env.MAIL_CLIENT_ID?.trim()
  const clientSecret = process.env.MAIL_CLIENT_SECRET?.trim()
  const sender = process.env.MAIL_SENDER?.trim()
  return tenantId && clientId && clientSecret && sender ? { tenantId, clientId, clientSecret, sender } : null
}

let token: { value: string; expiresAt: number; clientId: string } | null = null

async function getToken(c: GraphMailConfig, fetchImpl: typeof fetch): Promise<string> {
  if (token && token.clientId === c.clientId && Date.now() < token.expiresAt) return token.value
  const res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string }
  if (!res.ok || !data.access_token) {
    throw new AppError('EMAIL', `Falha ao autenticar no Microsoft 365 para enviar e-mail (HTTP ${res.status}). ${data.error_description?.split('\r\n')[0] ?? ''}`.trim(), 502)
  }
  token = { value: data.access_token, expiresAt: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000, clientId: c.clientId }
  return token.value
}

export function graphMailer(c: GraphMailConfig, fetchImpl: typeof fetch = fetch): Mailer {
  return {
    mode: 'graph',
    async send(m) {
      const res = await fetchImpl(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(c.sender)}/sendMail`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await getToken(c, fetchImpl)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: { subject: m.subject, body: { contentType: 'HTML', content: m.html }, toRecipients: m.to.map((address) => ({ emailAddress: { address } })) },
          saveToSentItems: true,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (res.status !== 202) {
        const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
        throw new AppError('EMAIL', `O Microsoft 365 recusou o e-mail (HTTP ${res.status}): ${data?.error?.message ?? res.statusText}`, 502)
      }
    },
  }
}

// Caixa de saída do modo demonstração (no globalThis para sobreviver ao recarregamento do vite)
const g = globalThis as { __qcOutbox?: (EmailMessage & { at: string })[] }
const outbox = (g.__qcOutbox ??= [])

export function outboxMailer(): Mailer {
  return {
    mode: 'log',
    async send(m) {
      if (process.env.DATA_SOURCE === 'supabase') {
        throw new AppError('EMAIL_NOT_CONFIGURED', 'O envio de e-mail do QC ainda não foi configurado (MAIL_TENANT_ID, MAIL_CLIENT_ID, MAIL_CLIENT_SECRET e MAIL_SENDER). Avise a Controladoria.', 503)
      }
      outbox.push({ ...m, at: new Date().toISOString() })
      console.info(`[e-mail demonstração] para ${m.to.join(', ')}: ${m.subject}`)
    },
  }
}

/** E-mails "enviados" no modo demonstração, do mais novo para o mais antigo */
export function demoOutbox(): readonly (EmailMessage & { at: string })[] {
  return [...outbox].reverse()
}

export function getMailer(): Mailer {
  const c = graphConfig()
  return c ? graphMailer(c) : outboxMailer()
}
