import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { UserDTO } from '@shared/contracts'
import { api, ApiError, getDemoUser, setDemoUser } from './api'
import { loginErrorMessage } from './login-errors'
import { isDemoMode, supabase } from './supabase'

interface AuthState {
  user: UserDTO | null
  loading: boolean
  demo: boolean
  hasSession: boolean
  /** E-mail da sessão do Supabase; undefined = ainda verificando a sessão salva no navegador */
  sessionEmail: string | null | undefined
  /** Entrou com a Microsoft, mas o QC não reconhece o usuário (sem perfil ou inativo) */
  accessDenied: boolean
  can: (permission: string) => boolean
  /** Administrador em todas as obras */
  isAdmin: boolean
  /** Desenvolvedor do sistema: único que exclui usuários e obras */
  isDev: boolean
  /** Endereço do app de cadastro de fornecedores (null = botão escondido) */
  supplierSignupUrl: string | null
  /** Abre o login da Microsoft; lança a mensagem em português se não conseguiu sair da tela. */
  signInWithMicrosoft: () => Promise<void>
  signOut: () => Promise<void>
  switchDemoUser: (id: string) => void
}

const Ctx = createContext<AuthState | null>(null)

const LOGIN_WINDOW = 'qc-login'
const LOGIN_MESSAGE = 'qc-login-session'
/** Esta janela é a de login aberta pelo app (o opener é o próprio app, dentro de iframe) */
const isLoginPopup = () => {
  try {
    return !!window.opener && window.opener !== window && window.opener.location.origin === window.location.origin && window.opener.self !== window.opener.top
  } catch {
    return false
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [hasSession, setHasSession] = useState(isDemoMode)
  const [sessionEmail, setSessionEmail] = useState<string | null | undefined>(isDemoMode ? null : undefined)
  const [demoUser, setDemoUserState] = useState<string | null>(() => getDemoUser())

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => {
      setHasSession(!!data.session)
      setSessionEmail(data.session?.user.email ?? null)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setHasSession(!!session)
      setSessionEmail(session?.user.email ?? null)
      qc.invalidateQueries()
      // Janela de login aberta pelo app dentro de um iframe: devolve a sessão a ele e fecha
      if (session && isLoginPopup()) {
        window.opener.postMessage({ type: LOGIN_MESSAGE, access_token: session.access_token, refresh_token: session.refresh_token }, window.location.origin)
        // A sessão fica só com o app do portal: uma cópia aqui seria renovada à parte e derrubaria a outra
        for (const k of Object.keys(localStorage)) if (/^sb-.*-auth-token/.test(k)) localStorage.removeItem(k)
        window.close()
      }
    })
    // App dentro de iframe (portal): recebe a sessão da janela de login
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.data?.type !== LOGIN_MESSAGE) return
      void supabase!.auth.setSession({ access_token: e.data.access_token, refresh_token: e.data.refresh_token })
    }
    window.addEventListener('message', onMessage)
    return () => {
      data.subscription.unsubscribe()
      window.removeEventListener('message', onMessage)
    }
  }, [qc])

  const me = useQuery({
    queryKey: ['me', isDemoMode ? demoUser : 'session'],
    queryFn: () => api<{ user: UserDTO; supplierSignupUrl?: string | null }>('/me'),
    enabled: hasSession,
    retry: false,
    // Sem cargo (tela de espera): confere sozinho até o administrador liberar
    refetchInterval: (q) => (q.state.data && !q.state.data.user.roles.length ? 15_000 : false),
  })

  const signInWithMicrosoft = useCallback(async () => {
    if (!supabase) throw new Error('Login indisponível no modo demonstração.')
    // Dentro de iframe a Microsoft se recusa a abrir: o login vai numa janela à parte. Ela é aberta
    // já no clique, antes de qualquer espera: o Safari bloqueia janela aberta depois.
    const framed = window.self !== window.top
    const popup = framed ? window.open('', LOGIN_WINDOW, 'width=520,height=680') : null
    if (framed && !popup) throw new Error('O navegador bloqueou a janela de login. Libere pop-ups para este site e tente de novo.')
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'azure',
      options: {
        skipBrowserRedirect: framed,
        // "email" é obrigatório para o Supabase ligar a conta Microsoft ao usuário que já existe
        scopes: 'openid profile email',
        redirectTo: window.location.origin,
        // sempre pergunta qual conta (computador compartilhado ou mais de uma conta)
        queryParams: { prompt: 'select_account' },
      },
    })
    if (error) {
      popup?.close()
      throw new Error(loginErrorMessage(error.message))
    }
    if (popup && data.url) popup.location.href = data.url
  }, [])

  const signOut = useCallback(async () => {
    if (supabase) await supabase.auth.signOut()
    qc.clear()
  }, [qc])

  const switchDemoUser = useCallback(
    (id: string) => {
      setDemoUser(id)
      setDemoUserState(id)
      qc.invalidateQueries()
    },
    [qc],
  )

  const user = me.data?.user ?? null
  const meError = me.error
  const accessDenied = !isDemoMode && hasSession && meError instanceof ApiError && (meError.status === 401 || meError.status === 403)
  const value: AuthState = {
    user,
    loading: hasSession && me.isLoading,
    demo: isDemoMode,
    hasSession,
    sessionEmail,
    accessDenied,
    can: (p) => !!user?.permissions.includes(p),
    isAdmin: !!user?.roles.some((r) => r.roleKey === 'admin' && !r.workId),
    isDev: !!user?.isDev,
    supplierSignupUrl: me.data?.supplierSignupUrl?.trim() || null,
    signInWithMicrosoft,
    signOut,
    switchDemoUser,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAuth() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth fora do AuthProvider')
  return v
}
