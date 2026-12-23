/**
 * Visão por obra: o orçamento geral da obra e o quanto as concorrências o consomem.
 */
import type { BudgetImportInput, BudgetLineDTO, BudgetLineUsageDTO, BudgetStructureDTO, CreateWorkInput, PlanningCodeDTO, SetBudgetGroupNameInput, SetLinePlanningInput, WorkCompetitionDTO, WorkDTO, WorkListDTO, WorkMaterialDTO, WorkOverviewDTO } from '../../../shared/contracts'
import { Decimal } from '../../../shared/domain/decimal'
import { summarizeWork } from '../../../shared/domain/work/overview'
import { agreementCode, agreementKey } from '../../../shared/domain/payment/agreement'
import { paymentCode } from '../../../shared/domain/payment/payment'
import { mappingResolver, nameGroups } from '../../../shared/domain/budget/mappings'
import { AppError, can, notFound, requireDev, requirePermission, type RequestContext } from '../context'
import type { BudgetSheetKey } from '../../../shared/domain/budget/budget-sheet'
import type { BudgetImportSource, Repositories } from '../ports'
import type { ERPProvider, ErpWorkMaterial } from '../../infrastructure/erp/erp-provider'

async function competitionsOf(repos: Repositories, ctx: RequestContext, workId: string): Promise<WorkCompetitionDTO[]> {
  if (!can(ctx.actor, 'competition.read', workId)) return []
  const [list, commitments, addenda] = await Promise.all([
    repos.competitions.list({ workId }),
    repos.competitions.workCommitments(workId),
    repos.contracts.approvedAddendaTotals(workId),
  ])
  return list
    .filter((c) => c.status !== 'cancelled')
    .map((c) => {
      const eff = commitments.competitions.find((x) => x.competitionId === c.id)
      const category = eff?.category ?? 'quoting'
      // Aditivos aprovados somam ao contratado da concorrência
      const extra = category === 'contracted' ? (addenda.find((a) => a.competitionId === c.id)?.total ?? '0') : '0'
      return {
        ...c,
        effectiveRevisionNumber: eff?.revisionNumber ?? c.revisionNumber,
        category,
        committedTotal: Decimal.from(eff?.awardedTotal ?? '0').plus(extra).toDb(),
      }
    })
}

/**
 * Lista de obras com o resumo de consumo do orçamento (tela inicial). As arquivadas ficam fora;
 * `archived: true` lista só elas (quem gerencia obras).
 */
export async function listWorksWithSummary(repos: Repositories, ctx: RequestContext, opts: { archived?: boolean } = {}): Promise<WorkDTO[]> {
  if (opts.archived) requirePermission(ctx, 'work.manage')
  const works = (await repos.catalog.listWorks()).filter((w) => can(ctx.actor, 'work.read', w.id) && !!w.archivedAt === !!opts.archived)
  return Promise.all(
    works.map(async (w) => ({
      ...w,
      summary: summarizeWork(w.currentBudgetTotal ?? '0', await competitionsOf(repos, ctx, w.id)),
    })),
  )
}

export async function getWorkOverview(repos: Repositories, ctx: RequestContext, workId: string): Promise<WorkOverviewDTO> {
  requirePermission(ctx, 'work.read', workId)
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  const competitions = await competitionsOf(repos, ctx, workId)
  const [packages, commitments] = await Promise.all([
    work.currentBudgetId && can(ctx.actor, 'budget.read', workId) ? repos.catalog.listPackages(work.currentBudgetId) : Promise.resolve([]),
    repos.competitions.workCommitments(workId),
  ])
  return {
    work,
    budgetTotal: work.currentBudgetTotal ?? '0.0000',
    packages,
    competitions,
    links: commitments.links.filter((l) => competitions.some((c) => c.id === l.competitionId)),
  }
}

// ----------------------------------------------------------------------------- orçamento da obra
/**
 * Linhas do orçamento vigente com o que já está comprometido em concorrências (linha a linha).
 * Filtros opcionais: IPs e texto (código/descrição/EAP).
 */
