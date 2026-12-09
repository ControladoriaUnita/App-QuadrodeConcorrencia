/**
 * Primitivas de segurança do link de cotação (mesma dinâmica do portal do Cadastro de Fornecedores):
 * token aleatório do link e código de 6 dígitos só existem como hash no banco, e a sessão do
 * fornecedor é um cookie assinado (HMAC-SHA256) preso àquele convite.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { AppError } from '../application/context'

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')
export const randomCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
export const isTokenShape = (token: string) => /^[\w-]{20,100}$/.test(token)

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

export interface PortalSession {
  /** id do convite */
  sub: string
  /** expira em (segundos desde 1970) */
  exp: number
}

// Modo demonstração: segredo do processo (as sessões caem ao reiniciar, sem problema)
const g = globalThis as { __qcPortalSecret?: string }

function secret(): string {
  const s = process.env.QUOTE_SESSION_SECRET?.trim()
  if (s && s.length >= 32) return s
  if (process.env.DATA_SOURCE === 'supabase') {
    throw new AppError('CONFIG', 'QUOTE_SESSION_SECRET ausente ou curta (mínimo 32 caracteres). Avise a Controladoria.', 500)
  }
  return (g.__qcPortalSecret ??= randomToken(32))
}

const sign = (body: string) => createHmac('sha256', secret()).update(body).digest('base64url')

export function signSession(p: PortalSession): string {
  const body = Buffer.from(JSON.stringify(p)).toString('base64url')
  return `${body}.${sign(body)}`
}

export function verifySession(token: string | null | undefined, nowMs = Date.now()): PortalSession | null {
  if (!token) return null
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const expected = sign(body)
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as PortalSession
    if (typeof p.sub !== 'string' || typeof p.exp !== 'number' || p.exp * 1000 < nowMs) return null
    return p
  } catch {
    return null
  }
}

export const PORTAL_COOKIE = 'qc_cotacao'

export function readCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return decodeURIComponent(v.join('='))
  }
  return null
}
