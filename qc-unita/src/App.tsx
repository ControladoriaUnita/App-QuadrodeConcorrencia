import { Navigate, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { Spinner } from '@/components/ui'
import { LoginPage } from '@/features/auth/LoginPage'
import { WaitingPage } from '@/features/auth/WaitingPage'
import { QuotePortalPage } from '@/features/quote-portal/QuotePortalPage'
import { SuppliersPage } from '@/features/catalog/SuppliersPage'
import { UauCatalogPage } from '@/features/catalog/UauCatalogPage'
import { CompetitionPage } from '@/features/competitions/CompetitionPage'
import { CompetitionsBoardPage } from '@/features/competitions/CompetitionsBoardPage'
import { NewCompetitionPage } from '@/features/competitions/NewCompetitionPage'
import { useWorks } from '@/features/competitions/api'
import { ContractPage } from '@/features/contracts/ContractPage'
import { ContractsListPage } from '@/features/contracts/ContractsListPage'
import { MeasurementsPage } from '@/features/measurements/MeasurementsPage'
import { MODULO_MEDICOES } from '@/lib/modules'
import { BudgetPage } from '@/features/works/BudgetPage'
import { getLastWorkId, workPath } from '@/features/works/currentWork'
import { WorkSelectPage } from '@/features/works/WorkSelectPage'
import { IntegrationPage } from '@/features/integration/IntegrationPage'
import { MappingsPage } from '@/features/mappings/MappingsPage'
import { ApprovalFlowsPage } from '@/features/approvals/ApprovalFlowsPage'
import { AccessPage } from '@/features/access/AccessPage'
import { BackupPage } from '@/features/backup/BackupPage'
import { ApprovalInboxPage } from '@/features/approvals/ApprovalInboxPage'
import { OutOfScopePage } from '@/features/out-of-scope/OutOfScopePage'
import { AgreementsPage } from '@/features/agreements/AgreementsPage'
import { StructuresPage } from '@/features/structures/StructuresPage'
import { PaymentsPage } from '@/features/payments/PaymentsPage'
import { useAuth } from '@/lib/auth'

const loading = (
  <div className="flex h-full items-center justify-center text-primary">
    <Spinner />
  </div>
)

function Protected() {
  const { user, hasSession, sessionEmail, accessDenied, loading: busy } = useAuth()
  const location = useLocation()
  // Ainda lendo a sessão salva no navegador (ou a que a Microsoft acabou de devolver no endereço)
  if (sessionEmail === undefined) return loading
  // Sem sessão: vai para a tela de entrar levando o erro que o Supabase deixou no endereço, se houver
  if (!hasSession || accessDenied) return <Navigate to={`/entrar${location.search}${location.hash}`} replace />
  if (busy) return loading
  if (user && !user.roles.length) return <WaitingPage />
  return <AppShell />
}

/** Tela inicial = quadro de concorrências da obra (a última usada, ou a única disponível); senão, a seleção de obras. */
function Home() {
  const works = useWorks()
  if (works.isLoading) return loading
  const list = works.data ?? []
  const last = getLastWorkId()
  const target = list.find((w) => w.id === last) ?? (list.length === 1 ? list[0] : undefined)
  return <Navigate to={target ? workPath.competitions(target.id) : '/obras'} replace />
}

/** Endereços antigos (/obras/:id?aba=…) → abas novas */
function LegacyWorkRedirect() {
  const { workId = '' } = useParams()
  const [params] = useSearchParams()
  const aba = params.get('aba')
  const to = aba === 'contratos' ? workPath.contracts(workId) : aba === 'servicos' ? workPath.competitions(workId) : workPath.budget(workId)
  return <Navigate to={params.get('importar') ? `${to}?importar=1` : to} replace />
}

export function App() {
  return (
    <Routes>
      <Route path="/entrar" element={<LoginPage />} />
      {/* Link de cotação do fornecedor: sem login da Unità */}
      <Route path="/cotacao/:token" element={<QuotePortalPage />} />
      {/* Links antigos de "esqueci minha senha": o login agora é só com a Microsoft */}
      <Route path="/redefinir-senha" element={<Navigate to="/entrar" replace />} />
      <Route element={<Protected />}>
        <Route index element={<Home />} />
        <Route path="/obras" element={<WorkSelectPage />} />
        <Route path="/obras/:workId" element={<LegacyWorkRedirect />} />
        <Route path="/obras/:workId/orcamento" element={<BudgetPage />} />
        <Route path="/obras/:workId/fora-de-escopo" element={<OutOfScopePage />} />
        <Route path="/obras/:workId/acordos-corporativos" element={<AgreementsPage />} />
        <Route path="/obras/:workId/estruturas" element={<StructuresPage />} />
        <Route path="/obras/:workId/assistente-de-pagamentos" element={<PaymentsPage />} />
        <Route path="/obras/:workId/concorrencias" element={<CompetitionsBoardPage />} />
        <Route path="/obras/:workId/concorrencias/nova" element={<NewCompetitionPage />} />
        <Route path="/obras/:workId/qc/:id" element={<CompetitionPage />} />
        <Route path="/concorrencias/:id" element={<CompetitionPage />} />
        <Route path="/obras/:workId/contratos" element={<ContractsListPage />} />
        <Route path="/obras/:workId/contratos/:id" element={<ContractPage />} />
        {MODULO_MEDICOES && <Route path="/obras/:workId/medicoes" element={<MeasurementsPage />} />}
        <Route path="/fornecedores" element={<SuppliersPage />} />
        <Route path="/consulta/ips" element={<UauCatalogPage key="ip" kind="ip" />} />
        <Route path="/consulta/insumos" element={<UauCatalogPage key="insumo" kind="insumo" />} />
        <Route path="/consulta-uau" element={<Navigate to="/consulta/ips" replace />} />
        <Route path="/de-para" element={<MappingsPage />} />
        <Route path="/integracao" element={<IntegrationPage />} />
        <Route path="/aprovacoes" element={<ApprovalFlowsPage />} />
        <Route path="/usuarios" element={<AccessPage />} />
        <Route path="/backup" element={<BackupPage />} />
        <Route path="/minhas-aprovacoes" element={<ApprovalInboxPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
