/**
 * Semente do modo memória: dados de referência (espelho de 008_seed_reference_data.sql),
 * usuários de demonstração, sincronização com o MockERPProvider e três QCs de exemplo
 * percorrendo o fluxo real dos casos de uso (rascunho, em aprovação, aprovado).
 */
import { Decimal } from '../../../shared/domain/decimal'
import type { RequestContext } from '../../application/context'
import * as addenda from '../../application/use-cases/addenda'
import * as contracts from '../../application/use-cases/contracts'
import * as outOfScope from '../../application/use-cases/out-of-scope'
import { currentAllocations, suggestAllocations } from '../../../shared/domain/contract/addendum'
import * as qc from '../../application/use-cases/competitions'
import { buildQcMap } from '../../../shared/domain/competition/qc-map'
import { syncFromErp } from '../../application/use-cases/erp-sync'
import budgetFixture from '../erp/fixtures/budget-sample.json'
import { MockERPProvider } from '../erp/mock-erp-provider'
import { type MemoryDb, uid } from './memory-db'
import { createMemoryRepositories } from './memory-repositories'

export const DEMO_USERS = [
  { id: '00000000-0000-4000-8000-000000000001', fullName: 'Lucas · Controladoria', email: 'lucas@unitaengenharia.com.br', roles: ['admin'] },
  { id: '00000000-0000-4000-8000-000000000002', fullName: 'Adriano Carvalho', email: 'suprimentos@unita.example', roles: ['procurement'] },
  { id: '00000000-0000-4000-8000-000000000003', fullName: 'Marina Costa', email: 'engenharia@unita.example', roles: ['engineering'] },
  { id: '00000000-0000-4000-8000-000000000004', fullName: 'Roberto Lima', email: 'gerente@unita.example', roles: ['manager'] },
  { id: '00000000-0000-4000-8000-000000000005', fullName: 'Helena Duarte', email: 'diretoria@unita.example', roles: ['director'] },
  { id: '00000000-0000-4000-8000-000000000006', fullName: 'Paula Reis', email: 'planejamento@unita.example', roles: ['planning'] },
] as const

const ROLES = [
  ['admin', 'Administrador'],
  ['procurement', 'Suprimentos'],
  ['engineering', 'Engenharia'],
  ['manager', 'Gerente / Coordenador de Obra'],
  ['director', 'Diretoria'],
  ['viewer', 'Visualizador'],
  ['planning', 'Planejamento'],
  ['budget', 'Orçamentos'],
] as const

/** Permissão → descrição (espelho das migrations) */
const PERMISSIONS: Record<string, string> = {
  'work.read': 'Ver obras',
  'work.manage': 'Cadastrar e editar obras',
  'budget.read': 'Ver orçamentos',
  'catalog.manage': 'Manter catálogo de insumos',
  'supplier.read': 'Ver fornecedores',
  'supplier.manage': 'Cadastrar e editar fornecedores',
  'competition.read': 'Ver quadros de concorrência',
  'competition.create': 'Criar quadros de concorrência',
  'competition.edit': 'Editar itens, fornecedores e revisões',
  'proposal.edit': 'Lançar e editar propostas',
  'competition.submit': 'Enviar revisão para aprovação',
  'approval.decide': 'Aprovar ou reprovar etapas',
  'contract.read': 'Ver solicitações de contrato e aditivos',
  'contract.manage': 'Gerar solicitações de contrato e aditivos',
  'attachment.upload': 'Enviar anexos',
  'audit.read': 'Consultar trilha de auditoria',
  'integration.read': 'Ver logs de integração',
  'integration.run': 'Disparar sincronização com ERP',
  'budget.import': 'Importar orçamento (Excel) da obra',
  'out_of_scope.manage': 'Lançar custos fora de escopo da obra',
  'contract.planning': 'Editar os vínculos de planejamento (IP) dos itens do contrato',
  'payment.read': 'Ver o Assistente de Pagamentos',
  'payment.manage': 'Lançar processos no Assistente de Pagamentos',
  'measurement.manage': 'Lançar medições de contrato',
}
const ALL_PERMS = Object.keys(PERMISSIONS)

