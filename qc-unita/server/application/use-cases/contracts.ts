/**
 * Casos de uso da Solicitação de Contrato (aditivos e distratos em ./addenda.ts).
 *
 *   draft ──enviar──▶ submitted (Concluído)
 *     │                   │
 *     └──── cancel ───────┘ (cancelled)
 *
 * A solicitação fica na aba "Solicitação de contrato" do QC e nasce ANTES da aprovação do quadro:
 * pode ser gerada a partir da revisão corrente (com vencedora ou cotação escolhida, tipo de contrato e
 * datas) e é gerada automaticamente ao enviar o QC para aprovação. Enquanto está em rascunho, os
 * itens acompanham o mapa: ao enviar o QC eles são refeitos pela revisão enviada (os vínculos de
 * planejamento editados à mão ficam, se o item não mudou de quantidade). Enviar e concluir só depois
 * do QC aprovado. Os vínculos de planejamento (IP · Qtd) podem ser editados pelo Planejamento
 * (contract.planning) também depois do envio do QC e com o contrato concluído.
 * Concluída, a solicitação pode ser enviada ao UAU ("Enviar ao UAU", uma vez só): o contrato é
 * criado lá com os IPs dos itens e o número volta para erp_contract_id. Não há assinatura.
 * sent_to_erp e signed são de contratos antigos e também valem como concluídos.
 */
import { approvalFlowPdf } from './approval-pdf'
import type {
  ContractListItemDTO, AddendumDTO,
  ContractRequestDTO,
  UpdateContractItemInput,
  UpdateContractRequestInput,
} from '../../../shared/contracts'
import { Decimal } from '../../../shared/domain/decimal'
import { withGlobalMaterialLine } from '../../../shared/domain/contract/global-materials'
import type { ERPProvider } from '../../infrastructure/erp/erp-provider'
import { buildQcMap } from '../../../shared/domain/competition/qc-map'
import { DomainError } from '../../../shared/domain/competition/revision'
import {
  buildChosenContractDrafts,
  buildContractDraft,
  isConcluded,
  contractBudgetShare,
  contractDistribution,
  hasChosenQuotation,
  unchosenItems,
  validateContractRequest,
  type ContractDraft,
} from '../../../shared/domain/contract/contract-request'
import { AppError, can, notFound, requirePermission, type Actor, type RequestContext } from '../context'
import type { CompetitionData, ContractData, NewContractRequest, Repositories } from '../ports'
import { canDecideCurrent, directorUsers } from './approval-flows'
import { namedBudgetStructure } from './works'

const today = (ctx: RequestContext) => ctx.now().toISOString().slice(0, 10)

/** Aditivo é decidido pela Gerência/Diretoria (planilha: "Assinatura Gerente / Diretoria"). */
export const ADDENDUM_DECIDERS = new Set<string>(['manager', 'director', 'admin'])
export function canDecideAddendum(actor: Actor, workId: string) {
  return can(actor, 'approval.decide', workId) && actor.roles.some((r) => ADDENDUM_DECIDERS.has(r.roleKey) && (r.workId === null || r.workId === workId))
}

/** O aditivo (ou distrato) enviado está na vez do usuário: etapa atual do fluxo ou, sem etapas (enviado antes dos fluxos), decisão única */
export function isAddendumTurn(ctx: RequestContext, workId: string, a: AddendumDTO, users: Map<string, string | null>): boolean {
  if (a.status !== 'submitted') return false
  return a.approvals.length ? can(ctx.actor, 'approval.decide', workId) && canDecideCurrent(ctx.actor, workId, a.approvals, users) : canDecideAddendum(ctx.actor, workId)
}

/** O repositório devolve os aditivos sem as etapas de aprovação: elas vêm de approvalFlows */
export async function addendaWithApprovals(repos: Repositories, c: ContractData): Promise<AddendumDTO[]> {
  const byAddendum = await repos.approvalFlows.listForAddenda(c.addenda.map((a) => a.id))
  return c.addenda.map((a) => ({ ...a, approvals: byAddendum.get(a.id) ?? [] }))
}

export async function loadContract(repos: Repositories, ctx: RequestContext, id: string, permission = 'contract.read'): Promise<ContractData> {
  const c = await repos.contracts.get(id)
  if (!c) throw notFound('Solicitação de contrato')
  requirePermission(ctx, permission, c.work.id)
  return c
}

function assertStatus(c: ContractData, allowed: ContractData['status'][], message: string) {
  if (!allowed.includes(c.status)) throw new DomainError('CONTRACT_STATUS', message, { status: c.status })
}

function headerOf(c: ContractData) {
  return {
    contractTypeId: c.contractType.id,
    startOn: c.startOn,
    endOn: c.endOn,
    supplierId: c.supplier.id,
    secondSupplierId: c.secondSupplier?.id ?? null,
    directBilling: c.contractType.directBilling,
    directBillingMaterials: c.directBillingMaterials,
    measurementCriteria: c.measurementCriteria,
    supplierCndValidUntil: c.supplier.cndValidUntil,
    advanceAmount: c.advanceAmount,
    totalAmount: c.totalAmount,
  }
}