/** Cadastro manual de obra; o orçamento vem depois pela importação do Excel. */
export async function createWork(repos: Repositories, ctx: RequestContext, input: CreateWorkInput) {
  requirePermission(ctx, 'work.manage')
  const id = await repos.catalog.createWork(input, ctx.actor.id)
  return { id }
}

/**
 * Estrutura do orçamento vigente (grupos "Item" e composições), na ordem da EAP. Itens com o nome
 * genérico do SharePoint ("Item 02") ganham o nome do de-para; o nome dado na obra vale sobre ele.
 */
export async function getBudgetStructure(repos: Repositories, ctx: RequestContext, workId: string): Promise<BudgetStructureDTO | null> {
  requirePermission(ctx, 'budget.read', workId)
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  return work.currentBudgetId ? namedBudgetStructure(repos, work.currentBudgetId) : null
}

/** Estrutura de uma versão do orçamento com os nomes do de-para (sem conferir permissão) */
export async function namedBudgetStructure(repos: Repositories, budgetId: string): Promise<BudgetStructureDTO> {
  const [structure, mappings] = await Promise.all([repos.catalog.getBudgetStructure(budgetId), repos.budgetMappings.list()])
  return { ...structure, groups: nameGroups(structure.groups, mappingResolver(mappings)) }
}

export async function listBudgetLinesUsage(
  repos: Repositories,
  ctx: RequestContext,
  workId: string,
  filter: { packages?: string[]; search?: string; excludeCompetitionId?: string },
): Promise<BudgetLineUsageDTO[]> {
  requirePermission(ctx, 'budget.read', workId)
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  if (!work.currentBudgetId) return []
  const [lines, commitments, comps, payments, allAgreements] = await Promise.all([
    repos.catalog.listBudgetLines(work.currentBudgetId, filter.packages?.length ? filter.packages : undefined),
    repos.competitions.workCommitments(workId),
    repos.competitions.list({ workId }),
    repos.payments.list({ workId }),
    repos.agreements.list(workId),
  ])
  const q = filter.search?.trim().toLowerCase()
  const codeOf = new Map(comps.map((c) => [c.id, c.code]))
  const links = commitments.links.filter((l) => l.competitionId !== filter.excludeCompetitionId)
  // Gerador de Processos: o valor do item consome a linha (rascunho também, para o saldo não enganar)
  const paid = payments.filter((p) => p.status !== 'cancelled' && p.status !== 'rejected' && p.id !== filter.excludeCompetitionId && (!p.competitionId || p.competitionId !== filter.excludeCompetitionId) && (!p.agreementId || p.agreementId !== filter.excludeCompetitionId))
  const agreements = allAgreements.filter((a) => a.id !== filter.excludeCompetitionId)
  // GP de um QC ou acordo gasta a verba que ele já puxou da linha; só o que passa dela consome de novo
  const covered = new Map<string, Decimal>()
  for (const l of links) covered.set(`${l.competitionId}|${l.lineKey}`, (covered.get(`${l.competitionId}|${l.lineKey}`) ?? Decimal.ZERO).plus(l.budgetValue))
  for (const a of agreements) {
    codeOf.set(a.id, agreementCode(a.number))
    for (const i of a.items) covered.set(`${a.id}|${agreementKey(i.agreementCode, i.lineKey)}`, Decimal.from(i.amount))
  }
  return lines
    .filter((l) => !q || `${l.code} ${l.description} ${l.activityWbs} ${l.activityDescription} ${l.packageCode ?? ''}`.toLowerCase().includes(q))
    .map((l) => {
      const usage: BudgetLineUsageDTO['usage'] = links
        .filter((c) => c.lineKey === l.lineKey)
        .map((c) => ({
          competitionId: c.competitionId,
          competitionCode: codeOf.get(c.competitionId) ?? '—',
          category: c.category,
          quantity: c.quantity,
          share: c.share,
          budgetValue: c.budgetValue,
        }))
      const lineTotal = Decimal.from(l.total)
      const inLine = (amount: Decimal) => ({
        quantity: Decimal.from(l.unitCost).isPositive() ? amount.div(l.unitCost, 4).toDb() : '0',
        share: lineTotal.isPositive() ? amount.div(lineTotal, 6).toFixed(6) : '0',
        budgetValue: amount.toDb(),
      })
      for (const a of agreements) {
        for (const i of a.items.filter((x) => x.lineKey === l.lineKey)) {
          usage.push({ competitionId: a.id, competitionCode: agreementCode(a.number), category: 'agreement', ...inLine(Decimal.from(i.amount)) })
        }
      }
      for (const p of paid) {
        for (const i of p.items.filter((x) => x.lineKey === l.lineKey)) {
          const source = p.competitionId ?? p.agreementId
          const key = `${source}|${p.agreementId ? agreementKey(i.code, l.lineKey) : l.lineKey}`
          const left = covered.get(key) ?? Decimal.ZERO
          const amount = Decimal.max(Decimal.ZERO, Decimal.from(i.amount).minus(left))
          if (covered.has(key)) covered.set(key, Decimal.max(Decimal.ZERO, left.minus(i.amount)))
          // Esse GP aparece na linha mesmo sem consumir de novo: a verba dele já está comprometida pelo QC ou acordo
          const fromQc = covered.has(key) ? { code: codeOf.get(source!) ?? '—', amount: i.amount } : undefined
          usage.push({
            competitionId: p.id,
            competitionCode: paymentCode(p.number),
            category: 'payment' as const,
            ...inLine(amount),
            ...(fromQc && { fromQc }),
          })
        }
      }
      const committed = Decimal.sum(usage.map((u) => u.quantity))
      const share = Decimal.sum(usage.map((u) => u.share))
      return {
        ...l,
        usage,
        committedQuantity: committed.toDb(),
        balanceQuantity: Decimal.from(l.quantity).minus(committed).toDb(),
        committedShare: share.toFixed(6),
        balanceShare: Decimal.from(1).minus(share).toFixed(6),
        committedValue: Decimal.sum(usage.map((u) => u.budgetValue)).toDb(),
      }
    })
}

