import { UnitaLogin } from '@/components/UnitaLogin'
import { useAuth } from '@/lib/auth'
import { AREA, DESCRICAO, FERRAMENTA } from './LoginPage'

/** Espera de quem já entrou mas ainda não tem cargo; o app abre sozinho quando o administrador libera. */
export function WaitingPage() {
  const { user, signOut } = useAuth()
  return (
    <UnitaLogin
      area={AREA}
      ferramenta={FERRAMENTA}
      descricao={DESCRICAO}
      titulo="Aguardando liberação"
      subtitulo={
        <>
          Olá{user?.fullName ? `, ${user.fullName}` : ''}. Seu cadastro foi recebido{user?.email ? <> (<strong>{user.email}</strong>)</> : ''}. Falta o administrador definir o seu cargo e as suas obras.
        </>
      }
      erro={null}
    >
      <p className="ul-nota" role="status">Pode deixar esta página aberta: o acesso abre sozinho assim que for liberado. Se demorar, fale com a Controladoria.</p>
      <button type="button" className="ul-botao ul-botao-secundario" onClick={() => void signOut()}>
        Sair
      </button>
    </UnitaLogin>
  )
}
