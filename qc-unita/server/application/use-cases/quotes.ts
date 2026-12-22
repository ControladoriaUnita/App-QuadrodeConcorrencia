/**
 * Link de cotação para os fornecedores do mapa (dinâmica do portal do Cadastro de Fornecedores):
 *
 *  1. O comprador gera o link de um fornecedor do QC; o QC envia o convite por e-mail. O token
 *     do link só fica como hash no banco, e um link novo cancela o anterior do mesmo fornecedor.
 *  2. Ao abrir, o fornecedor pede um código de 6 dígitos, enviado ao mesmo e-mail (10 min, 5 tentativas).
 *  3. Código certo → cookie de sessão assinado, preso àquele convite (8 h).
 *  4. Ele informa o unitário (ou "Não possuo") de cada insumo do mapa, as condições comerciais e
 *     anexa a proposta em PDF. Ao enviar, os preços entram direto no mapa.
 *
 * O fornecedor cota sempre a revisão corrente, só enquanto ela está em rascunho e até a data limite;
 * depois disso o link mostra o que foi enviado, só para leitura.
 */
import { VALIDITY_PAST_MESSAGE, validityInPast } from '../../../shared/domain/quote/proposal-terms'
import type {
  CreateQuoteInviteInput,
  QuoteInviteCreatedDTO,
  QuoteInviteDTO,
  QuoteInvitesDTO,
  QuotePortalDataDTO,
  QuotePortalStateDTO,
  QuoteSubmitInput,
  QcSupplierDTO,
} from '../../../shared/contracts'
import {
  inviteStatus,
  maskEmail,
  portalLockReason,
  proposalErrors,
  quoteSubmissionErrors,
  todayInBrasilia,
} from '../../../shared/domain/quote/quote-portal'
import type { Mailer } from '../../infrastructure/email/mailer'
import { quoteCodeEmail, quoteInviteEmail } from '../../infrastructure/email/templates'
import { isTokenShape, randomCode, randomToken, safeEqualHex, sha256, signSession, type PortalSession } from '../../infrastructure/security'
import { AppError, notFound, requirePermission, type Actor, type RequestContext } from '../context'
import type { CompetitionData, QuoteInviteRecord, Repositories } from '../ports'
import { safeFileName } from './attachments'
import { recomputeFromPortal } from './competitions'

const CODE_TTL_MS = 10 * 60_000
const CODE_RESEND_MS = 60_000
const MAX_ATTEMPTS = 5
const SESSION_HOURS = 8

/** Quem aparece no histórico quando o fornecedor grava pelo link */
export const PORTAL_ACTOR: Actor = { id: 'link-de-cotacao', fullName: 'Fornecedor (link de cotação)', email: null, roles: [], permissions: [] }

export interface QuoteDeps {
  mailer: Mailer
  /** Endereço do app (ex.: https://quadro-de-concorrencia.vercel.app), base do link */
  baseUrl: string
}

const supplierName = (s: Pick<QcSupplierDTO, 'legalName' | 'tradeName'>) => s.tradeName || s.legalName
const invalidLink = () => new AppError('INVALID_LINK', 'Link inválido ou cancelado. Peça um novo link ao comprador da Unità.', 404)

async function loadCompetition(repos: Repositories, competitionId: string): Promise<CompetitionData> {
  const data = await repos.competitions.getData(competitionId)
  if (!data) throw notFound('Concorrência')
  return data
}

function toInviteDto(i: QuoteInviteRecord, data: CompetitionData, fallbackName: string, now: Date): QuoteInviteDTO {
  const cs = data.suppliers.find((s) => s.supplierId === i.supplierId) ?? null
  return {
    id: i.id,
    supplierId: i.supplierId,
    competitionSupplierId: cs?.id ?? null,
    supplierName: cs ? supplierName(cs) : fallbackName,
    email: i.email,
    deadline: i.deadline,
    status: inviteStatus(i, now),
    sentAt: i.sentAt,
    verifiedAt: i.verifiedAt,
    lastAccessAt: i.lastAccessAt,
    submittedAt: i.submittedAt,
    submitCount: i.submitCount,
    createdAt: i.createdAt,
  }
}

function assertDeadline(deadline: string, now: Date) {
  if (deadline < todayInBrasilia(now)) throw new AppError('QUOTE_DEADLINE', 'A data limite da cotação não pode ser anterior a hoje.', 422)
}

