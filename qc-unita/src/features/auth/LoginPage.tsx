import { useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { BotaoMicrosoft, UnitaLogin } from '@/components/UnitaLogin'
import { useAuth } from '@/lib/auth'
import { loginErrorFromUrl, SEM_ACESSO } from '@/lib/login-errors'

export const AREA = 'Suprimentos'
export const FERRAMENTA = 'Quadro de concorrência'
export const DESCRICAO = 'Orçamento, concorrências, mapa de preços e contratos de cada obra, num só lugar.'

/**
 * Entrada só com a conta Microsoft (Kit - Login Microsoft, trilha B: provedor Azure do Supabase)
 * na tela Unità (Kit - Tela de Login Unità). Não há mais e-mail e senha.
 */
export function LoginPage() {
  const { hasSession, sessionEmail, accessDenied, demo, signInWithMicrosoft, signOut } = useAuth()
  const [erro, setErro] = useState<string | null>(() => loginErrorFromUrl(window.location.search, window.location.hash))

  const entrar = async () => {
    setErro(null)
    try {
      // Sem esperar o sair: dentro do portal a janela de login precisa abrir no próprio clique
      if (accessDenied) void signOut()
      await signInWithMicrosoft()
      return true
    } catch (e) {
      setErro((e as Error).message)
      return false
    }
  }

  if (demo) {
    return (
      <UnitaLogin area={AREA} ferramenta={FERRAMENTA} descricao={DESCRICAO} subtitulo="Modo demonstração: dados de exemplo, sem login." erro={null}>
        <BotaoMicrosoft onClick={entrar} desativado nota="No modo demonstração o login da Microsoft fica desligado." />
        <Link to="/" className="ul-botao ul-botao-secundario">
          Entrar na demonstração
        </Link>
      </UnitaLogin>
    )
  }

  // Ainda lendo a sessão salva no navegador
  if (sessionEmail === undefined) return null
  if (hasSession && !accessDenied) return <Navigate to="/" replace />

  return (
    <UnitaLogin
      area={AREA}
      ferramenta={FERRAMENTA}
      descricao={DESCRICAO}
      erro={accessDenied ? `${SEM_ACESSO}${sessionEmail ? ` (conta ${sessionEmail})` : ''}` : erro}
    >
      <BotaoMicrosoft onClick={entrar} nota={accessDenied ? 'Entrar com outra conta da Unità.' : undefined} />
    </UnitaLogin>
  )
}
