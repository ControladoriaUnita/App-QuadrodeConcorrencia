/**
 * Tela de login Unità — cópia do "Kit - Tela de Login Unità" (versão React), a mesma das outras ferramentas.
 * Só desenha a tela; o botão de entrar vem como filho. O visual fica em public/unita-login/ (CSS isolado
 * em .ul-login, carregado só aqui). Única diferença do kit: o logo da Microsoft é um .svg em public/,
 * porque o QC não aceita cor em hex fora de tokens.css.
 */
import { useState, type ReactNode } from 'react'
import { APP_VERSION } from '@/lib/version'

export interface UnitaLoginProps {
  area: string
  ferramenta: string
  descricao?: string
  titulo?: string
  subtitulo?: ReactNode
  /** Mensagem de erro. Se não vier, usa ?erro= do endereço. */
  erro?: string | null
  rodape?: string
  pastaMarca?: string
  children: ReactNode
}

export function UnitaLogin({
  area,
  ferramenta,
  descricao,
  titulo = 'Bem-vindo',
  subtitulo = 'Entre com a sua conta corporativa para acessar a ferramenta.',
  erro,
  rodape = `Unità Engenharia · uso interno · ${APP_VERSION}`,
  pastaMarca = '/unita-login',
  children,
}: UnitaLoginProps) {
  const [erroDoEndereco] = useState(() => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('erro')))
  const mensagem = erro === undefined ? erroDoEndereco : erro

  return (
    <>
      <link rel="stylesheet" href={`${pastaMarca}/unita-login.css`} />
      <div className="ul-login">
        <aside className="ul-marca">
          <img className="ul-padrao" src={`${pastaMarca}/pattern-un.png`} alt="" aria-hidden />
          <img className="ul-logo" src={`${pastaMarca}/logo-unita-white.png`} alt="Unità Engenharia" />
          <div className="ul-marca-texto">
            <p className="ul-sobretitulo">{area}</p>
            <h2>{ferramenta}</h2>
            {descricao && <p>{descricao}</p>}
          </div>
        </aside>

        <section className="ul-acesso">
          <div className="ul-cartao">
            <p className="ul-sobretitulo">Unità · {area}</p>
            <h1>{titulo}</h1>
            <p className="ul-subtitulo">{subtitulo}</p>
            {mensagem && (
              <div className="ul-aviso" role="alert">
                {mensagem}
              </div>
            )}
            <div className="ul-conteudo">{children}</div>
          </div>
          <p className="ul-rodape">{rodape}</p>
        </section>
      </div>
    </>
  )
}

/** Botão "Entrar com Microsoft 365" (trilha B: onClick chama o signInWithOAuth do Supabase). */
export function BotaoMicrosoft({
  onClick,
  desativado,
  nota = 'Use sua conta corporativa da Unità.',
  pastaMarca = '/unita-login',
}: {
  onClick: () => Promise<boolean>
  desativado?: boolean
  nota?: ReactNode
  pastaMarca?: string
}) {
  const [indo, setIndo] = useState(false)
  return (
    <>
      <button
        type="button"
        className="ul-botao"
        disabled={desativado || indo}
        onClick={async () => {
          setIndo(true)
          // Deu certo: o navegador vai para a Microsoft e o botão fica "abrindo".
          // Deu errado: onClick já mostrou o erro na tela e devolve false; o botão volta.
          const ok = await onClick().catch(() => false)
          if (!ok) setIndo(false)
        }}
      >
        {indo ? (
          <>
            <span className="ul-girando" />
            Abrindo a Microsoft…
          </>
        ) : (
          <>
            <img className="ul-ms-logo" src={`${pastaMarca}/logo-microsoft.svg`} alt="" aria-hidden />
            Entrar com Microsoft 365
          </>
        )}
      </button>
      {nota && <p className="ul-nota">{nota}</p>}
    </>
  )
}
