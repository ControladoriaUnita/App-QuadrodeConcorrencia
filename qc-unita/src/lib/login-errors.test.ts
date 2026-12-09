import { describe, expect, it } from 'vitest'
import { loginErrorFromUrl, loginErrorMessage, SEM_ACESSO } from './login-errors'

describe('mensagens do login com a Microsoft', () => {
  it('conta da Unità sem cadastro no QC vê "ainda não tem acesso"', () => {
    expect(loginErrorMessage('Signups not allowed for this instance')).toBe(SEM_ACESSO)
  })

  it('lê o erro que o Supabase devolve no fragmento do endereço', () => {
    expect(loginErrorFromUrl('', '#error=access_denied&error_description=Signups+not+allowed+for+this+instance')).toBe(SEM_ACESSO)
  })

  it('lê o erro da query string e aceita ?erro= já em português', () => {
    expect(loginErrorFromUrl('?error_description=Email+not+confirmed', '')).toMatch(/xms_edov/)
    expect(loginErrorFromUrl('?erro=Sessão+expirada', '')).toBe('Sessão expirada')
  })

  it('sem erro no endereço não mostra nada', () => {
    expect(loginErrorFromUrl('', '')).toBeNull()
    expect(loginErrorFromUrl('?obra=1', '#access_token=abc')).toBeNull()
  })

  it('provedor Azure desligado no Supabase vira aviso para a Controladoria', () => {
    expect(loginErrorMessage('Unsupported provider: provider is not enabled')).toMatch(/ainda não foi ligado/)
  })
})