// ============================================================================ equipe Unità
export async function listQuoteInvites(repos: Repositories, ctx: RequestContext, deps: Pick<QuoteDeps, 'mailer'>, competitionId: string): Promise<QuoteInvitesDTO> {
  const data = await loadCompetition(repos, competitionId)
  requirePermission(ctx, 'competition.read', data.competition.workId)
  const invites = await repos.quotes.listActive(competitionId)
  const now = ctx.now()
  const dtos = await Promise.all(
    invites.map(async (i) => toInviteDto(i, data, (await repos.catalog.getSupplier(i.supplierId))?.legalName ?? 'Fornecedor', now)),
  )
  const latest = [...invites].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  return { deadline: latest?.deadline ?? null, invites: dtos, emailMode: deps.mailer.mode }
}

export async function createQuoteInvite(
  repos: Repositories,
  ctx: RequestContext,
  deps: QuoteDeps,
  competitionId: string,
  input: CreateQuoteInviteInput,
): Promise<QuoteInviteCreatedDTO> {
  const data = await loadCompetition(repos, competitionId)
  requirePermission(ctx, 'proposal.edit', data.competition.workId)
  if (data.revision.status !== 'draft') {
    throw new AppError('QC_NOT_DRAFT', 'O link de cotação só pode ser enviado com o QC em rascunho.', 409)
  }
  const cs = data.suppliers.find((s) => s.id === input.competitionSupplierId)
  if (!cs) throw notFound('Fornecedor da revisão')
  if (cs.isPlaceholder) throw new AppError('QUOTE_PLACEHOLDER', 'O “Sem Fornecedor” não recebe link de cotação.', 422)
  if (data.items.length === 0) throw new AppError('QUOTE_NO_ITEMS', 'O mapa ainda não tem insumos para cotar.', 422)
  const now = ctx.now()
  assertDeadline(input.deadline, now)

  const token = randomToken()
  const id = await repos.quotes.create(
    { competitionId, supplierId: cs.supplierId, email: input.email, tokenHash: sha256(token), deadline: input.deadline },
    ctx.actor.id,
  )
  // Uma data limite por QC: o link novo leva os demais junto
  await repos.quotes.setDeadline(competitionId, input.deadline)
  const url = `${deps.baseUrl.replace(/\/+$/, '')}/cotacao/${token}`

  let emailSent = false
  let emailError: string | null = null
  try {
    await deps.mailer.send({
      to: [input.email],
      ...quoteInviteEmail({
        supplierName: supplierName(cs),
        competitionTitle: `${data.competition.code} · ${data.competition.title}`,
        workName: data.competition.workName,
        deadline: input.deadline,
        itemCount: data.items.length,
        url,
      }),
    })
    emailSent = true
    await repos.quotes.update(id, { sentAt: now.toISOString() })
  } catch (e) {
    emailError = (e as Error).message
  }
  const invite = (await repos.quotes.get(id))!
  return { invite: toInviteDto(invite, data, supplierName(cs), now), url, emailSent, emailError }
}

export async function revokeQuoteInvite(repos: Repositories, ctx: RequestContext, inviteId: string): Promise<void> {
  const inv = await repos.quotes.get(inviteId)
  if (!inv || inv.revokedAt) throw notFound('Link de cotação')
  const data = await loadCompetition(repos, inv.competitionId)
  requirePermission(ctx, 'proposal.edit', data.competition.workId)
  await repos.quotes.update(inviteId, { revokedAt: ctx.now().toISOString() })
}

export async function setQuoteDeadline(repos: Repositories, ctx: RequestContext, competitionId: string, deadline: string): Promise<void> {
  const data = await loadCompetition(repos, competitionId)
  requirePermission(ctx, 'proposal.edit', data.competition.workId)
  assertDeadline(deadline, ctx.now())
  await repos.quotes.setDeadline(competitionId, deadline)
}

// ============================================================================ portal do fornecedor
async function inviteByToken(repos: Repositories, token: string): Promise<QuoteInviteRecord> {
  if (!isTokenShape(token)) throw invalidLink()
  const inv = await repos.quotes.getByTokenHash(sha256(token))
  if (!inv || inv.revokedAt) throw invalidLink()
  return inv
}

async function portalContext(repos: Repositories, inv: QuoteInviteRecord) {
  const data = await repos.competitions.getData(inv.competitionId)
  if (!data) throw invalidLink()
  const cs = data.suppliers.find((s) => s.supplierId === inv.supplierId) ?? null
  const name = cs ? supplierName(cs) : ((await repos.catalog.getSupplier(inv.supplierId))?.legalName ?? 'Fornecedor')
  return { data, cs, name }
}

/** QC e fornecedor do link, para o aviso à equipe */
export async function inviteSubject(repos: Repositories, token: string) {
  const inv = await inviteByToken(repos, token)
  return { competitionId: inv.competitionId, supplierName: (await portalContext(repos, inv)).name }
}

