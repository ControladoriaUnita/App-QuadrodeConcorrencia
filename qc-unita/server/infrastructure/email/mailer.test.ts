import { afterEach, describe, expect, it, vi } from 'vitest'
import { GraphClient } from '../microsoft-graph/graph-client'
import { getMailer, graphMailer, outboxMailer } from './mailer'

const registro = { MS_GRAPH_TENANT_ID: 'tenant', MS_GRAPH_CLIENT_ID: 'client', MS_GRAPH_CLIENT_SECRET: 'segredo' }

describe('getMailer', () => {
  it('usa o registro do SharePoint (MS_GRAPH_*) quando há caixa remetente', () => {
    expect(getMailer({ ...registro, MAIL_SENDER: 'suprimentos@unita.example' }).mode).toBe('graph')
  })
  it('na Vercel basta tenant + client (credencial federada, sem segredo)', () => {
    expect(getMailer({ MS_GRAPH_TENANT_ID: 't', MS_GRAPH_CLIENT_ID: 'c', VERCEL: '1', MAIL_SENDER: 's@x.example' }).mode).toBe('graph')
  })
  it('sem caixa remetente ou sem registro fica na caixa de saída da demonstração', () => {
    expect(getMailer(registro).mode).toBe('log')
    expect(getMailer({ MAIL_SENDER: 's@x.example' }).mode).toBe('log')
  })
})

describe('envio pelo Graph', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('autentica no locatário do registro e envia pela caixa remetente', async () => {
    const calls: { url: string; body: string }[] = []
    const fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? '') })
      if (String(url).includes('/oauth2/')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 })
      return new Response(null, { status: 202 })
    }) as typeof globalThis.fetch
    const client = new GraphClient({ tenantId: 'tenant', clientId: 'client', clientSecret: 'segredo' }, { fetch })
    await graphMailer(client, 'suprimentos@unita.example').send({ to: ['f@forn.example'], subject: 'Código', html: '<p>1</p>' })
    expect(calls[0]!.url).toBe('https://login.microsoftonline.com/tenant/oauth2/v2.0/token')
    expect(calls[0]!.body).toContain('client_id=client')
    expect(calls[1]!.url).toBe('https://graph.microsoft.com/v1.0/users/suprimentos%40unita.example/sendMail')
    expect(JSON.parse(calls[1]!.body).message.toRecipients).toEqual([{ emailAddress: { address: 'f@forn.example' } }])
  })

  it('sem Mail.Send o erro diz o que falta', async () => {
    const fetch = (async (url: string) =>
      String(url).includes('/oauth2/')
        ? new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 })
        : new Response(JSON.stringify({ error: { message: 'Access is denied.' } }), { status: 403 })) as typeof globalThis.fetch
    const client = new GraphClient({ tenantId: 't', clientId: 'c', clientSecret: 's' }, { fetch })
    await expect(graphMailer(client, 'a@b.example').send({ to: ['x@y.example'], subject: 's', html: 'h' })).rejects.toThrow(/Mail\.Send/)
  })

  it('em produção sem configuração o envio falha com aviso claro', async () => {
    vi.stubEnv('DATA_SOURCE', 'supabase')
    await expect(outboxMailer().send({ to: ['x@y.example'], subject: 's', html: 'h' })).rejects.toThrow(/MAIL_SENDER/)
  })
})
