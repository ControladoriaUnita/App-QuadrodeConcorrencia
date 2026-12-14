import { useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Building2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  FileText,
  LayoutGrid,
  LogOut,
  Maximize,
  Minimize,
  PanelLeftClose,
  PanelLeftOpen,
  Ruler,
  Search,
  Settings,
  type LucideIcon,
} from 'lucide-react'
import logoWhite from '@/assets/brand/logo-unita-white.png'
import { Button } from '@/components/ui'
import { useAuth } from '@/lib/auth'
import { toggleFullscreen, useIsFullscreen } from '@/lib/fullscreen'
import { cn } from '@/utils/cn'
import { useWorks } from '@/features/competitions/api'
import { useCurrentWorkId, workPath } from '@/features/works/currentWork'
import { DemoUserSwitcher } from './DemoUserSwitcher'

const NAV_HIDDEN_KEY = 'qc.navHidden'
/** localStorage pode estar bloqueado: sem ele a barra só não lembra a escolha */
const readNavHidden = () => {
  try {
    return localStorage.getItem(NAV_HIDDEN_KEY) === '1'
  } catch {
    return false
  }
}

const NAV_CLOSED_KEY = 'qc.navClosed'
/** Módulos fechados no menu (lista de nomes); sem localStorage, todos abertos */
const readNavClosed = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(NAV_CLOSED_KEY) ?? '[]') as string[]
  } catch {
    return []
  }
}

interface NavItem {
  label: string
  /** Destino; null = depende de uma obra selecionada */
  to: string | null
  /** Prefixos de rota que deixam a aba ativa */
  match: RegExp
  permission?: string
}

/**
 * Header grafite fixo (56px) com borda laranja de 2px — DESIGN_SYSTEM §7.
 * Navegação na lateral, em módulos: Concorrências (quadro, orçamento e fora de escopo da obra em uso) →
 * Contratos → Aprovações → Consulta (fornecedores, IPs e insumos da UAU) → Cadastros e configurações. O botão no topo da barra a recolhe.
 */