// ----------------------------------------------------------------------------- leitura
export async function listContracts(repos: Repositories, ctx: RequestContext, filter: { workId?: string; competitionId?: string }): Promise<ContractListItemDTO[]> {
  const all = await repos.contracts.list(filter)
  return all.filter((c) => can(ctx.actor, 'contract.read', c.workId))
}

export async function getContract(repos: Repositories, ctx: RequestContext, id: string): Promise<ContractRequestDTO> {
  const c = await loadContract(repos, ctx, id)
  const workId = c.work.id
  const manage = can(ctx.actor, 'contract.manage', workId)
  const openAddendum = c.addenda.some((a) => a.status === 'draft' || a.status === 'submitted')
  const issues = c.status === 'draft' ? validateContractRequest(headerOf(c), c.items.map((i) => ({ quantity: Decimal.from(i.quantity) })), today(ctx)) : []
  // Leituras independentes em paralelo (antes, uma após a outra)
  const [contractTypes, addenda, revisionRef, items] = await Promise.all([
    repos.catalog.listContractTypes(),
    addendaWithApprovals(repos, c),
    repos.competitions.getRevisionRef(c.revision.id),
    withBudgetItems(repos, c),
  ])
  const submitted = addenda.find((a) => a.status === 'submitted')
  const users = submitted?.approvals.length ? await directorUsers(repos) : new Map<string, string | null>()
  const decideAddendum = !!submitted && isAddendumTurn(ctx, workId, submitted, users)
  const qcApproved = revisionRef?.status === 'approved'
  const planning = canEditPlanning(ctx, workId, revisionRef?.status)
  return {
    ...c,
    items,
    addenda,
    contractTypes,
    issues: c.status === 'draft' && !qcApproved ? [...issues, { field: 'competition', message: 'O QC ainda não foi aprovado: o contrato só é concluído depois da aprovação.' }] : issues,
    qcApproved,
    can: {
      manage,
      edit: manage && c.status === 'draft',
      submit: manage && c.status === 'draft' && qcApproved,
      sync: manage && c.status === 'draft',
      planning: planning && c.status !== 'cancelled',
      approvePlanning: canApprovePlanning(ctx, c),
      cancel: manage && (c.status === 'draft' || c.status === 'submitted'),
      addendum: manage && isConcluded(c.status) && !openAddendum,
      sendToErp: await canSendToErp(repos, ctx, c),
      decideAddendum,
    },
  }
}

/**
 * Aponta, em cada linha da solicitação, os itens do orçamento de onde ela vem: insumo do mapa →
 * insumos referência → linhas do orçamento → composição e Item da EAP. Insumo criado no mapa sem
 * referência fica sem item do orçamento (fora do orçamento).
 */
async function withBudgetItems(repos: Repositories, c: ContractData): Promise<ContractData['items']> {
  const [data, work] = await Promise.all([repos.competitions.getData(c.competition.id, c.revision.id), repos.catalog.getWork(c.work.id)])
  if (!data) return c.items
  const budgetId = work?.currentBudgetId ?? data.competition.budgetId
  if (!budgetId) return c.items
  const [lines, structure] = await Promise.all([repos.catalog.listBudgetLines(budgetId), namedBudgetStructure(repos, budgetId)])
  const lineByKey = new Map(lines.map((l) => [l.lineKey, l]))
  const groupName = new Map(structure.groups.map((g) => [g.wbs, g.description]))
  const itemOf = (wbs: string) => {
    const top = wbs.split('.')[0]!
    if (groupName.has(top)) return { itemWbs: top, itemName: groupName.get(top)! }
    const best = structure.groups.filter((g) => wbs.startsWith(g.wbs)).sort((a, b) => a.wbs.length - b.wbs.length)[0]
    return { itemWbs: best?.wbs ?? top, itemName: best?.description ?? '' }
  }
  const linksByRef = new Map<string, typeof data.links>()
  for (const l of data.links) linksByRef.set(l.referenceId, [...(linksByRef.get(l.referenceId) ?? []), l])
  const refsOf = new Map(data.items.map((i) => [i.id, i.referenceIds]))
  return c.items.map((i) => {
    const seen = new Map<string, NonNullable<typeof i.budgetItems>[number]>()
    for (const rid of (i.competitionItemId && refsOf.get(i.competitionItemId)) || []) {
      for (const l of linksByRef.get(rid) ?? []) {
        const line = l.lineKey ? lineByKey.get(l.lineKey) : undefined
        if (!line || seen.has(line.activityWbs)) continue
        seen.set(line.activityWbs, { ...itemOf(line.activityWbs), activityWbs: line.activityWbs, activityDescription: line.activityDescription })
      }
    }
    return { ...i, budgetItems: [...seen.values()].sort((a, b) => a.activityWbs.localeCompare(b.activityWbs, 'pt-BR', { numeric: true })) }
  })
}

