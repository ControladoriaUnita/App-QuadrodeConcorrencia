import { describe, expect, it } from 'vitest'
import { randomCode, readCookie, signSession, verifySession } from './security'

describe('sessão do link de cotação', () => {
  it('cookie assinado vale até expirar e não aceita alteração', () => {
    const now = Date.now()
    const token = signSession({ sub: 'convite-1', exp: Math.floor(now / 1000) + 60 })
    expect(verifySession(token, now)?.sub).toBe('convite-1')
    expect(verifySession(token, now + 61_000)).toBeNull()
    const [body, sig] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ sub: 'convite-2', exp: Math.floor(now / 1000) + 60 })).toString('base64url')
    expect(verifySession(`${forged}.${sig}`, now)).toBeNull()
    // Troca o 1º caractere por outro diferente (com "x" fixo, falhava quando a assinatura já começava com "x")
    expect(verifySession(`${body}.${sig![0] === 'x' ? 'y' : 'x'}${sig!.slice(1)}`, now)).toBeNull()
    expect(verifySession('lixo', now)).toBeNull()
  })

  it('código sempre com 6 dígitos e leitura do cookie', () => {
    for (let i = 0; i < 50; i++) expect(randomCode()).toMatch(/^\d{6}$/)
    expect(readCookie('a=1; qc_cotacao=abc.def; b=2', 'qc_cotacao')).toBe('abc.def')
    expect(readCookie(null, 'qc_cotacao')).toBeNull()
  })
})