/**
 * Importa o orçamento da obra a partir do Excel (estrutura já interpretada por
 * shared/domain/budget/excel-import.ts e validada pelo Zod). Cria uma nova versão vigente;
 * versões anteriores e QCs existentes permanecem intactos (vínculos rastreados pela chave da linha).
 */
export async function importBudget(repos: Repositories, ctx: RequestContext, workId: string, input: BudgetImportInput) {
  requirePermission(ctx, 'budget.import', workId)
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  return saveBudgetVersion(repos, ctx, workId, input, { provider: 'excel', integrationId: input.fileName })
}

/** Consistência mínima da estrutura (o cliente pode ter sido adulterado; a planilha pode ter falhas). */
export function assertConsistentBudget(input: BudgetImportInput) {
  const keys = new Set<string>()
  for (const l of input.lines) {
    if (keys.has(l.lineKey)) throw new AppError('IMPORT_DUPLICATED_LINE', `Chave de linha duplicada: ${l.lineKey}`, 422)
    keys.add(l.lineKey)
  }
  const materialCodes = new Set(input.materials.map((m) => m.code))
  const missing = input.lines.find((l) => !materialCodes.has(l.materialCode))
  if (missing) throw new AppError('IMPORT_MATERIAL', `Insumo ${missing.materialCode} sem cadastro no arquivo.`, 422)
  const activities = new Set(input.activities.map((a) => a.wbs))
  const orphan = input.lines.find((l) => !activities.has(l.activityWbs))
  if (orphan) throw new AppError('IMPORT_ACTIVITY', `Linha ${orphan.sourceRow}: composição ${orphan.activityWbs} inexistente.`, 422)
}

/**
 * Grava uma nova versão vigente do orçamento (Excel ou SharePoint) e registra o
 * integration_log. Quem chama já conferiu a permissão e a obra.
 */