// ----------------------------------------------------------------------------- criação
/**
 * Revisão de onde a solicitação sai: a aprovada, se houver; senão a corrente (rascunho ou em
 * aprovação). A solicitação nasce antes da aprovação do quadro.
 */
export async function contractSourceRevision(repos: Repositories, competitionId: string): Promise<CompetitionData | null> {
  const current = await repos.competitions.getData(competitionId)
  if (!current) return null
  const approved = current.revisions.find((r) => r.status === 'approved')
  if (approved) return approved.id === current.revision.id ? current : await repos.competitions.getData(competitionId, approved.id)
  return current.revision.status === 'draft' || current.revision.status === 'in_approval' ? current : null
}

/** Solicitações que a revisão gera: uma (vencedora) ou uma por empresa da cotação escolhida. */
function draftsOf(data: CompetitionData) {
  const map = buildQcMap(data)
  const chosen = hasChosenQuotation(data)
  const drafts = chosen
    ? buildChosenContractDrafts(data, map).filter((d) => d.items.length)
    : data.revision.winnerSupplierId && data.suppliers.some((s) => s.supplierId === data.revision.winnerSupplierId)
      ? [buildContractDraft(data, map)]
      : []
  const missing = chosen ? unchosenItems(data, map) : []
  return { map, chosen, drafts, unchosen: missing.length ? ` Itens sem empresa escolhida (fora das solicitações): ${missing.map((m) => m.code).join(', ')}.` : '' }
}

function notesOf(draft: ContractDraft, chosen: boolean, unchosen: string) {
  return (
    (draft.excluded.length
      ? `Itens não cotados pela ${chosen ? 'empresa escolhida' : 'vencedora'} (fora deste contrato): ${draft.excluded.map((e) => e.code).join(', ')}.`
      : '') + unchosen
  ).trim()
}

const itemsOf = (draft: ContractDraft) =>
  draft.items.map((i) => ({
    competitionItemId: i.competitionItemId,
    materialId: i.materialId,
    code: i.code,
    description: i.description,
    specification: i.specification,
    unit: i.unit,
    quantity: i.quantity.toDb(),
    unitPrice: i.unitPrice.toDb(),
    pctRetention: i.pctRetention.toFixed(6),
    pctMaterial: i.pctMaterial.toFixed(6),
    pctEquipment: i.pctEquipment.toFixed(6),
    allocations: i.allocations.map((a) => ({ packageCode: a.packageCode, quantity: a.quantity.toDb() })),
    references: i.references.map((r) => ({ ...r, budget: r.budget.toDb() })),
  }))

/** Valores do cabeçalho que vêm do QC (total, distribuição e verba) */
function totalsOf(draft: ContractDraft, map: ReturnType<typeof buildQcMap>, chosen: boolean) {
  // Cotação escolhida: cada solicitação leva a verba dos seus insumos; vencedora única: a do QC inteiro
  const budget = chosen ? contractBudgetShare(draft, map) : { budgetAmount: map.budgetTotal, availableAmount: map.available }
  return {
    totalAmount: draft.total.toDb(),
    pctMaterial: draft.distribution.pctMaterial.toFixed(6),
    pctEquipment: draft.distribution.pctEquipment.toFixed(6),
    pctService: draft.distribution.pctService.toFixed(6),
    budgetAmount: budget.budgetAmount.toDb(),
    availableAmount: budget.availableAmount.toDb(),
  }
}

/**
 * Gera a solicitação a partir da revisão aprovada ou, antes da aprovação, da revisão corrente.
 *  - Sem cotação escolhida: uma solicitação com a empresa vencedora indicada.
 *  - Com cotação escolhida: uma por empresa escolhida, com os insumos escolhidos para ela. As empresas
 *    que já têm solicitação ativa nesta concorrência ficam de fora (gera só as que faltam).
 */