export function AppShell() {
  const { user, demo, signOut, can } = useAuth()
  const roleLabel = user?.roles.map((r) => r.roleName).join(' · ')
  const workId = useCurrentWorkId()
  const works = useWorks()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const fullscreen = useIsFullscreen()
  const known = works.data?.some((w) => w.id === workId)
  const wid = known ? workId : null
  const [navHidden, setNavHidden] = useState(readNavHidden)
  const toggleNav = () => {
    const v = !navHidden
    setNavHidden(v)
    try {
      localStorage.setItem(NAV_HIDDEN_KEY, v ? '1' : '0')
    } catch {
      /* sem localStorage */
    }
  }
  const [navClosed, setNavClosed] = useState(readNavClosed)
  const toggleModule = (label: string) => {
    const v = navClosed.includes(label) ? navClosed.filter((x) => x !== label) : [...navClosed, label]
    setNavClosed(v)
    try {
      localStorage.setItem(NAV_CLOSED_KEY, JSON.stringify(v))
    } catch {
      /* sem localStorage */
    }
  }

  const modules: { label: string; icon: LucideIcon; items: NavItem[] }[] = [
    {
      label: 'Concorrências',
      icon: LayoutGrid,
      items: [
        { label: 'Quadro de concorrências', to: wid && workPath.competitions(wid), match: /^\/obras\/[^/]+\/(concorrencias|qc)|^\/concorrencias/ },
        { label: 'Orçamento', to: wid && workPath.budget(wid), match: /^\/obras\/[^/]+\/orcamento/ },
        { label: 'Fora de escopo', to: wid && workPath.outOfScope(wid), match: /^\/obras\/[^/]+\/fora-de-escopo/, permission: 'budget.read' },
      ],
    },
    {
      label: 'Contratos',
      icon: FileText,
      items: [
        { label: 'Contratos e aditivos', to: wid && workPath.contracts(wid), match: /^\/obras\/[^/]+\/contratos/, permission: 'contract.read' },
        { label: 'Estruturas', to: wid && workPath.structures(wid), match: /^\/obras\/[^/]+\/estruturas/, permission: 'contract.read' },
      ],
    },
    {
      label: 'Medições',
      icon: Ruler,
      items: [{ label: 'Medições de contratos', to: wid && workPath.measurements(wid), match: /^\/obras\/[^/]+\/medicoes/, permission: 'contract.read' }],
    },
    {
      label: 'Aprovações',
      icon: ClipboardCheck,
      items: [{ label: 'Minhas aprovações', to: '/minhas-aprovacoes', match: /^\/minhas-aprovacoes/, permission: 'approval.decide' }],
    },
    {
      label: 'Consulta',
      icon: Search,
      items: [
        { label: 'Fornecedores', to: '/fornecedores', match: /^\/fornecedores/ },
        { label: 'IPs', to: '/consulta/ips', match: /^\/consulta\/ips/, permission: 'budget.read' },
        { label: 'Insumos', to: '/consulta/insumos', match: /^\/consulta\/insumos/, permission: 'budget.read' },
      ],
    },
    {
      label: 'Cadastros e configurações',
      icon: Settings,
      items: [
        { label: 'De-para', to: '/de-para', match: /^\/de-para/, permission: 'catalog.manage' },
        { label: 'Fluxos de aprovação', to: '/aprovacoes', match: /^\/aprovacoes/, permission: 'competition.read' },
        { label: 'Integração ERP', to: '/integracao', match: /^\/integracao/, permission: 'integration.read' },
      ],
    },
  ]

  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-30 border-b-2 border-primary bg-secondary">
        <div className="flex h-14 items-center gap-4 px-4 lg:px-6 2xl:px-10">
          <NavLink to="/" className="shrink-0" aria-label="Início">
            <img src={logoWhite} alt="Unità Engenharia" className="h-7" />
          </NavLink>

          {/* Obra em uso: as abas abaixo trabalham sobre ela */}
          <label className="flex min-w-0 shrink items-center gap-2 rounded-control bg-white/10 pl-2.5 text-sm text-white">
            <Building2 className="size-4 shrink-0 text-primary" aria-hidden />
            <span className="sr-only">Obra</span>
            <select
              aria-label="Obra"
              className="h-8 max-w-48 min-w-0 cursor-pointer truncate bg-transparent pr-2 font-medium text-white outline-none [&>option]:text-text"
              value={wid ?? ''}
              onChange={(e) => {
                const id = e.target.value
                if (!id) return navigate('/obras')
                // Mantém a aba atual ao trocar de obra; fora das abas da obra, abre o quadro de concorrências
                const tab = /\/orcamento/.test(pathname)
                  ? workPath.budget(id)
                  : /\/contratos/.test(pathname)
                    ? workPath.contracts(id)
                    : /\/fora-de-escopo/.test(pathname)
                      ? workPath.outOfScope(id)
                      : /\/estruturas/.test(pathname)
                        ? workPath.structures(id)
                        : /\/medicoes/.test(pathname)
                          ? workPath.measurements(id)
                          : workPath.competitions(id)
                navigate(tab)
              }}
            >
              <option value="">{works.isLoading ? 'Carregando…' : 'Todas as obras…'}</option>
              {works.data?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
            </select>
          </label>

          <div className="ml-auto flex shrink-0 items-center gap-3">
            <Button
              variant="inverse"
              size="sm"
              icon={fullscreen ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
              onClick={toggleFullscreen}
              title={fullscreen ? 'Sair da tela cheia (Esc)' : 'Tela cheia'}
              aria-label={fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              className="px-2 2xl:px-3"
            >
              {/* Texto só em telas largas: no resto o ícone basta e as abas continuam cabendo */}
              <span className="hidden 2xl:inline">{fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}</span>
            </Button>
            {demo && <DemoUserSwitcher />}
            {user && (
              <div className="hidden text-right leading-tight 2xl:block">
                <p className="text-sm font-semibold text-white">{user.fullName}</p>
                <p className="text-xs text-ink-400">{roleLabel}</p>
              </div>
            )}
            {!demo && (
              <Button variant="inverse" size="sm" icon={<LogOut className="size-4" />} onClick={signOut}>
                Sair
              </Button>
            )}
          </div>
        </div>
      </header>
      <div className="flex">
        {/* top-[58px] = header de 56px + borda de 2px, o mesmo deslocamento das abas fixas (Tabs sticky) */}
        {/* Recolhida, a barra vira uma faixa estreita só com o botão de mostrar */}
        <aside className={cn('sticky top-[58px] flex h-[calc(100dvh-58px)] shrink-0 flex-col bg-secondary', navHidden ? 'w-10' : 'w-60')}>
          <div className={cn('flex pt-2', navHidden ? 'justify-center' : 'justify-end px-2')}>
            <button
              type="button"
              onClick={toggleNav}
              aria-expanded={!navHidden}
              aria-label={navHidden ? 'Mostrar menu lateral' : 'Recolher menu lateral'}
              title={navHidden ? 'Mostrar menu lateral' : 'Recolher menu lateral'}
              className="shrink-0 rounded-control p-1.5 text-ink-300 transition-colors hover:bg-white/10 hover:text-white"
            >
              {navHidden ? <PanelLeftOpen className="size-5" /> : <PanelLeftClose className="size-5" />}
            </button>
          </div>
          <nav aria-label="Principal" hidden={navHidden} className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {modules.map((m) => {
            const items = m.items.filter((n) => !n.permission || can(n.permission))
            if (!items.length) return null
            const open = !navClosed.includes(m.label)
            // Módulo da tela aberta ganha o destaque (como o item ativo do menu)
            const current = items.some((n) => n.match.test(pathname))
            const Icon = m.icon
            return (
              <div key={m.label} className="mb-1">
                <button
                  type="button"
                  onClick={() => toggleModule(m.label)}
                  aria-expanded={open}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-sm font-medium transition-colors',
                    current ? 'border-primary bg-white/5 text-white' : 'border-transparent text-ink-200 hover:bg-white/5 hover:text-white',
                  )}
                >
                  <Icon className="size-[18px] shrink-0" />
                  <span className="min-w-0 flex-1 leading-tight">{m.label}</span>
                  {open ? <ChevronDown className="size-4 shrink-0 text-ink-500" /> : <ChevronRight className="size-4 shrink-0 text-ink-500" />}
                </button>
                {open && (
                  <div className="mt-1 mb-2 ml-[21px] grid gap-0.5 border-l border-white/10 pl-2">
                    {items.map((n) => {
                      const active = n.match.test(pathname)
                      const cls = 'flex items-center rounded-lg px-2.5 py-1.5 text-[13px] transition-colors'
                      return n.to ? (
                        <NavLink key={n.label} to={n.to} aria-current={active ? 'page' : undefined} className={cn(cls, active ? 'bg-white/10 font-semibold text-white' : 'text-ink-300 hover:text-white')}>
                          {n.label}
                        </NavLink>
                      ) : (
                        <span key={n.label} className={cn(cls, 'cursor-not-allowed text-ink-500')} title="Selecione uma obra">
                          {n.label}
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
          </nav>
        </aside>
        <main className="min-w-0 flex-1 px-4 pt-4 pb-8 lg:px-6 2xl:px-10">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
