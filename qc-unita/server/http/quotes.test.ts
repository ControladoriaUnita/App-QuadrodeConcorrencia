/**
 * Link de cotação pela API (modo memória): o comprador gera o link, o fornecedor entra com o código
 * de 6 dígitos que chega por e-mail e envia preços / "Não possuo", que entram direto no mapa.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import type {
  CompetitionDetailDTO,
  CompetitionListItemDTO,
  QuoteInviteCreatedDTO,
  QuoteInvitesDTO,
  QuotePortalDataDTO,
  QuotePortalStateDTO,
  WorkDTO,
} from '../../shared/contracts'
import { demoOutbox } from '../infrastructure/email/mailer'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC, , MGR] = DEMO_USERS.map((u) => u.id)

async function call<T = unknown>(method: string, path: string, body?: unknown, user = PROC): Promise<{ status: number; data: T }> {
  const res = await handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-demo-user': user! },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, data: (await res.json()) as T }
}

/** O fornecedor: sem login, com o cookie que o código libera */
async function portal<T = unknown>(method: string, path: string, body?: unknown, cookie?: string) {
  const res = await handle(
    new Request(`http://localhost/api/cotacao/${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, data: (await res.json()) as T, setCookie: res.headers.get('set-cookie') }
}

const lastCode = () => /código de acesso: (\d{6})/.exec(demoOutbox()[0]!.subject)![1]!
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

let qc: CompetitionDetailDTO
let supplierCs: string
let token: string
let cookie: string

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  const works = (await call<WorkDTO[]>('GET', '/works', undefined, ADMIN)).data
  const alpha = works.find((w) => w.code === '2041')!.id
  const list = (await call<CompetitionListItemDTO[]>('GET', `/competitions?workId=${alpha}`, undefined, ADMIN)).data
  for (const c of list) {
    const d = (await call<CompetitionDetailDTO>('GET', `/competitions/${c.id}`, undefined, ADMIN)).data
    if (d.revision.status === 'draft' && d.items.length >= 2 && d.suppliers.some((s) => !s.isPlaceholder)) {
      qc = d
      break
    }
  }
  supplierCs = qc.suppliers.find((s) => !s.isPlaceholder)!.id
})

describe('link de cotação — equipe', () => {
  it('gera o link, envia o convite por e-mail e lista o link como enviado', async () => {
    const r = await call<QuoteInviteCreatedDTO>('POST', `/competitions/${qc.competition.id}/quote-invites`, {
      competitionSupplierId: supplierCs, email: 'Comercial@Fornecedor.com.br', deadline: future(7),
    })
    expect(r.status).toBe(201)
    expect(r.data.emailSent).toBe(true)
    expect(r.data.url).toMatch(/^http:\/\/localhost\/cotacao\/[\w-]{40,}$/)
    expect(r.data.invite).toMatchObject({ email: 'comercial@fornecedor.com.br', status: 'sent', competitionSupplierId: supplierCs })
    expect(demoOutbox()[0]!.subject).toMatch(/cotação/)
    expect(demoOutbox()[0]!.html).toContain(r.data.url)
    token = r.data.url.split('/').pop()!

    const list = (await call<QuoteInvitesDTO>('GET', `/competitions/${qc.competition.id}/quote-invites`, undefined, MGR)).data
    expect(list).toMatchObject({ deadline: future(7), emailMode: 'log' })
    expect(list.invites).toHaveLength(1)
  })

  it('recusa data limite no passado, o "Sem Fornecedor" e quem não edita propostas', async () => {
    const post = (b: object, user = PROC) => call<{ error: { code: string } }>('POST', `/competitions/${qc.competition.id}/quote-invites`, { competitionSupplierId: supplierCs, email: 'a@b.com', deadline: future(3), ...b }, user)
    expect((await post({ deadline: '2020-01-01' })).data.error.code).toBe('QUOTE_DEADLINE')
    expect((await post({}, MGR)).status).toBe(403)
    const placeholder = qc.suppliers.find((s) => s.isPlaceholder)
    if (placeholder) expect((await post({ competitionSupplierId: placeholder.id })).data.error.code).toBe('QUOTE_PLACEHOLDER')
  })
})

describe('link de cotação — fornecedor', () => {
  it('link desconhecido é recusado', async () => {
    expect((await portal('GET', 'x'.repeat(43))).status).toBe(404)
  })

  it('pede o código, erra, acerta e recebe a sessão', async () => {
    const state = await portal<QuotePortalStateDTO>('GET', token)
    expect(state.data).toMatchObject({ stage: 'needs_code', emailHint: 'co•••••••@fornecedor.com.br', deadline: future(7) })
    // Sem sessão não vê os dados
    expect((await portal('GET', `${token}/dados`)).status).toBe(401)

    expect((await portal('POST', `${token}/codigo`)).status).toBe(200)
    const code = lastCode()
    // Pedir outro logo em seguida é bloqueado
    expect((await portal('POST', `${token}/codigo`)).status).toBe(429)
    const wrong = await portal<{ error: { message: string } }>('POST', `${token}/entrar`, { code: code === '000000' ? '111111' : '000000' })
    expect(wrong.data.error.message).toMatch(/Restam 4/)
    const ok = await portal('POST', `${token}/entrar`, { code })
    expect(ok.status).toBe(200)
    expect(ok.setCookie).toMatch(/^qc_cotacao=.+; Path=\/api\/cotacao; HttpOnly; SameSite=Lax/)
    cookie = ok.setCookie!.split(';')[0]!
    expect((await portal<QuotePortalStateDTO>('GET', token, undefined, cookie)).data.stage).toBe('ready')
  })

  it('vê os insumos do mapa com quantidade, sem orçamento nem concorrentes', async () => {
    const { data } = await portal<QuotePortalDataDTO>('GET', `${token}/dados`, undefined, cookie)
    expect(data.canEdit).toBe(true)
    expect(data.items.map((i) => i.id).sort()).toEqual(qc.items.map((i) => i.id).sort())
    expect(Object.keys(data.items[0]!).sort()).toEqual(['code', 'description', 'id', 'notes', 'quantity', 'unavailable', 'unit', 'unitPrice'])
    expect(JSON.stringify(data)).not.toMatch(/budget/i)
  })

  it('envio incompleto é recusado: todo insumo precisa de preço ou "Não possuo"', async () => {
    const [first] = qc.items
    const r = await portal<{ error: { code: string; message: string } }>('PUT', `${token}/proposta`, {
      prices: [{ itemId: first!.id, unitPrice: '10', unavailable: false, notes: null }],
      terms: { deliveryTerms: null, paymentTerms: null, readjustmentTerms: null, notes: null, proposalRef: null, proposalValidUntil: null },
    }, cookie)
    expect(r.data.error.code).toBe('QUOTE_INVALID')
  })

  it('validade da proposta no passado e prazo que não é número de dias úteis são recusados', async () => {
    const prices = qc.items.map((i) => ({ itemId: i.id, unitPrice: null, unavailable: true, notes: null }))
    const terms = { deliveryTerms: '15', paymentTerms: null, readjustmentTerms: null, notes: null, proposalRef: null, proposalValidUntil: future(5) }
    const past = await portal<{ error: { message: string } }>('PUT', `${token}/proposta`, { prices, terms: { ...terms, proposalValidUntil: future(-2) } }, cookie)
    expect(past.status).toBe(422)
    expect(past.data.error.message).toBe('A validade da proposta não pode ser anterior a hoje.')
    const text = await portal<{ error: { message: string } }>('PUT', `${token}/proposta`, { prices, terms: { ...terms, deliveryTerms: '15 dias' } }, cookie)
    expect(text.status).toBe(422)
    expect(text.data.error.message).toMatch(/dias úteis, só números/)
  })

  it('quem cota precisa das condições comerciais e do arquivo da proposta', async () => {
    const prices = qc.items.map((i) => ({ itemId: i.id, unitPrice: '10', unavailable: false, notes: null }))
    const r = await portal<{ error: { code: string; message: string } }>('PUT', `${token}/proposta`, {
      prices, terms: { deliveryTerms: '15', paymentTerms: null, readjustmentTerms: 'Fixo', notes: null, proposalRef: 'S/N', proposalValidUntil: future(5) },
    }, cookie)
    expect(r.status).toBe(422)
    expect(r.data.error.message).toBe('Preencha as condições comerciais: Condição de pagamento. Anexe o arquivo da proposta.')
  })

  it('anexa a proposta em qualquer formato, menos programas', async () => {
    const send = async (fileName: string, mimeType: string) => {
      const t = await portal<{ storagePath: string; uploadUrl: string; headers: Record<string, string> }>('POST', `${token}/anexos/envio`, { fileName, mimeType, sizeBytes: 4 }, cookie)
      expect(t.status).toBe(200)
      await handle(new Request(`http://localhost${t.data.uploadUrl}`, { method: 'PUT', headers: t.data.headers, body: new Uint8Array([37, 80, 68, 70]) }))
      return portal<QuotePortalDataDTO>('POST', `${token}/anexos`, { storagePath: t.data.storagePath, fileName, mimeType, sizeBytes: 4 }, cookie)
    }
    expect((await send('Proposta.pdf', 'application/pdf')).status).toBe(201)
    const c = await send('Proposta.dwg', 'application/octet-stream')
    expect(c.data.attachments.map((a) => a.fileName).sort()).toEqual(['Proposta.dwg', 'Proposta.pdf'])
    const exe = await portal<{ error: { message: string } }>('POST', `${token}/anexos/envio`, { fileName: 'proposta.pdf.exe', mimeType: 'application/octet-stream', sizeBytes: 4 }, cookie)
    expect(exe.status).toBe(422)
    expect(exe.data.error.message).toMatch(/Programas e scripts/)
  })

  it('envia preços e "Não possuo": entram no mapa, fornecedor vira "respondeu" com as condições', async () => {
    const [first, ...rest] = qc.items
    const r = await portal<QuotePortalDataDTO>('PUT', `${token}/proposta`, {
      prices: [
        { itemId: first!.id, unitPrice: '12.34', unavailable: false, notes: 'Marca X' },
        ...rest.map((i) => ({ itemId: i.id, unitPrice: null, unavailable: true, notes: null })),
      ],
      terms: { deliveryTerms: '15', paymentTerms: '28 ddl', readjustmentTerms: 'Fixo', notes: null, proposalRef: 'PROP-77', proposalValidUntil: future(30) },
    }, cookie)
    expect(r.status).toBe(200)
    expect(r.data.submittedAt).not.toBeNull()

    const d = (await call<CompetitionDetailDTO>('GET', `/competitions/${qc.competition.id}`)).data
    const mine = d.prices.filter((p) => p.competitionSupplierId === supplierCs)
    expect(mine.find((p) => p.itemId === first!.id)).toMatchObject({ unitPrice: '12.34', unavailable: false, notes: 'Marca X' })
    for (const i of rest) expect(mine.find((p) => p.itemId === i.id)).toMatchObject({ unitPrice: null, unavailable: true })
    expect(d.suppliers.find((s) => s.id === supplierCs)).toMatchObject({ status: 'responded', deliveryTerms: '15', paymentTerms: '28 ddl', proposalRef: 'PROP-77' })

    const list = (await call<QuoteInvitesDTO>('GET', `/competitions/${qc.competition.id}/quote-invites`)).data
    expect(list.invites[0]).toMatchObject({ status: 'submitted', submitCount: 1 })
  })

  it('comprador digitar preço num item "Não possuo" tira a marcação', async () => {
    const item = qc.items[1]!
    await call('PUT', `/revisions/${qc.revision.id}/prices`, { prices: [{ competitionSupplierId: supplierCs, itemId: item.id, unitPrice: '5' }] })
    const d = (await call<CompetitionDetailDTO>('GET', `/competitions/${qc.competition.id}`)).data
    expect(d.prices.find((p) => p.competitionSupplierId === supplierCs && p.itemId === item.id)).toMatchObject({ unitPrice: '5', unavailable: false })
  })

  it('no cartão do fornecedor: validade nova no passado é recusada, a já gravada pode ficar', async () => {
    const path = `/revisions/${qc.revision.id}/suppliers/${supplierCs}`
    const past = await call<{ error: { message: string } }>('PATCH', path, { proposalValidUntil: future(-3) })
    expect(past.status).toBe(422)
    expect(past.data.error.message).toBe('A validade da proposta não pode ser anterior a hoje.')
    expect((await call('PATCH', path, { proposalValidUntil: future(0) })).status).toBe(200)
    expect((await call('PATCH', path, { deliveryTerms: 'trinta' })).status).toBe(422)
    expect((await call('PATCH', path, { deliveryTerms: '30' })).status).toBe(200)
  })

  it('link novo cancela o anterior; link cancelado deixa de abrir', async () => {
    const r = await call<QuoteInviteCreatedDTO>('POST', `/competitions/${qc.competition.id}/quote-invites`, { competitionSupplierId: supplierCs, email: 'outro@fornecedor.com.br', deadline: future(10) })
    expect((await portal('GET', token)).status).toBe(404)
    const newToken = r.data.url.split('/').pop()!
    expect((await portal('GET', newToken)).status).toBe(200)
    // A sessão de um link não abre outro
    expect((await portal('GET', `${newToken}/dados`, undefined, cookie)).status).toBe(401)
    // Mudar a data limite leva todos os links
    await call('PUT', `/competitions/${qc.competition.id}/quote-deadline`, { deadline: future(12) })
    expect((await portal<QuotePortalStateDTO>('GET', newToken)).data.deadline).toBe(future(12))
    await call('DELETE', `/quote-invites/${r.data.invite.id}`)
    expect((await portal('GET', newToken)).status).toBe(404)
  })
})