export async function createContractRequest(repos: Repositories, ctx: RequestContext, competitionId: string) {
  const current = await repos.competitions.getData(competitionId)
  if (!current) throw notFound('Concorrência')
  const workId = current.competition.workId
  requirePermission(ctx, 'contract.manage', workId)

  const data = await contractSourceRevision(repos, competitionId)
  if (!data) throw new DomainError('CONTRACT_NO_REVISION', 'A concorrência não tem revisão em rascunho, em aprovação ou aprovada para gerar a solicitação.')
  const active = (await repos.contracts.list({ competitionId })).filter((c) => c.status !== 'cancelled')
  if (data.competition.requestKind === 'material' && !active.length) {
    throw new DomainError('CONTRACT_MATERIAL', 'QC de material não gera contrato: depois de aprovado, gere os processos de pagamento (AP) na aba Pagamentos.')
  }
  const r = data.revision
  const chosen = hasChosenQuotation(data)
  if (!chosen && active[0]) throw new AppError('CONTRACT_EXISTS', `Já existe a solicitação ${active[0].code} para esta concorrência.`, 409, { id: active[0].id })
  if ((!chosen && !r.winnerSupplierId) || !r.contractTypeId || !r.serviceStartOn || !r.serviceEndOn) {
    throw new DomainError(
      'CONTRACT_REVISION_INCOMPLETE',
      'Para gerar a solicitação, preencha no QC a empresa vencedora (ou a cotação escolhida no mapa), o tipo de contrato e as datas do serviço.',
    )
  }
  const { map, drafts: all, unchosen } = draftsOf(data)

  let drafts: ContractDraft[]
  if (chosen) {
    const contracted = new Set(active.map((c) => c.supplierId))
    drafts = all.filter((d) => !contracted.has(d.supplierId))
    if (!drafts.length) {
      const existing = active.find((c) => all.some((d) => d.supplierId === c.supplierId))
      if (existing) throw new AppError('CONTRACT_EXISTS', 'Todas as empresas da cotação escolhida já têm solicitação de contrato.', 409, { id: existing.id })
      throw new DomainError('CONTRACT_NO_ITEMS', 'Nenhuma empresa escolhida cotou os insumos escolhidos para ela.')
    }
  } else {
    drafts = all
    if (!drafts[0]?.items.length) throw new DomainError('CONTRACT_NO_ITEMS', 'A empresa vencedora não cotou nenhum item com quantidade.')
  }

  const work = (await repos.catalog.getWork(workId))!
  const created: { id: string; code: string; excluded: number }[] = []
  for (const draft of drafts) {
    const notes = notesOf(draft, chosen, unchosen)
    const { id, code } = await createWithFreshCode(repos, workId, work.code, ctx.actor.id, {
      competitionId,
      revisionId: r.id,
      supplierId: draft.supplierId,
      contractTypeId: r.contractTypeId,
      startOn: r.serviceStartOn,
      endOn: r.serviceEndOn,
      ...totalsOf(draft, map, chosen),
      scopeDefinitions: r.engineeringNotes,
      notes: notes || null,
      items: itemsOf(draft),
    })
    created.push({ id, code, excluded: draft.excluded.length })
  }
  // id/code/excluded: a primeira (compatível com a solicitação única); created: todas as geradas
  return { ...created[0]!, created }
}

const formatRev = (n: number) => `R${String(n).padStart(2, '0')}`

/**
 * Acompanha o mapa: refaz os itens das solicitações em RASCUNHO pela revisão informada (a enviada
 * à aprovação ou a corrente). Concluídas não mudam.
 *  - Especificação e vínculos de planejamento editados ficam (os vínculos, quando o item continua com
 *    a mesma quantidade). A % de retenção é sempre a do mapa.
 *  - Empresa que saiu da cotação: o rascunho dela é cancelado.
 *  - `create`: gera as que faltam (ao enviar o QC para aprovação a solicitação passa a existir).
 */
export async function syncContractRequests(
  repos: Repositories,
  ctx: RequestContext,
  competitionId: string,
  revisionId: string,
  opts: { create: boolean },
  /** Mapa e solicitações já lidos por quem chama (recálculo do QC), para não reler do banco */
  loaded?: { data: CompetitionData; contracts: ContractListItemDTO[] },
) {
  const data = loaded?.data ?? (await repos.competitions.getData(competitionId, revisionId))
  if (!data) throw notFound('Concorrência')
  const r = data.revision
  const { map, chosen, drafts, unchosen } = draftsOf(data)
  const active = (loaded?.contracts ?? (await repos.contracts.list({ competitionId }))).filter((c) => c.status !== 'cancelled')
  const result = { updated: 0, created: 0, cancelled: 0 }
  const cancelled = new Set<string>()
  for (const ac of active.filter((c) => c.status === 'draft')) {
    const draft = drafts.find((d) => d.supplierId === ac.supplierId)
    if (!draft) {
      cancelled.add(ac.id)
      await repos.contracts.update(ac.id, { status: 'cancelled', cancelReason: `Empresa fora da cotação da ${formatRev(r.number)} do QC (cancelada ao atualizar pelo mapa).` })
      result.cancelled++
      continue
    }
    const old = await repos.contracts.get(ac.id)
    const kept = new Map((old?.items ?? []).map((i) => [i.competitionItemId, i]))
    const items = itemsOf(draft).map((i) => {
      const before = kept.get(i.competitionItemId)
      if (!before) return i
      const sameQty = Decimal.from(before.quantity).eq(i.quantity) && before.allocations.length > 0
      return {
        ...i,
        specification: before.specification ?? i.specification,
        allocations: sameQty ? before.allocations.map((a) => ({ packageCode: a.packageCode, quantity: a.quantity })) : i.allocations,
      }
    })
    await repos.contracts.replaceItems(ac.id, items)
    const notes = notesOf(draft, chosen, unchosen)
    await repos.contracts.update(ac.id, { revisionId: r.id, ...totalsOf(draft, map, chosen), notes: notes || null })
    result.updated++
  }
  // QC de material vira AP; só segue no contrato o que já tinha solicitação
  const contracts = data.competition.requestKind !== 'material' || active.length > 0
  if (opts.create && contracts && r.contractTypeId && r.serviceStartOn && r.serviceEndOn) {
    // Empresa cujo rascunho saiu agora (troca de vencedora) deixa o lugar para a nova
    const still = active.filter((c) => !cancelled.has(c.id))
    const covered = new Set(still.map((c) => c.supplierId))
    const missing = drafts.filter((d) => d.items.length && !covered.has(d.supplierId) && (chosen || !still.length))
    if (missing.length) {
      const work = (await repos.catalog.getWork(data.competition.workId))!
      for (const draft of missing) {
        const notes = notesOf(draft, chosen, unchosen)
        await createWithFreshCode(repos, data.competition.workId, work.code, ctx.actor.id, {
          competitionId,
          revisionId: r.id,
          supplierId: draft.supplierId,
          contractTypeId: r.contractTypeId,
          startOn: r.serviceStartOn,
          endOn: r.serviceEndOn,
          ...totalsOf(draft, map, chosen),
          scopeDefinitions: r.engineeringNotes,
          notes: notes || null,
          items: itemsOf(draft),
        })
        result.created++
      }
    }
  }
  return result
}

