/**
 * Mensagens do login com a Microsoft (Supabase, provedor Azure) em português.
 * O Supabase devolve o erro no endereço (?error_description=… ou #error_description=…).
 */

export const SEM_ACESSO = 'Seu usuário ainda não tem acesso ao Quadro de Concorrência. Peça a liberação à Controladoria.'

export function loginErrorMessage(msg: string): string {
  if (/signups? not allowed|signup.*disabled|user not found/i.test(msg)) return SEM_ACESSO
  if (/email.*(not|isn).*(confirm|verif)/i.test(msg))
    return 'A Microsoft não confirmou o e-mail da sua conta. Avise a Controladoria (configuração xms_edov no Entra).'
  if (/provider is not enabled|unsupported provider/i.test(msg)) return 'O login com a Microsoft ainda não foi ligado no servidor. Avise a Controladoria.'
  if (/fetch|network/i.test(msg)) return 'Sem conexão com o servidor de login. Verifique a internet.'
  if (/access_denied|cancel/i.test(msg)) return 'O login com a Microsoft foi cancelado.'
  return `Não foi possível entrar com a Microsoft: ${msg}`
}

/** Erro que o Supabase deixou no endereço ao voltar da Microsoft, já traduzido (ou null). */
export function loginErrorFromUrl(search: string, hash: string): string | null {
  const params = new URLSearchParams(`${search.replace(/^\?/, '')}&${hash.replace(/^#/, '')}`)
  const erro = params.get('erro')
  if (erro) return erro
  const msg = params.get('error_description') ?? params.get('error')
  return msg ? loginErrorMessage(msg) : null
}