const MATRIX: Record<string, string[]> = {
  admin: ALL_PERMS,
  procurement: ['work.read', 'budget.read', 'budget.import', 'out_of_scope.manage', 'supplier.read', 'supplier.manage', 'competition.read', 'competition.create', 'competition.edit', 'proposal.edit', 'competition.submit', 'approval.decide', 'contract.read', 'contract.manage', 'attachment.upload', 'audit.read', 'payment.read', 'payment.manage', 'measurement.manage'],
  engineering: ['work.read', 'budget.read', 'budget.import', 'out_of_scope.manage', 'supplier.read', 'competition.read', 'competition.edit', 'approval.decide', 'contract.read', 'attachment.upload', 'payment.read', 'payment.manage', 'measurement.manage'],
  manager: ['work.read', 'budget.read', 'supplier.read', 'competition.read', 'approval.decide', 'contract.read', 'audit.read', 'payment.read'],
  director: ['work.read', 'budget.read', 'supplier.read', 'competition.read', 'approval.decide', 'contract.read', 'audit.read', 'payment.read'],
  viewer: ['work.read', 'budget.read', 'competition.read'],
  planning: ['work.read', 'budget.read', 'supplier.read', 'competition.read', 'contract.read', 'contract.planning', 'payment.read'],
  budget: ['work.read', 'budget.read', 'supplier.read', 'competition.read', 'approval.decide', 'contract.read', 'audit.read', 'payment.read'],
}

const CONTRACT_TYPES: [string, string][] = [
  ['CTD01', 'Prestação de Serviços Engenharia PJ'],
  ['CTD02', 'Empreitada Global Com Fornec. de Material - Sem Fat. Direto'],
  ['CTD04', 'Empreitada Global Com Fornec. de Material - Com Fat. Direto'],
  ['CTD05', 'Empreitada Global Sem Fornec. de Material'],
  ['CTD06', 'Locação, Manutenção e Operação de Equipamentos'],
  ['CTD08', 'Empreitada de MDO Preço Unitário'],
  ['CTD10', 'Empreitada Preço Unitário Com Fornec. de Material - Com Fat. Direto'],
]

let seeding: Promise<void> | null = null

export function ensureSeeded(db: MemoryDb): Promise<void> {
  if (db.seeded) return Promise.resolve()
  return (seeding ??= seed(db).then(() => {
    db.seeded = true
  }))
}