/** Botão "Atualizar pelo mapa" da solicitação em rascunho */
export async function syncContractFromMap(repos: Repositories, ctx: RequestContext, id: string) {
  const c = await loadContract(repos, ctx, id, 'contract.manage')
  assertStatus(c, ['draft'], 'Somente solicitações em rascunho acompanham o mapa.')
  const data = await contractSourceRevision(repos, c.competition.id)
  if (!data) throw new DomainError('CONTRACT_NO_REVISION', 'A concorrência não tem revisão para atualizar a solicitação.')
  return syncContractRequests(repos, ctx, c.competition.id, data.revision.id, { create: false })
}

/**
 * Grava a solicitação com o próximo número da obra. Dois pedidos ao mesmo tempo podiam calcular o
 * mesmo número: o banco recusa o repetido (código único) e aqui tenta de novo com o seguinte.
 */
export async function createWithFreshCode(repos: Repositories, workId: string, workCode: string, actorId: string, data: Omit<NewContractRequest, 'code'>) {
  for (let attempt = 1; ; attempt++) {
    const code = await repos.contracts.nextCode(workId, workCode)
    try {
      return { id: await repos.contracts.create({ ...data, code }, actorId), code }
    } catch (err) {
      if (attempt < 3 && /contract_requests_code_key/.test(err instanceof Error ? err.message : String(err))) continue
      throw err
    }
  }
}

/** Ainda há solicitação a gerar? (QC sem solicitação ativa, ou empresa escolhida ainda sem a dela) */
export async function contractPending(repos: Repositories, competitionId: string) {
  const data = await contractSourceRevision(repos, competitionId)
  if (!data) return false
  const r = data.revision
  if (!r.contractTypeId || !r.serviceStartOn || !r.serviceEndOn) return false
  const active = (await repos.contracts.list({ competitionId })).filter((c) => c.status !== 'cancelled')
  if (data.competition.requestKind === 'material' && !active.length) return false
  if (!hasChosenQuotation(data)) return !!r.winnerSupplierId && active.length === 0
  const contracted = new Set(active.map((c) => c.supplierId))
  return buildChosenContractDrafts(data, buildQcMap(data)).some((d) => d.items.length && !contracted.has(d.supplierId))
}

// ----------------------------------------------------------------------------- edição do rascunho
export async function updateContractRequest(repos: Repositories, ctx: RequestContext, id: string, input: UpdateContractRequestInput) {
  const c = await loadContract(repos, ctx, id, 'contract.manage')
  assertStatus(c, ['draft'], 'Somente solicitações em rascunho podem ser alteradas.')
  const startOn = input.startOn ?? c.startOn
  const endOn = input.endOn ?? c.endOn
  if (endOn < startOn) throw new DomainError('CONTRACT_DATES', 'O término deve ser posterior ao início.')
  if (input.secondSupplierId) {
    if (input.secondSupplierId === c.supplier.id) throw new DomainError('CONTRACT_SECOND_SUPPLIER', 'O 2º contratado deve ser diferente do contratado principal.')
    if (!(await repos.catalog.getSupplier(input.secondSupplierId))) throw notFound('Fornecedor')
  }
  if (input.contractTypeId && !(await repos.catalog.listContractTypes()).some((t) => t.id === input.contractTypeId)) throw notFound('Tipo de contrato')
  await repos.contracts.update(id, input)
}

export async function updateContractItem(repos: Repositories, ctx: RequestContext, id: string, itemId: string, input: UpdateContractItemInput) {
  const c = await loadContract(repos, ctx, id, 'contract.manage')
  assertStatus(c, ['draft'], 'Somente solicitações em rascunho podem ser alteradas.')
  if (!c.items.some((i) => i.id === itemId)) throw notFound('Item do contrato')
  await repos.contracts.updateItem(id, itemId, input)
}