async function sessionInvite(repos: Repositories, token: string, session: PortalSession | null): Promise<QuoteInviteRecord> {
  const inv = await inviteByToken(repos, token)
  if (session?.sub !== inv.id) throw new AppError('PORTAL_SESSION', 'Sua sessão expirou. Peça um novo código para continuar.', 401)
  return inv
}

export async function portalState(repos: Repositories, token: string, session: PortalSession | null): Promise<QuotePortalStateDTO> {
  const inv = await inviteByToken(repos, token)
  const { data, name } = await portalContext(repos, inv)
  return {
    stage: session?.sub === inv.id ? 'ready' : 'needs_code',
    emailHint: maskEmail(inv.email),
    supplierName: name,
    competitionTitle: `${data.competition.code} · ${data.competition.title}`,
    workName: data.competition.workName,
    deadline: inv.deadline,
  }
}

export async function sendPortalCode(repos: Repositories, mailer: Mailer, token: string, now: Date): Promise<{ emailHint: string }> {
  const inv = await inviteByToken(repos, token)
  if (inv.codeExpiresAt && new Date(inv.codeExpiresAt).getTime() - CODE_TTL_MS + CODE_RESEND_MS > now.getTime()) {
    throw new AppError('CODE_RECENT', 'Aguarde um minuto para pedir outro código.', 429)
  }
  const { data } = await portalContext(repos, inv)
  const code = randomCode()
  await repos.quotes.update(inv.id, {
    codeHash: sha256(`${inv.id}:${code}`),
    codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
    codeAttempts: 0,
  })
  await mailer.send({ to: [inv.email], ...quoteCodeEmail({ code, competitionTitle: `${data.competition.code} · ${data.competition.title}` }) })
  return { emailHint: maskEmail(inv.email) }
}

/** Confere o código e devolve o valor do cookie de sessão do portal. */
export async function verifyPortalCode(repos: Repositories, token: string, code: string, now: Date): Promise<{ cookie: string; maxAge: number }> {
  const inv = await inviteByToken(repos, token)
  if (!inv.codeHash || !inv.codeExpiresAt || new Date(inv.codeExpiresAt) < now) throw new AppError('CODE_EXPIRED', 'Código expirado. Peça um novo.', 422)
  if (inv.codeAttempts >= MAX_ATTEMPTS) throw new AppError('CODE_LOCKED', 'Muitas tentativas. Peça um novo código.', 429)
  if (!safeEqualHex(sha256(`${inv.id}:${code}`), inv.codeHash)) {
    await repos.quotes.update(inv.id, { codeAttempts: inv.codeAttempts + 1 })
    throw new AppError('CODE_INVALID', `Código incorreto. Restam ${MAX_ATTEMPTS - inv.codeAttempts - 1} tentativa(s).`, 422)
  }
  await repos.quotes.update(inv.id, { codeHash: null, codeExpiresAt: null, verifiedAt: inv.verifiedAt ?? now.toISOString(), lastAccessAt: now.toISOString() })
  const maxAge = SESSION_HOURS * 3600
  return { cookie: signSession({ sub: inv.id, exp: Math.floor(now.getTime() / 1000) + maxAge }), maxAge }
}

async function buildPortalData(repos: Repositories, inv: QuoteInviteRecord, now: Date): Promise<QuotePortalDataDTO> {
  const { data, cs, name } = await portalContext(repos, inv)
  const prices = new Map(cs ? data.prices.filter((p) => p.competitionSupplierId === cs.id).map((p) => [p.itemId, p]) : [])
  const attachments = cs
    ? (await repos.attachments.list({ workId: data.competition.workId, entityType: 'competition', entityId: data.competition.id })).filter(
        (a) => a.category === 'proposal' && a.competitionSupplierId === cs.id && a.uploadedBy === null,
      )
    : []
  const lockedReason = portalLockReason({ deadline: inv.deadline, revisionStatus: data.revision.status, inRevision: !!cs, now })
  return {
    supplierName: name,
    competition: { code: data.competition.code, title: data.competition.title, description: data.competition.description },
    workName: data.competition.workName,
    deadline: inv.deadline,
    canEdit: lockedReason === null,
    lockedReason,
    items: [...data.items]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((i) => {
        const p = prices.get(i.id)
        return {
          id: i.id,
          code: i.code,
          description: i.description,
          unit: i.unit,
          quantity: i.quantity,
          unitPrice: p?.unitPrice ?? null,
          unavailable: p?.unavailable === true,
          notes: p?.notes ?? null,
        }
      }),
    terms: {
      deliveryTerms: cs?.deliveryTerms ?? null,
      paymentTerms: cs?.paymentTerms ?? null,
      readjustmentTerms: cs?.readjustmentTerms ?? null,
      notes: cs?.notes ?? null,
      proposalRef: cs?.proposalRef ?? null,
      proposalValidUntil: cs?.proposalValidUntil ?? null,
    },
    submittedAt: inv.submittedAt,
    attachments: attachments.map((a) => ({ id: a.id, fileName: a.fileName, sizeBytes: a.sizeBytes, uploadedAt: a.uploadedAt })),
  }
}