export async function saveBudgetVersion(
  repos: Repositories,
  ctx: RequestContext,
  workId: string,
  input: BudgetImportInput,
  opts: { provider: BudgetImportSource; integrationId: string; sheet?: BudgetSheetKey },
) {
  assertConsistentBudget(input)
  const logId = await repos.integrationLogs.start({
    correlationId: ctx.correlationId, provider: opts.provider, operation: 'importBudget', direction: 'inbound', triggeredBy: ctx.actor.id, integrationId: opts.integrationId,
  })
  try {
    const r = await repos.budgetWriter.importBudget(workId, input, { actorId: ctx.actor.id, source: opts.provider, sheet: opts.sheet })
    const total = Decimal.sum(input.lines.map((l) => l.total))
    await repos.integrationLogs.finish(logId, {
      status: 'success', recordsProcessed: r.lines, recordsFailed: 0,
      message: `Orçamento v${r.version} importado de ${input.fileName} (${r.lines} linhas)`,
      payloadSummary: { workId, fileName: input.fileName, sheet: input.sheetName, version: r.version, total: total.toDb(), ...(opts.sheet ? { key: opts.sheet } : {}) },
    })
    return { ...r, total: total.toDb() }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await repos.integrationLogs.finish(logId, { status: 'error', recordsProcessed: 0, recordsFailed: input.lines.length, message })
    throw err
  }
}

// ----------------------------------------------------------------------------- IPs e insumos da obra
async function loadWork(repos: Repositories, ctx: RequestContext, workId: string, permission: 'budget.read' | 'budget.import' | 'work.manage' = 'budget.read') {
  requirePermission(ctx, permission, workId)
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  return work
}

/**
 * Lista por obra vinda dos insumos do orçamento da obra na UAU (Orcamento/ConsultarInsumosPorChave).
 * Sem chave da obra na UAU, sem provider ou com a UAU fora do ar, a lista sai das linhas do
 * orçamento importado (um item por código) e o motivo vai em `warning`.
 */
async function workList<T extends { code: string }>(
  repos: Repositories,
  erp: ERPProvider,
  ctx: RequestContext,
  workId: string,
  fromUau: (items: ErpWorkMaterial[]) => T[],
  fromLine: (line: BudgetLineDTO) => T[],
): Promise<WorkListDTO<T>> {
  const work = await loadWork(repos, ctx, workId)
  let warning: string | null = null
  if (erp.listWorkMaterials) {
    if (!work.uau?.budget) warning = 'A obra não tem empresa, obra e orçamento da UAU: a lista vem do orçamento importado.'
    else {
      try {
        return { source: 'uau', warning: null, items: fromUau(await erp.listWorkMaterials({ company: work.uau.company, work: work.uau.work, budget: work.uau.budget })) }
      } catch (err) {
        warning = `Não foi possível consultar a UAU (${(err as Error).message}). A lista vem do orçamento importado.`
      }
    }
  }
  const lines = work.currentBudgetId ? await repos.catalog.listBudgetLines(work.currentBudgetId) : []
  const byCode = new Map<string, T>()
  for (const item of lines.flatMap(fromLine)) if (!byCode.has(item.code)) byCode.set(item.code, item)
  return { source: 'budget', warning, items: [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code)) }
}

/** IPs ativos do cadastro sincronizado da UAU (centenas: lê em páginas até o fim) */
export async function catalogPlanningCodes(repos: Repositories): Promise<PlanningCodeDTO[]> {
  const ips: PlanningCodeDTO[] = []
  for (let offset = 0, total = 1; offset < total; offset += 2000) {
    const page = await repos.catalog.listMaterials({ type: 'ip', offset, limit: 2000 })
    total = page.total
    ips.push(...page.items.filter((m) => m.active).map(({ code, description }) => ({ code, description })))
  }
  return ips
}

/**
 * Vínculos de planejamento (IPs) para escolher: todos os IPs do cadastro sincronizado da UAU.
 * Sem cadastro sincronizado, os IPs do orçamento da obra (UAU ou orçamento importado).
 */