// ----------------------------------------------------------------------------- ciclo de vida
export async function submitContractRequest(repos: Repositories, ctx: RequestContext, id: string) {
  const c = await loadContract(repos, ctx, id, 'contract.manage')
  assertStatus(c, ['draft'], 'A solicitação já foi enviada.')
  if ((await repos.competitions.getRevisionRef(c.revision.id))?.status !== 'approved') {
    throw new DomainError('CONTRACT_QC_NOT_APPROVED', 'O QC ainda não foi aprovado: o contrato só é concluído depois da aprovação do quadro.')
  }
  const items = c.items.map((i) => ({ quantity: Decimal.from(i.quantity), totalPrice: Decimal.from(i.totalPrice), pctMaterial: Decimal.from(i.pctMaterial), pctEquipment: Decimal.from(i.pctEquipment) }))
  const issues = validateContractRequest(headerOf(c), items, today(ctx))
  if (issues.length) throw new AppError('CONTRACT_INVALID', 'Existem pendências na solicitação de contrato.', 422, issues)
  // Distribuição recalculada no envio (o percentual dos itens é a fonte)
  const dist = contractDistribution(items)
  await repos.contracts.update(id, { status: 'submitted', submittedAt: ctx.now().toISOString(), submittedBy: ctx.actor.id })
  await repos.competitions.updateCompetition(c.competition.id, { status: 'contracted' })
  return { status: 'submitted' as const, pctService: dist.pctService.toFixed(6) }
}

/**
 * Cria no UAU o contrato da solicitação concluída, com o vínculo de cada IP dos itens, e guarda o
 * número do contrato. Uma vez só: com o número gravado o envio é recusado (não duplica no UAU).
 */
/**
 * Vínculos de planejamento: com o QC em rascunho, Suprimentos (contract.manage) ou o Planejamento;
 * depois do envio do QC à aprovação, só o Planejamento (contract.planning), sem travar o fluxo.
 */
function canEditPlanning(ctx: RequestContext, workId: string, revisionStatus: string | undefined) {
  return can(ctx.actor, 'contract.planning', workId) || (revisionStatus === 'draft' && can(ctx.actor, 'contract.manage', workId))
}

/** Aprovação do Planejamento: à parte do fluxo do QC, a qualquer momento antes de o contrato ir ao UAU */
function canApprovePlanning(ctx: RequestContext, c: ContractData) {
  return can(ctx.actor, 'contract.planning', c.work.id) && c.status !== 'cancelled' && !c.erpContractId && !c.planningApproval
}

export async function approveContractPlanning(repos: Repositories, ctx: RequestContext, id: string) {
  const c = await loadContract(repos, ctx, id)
  if (!can(ctx.actor, 'contract.planning', c.work.id)) throw new AppError('FORBIDDEN', 'Só o Planejamento aprova os vínculos de planejamento.', 403)
  if (c.status === 'cancelled') throw new DomainError('CONTRACT_CANCELLED', 'Solicitação cancelada não pode ser aprovada.')
  if (c.erpContractId) throw new DomainError('CONTRACT_ALREADY_IN_ERP', `Este contrato já está no UAU (nº ${c.erpContractId}).`)
  await repos.contracts.approvePlanning(id, ctx.actor.id)
}

/** Quem decidiu a última etapa aprovada do QC de origem. */
export async function isLastApprover(repos: Repositories, ctx: RequestContext, c: ContractData) {
  const approved = (await repos.approvals.listForRevision(c.revision.id)).filter((a) => a.status === 'approved')
  const last = approved.sort((a, b) => b.stepOrder - a.stepOrder)[0]
  return !!last && last.decidedById === ctx.actor.id
}

/** Envia ao UAU quem gerencia contratos ou o último aprovador do QC (decisão provisória de 2026-12-14). */
export async function canSendToErp(repos: Repositories, ctx: RequestContext, c: ContractData) {
  if (c.status !== 'submitted' || (c.erpContractId && !(await erpPending(repos, c)))) return false
  if (!c.erpContractId && !c.planningApproval) return false
  return can(ctx.actor, 'contract.manage', c.work.id) || isLastApprover(repos, ctx, c)
}

/**
 * Passos gravados no UAU depois do contrato, em erp_advance_orders: anexos ("anexos:3"). Envios
 * antigos (até a v48) também guardam o pedido de adiantamento ("material:123", "servico:456").
 */
type ErpSteps = Partial<Record<'material' | 'service' | 'attachments', string>>
export function erpSteps(text: string | null): ErpSteps {
  const out: ErpSteps = {}
  for (const [k, n] of (text ?? '').split(',').map((p) => p.split(':'))) {
    if (n) out[k === 'servico' ? 'service' : k === 'anexos' ? 'attachments' : 'material'] = n
  }
  return out
}
const formatSteps = (o: ErpSteps) =>
  [o.material && `material:${o.material}`, o.service && `servico:${o.service}`, o.attachments && `anexos:${o.attachments}`].filter(Boolean).join(',')

