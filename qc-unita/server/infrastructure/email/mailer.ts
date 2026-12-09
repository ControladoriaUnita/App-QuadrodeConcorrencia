/**
 * Envio de e-mail do QC pelo Microsoft 365 (Graph, app-only com Mail.Send), pelo MESMO registro do
 * Entra que lê os orçamentos no SharePoint (MS_GRAPH_* + credencial federada da Vercel ou segredo).
 * MAIL_SENDER é a caixa que envia. Sem configuração:
 *  - modo demonstração: o e-mail fica numa caixa de saída em memória (e no log) — os testes leem dela;
 *  - produção (DATA_SOURCE=supabase): o envio falha com uma mensagem clara.
 */
import { AppError } from '../../application/context'
import { graphCredentialsFromEnv } from '../budget-sheet'
import { envValue } from '../env'
import { GraphClient } from '../microsoft-graph/graph-client'

export interface EmailMessage {
  to: string[]
  subject: string
  html: string
}

export interface Mailer {
  mode: 'graph' | 'log'
  send(m: EmailMessage): Promise<void>
}

export function graphMailer(client: Pick<GraphClient, 'sendMail'>, sender: string): Mailer {
  return { mode: 'graph', send: (m) => client.sendMail(sender, m) }
}

// Caixa de saída do modo demonstração (no globalThis para sobreviver ao recarregamento do vite)
const g = globalThis as { __qcOutbox?: (EmailMessage & { at: string })[] }
const outbox = (g.__qcOutbox ??= [])

export function outboxMailer(): Mailer {
  return {
    mode: 'log',
    async send(m) {
      if (process.env.DATA_SOURCE === 'supabase') {
        throw new AppError('EMAIL_NOT_CONFIGURED', 'O envio de e-mail do QC ainda não foi configurado (MAIL_SENDER e o registro MS_GRAPH_* com Mail.Send). Avise a Controladoria.', 503)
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

/** Cliente do Graph reaproveitado entre requisições (token em cache), refeito se o registro mudar */
let shared: { key: string; client: GraphClient } | null = null

export function getMailer(env: NodeJS.ProcessEnv = process.env): Mailer {
  const sender = envValue('MAIL_SENDER', env)
  const credentials = graphCredentialsFromEnv(env)
  if (!sender || !credentials) return outboxMailer()
  const key = `${credentials.tenantId}:${credentials.clientId}`
  if (shared?.key !== key) shared = { key, client: new GraphClient(credentials) }
  return graphMailer(shared.client, sender)
}