async function seed(db: MemoryDb) {
  const now = new Date().toISOString()
  const roleIds: Record<string, string> = {}
  for (const [key, name] of ROLES) {
    const id = uid()
    roleIds[key] = id
    db.put('roles', { id, key, name })
  }
  const permIds: Record<string, string> = {}
  for (const key of ALL_PERMS) {
    permIds[key] = uid()
    db.put('permissions', { id: permIds[key]!, key, description: PERMISSIONS[key] })
  }
  for (const [role, perms] of Object.entries(MATRIX)) {
    for (const p of perms) db.put('role_permissions', { id: uid(), roleId: roleIds[role], permissionId: permIds[p] })
  }
  for (const u of DEMO_USERS) {
    db.put('profiles', { id: u.id, fullName: u.fullName, email: u.email, active: true, createdAt: now })
    for (const r of u.roles) db.put('user_roles', { id: uid(), userId: u.id, roleId: roleIds[r], workId: null })
  }
  ;[
    [1, 'Suprimentos', 'procurement', null],
    [2, 'Engenharia', 'engineering', null],
    [3, 'Gerente / Coordenador de Obra', 'manager', null],
    [4, 'Diretoria', 'director', '500000'],
  ].forEach(([order, name, role, min]) =>
    db.put('approval_steps', { id: uid(), stepOrder: order, name, roleId: roleIds[role as string], minAmount: min, active: true }),
  )
  // Diretores e fluxos iniciais (espelho da migration 028). RT tem usuário ligado (Helena Duarte).
  const directors = { RT: uid(), SR: uid() }
  db.put('approval_directors', { id: directors.RT, code: 'RT', name: 'Diretor RT', userId: DEMO_USERS[4].id, active: true })
  db.put('approval_directors', { id: directors.SR, code: 'SR', name: 'Diretor SR', userId: null, active: true })
  const flow = (kind: string, name: string, directorId: string | null, steps: [string, string, string | null, boolean][]) => {
    const flowId = uid()
    db.put('approval_flows', { id: flowId, kind, name, origin: null, requestKind: null, directorId, active: true })
    steps.forEach(([stepName, role, min, director], k) =>
      db.put('approval_flow_steps', { id: uid(), flowId, stepOrder: k + 1, name: stepName, roleId: roleIds[role], director, minAmount: min, active: true }),
    )
  }
  const base: [string, string, string | null, boolean][] = [
    ['Suprimentos', 'procurement', null, false],
    ['Engenharia', 'engineering', null, false],
    ['Gerente / Coordenador de Obra', 'manager', null, false],
  ]
  flow('competition', 'Contratação (padrão)', null, [...base, ['Diretoria', 'director', '500000', false]])
  for (const [code, id] of Object.entries(directors)) flow('competition', `Contratação de serviço (${code})`, id, [...base, [`Diretor responsável (${code})`, 'director', null, true]])
  flow('deviation', 'Desvio de custo ou quantidade', null, [['Diretor responsável (desvio)', 'director', null, true]])
  flow('addendum', 'Aditivo / distrato', null, [['Gerente / Coordenador de Obra', 'manager', null, false]])
  flow('deadline', 'Aditivo de prazo contratual', null, [['Gerente / Coordenador de Obra', 'manager', null, false]])
  flow('payment', 'Assistente de pagamento (padrão)', null, [['Gerente / Coordenador de Obra', 'manager', null, false]])
  flow('measurement', 'Medição de contrato (padrão)', null, [['Gerente / Coordenador de Obra', 'manager', null, false]])
  for (const [code, name] of CONTRACT_TYPES) db.put('contract_types', { id: uid(), code, name, directBilling: code === 'CTD04' || code === 'CTD10' })

  // ------------------------------------------------------------------ ERP mock
  const ctxFor = (userId: string, origin: RequestContext['origin'] = 'system'): { ctx: RequestContext; repos: ReturnType<typeof createMemoryRepositories> } => {
    const correlationId = `seed-${uid().slice(0, 8)}`
    const repos = createMemoryRepositories(db, { actorId: userId, origin, correlationId })
    return { repos, ctx: { correlationId, origin, now: () => new Date(), actor: null as never } }
  }
  const load = async (userId: string, origin: RequestContext['origin'] = 'ui') => {
    const { repos, ctx } = ctxFor(userId, origin)
    ctx.actor = (await repos.identity.loadActor(userId))!
    return { repos, ctx }
  }

  {
    const { repos, ctx } = await load(DEMO_USERS[0].id, 'erp_sync')
    await syncFromErp(repos, new MockERPProvider(), ctx, { scope: 'all' })
  }
  // De-para dos Itens com os nomes do orçamento de exemplo (no Supabase começa vazio: tela De-para)
  {
    const { repos } = ctxFor(DEMO_USERS[0].id)
    const names: [string, string][] = [['01', 'SERVIÇOS PRELIMINARES'], ...budgetFixture.groups.map((g): [string, string] => [g.wbs, g.description])]
    for (const [wbs, description] of names) await repos.budgetMappings.setItem(wbs, { description, planning: null }, DEMO_USERS[0].id)
  }
  // "Sem Fornecedor" para quadros internos (no Supabase vem da migration 018)
  db.put('suppliers', {
    id: '00000000-0000-4000-8000-00000000f000', legalName: 'Sem Fornecedor', tradeName: 'Sem Fornecedor', taxId: '00000000000000',
    active: true, isPlaceholder: true, source: 'manual', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  })

  const [admin, procurement, engineering, manager, director] = DEMO_USERS
  const s = await load(procurement.id)
  const works = await s.repos.catalog.listWorks()
  const alpha = works.find((w) => w.code === '2041')!
  const suppliers = await s.repos.catalog.listSuppliers()
  const sup = (trade: string) => suppliers.find((x) => x.tradeName === trade)!
  const ct = (code: string) => db.find('contract_types', (c) => c.code === code)[0]!.id

  /** Preço determinístico: custo orçado × fator do fornecedor × variação por item */
  const quote = (unitCost: string, factor: string, seed: number) => {
    const wobble = Decimal.from(((seed * 37) % 11) - 5).div(100, 4) // −5% … +5%
    return Decimal.from(unitCost).times(Decimal.from(factor).plus(wobble)).round(2).toFixed(2)
  }

  async function build(opts: { title: string; pkgs: string[]; codes?: string[]; suppliers: [string, string][]; skip?: [number, number][] }) {
    const { competitionId, revisionId } = await qc.createCompetition(s.repos, s.ctx, {
      workId: alpha.id, title: opts.title, packageCodes: opts.pkgs, materialCodes: opts.codes, requestedOn: '2026-09-28',
    })
    const ids: string[] = []
    for (const [trade] of opts.suppliers) ids.push((await qc.addSupplier(s.repos, s.ctx, revisionId, sup(trade).id)).id)
    const data = (await s.repos.competitions.getData(competitionId, revisionId))!
    // Base das cotações: o orçado unitário de cada insumo (verba das referências ÷ quantidade)
    const map = buildQcMap(data)
    const budgetUnit = (id: string) => {
      const i = map.items.find((x) => x.id === id)!
      return i.quantity.isPositive() ? i.budgetTotal.div(i.quantity, 4).toDb() : '0'
    }
    const prices = data.items.flatMap((item, ii) =>
      ids.map((csId, si) => ({
        competitionSupplierId: csId,
        itemId: item.id,
        unitPrice: opts.skip?.some(([a, b]) => a === ii && b === si) ? null : quote(budgetUnit(item.id), opts.suppliers[si]![1], ii + si * 3),
      })),
    )
    await qc.upsertPrices(s.repos, s.ctx, revisionId, { prices })
    const terms = [
      ['30', '30/60 dias, medição mensal', 'INCC anual'],
      ['45', '28 dias após medição', 'Fixo e irreajustável'],
      ['35', 'Medição quinzenal', 'INCC após 12 meses'],
      ['40', '30 dias', 'IPCA anual'],
    ]
    for (const [i, csId] of ids.entries()) {
      const [deliveryTerms, paymentTerms, readjustmentTerms] = terms[i % terms.length]!
      await qc.updateSupplier(s.repos, s.ctx, revisionId, csId, { status: 'responded', deliveryTerms, paymentTerms, readjustmentTerms, proposalReceivedOn: '2026-10-01' })
    }
    return { competitionId, revisionId, ids }
  }

  const fillHeader = async (competitionId: string, revisionId: string, winnerTrade: string, contract: string) => {
    await qc.updateRevision(s.repos, s.ctx, revisionId, {
      serviceStartOn: '2026-11-03', serviceEndOn: '2027-02-26', engineeringOwnerId: engineering.id, procurementOwnerId: procurement.id,
      contractTypeId: ct(contract), winnerSupplierId: sup(winnerTrade).id,
      winnerJustification: 'Menor preço global entre as propostas completas, prazo compatível com o cronograma e CND válida.',
    })
    return competitionId
  }

  // 1) Rascunho com propostas — principal exemplo do mapa
  await build({
    title: 'Pavimentação externa e passeio',
    pkgs: ['IP00105'],
    suppliers: [['Pavimenta', '0.94'], ['Horizonte', '1.02'], ['Terra Forte', '0.98'], ['Mineira Obras', '1.06']],
    skip: [[2, 3], [5, 1]],
  })

  // 2) Em aprovação (Suprimentos já aprovou)
  {
    const { competitionId, revisionId } = await build({
      title: 'Contrapiso — torres e áreas comuns',
      pkgs: ['IP00141'],
      suppliers: [['Mineira Obras', '0.97'], ['Horizonte', '1.01'], ['Pavimenta', '1.04']],
    })
    await fillHeader(competitionId, revisionId, 'Mineira Obras', 'CTD08')
    await qc.submitRevision(s.repos, s.ctx, revisionId)
    await qc.decideApproval(s.repos, s.ctx, revisionId, { stepOrder: 1, decision: 'approved', comment: 'Equalização conferida.' })
  }

  // 4) Um QC com vários IPs de planejamento: materiais de impermeabilização, soleiras e fachada,
  //    selecionados linha a linha no orçamento (linhas já comprometidas em outros QCs ficam de fora)
  await build({
    title: 'Materiais básicos — cimento, areia e argamassas',
    pkgs: ['IP00138', 'IP00144', 'IP00149'],
    codes: ['IM00012', 'IM00013', 'IM00017', 'IM04525', 'IM00021'],
    suppliers: [['Mineira Obras', '0.96'], ['Horizonte', '1.03'], ['Pavimenta', '0.99']],
  })

  // 3) Aprovado (rev00 congelada) e rev01 em rascunho
  {
    const { competitionId, revisionId } = await build({
      title: 'Terraplenagem e bota-fora',
      pkgs: ['IP00104'],
      suppliers: [['Terra Forte', '0.93'], ['Horizonte', '1.00'], ['Mineira Obras', '0.99']],
    })
    await fillHeader(competitionId, revisionId, 'Terra Forte', 'CTD05')
    await qc.submitRevision(s.repos, s.ctx, revisionId)
    for (const [user, step] of [[procurement, 1], [engineering, 2], [manager, 3]] as const) {
      const a = await load(user.id)
      await qc.decideApproval(a.repos, a.ctx, revisionId, { stepOrder: step, decision: 'approved', comment: 'De acordo.' })
    }
    // Solicitação de contrato (gerada no envio do QC, antes da aprovação) concluída + 1º aditivo aguardando a Gerência
    const contractId = (await s.repos.contracts.list({ competitionId })).find((c) => c.status === 'draft')!.id
    await contracts.updateContractRequest(s.repos, s.ctx, contractId, {
      projects: [
        { sheet: 'TER-01', fileName: 'Planta de terraplenagem — cortes e aterros.pdf', revision: 'R02' },
        { sheet: 'TER-02', fileName: 'Seções transversais.pdf', revision: 'R01' },
      ],
      measurementCriteria: 'Medição mensal por volume executado (m³ geométrico), conferida por topografia da obra até o dia 25.',
      scopeDefinitions: 'Corte, carga, transporte e espalhamento conforme projeto; bota-fora em área licenciada pela contratada.',
    })
    await contracts.submitContractRequest(s.repos, s.ctx, contractId)
    // O Planejamento já aprovou os vínculos (à parte do fluxo do QC): o contrato pode ir ao UAU
    await s.repos.contracts.approvePlanning(contractId, DEMO_USERS[5].id)
    const contract = (await s.repos.contracts.get(contractId))!
    const first = contract.items[0]!
    const extra = Decimal.from(first.quantity).times('0.1').round(4)
    const current = currentAllocations(
      { id: first.id, quantity: Decimal.from(first.quantity), totalPrice: Decimal.from(first.totalPrice), allocations: first.allocations.map((a) => ({ packageCode: a.packageCode, quantity: Decimal.from(a.quantity) })) },
      [],
    )
    const { id: addendumId } = await addenda.createAddendum(s.repos, s.ctx, contractId, {
      kind: 'addendum',
      reason: 'Volume adicional de bota-fora apontado pela engenharia após sondagem complementar.',
      requestedOn: '2026-10-02',
      newEndOn: '2027-03-31',
      items: [{ contractItemId: first.id, quantity: extra.toDb(), allocations: suggestAllocations(current, extra).map((a) => ({ packageCode: a.packageCode, quantity: a.quantity.toDb() })) }],
    })
    await addenda.submitAddendum(s.repos, s.ctx, addendumId)

    await qc.createRevision(s.repos, s.ctx, competitionId, 'Inclusão de volume adicional de bota-fora apontado pela engenharia.')
  }

  // Custos fora de escopo da obra 2041 (itens que o orçamento não previu)
  const today = new Date().toISOString().slice(0, 10)
  const terraplenagem = (await s.repos.competitions.list({ workId: alpha.id })).find((c) => c.title.startsWith('Terraplenagem'))
  await outOfScope.createOutOfScope(s.repos, s.ctx, alpha.id, {
    code: 'IS00017', description: 'Transporte de bota-fora adicional — solo contaminado', unit: 'm³', quantity: '48', unitCost: '95.5',
    wbs: '02.02', planningCode: 'IP00104', planningDescription: 'Terraplenagem', category: 'technical_requirement',
    justification: 'Sondagem complementar encontrou solo contaminado; o descarte exige aterro licenciado, não previsto no orçamento.',
    requestedBy: 'Eng. Marina Costa', occurredOn: today, competitionId: terraplenagem?.id ?? null,
  })
  await outOfScope.createOutOfScope(s.repos, s.ctx, alpha.id, {
    code: null, description: 'Fechamento provisório do passeio para a concessionária', unit: 'vb', quantity: '1', unitCost: '4200',
    wbs: null, category: 'regulatory', justification: 'Exigência da concessionária de energia para a ligação provisória da obra.',
    requestedBy: null, occurredOn: today,
  })

  void admin
  void director
}