/**
 * Anexos da concorrência que vão ao UAU (contrato e AP): os dos contratados e os gerais.
 * Proposta de outro fornecedor, ou sem fornecedor informado, fica de fora. Do mais antigo ao mais novo
 * (a numeração de nome repetido no UAU segue a ordem).
 */
export async function competitionAttachments(repos: Repositories, workId: string, competitionId: string, contracted: string[]) {
  const qc = await repos.attachments.list({ workId, entityType: 'competition', entityId: competitionId })
  // O vínculo do anexo é com o fornecedor de uma revisão; a proposta pode ser de uma revisão anterior
  const supplierOf = await repos.competitions.supplierIds(qc.flatMap((a) => a.competitionSupplierId ?? []))
  return qc
    .filter((a) =>
      a.competitionSupplierId
        ? contracted.includes(supplierOf.get(a.competitionSupplierId) ?? '')
        : a.category !== 'proposal' && a.category !== 'supplier_document',
    )
    .sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt))
}

async function contractAttachments(repos: Repositories, c: ContractData) {
  const [own, qc] = await Promise.all([
    repos.attachments.list({ workId: c.work.id, entityType: 'contract_request', entityId: c.id }),
    competitionAttachments(repos, c.work.id, c.competition.id, [c.supplier, ...c.otherSuppliers].map((s) => s.id)),
  ])
  return [...own, ...qc].sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt))
}

/**
 * Contrato já no UAU com anexos a enviar (o PDF do fluxo de aprovação vai em todo contrato; anexo novo
 * na concorrência ou na solicitação depois do envio também conta).
 */
async function erpPending(repos: Repositories, c: ContractData) {
  const done = erpSteps(c.erpAdvanceOrders)
  return !done.attachments || (await contractAttachments(repos, c)).length + 1 > Number(done.attachments)
}

/**
 * Cria o contrato no UAU (com o adiantamento no campo de adiantamento do contrato: permite parcial e
 * limite em R$) e anexa os arquivos da concorrência e da solicitação. Cada passo gravado fica salvo na hora: se o UAU
 * recusar no meio, o próximo envio continua de onde parou.
 */
export async function sendContractToErp(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string) {
  const c = await loadContract(repos, ctx, id)
  if (!can(ctx.actor, 'contract.manage', c.work.id) && !(await isLastApprover(repos, ctx, c))) {
    throw new AppError('FORBIDDEN', 'Só quem gerencia contratos ou o último aprovador do QC envia ao UAU.', 403)
  }
  if (c.erpContractId && !(await erpPending(repos, c))) throw new DomainError('CONTRACT_ALREADY_IN_ERP', `Este contrato já foi enviado ao UAU (nº ${c.erpContractId}).`)
  assertStatus(c, ['submitted'], 'Só a solicitação concluída pode ser enviada ao UAU.')
  if (!c.erpContractId && !c.planningApproval) {
    throw new DomainError('CONTRACT_PLANNING_PENDING', 'Falta a aprovação do Planejamento nos vínculos de planejamento: sem ela o contrato não vai ao UAU.')
  }
  const [company, work] = (c.work.erpId ?? '').split(':')
  const problems = [
    !(company && work) && `A obra ${c.work.code} não tem a chave do UAU (empresa e obra).`,
    (c.supplier.isPlaceholder || !/^\d+$/.test(c.supplier.erpId ?? '')) && `O fornecedor ${c.supplier.legalName} não tem o código de pessoa do UAU.`,
    ...c.items.filter((i) => !kindOf(i.code)).map((i) => `O item ${i.code} não é serviço (IS) nem material (IM).`),
  ].filter((m): m is string => !!m)
  if (problems.length) throw new AppError('CONTRACT_ERP_INVALID', `Não dá para enviar ao UAU: ${problems.join(' ')}`, 422)

  // A retenção é a do mapa da revisão: solicitação antiga podia ter outra, editada nela
  const qcItems = (await repos.competitions.getData(c.competition.id, c.revision.id))?.items ?? []
  // Com % de material, a parte de material sai dos itens e vai numa linha IM07922 (contratos globais)
  const items = withGlobalMaterialLine(c.items.map((i) => ({
    code: i.code,
    description: i.description,
    kind: kindOf(i.code)!,
    unit: i.unit,
    quantity: i.quantity,
    unitPrice: i.unitPrice,
    totalPrice: i.totalPrice,
    pctMaterial: i.pctMaterial,
    pctRetention: qcItems.find((q) => q.id === i.competitionItemId)?.pctRetention ?? i.pctRetention,
    links: i.allocations.filter((a) => a.packageCode && Decimal.from(a.amount).gt(0)).map((a) => ({ planningCode: a.packageCode!, amount: a.amount })),
  })))
  // Com linha de material, o adiantamento do contrato é o valor dela; sem ela, vale o digitado na solicitação
  const materialLine = items.length > c.items.length ? items.at(-1)! : null
  let erpContractId = c.erpContractId
  if (!erpContractId) {
    erpContractId = (
      await erp.pushContract({
        contractRequestId: c.id,
        company: company!,
        work: work!,
        supplierCode: c.supplier.erpId!,
        multipleSuppliers: c.otherSuppliers.length > 0,
        contractTypeCode: c.contractType.code,
        object: `${c.competition.code} · ${c.competition.title}`.slice(0, 250),
        startOn: c.startOn,
        endOn: c.endOn,
        advanceAmount: materialLine?.unitPrice ?? c.advanceAmount,
        items,
      })
    ).erpContractId
    await repos.contracts.update(id, { erpContractId, sentToErpAt: ctx.now().toISOString() })
  }
  const done = erpSteps(c.erpAdvanceOrders)
  const attachments = await contractAttachments(repos, c)
  if (!done.attachments || attachments.length + 1 > Number(done.attachments)) {
    // Todo contrato leva a imagem do fluxo de aprovação do QC, com aprovadores e comentários. O que já
    // está no contrato no UAU (mesmo nome) não vai de novo.
    const flow = await approvalFlowPdf(c, await repos.approvals.listForRevision(c.revision.id), ctx.now().toISOString(), erpContractId)
    const files = [
      ...attachments.map((a) => ({ fileName: a.fileName, read: () => repos.storage.read(a.storagePath) })),
      { fileName: `Fluxo de aprovação - ${c.competition.code}.pdf`, read: async () => flow },
    ]
    await erp.pushAttachments({ company: company!, work: work!, erpContractId, title: c.competition.title, files })
    done.attachments = String(files.length)
    await repos.contracts.update(id, { erpAdvanceOrders: formatSteps(done) })
  }
  return { erpContractId }
}

