/**
 * Rotas públicas do link de cotação (/api/cotacao/:token/...). Não usam o login da Unità:
 * a autorização é o token do link + o cookie assinado que o código de 6 dígitos libera.
 */
import { ZodError, type ZodTypeAny, type z } from 'zod'
import { quoteCodeSchema, quoteConfirmUploadSchema, quoteSubmitSchema, quoteUploadSchema, type ApiErrorBody } from '../../shared/contracts'
import { AppError, toAppError, type RequestContext } from '../application/context'
import { deliver, quoteReceived } from '../application/notifications'
import * as quotes from '../application/use-cases/quotes'
import { getMailer } from '../infrastructure/email/mailer'
import { openSystemRepos } from '../infrastructure/repositories'
import { appUrl } from './app-url'
import { PORTAL_COOKIE, readCookie, verifySession } from '../infrastructure/security'

const COOKIE_PATH = '/api/cotacao'

function json(data: unknown, status: number, correlationId: string, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-correlation-id': correlationId, 'cache-control': 'no-store', ...extra },
  })
}

function cookieHeader(req: Request, value: string, maxAge: number): string {
  const secure = new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https'
  return `${PORTAL_COOKIE}=${encodeURIComponent(value)}; Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}

const parse = <S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> => schema.parse(data)

async function body(req: Request): Promise<unknown> {
  try {
    return await req.json()
  } catch {
    throw new AppError('INVALID_JSON', 'Corpo da requisição inválido.', 400)
  }
}

/** path = '/cotacao/<token>[/<ação>]' */
export async function handleQuotePortal(req: Request, path: string, correlationId: string): Promise<Response> {
  try {
    const [, , token = '', action = '', extra] = path.split('/')
    if (extra !== undefined && !(action === 'anexos' && extra === 'envio')) throw new AppError('NOT_FOUND', 'Rota inexistente.', 404)
    const repos = await openSystemRepos({ correlationId })
    const session = verifySession(readCookie(req.headers.get('cookie'), PORTAL_COOKIE))
    const now = new Date()
    const ctx: RequestContext = { correlationId, origin: 'system', actor: quotes.PORTAL_ACTOR, now: () => now }
    const key = `${req.method} ${action}${extra ? `/${extra}` : ''}`

    switch (key) {
      case 'GET ':
        return json(await quotes.portalState(repos, token, session), 200, correlationId)
      case 'POST codigo':
        return json(await quotes.sendPortalCode(repos, getMailer(), token, now), 200, correlationId)
      case 'POST entrar': {
        const { code } = parse(quoteCodeSchema, await body(req))
        const { cookie, maxAge } = await quotes.verifyPortalCode(repos, token, code, now)
        return json({ ok: true }, 200, correlationId, { 'set-cookie': cookieHeader(req, cookie, maxAge) })
      }
      case 'GET dados':
        return json(await quotes.portalData(repos, token, session, now), 200, correlationId)
      case 'PUT proposta': {
        const result = await quotes.submitQuote(repos, ctx, token, session, parse(quoteSubmitSchema, await body(req)))
        await deliver(() => ({ repos, mailer: getMailer(), baseUrl: appUrl(req), actor: ctx.actor }), async (d) => {
          const { competitionId, supplierName } = await quotes.inviteSubject(repos, token)
          return quoteReceived(d, competitionId, supplierName)
        })
        return json(result, 200, correlationId)
      }
      case 'POST anexos/envio':
        return json(await quotes.portalUploadTicket(repos, token, session, parse(quoteUploadSchema, await body(req)), now), 200, correlationId)
      case 'POST anexos':
        return json(await quotes.portalConfirmUpload(repos, token, session, parse(quoteConfirmUploadSchema, await body(req)), now), 201, correlationId)
      default:
        throw new AppError('NOT_FOUND', 'Rota inexistente.', 404)
    }
  } catch (err) {
    const appErr =
      err instanceof ZodError
        ? new AppError('VALIDATION', err.issues[0]?.message ? `Dados inválidos: ${err.issues[0].message}` : 'Dados inválidos.', 422)
        : toAppError(err)
    if (appErr.status >= 500) console.error(`[${correlationId}]`, err)
    const b: ApiErrorBody = { error: { code: appErr.code, message: appErr.message, correlationId } }
    return json(b, appErr.status, correlationId)
  }
}