export async function portalData(repos: Repositories, token: string, session: PortalSession | null, now: Date): Promise<QuotePortalDataDTO> {
  const inv = await sessionInvite(repos, token, session)
  await repos.quotes.update(inv.id, { lastAccessAt: now.toISOString() })
  return buildPortalData(repos, inv, now)
}

async function editableContext(repos: Repositories, token: string, session: PortalSession | null, now: Date) {
  const inv = await sessionInvite(repos, token, session)
  const ctxData = await portalContext(repos, inv)
  const reason = portalLockReason({ deadline: inv.deadline, revisionStatus: ctxData.data.revision.status, inRevision: !!ctxData.cs, now })
  if (reason) throw new AppError('QUOTE_LOCKED', reason, 409)
  return { inv, ...ctxData, cs: ctxData.cs! }
}

export async function submitQuote(
  repos: Repositories,
  ctx: RequestContext,
  token: string,
  session: PortalSession | null,
  input: QuoteSubmitInput,
): Promise<QuotePortalDataDTO> {
  const now = ctx.now()
  const { inv, data, cs } = await editableContext(repos, token, session, now)
  if (validityInPast(input.terms.proposalValidUntil, todayInBrasilia(now))) throw new AppError('QUOTE_INVALID', VALIDITY_PAST_MESSAGE, 422)
  const errors = quoteSubmissionErrors(
    data.items.map((i) => i.id),
    input.prices,
  )
  const { attachments } = await buildPortalData(repos, inv, now)
  errors.push(...proposalErrors(input.prices, input.terms, attachments.length))
  if (errors.length) throw new AppError('QUOTE_INVALID', errors.join(' '), 422)

  const revisionId = data.revision.id
  await repos.competitions.upsertPrices(
    revisionId,
    input.prices.map((p) => ({
      competitionSupplierId: cs.id,
      itemId: p.itemId,
      unitPrice: p.unavailable ? null : p.unitPrice,
      unavailable: p.unavailable,
      notes: p.notes,
    })),
  )
  await repos.competitions.updateSupplier(cs.id, {
    ...input.terms,
    // Desclassificado pela Unità continua desclassificado
    ...(cs.status === 'disqualified' ? {} : { status: 'responded' as const }),
    proposalReceivedOn: todayInBrasilia(now),
  })
  await repos.quotes.update(inv.id, { submittedAt: now.toISOString(), submitCount: inv.submitCount + 1, lastAccessAt: now.toISOString() })
  await recomputeFromPortal(repos, ctx, data.competition.id, revisionId)
  return buildPortalData(repos, (await repos.quotes.get(inv.id))!, now)
}

export async function portalUploadTicket(
  repos: Repositories,
  token: string,
  session: PortalSession | null,
  input: { fileName: string; mimeType: string },
  now: Date,
) {
  const { data } = await editableContext(repos, token, session, now)
  const storagePath = `${data.competition.workId}/competition/${data.competition.id}/${globalThis.crypto.randomUUID()}-${safeFileName(input.fileName)}`
  const { uploadUrl, headers } = await repos.storage.createUploadUrl(storagePath, input.mimeType)
  return { storagePath, uploadUrl, headers }
}

export async function portalConfirmUpload(
  repos: Repositories,
  token: string,
  session: PortalSession | null,
  input: { storagePath: string; fileName: string; mimeType: string; sizeBytes: number },
  now: Date,
): Promise<QuotePortalDataDTO> {
  const { inv, data, cs } = await editableContext(repos, token, session, now)
  const prefix = `${data.competition.workId}/competition/${data.competition.id}/`
  if (!input.storagePath.startsWith(prefix) || input.storagePath.slice(prefix.length).includes('/')) {
    throw new AppError('ATTACHMENT_PATH', 'Caminho do anexo não confere com a cotação.', 422)
  }
  const stat = await repos.storage.stat(input.storagePath)
  if (!stat) throw new AppError('ATTACHMENT_MISSING', 'O arquivo não chegou. Tente enviar de novo.', 409)
  await repos.attachments.create(
    {
      workId: data.competition.workId,
      entityType: 'competition',
      entityId: data.competition.id,
      category: 'proposal',
      storagePath: input.storagePath,
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: stat.size ?? input.sizeBytes,
      description: `Proposta enviada por ${supplierName(cs)} no link de cotação`,
      competitionSupplierId: cs.id,
    },
    null,
  )
  return buildPortalData(repos, inv, now)
}