/** Serviço (IS…) ou material (IM…), como o UAU pede no item */
function kindOf(code: string): 'service' | 'material' | null {
  return /^IS/i.test(code) ? 'service' : /^IM/i.test(code) ? 'material' : null
}

export async function cancelContractRequest(repos: Repositories, ctx: RequestContext, id: string, reason: string) {
  const c = await loadContract(repos, ctx, id, 'contract.manage')
  assertStatus(c, ['draft', 'submitted'], 'Somente solicitações em rascunho ou concluídas podem ser canceladas.')
  await repos.contracts.update(id, { status: 'cancelled', cancelReason: reason })
  const others = (await repos.contracts.list({ competitionId: c.competition.id })).filter((x) => x.id !== id && x.status !== 'cancelled' && x.status !== 'draft')
  if (c.status === 'submitted' && !others.length) {
    // Sem contrato, a concorrência volta a refletir a revisão corrente
    const comp = await repos.competitions.getData(c.competition.id)
    const rev = comp?.revision.status
    const status = rev === 'approved' ? 'approved' : rev === 'in_approval' ? 'in_approval' : 'open'
    await repos.competitions.updateCompetition(c.competition.id, { status })
  }
  return { status: 'cancelled' as const }
}

// ----------------------------------------------------------------------------- vínculos de planejamento
/**
 * Vínculos (IP · Qtd) de um item, editados pelo Planejamento depois do envio do QC (também com o
 * contrato concluído). A soma fecha com a quantidade do item; IP repetido é somado. As referências
 * do item não mudam.
 */
export async function setContractItemAllocations(
  repos: Repositories,
  ctx: RequestContext,
  id: string,
  itemId: string,
  allocations: { packageCode: string; quantity: string }[],
) {
  const c = await loadContract(repos, ctx, id)
  if (!canEditPlanning(ctx, c.work.id, (await repos.competitions.getRevisionRef(c.revision.id))?.status)) {
    throw new AppError('FORBIDDEN', 'Depois do envio do QC à aprovação, só o Planejamento altera os vínculos de planejamento.', 403)
  }
  assertStatus(c, ['draft', 'submitted', 'sent_to_erp', 'signed'], 'Solicitação cancelada não pode ser alterada.')
  const item = c.items.find((i) => i.id === itemId)
  if (!item) throw notFound('Item do contrato')
  const merged = new Map<string, Decimal>()
  for (const a of allocations) {
    const q = Decimal.from(a.quantity)
    if (q.isNegative()) throw new DomainError('ALLOCATION_NEGATIVE', 'A quantidade do vínculo não pode ser negativa.')
    if (q.isZero()) continue
    const code = a.packageCode.trim()
    merged.set(code, (merged.get(code) ?? Decimal.ZERO).plus(q))
  }
  if (!merged.size) throw new DomainError('ALLOCATION_EMPTY', 'Informe ao menos um vínculo de planejamento.')
  const sum = Decimal.sum([...merged.values()])
  if (!sum.eq(item.quantity)) {
    throw new DomainError('ALLOCATION_SUM', `A soma dos vínculos (${sum.toFixed()}) precisa fechar com a quantidade do item (${Decimal.from(item.quantity).toFixed()}).`)
  }
  await repos.contracts.setAllocations(id, itemId, [...merged].map(([packageCode, q]) => ({ packageCode, quantity: q.toDb() })))
}