export async function listPlanningCodes(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string): Promise<WorkListDTO<PlanningCodeDTO>> {
  await loadWork(repos, ctx, workId)
  const ips = await catalogPlanningCodes(repos)
  if (ips.length) return { source: 'catalog', warning: null, items: ips }
  const isIp = (code: string | null): code is string => !!code?.startsWith('IP')
  const list = await workList(
    repos, erp, ctx, workId,
    (items) => items.filter((m) => isIp(m.code)).map((m) => ({ code: m.code, description: m.description })),
    (l) => [
      ...(isIp(l.code) ? [{ code: l.code, description: l.description }] : []),
      ...(isIp(l.packageCode) ? [{ code: l.packageCode, description: l.packageDescription ?? l.packageCode }] : []),
    ],
  )
  const hint = 'Para ver todos os IPs, sincronize os insumos da UAU em Integração ERP.'
  return { ...list, warning: list.warning ? `${list.warning} ${hint}` : hint }
}

/** Insumos da obra para criar insumos no mapa. */
export function listWorkMaterials(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string): Promise<WorkListDTO<WorkMaterialDTO>> {
  return workList(repos, erp, ctx, workId, (items) => items, (l) => [{ code: l.code, description: l.description, unit: l.unit }])
}

/** IP escolhido à mão para uma linha do orçamento (pela chave da linha); vale também nos QCs em rascunho. */
export async function setLinePlanning(repos: Repositories, ctx: RequestContext, workId: string, input: SetLinePlanningInput) {
  await loadWork(repos, ctx, workId, 'budget.import')
  const effective = await repos.catalog.setLinePlanning(workId, [...new Set(input.lineKeys)], input.code ? { code: input.code, description: input.description ?? null } : null)
  if (!effective) throw new AppError('LINE_NOT_FOUND', 'Linha do orçamento não encontrada.', 404)
  await repos.competitions.setDraftLinksPlanning(workId, effective)
  return { changed: effective.length }
}

/** Nome de um Item da EAP do orçamento na obra (vale sobre o nome do de-para). */
export async function setBudgetGroupName(repos: Repositories, ctx: RequestContext, workId: string, input: SetBudgetGroupNameInput) {
  await loadWork(repos, ctx, workId, 'budget.import')
  if (!(await repos.catalog.setBudgetGroupName(workId, input.wbs, input.description))) {
    throw new AppError('GROUP_NOT_FOUND', `Item ${input.wbs} não encontrado no orçamento vigente.`, 404)
  }
  return { ok: true }
}

/**
 * Exclui a obra de vez (só o dev), com orçamentos, concorrências, contratos, aditivos e
 * anexos. Para confirmar, o número da obra precisa ser digitado. Não há como desfazer: fica só o
 * registro da exclusão na auditoria.
 */
export async function deleteWork(repos: Repositories, ctx: RequestContext, workId: string, confirmCode: string) {
  requireDev(ctx)
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  if (confirmCode.trim() !== work.code) throw new AppError('CONFIRM_CODE', `Digite o número da obra (${work.code}) para confirmar a exclusão.`, 422)
  return purgeWorkData(repos, ctx, workId, { keepWork: false })
}

/** Apaga os dados (e os arquivos dos anexos) da obra; com `keepWork`, só concorrências e contratos. */
export async function purgeWorkData(repos: Repositories, ctx: RequestContext, workId: string, opts: { keepWork: boolean }) {
  const files = (await repos.attachments.list({ workId })).map((a) => a.storagePath)
  const result = await repos.catalog.purgeWork(workId, ctx.actor.id, opts)
  // Arquivos depois do banco: se algum falhar, sobra só o binário órfão, nunca um anexo sem arquivo
  await Promise.allSettled(files.map((path) => repos.storage.remove(path)))
  return { ...result, attachments: files.length }
}

/** Arquiva (ou desarquiva) a obra: sai das listas, nada é apagado. Só quem gerencia obras. */
export async function setWorkArchived(repos: Repositories, ctx: RequestContext, workId: string, archived: boolean) {
  await loadWork(repos, ctx, workId, 'work.manage')
  await repos.catalog.setWorkArchived(workId, archived, ctx.actor.id)
  return { archived }
}
