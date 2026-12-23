/**
 * Camada HTTP (controllers finos). Converte Request → caso de uso → Response.
 * Uma única Vercel Function (api/router.ts) atende todas as rotas /api/*.
 */
import { z, ZodError, type ZodTypeAny } from 'zod'
import {
  DEV_ENTITIES,
  devActionSchema,
  addExternalSupplierSchema,
  addSupplierSchema,
  createCompetitionSchema,
  createWorkSchema,
  createWorkFromUauSchema,
  refreshSheetBudgetSchema,
  indirectImportSchema,
  setItemMappingSchema,
  setIndirectMappingSchema,
  createRevisionSchema,
  decideApprovalSchema,
  erpSyncSchema,
  overrideSchema,
  addLinesSchema,
  budgetImportSchema,
  setReferenceLinesSchema,
  addQcItemSchema,
  setItemReferencesSchema,
  setLinePlanningSchema,
  setBudgetGroupNameSchema,
  archiveWorkSchema,
  deleteWorkSchema,
  runSimulationSchema,
  materialQuerySchema,
  updateItemSchema,
  updateRevisionSchema,
  submitRevisionSchema,
  createRoleSchema,
  updateSupplierTermsSchema,
  upsertPricesSchema,
  cancelContractSchema,
  createContractRequestSchema,
  createQcPaymentSchema,
  decideAddendumSchema,
  saveAddendumSchema,
  updateContractItemSchema,
  contractItemAllocationsSchema,
  updateContractRequestSchema,
  ATTACHMENT_ENTITIES,
  confirmUploadSchema,
  requestUploadSchema,
  type ApiErrorBody,
  saveOutOfScopeSchema,
  saveMeasurementSchema,
  sendMeasurementSchema,
  sendPaymentSchema,
  saveAgreementSchema,
  saveStructureSchema,
  savePaymentSchema,
  saveApprovalFlowSchema,
  saveDirectorSchema,
  saveUserAccessSchema,
  saveRolePermissionsSchema,
  createQuoteInviteSchema,
  quoteDeadlineSchema,
  saveBackupSettingsSchema,
} from '../../shared/contracts'
import { AppError, isGlobalAdmin, requireGlobalAdmin, toAppError, type RequestContext } from '../application/context'
import type { Repositories } from '../application/ports'
import * as notices from '../application/notifications'
import * as dev from '../application/use-cases/dev'
import * as backup from '../application/use-cases/backup'
import { getBackupDrive } from '../infrastructure/backup-drive'
import * as access from '../application/use-cases/access'
import * as addenda from '../application/use-cases/addenda'
import * as attachments from '../application/use-cases/attachments'
import * as budgetMappings from '../application/use-cases/budget-mappings'
import * as outOfScope from '../application/use-cases/out-of-scope'
import * as approvalFlows from '../application/use-cases/approval-flows'
import * as catalog from '../application/use-cases/catalog'
import * as contracts from '../application/use-cases/contracts'
import * as inbox from '../application/use-cases/inbox'
import * as measurements from '../application/use-cases/measurements'
import * as agreements from '../application/use-cases/agreements'
import * as structures from '../application/use-cases/structures'
import * as paymentOrders from '../application/use-cases/payment-orders'
import * as payments from '../application/use-cases/payments'
import * as qcPayments from '../application/use-cases/qc-payments'
import * as simulation from '../application/use-cases/simulation'
import * as qc from '../application/use-cases/competitions'
import * as works from '../application/use-cases/works'
import * as quotes from '../application/use-cases/quotes'
import { demoOutbox, getMailer } from '../infrastructure/email/mailer'
import { appUrl } from './app-url'
import { handleQuotePortal } from './quote-portal'
import * as workSetup from '../application/use-cases/work-setup'
import { syncFromErp } from '../application/use-cases/erp-sync'
import { getBudgetSheetSource, rememberOidcToken } from '../infrastructure/budget-sheet'
import { getErpProvider } from '../infrastructure/erp'
import { envValue } from '../infrastructure/env'
import { handleDevStorage } from '../infrastructure/memory/memory-attachments'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { dataSource, openSession, openSystemRepos } from '../infrastructure/repositories'

type Params = Record<string, string>
type Handler = (a: {
  req: Request
  url: URL
  params: Params
  repos: Repositories
  /** Sem as regras de acesso por linha: só para casos de uso restritos ao administrador global e para os avisos por e-mail */
  elevated: () => Repositories
  ctx: RequestContext
  body: () => Promise<unknown>
}) => Promise<unknown>

interface Route {
  method: string
  pattern: RegExp
  keys: string[]
  handler: Handler
  status?: number
}

const routes: Route[] = []
function route(method: string, path: string, handler: Handler, status = 200) {
  const keys: string[] = []
  const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$')
  routes.push({ method, pattern, keys, handler, status })
}

const parse = <S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> => schema.parse(data)
const uuidParam = z.string().uuid()
const contractNumberParam = z.coerce.number().int().positive()

/** Avisa por e-mail depois da operação gravada (ver notifications.ts); não derruba a resposta */
const notify = (r: Pick<Parameters<Handler>[0], 'req' | 'elevated' | 'ctx'>, build: Parameters<typeof notices.deliver>[1]) =>
  notices.deliver(() => ({ repos: r.elevated(), mailer: getMailer(), baseUrl: appUrl(r.req), actor: r.ctx.actor }), build)

// ----------------------------------------------------------------------------- rotas
// supplierSignupUrl: app de cadastro de fornecedores (botão "Solicitar cadastro"); vale o nome com ou sem VITE_
route('GET', '/me', async ({ ctx }) => ({
  user: catalog.me(ctx),
  dataSource: dataSource(),
  supplierSignupUrl: envValue('SUPPLIER_SIGNUP_URL') ?? envValue('VITE_SUPPLIER_SIGNUP_URL'),
}))
route('GET', '/works', async ({ repos, ctx, url }) => works.listWorksWithSummary(repos, ctx, { archived: url.searchParams.get('arquivadas') === '1' }))
// Simulado (administrador global): a rota usa os repositórios sem as regras de acesso por linha,
// depois de o caso de uso conferir o administrador (ele decide todas as alçadas)
route('GET', '/works/:id/simulation', async ({ repos, ctx, params }) => simulation.listSimulation(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/works/:id/simulation/reset', async ({ elevated, ctx, params, body }) => {
  requireGlobalAdmin(ctx)
  return simulation.resetSimulation(elevated(), ctx, parse(uuidParam, params.id), parse(deleteWorkSchema, await body()).confirmCode)
})
route('POST', '/works/:id/simulation/run', async ({ elevated, ctx, params, body }) => {
  requireGlobalAdmin(ctx)
  return simulation.runScenario(elevated(), ctx, parse(uuidParam, params.id), parse(runSimulationSchema, await body()).scenario)
}, 201)
route('DELETE', '/works/:id', async ({ repos, ctx, params, body }) =>
  works.deleteWork(repos, ctx, parse(uuidParam, params.id), parse(deleteWorkSchema, await body()).confirmCode))
route('PUT', '/works/:id/archive', async ({ repos, ctx, params, body }) =>
  works.setWorkArchived(repos, ctx, parse(uuidParam, params.id), parse(archiveWorkSchema, await body()).archived))
route('GET', '/works/:id/budget-lines', async ({ repos, ctx, params, url }) =>
  works.listBudgetLinesUsage(repos, ctx, parse(uuidParam, params.id), {
    packages: url.searchParams.get('packages')?.split(',').filter(Boolean),
    search: url.searchParams.get('search') ?? undefined,
    excludeCompetitionId: url.searchParams.get('excludeCompetitionId') ?? undefined,
  }),
)
route('POST', '/works', async ({ repos, ctx, body }) => works.createWork(repos, ctx, parse(createWorkSchema, await body())), 201)
route('GET', '/works/:id/budget-structure', async ({ repos, ctx, params }) => works.getBudgetStructure(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/works/:id/budget-import', async ({ repos, ctx, params, body }) =>
  works.importBudget(repos, ctx, parse(uuidParam, params.id), parse(budgetImportSchema, await body())), 201)
// Nova obra pelo orçamento do SharePoint (aba BD_Orcamento) + nomes da UAU
route('GET', '/work-setup/options', async ({ repos, ctx }) => workSetup.listWorkSetupOptions(repos, getErpProvider(), getBudgetSheetSource(), ctx))
route('POST', '/works/from-uau', async ({ repos, ctx, body }) =>
  workSetup.createWorkFromUau(repos, getErpProvider(), getBudgetSheetSource(), ctx, parse(createWorkFromUauSchema, await body())), 201)
route('POST', '/works/:id/budget-sheet/refresh', async ({ repos, ctx, params, body }) =>
  workSetup.refreshSheetBudget(repos, getBudgetSheetSource(), ctx, parse(uuidParam, params.id), parse(refreshSheetBudgetSchema, await body())))
// Indireto aberto da obra (arquivo de custo indireto), aplicado sobre o orçamento do SharePoint
route('GET', '/works/:id/indirect', async ({ repos, ctx, params }) => workSetup.getWorkIndirect(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/works/:id/indirect', async ({ repos, ctx, params, body }) =>
  workSetup.importIndirect(repos, getBudgetSheetSource(), ctx, parse(uuidParam, params.id), parse(indirectImportSchema, await body())), 201)
// De-para do orçamento: nome e IP por Item da EAP, IP por insumo do indireto
route('GET', '/budget-mappings', async ({ repos, ctx }) => budgetMappings.getBudgetMappings(repos, ctx))
route('PUT', '/budget-mappings/items', async ({ repos, ctx, body }) => budgetMappings.setItemMapping(repos, ctx, parse(setItemMappingSchema, await body())))
route('PUT', '/budget-mappings/indirect', async ({ repos, ctx, body }) =>
  budgetMappings.setIndirectMapping(repos, ctx, parse(setIndirectMappingSchema, await body())))
// Custos fora de escopo da obra (itens não previstos no orçamento)
// Fluxos de aprovação e diretores (leitura: todos; gravação: administrador)
route('GET', '/approvals/inbox', async ({ repos, ctx }) => inbox.getApprovalInbox(repos, ctx))
route('GET', '/approval-config', async ({ repos, ctx }) => approvalFlows.getApprovalConfig(repos, ctx))
route('POST', '/approval-flows', async ({ repos, ctx, body }) => approvalFlows.saveApprovalFlow(repos, ctx, null, parse(saveApprovalFlowSchema, await body())), 201)
route('PUT', '/approval-flows/:id', async ({ repos, ctx, params, body }) =>
  approvalFlows.saveApprovalFlow(repos, ctx, parse(uuidParam, params.id), parse(saveApprovalFlowSchema, await body())))
route('DELETE', '/approval-flows/:id', async ({ repos, ctx, params }) => {
  await approvalFlows.deleteApprovalFlow(repos, ctx, parse(uuidParam, params.id))
  return { ok: true }
})
route('POST', '/approval-directors', async ({ repos, ctx, body }) => approvalFlows.saveDirector(repos, ctx, null, parse(saveDirectorSchema, await body())), 201)
route('PUT', '/approval-directors/:id', async ({ repos, ctx, params, body }) =>
  approvalFlows.saveDirector(repos, ctx, parse(uuidParam, params.id), parse(saveDirectorSchema, await body())))

route('GET', '/access', async ({ repos, ctx }) => access.getAccessConfig(repos, ctx))
route('PUT', '/access/users/:id', async ({ repos, ctx, params, body }) => {
  await access.saveUserAccess(repos, ctx, parse(uuidParam, params.id), parse(saveUserAccessSchema, await body()))
  return { ok: true }
})
route('DELETE', '/access/users/:id', async ({ repos, ctx, params }) => {
  await access.deleteUser(repos, ctx, parse(uuidParam, params.id))
  return { ok: true }
})
route('POST', '/dev/:entity/:id/:action', async ({ repos, ctx, params, body }) =>
  dev.devAction(repos, ctx, parse(z.enum(DEV_ENTITIES), params.entity), parse(uuidParam, params.id), parse(z.enum(['reopen', 'delete']), params.action), parse(devActionSchema, await body())))
route('POST', '/access/roles', async ({ repos, ctx, body }) => access.createRole(repos, ctx, parse(createRoleSchema, await body())), 201)
route('PUT', '/access/roles/:id', async ({ repos, ctx, params, body }) => {
  await access.saveRolePermissions(repos, ctx, parse(uuidParam, params.id), parse(saveRolePermissionsSchema, await body()))
  return { ok: true }
})

route('GET', '/works/:id/out-of-scope', async ({ repos, ctx, params }) => outOfScope.listOutOfScope(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/works/:id/out-of-scope', async ({ repos, ctx, params, body }) =>
  outOfScope.createOutOfScope(repos, ctx, parse(uuidParam, params.id), parse(saveOutOfScopeSchema, await body())), 201)
route('PUT', '/works/:id/out-of-scope/:costId', async ({ repos, ctx, params, body }) => {
  await outOfScope.updateOutOfScope(repos, ctx, parse(uuidParam, params.id), parse(uuidParam, params.costId), parse(saveOutOfScopeSchema, await body()))
  return { ok: true }
})
route('DELETE', '/works/:id/out-of-scope/:costId', async ({ repos, ctx, params }) => {
  await outOfScope.deleteOutOfScope(repos, ctx, parse(uuidParam, params.id), parse(uuidParam, params.costId))
  return { ok: true }
})
route('GET', '/works/:id/overview', async ({ repos, ctx, params }) => works.getWorkOverview(repos, ctx, parse(uuidParam, params.id)))
route('GET', '/works/:id/packages', async ({ repos, ctx, params }) => catalog.listPackages(repos, ctx, parse(uuidParam, params.id)))
// IPs (vínculos de planejamento) e insumos da obra: UAU, ou o orçamento importado como alternativa
route('GET', '/works/:id/planning-codes', async ({ repos, ctx, params }) => works.listPlanningCodes(repos, getErpProvider(), ctx, parse(uuidParam, params.id)))
route('GET', '/works/:id/work-materials', async ({ repos, ctx, params }) => works.listWorkMaterials(repos, getErpProvider(), ctx, parse(uuidParam, params.id)))
route('PUT', '/works/:id/budget-lines/planning', async ({ repos, ctx, params, body }) =>
  works.setLinePlanning(repos, ctx, parse(uuidParam, params.id), parse(setLinePlanningSchema, await body())))
route('PUT', '/works/:id/budget-groups', async ({ repos, ctx, params, body }) =>
  works.setBudgetGroupName(repos, ctx, parse(uuidParam, params.id), parse(setBudgetGroupNameSchema, await body())))
route('GET', '/suppliers', async ({ repos, ctx, url }) => catalog.listSuppliers(repos, ctx, url.searchParams.get('search') ?? undefined))
// Cadastro de insumos sincronizado da UAU: ?type=ip|insumo&search=&offset=&limit=
route('GET', '/materials', async ({ repos, ctx, url }) =>
  catalog.listMaterials(repos, ctx, parse(materialQuerySchema, Object.fromEntries(url.searchParams))))
route('GET', '/contract-types', async ({ repos }) => catalog.listContractTypes(repos))

route('GET', '/competitions', async ({ repos, ctx, url }) =>
  qc.listCompetitions(repos, ctx, { workId: url.searchParams.get('workId') ?? undefined }),
)
route('POST', '/competitions', async ({ repos, ctx, body }) => qc.createCompetition(repos, ctx, parse(createCompetitionSchema, await body())), 201)
route('GET', '/competitions/:id', async ({ repos, ctx, params, url }) =>
  qc.getCompetition(repos, ctx, parse(uuidParam, params.id), url.searchParams.get('revisionId') ?? undefined),
)
route('GET', '/competitions/:id/audit', async ({ repos, ctx, params }) => qc.listAudit(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/competitions/:id/revisions', async ({ repos, ctx, params, body, ...r }) => {
  const result = await qc.createRevision(repos, ctx, parse(uuidParam, params.id), parse(createRevisionSchema, await body()).reason)
  await notify({ ...r, ctx }, (d) => notices.qcRevised(d, result.revisionId))
  return result
}, 201)

route('PATCH', '/revisions/:rid', async ({ repos, ctx, params, body }) => {
  await qc.updateRevision(repos, ctx, parse(uuidParam, params.rid), parse(updateRevisionSchema, await body()))
  return { ok: true }
})
route('PATCH', '/revisions/:rid/items/:itemId', async ({ repos, ctx, params, body }) => {
  await qc.updateItem(repos, ctx, parse(uuidParam, params.rid), parse(uuidParam, params.itemId), parse(updateItemSchema, await body()))
  return { ok: true }
})
// Insumos referência (linhas do orçamento puxadas) e insumos do mapa ligados a elas
route('PUT', '/revisions/:rid/references/:refId/lines', async ({ repos, ctx, params, body }) => {
  await qc.setReferenceLines(repos, ctx, parse(uuidParam, params.rid), parse(uuidParam, params.refId), parse(setReferenceLinesSchema, await body()))
  return { ok: true }
})
route('DELETE', '/revisions/:rid/references/:refId', async ({ repos, ctx, params }) => {
  await qc.removeReference(repos, ctx, parse(uuidParam, params.rid), parse(uuidParam, params.refId))
  return { ok: true }
})
route('POST', '/revisions/:rid/lines', async ({ repos, ctx, params, body }) =>
  qc.addLines(repos, ctx, parse(uuidParam, params.rid), parse(addLinesSchema, await body())))
route('POST', '/revisions/:rid/items', async ({ repos, ctx, params, body }) =>
  qc.addQcItem(repos, ctx, parse(uuidParam, params.rid), parse(addQcItemSchema, await body())), 201)
route('POST', '/revisions/:rid/items/fill-from-references', async ({ repos, ctx, params }) => qc.fillFromReferences(repos, ctx, parse(uuidParam, params.rid)))
route('PUT', '/revisions/:rid/items/:itemId/references', async ({ repos, ctx, params, body }) => {
  await qc.setItemReferences(repos, ctx, parse(uuidParam, params.rid), parse(uuidParam, params.itemId), parse(setItemReferencesSchema, await body()).referenceIds)
  return { ok: true }
})
route('DELETE', '/revisions/:rid/items/:itemId', async ({ repos, ctx, params }) => {
  await qc.removeItem(repos, ctx, parse(uuidParam, params.rid), parse(uuidParam, params.itemId))
  return { ok: true }
})
route('POST', '/revisions/:rid/suppliers', async ({ repos, ctx, params, body }) =>
  qc.addSupplier(repos, ctx, parse(uuidParam, params.rid), parse(addSupplierSchema, await body()).supplierId), 201)
route('POST', '/revisions/:rid/suppliers/external', async ({ repos, ctx, params, body }) =>
  qc.addExternalSupplier(repos, ctx, parse(uuidParam, params.rid), parse(addExternalSupplierSchema, await body())), 201)
route('PATCH', '/revisions/:rid/suppliers/:csId', async ({ repos, ctx, params, body }) => {
  await qc.updateSupplier(repos, ctx, parse(uuidParam, params.rid), parse(uuidParam, params.csId), parse(updateSupplierTermsSchema, await body()))
  return { ok: true }
})
route('DELETE', '/revisions/:rid/suppliers/:csId', async ({ repos, ctx, params }) => {
  await qc.removeSupplier(repos, ctx, parse(uuidParam, params.rid), parse(uuidParam, params.csId))
  return { ok: true }
})
route('PUT', '/revisions/:rid/prices', async ({ repos, ctx, params, body }) =>
  qc.upsertPrices(repos, ctx, parse(uuidParam, params.rid), parse(upsertPricesSchema, await body())))
route('PUT', '/revisions/:rid/overrides', async ({ repos, ctx, params, body }) => {
  const input = parse(overrideSchema, await body())
  await qc.setBestOverride(repos, ctx, parse(uuidParam, params.rid), input)
  return { ok: true }
})
route('POST', '/revisions/:rid/submit', async ({ repos, ctx, params, ...r }) => {
  const rid = parse(uuidParam, params.rid)
  // Corpo opcional: sem ele, vale o fluxo que combina com o pedido
  const { flowId } = parse(submitRevisionSchema, await r.body().catch(() => ({})))
  const result = await qc.submitRevision(repos, ctx, rid, flowId ?? null)
  await notify({ ...r, ctx }, (d) => notices.qcSubmitted(d, rid))
  return result
})
route('POST', '/revisions/:rid/approvals', async ({ repos, ctx, params, body, ...r }) => {
  const rid = parse(uuidParam, params.rid)
  const input = parse(decideApprovalSchema, await body())
  // Devolver reabre a etapa de outro papel, que as regras por linha não deixam alterar; o caso de uso confere quem decide
  const result = await qc.decideApproval(input.decision === 'returned' ? r.elevated() : repos, ctx, rid, input)
  await notify({ ...r, ctx }, (d) => (input.decision === 'returned' ? notices.qcReturned(d, rid) : notices.qcDecided(d, rid)))
  return result
})

// Solicitação de contrato e aditivos
route('GET', '/contracts', async ({ repos, ctx, url }) =>
  contracts.listContracts(repos, ctx, {
    workId: url.searchParams.get('workId') ?? undefined,
    competitionId: url.searchParams.get('competitionId') ?? undefined,
  }),
)
route('POST', '/contracts', async ({ repos, ctx, body }) =>
  contracts.createContractRequest(repos, ctx, parse(createContractRequestSchema, await body()).competitionId), 201)
route('GET', '/contracts/:id', async ({ repos, ctx, params }) => contracts.getContract(repos, ctx, parse(uuidParam, params.id)))
route('PATCH', '/contracts/:id', async ({ repos, ctx, params, body }) => {
  await contracts.updateContractRequest(repos, ctx, parse(uuidParam, params.id), parse(updateContractRequestSchema, await body()))
  return { ok: true }
})
route('PATCH', '/contracts/:id/items/:itemId', async ({ repos, ctx, params, body }) => {
  await contracts.updateContractItem(repos, ctx, parse(uuidParam, params.id), parse(uuidParam, params.itemId), parse(updateContractItemSchema, await body()))
  return { ok: true }
})
route('POST', '/contracts/:id/planning-approval', async ({ repos, ctx, params }) => {
  await contracts.approveContractPlanning(repos, ctx, parse(uuidParam, params.id))
  return { ok: true }
})
route('PUT', '/contracts/:id/items/:itemId/allocations', async ({ repos, ctx, params, body }) => {
  await contracts.setContractItemAllocations(repos, ctx, parse(uuidParam, params.id), parse(uuidParam, params.itemId), parse(contractItemAllocationsSchema, await body()).allocations)
  return { ok: true }
})
route('POST', '/contracts/:id/sync', async ({ repos, ctx, params }) => contracts.syncContractFromMap(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/contracts/:id/submit', async ({ repos, ctx, params, ...r }) => {
  const id = parse(uuidParam, params.id)
  const result = await contracts.submitContractRequest(repos, ctx, id)
  await notify({ ...r, ctx }, (d) => notices.contractChanged(d, id, 'submitted'))
  return result
})
route('POST', '/contracts/:id/erp', async ({ repos, ctx, params, ...r }) => {
  const id = parse(uuidParam, params.id)
  const result = await contracts.sendContractToErp(repos, getErpProvider(), ctx, id)
  await notify({ ...r, ctx }, (d) => notices.contractChanged(d, id, 'sent'))
  return result
})
// Medições de contratos do UAU
route('GET', '/works/:id/measurement-contracts', async ({ repos, ctx, params }) => measurements.listMeasurementContracts(repos, getErpProvider(), ctx, parse(uuidParam, params.id)))
route('GET', '/works/:id/measurement-contracts/:number', async ({ repos, ctx, params }) =>
  measurements.getMeasurementContract(repos, getErpProvider(), ctx, parse(uuidParam, params.id), parse(contractNumberParam, params.number)))
route('POST', '/works/:id/measurement-contracts/:number/measurements', async ({ repos, ctx, params, body }) =>
  measurements.createMeasurement(repos, getErpProvider(), ctx, parse(uuidParam, params.id), parse(contractNumberParam, params.number), parse(saveMeasurementSchema, await body())), 201)
route('PUT', '/measurements/:id', async ({ repos, ctx, params, body }) => {
  await measurements.updateMeasurement(repos, getErpProvider(), ctx, parse(uuidParam, params.id), parse(saveMeasurementSchema, await body()))
  return { ok: true }
})
route('DELETE', '/measurements/:id', async ({ repos, elevated, ctx, params }) => {
  await measurements.deleteMeasurement(isGlobalAdmin(ctx.actor) ? elevated() : repos, ctx, parse(uuidParam, params.id))
  return { ok: true }
})
route('POST', '/measurements/:id/submit', async ({ repos, ctx, params }) => measurements.submitMeasurement(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/measurements/:id/decide', async ({ repos, ctx, params, body }) =>
  measurements.decideMeasurement(repos, ctx, parse(uuidParam, params.id), parse(decideAddendumSchema, await body())))
route('POST', '/measurements/:id/erp', async ({ repos, ctx, params, body }) =>
  measurements.sendMeasurementToErp(repos, getErpProvider(), ctx, parse(uuidParam, params.id), parse(sendMeasurementSchema, await body()).planningMonth))
// Gerador de Processos
const agreementNumber = (v: string | undefined) => parse(z.coerce.number().int().positive(), v)
route('GET', '/works/:id/structures', async ({ repos, ctx, params }) => structures.listStructures(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/works/:id/structures', async ({ repos, ctx, params, body }) =>
  structures.createStructure(repos, ctx, parse(uuidParam, params.id), parse(saveStructureSchema, await body())), 201)
route('PUT', '/structures/:id', async ({ repos, ctx, params, body }) => {
  await structures.updateStructure(repos, ctx, parse(uuidParam, params.id), parse(saveStructureSchema, await body()))
  return { ok: true }
})
route('DELETE', '/structures/:id', async ({ repos, ctx, params }) => {
  await structures.deleteStructure(repos, ctx, parse(uuidParam, params.id))
  return { ok: true }
})
route('POST', '/structures/:id/erp', async ({ repos, ctx, params }) => structures.sendStructureToErp(repos, getErpProvider(), ctx, parse(uuidParam, params.id)))
route('GET', '/works/:id/agreements', async ({ repos, ctx, params }) => agreements.listAgreements(repos, getErpProvider(), ctx, parse(uuidParam, params.id)))
route('PUT', '/works/:id/agreements/:number', async ({ repos, ctx, params, body }) =>
  agreements.saveAgreement(repos, getErpProvider(), ctx, parse(uuidParam, params.id), agreementNumber(params.number), parse(saveAgreementSchema, await body())))
route('POST', '/works/:id/agreements/:number/payments', async ({ repos, ctx, params }) =>
  agreements.createAgreementPayment(repos, getErpProvider(), ctx, parse(uuidParam, params.id), agreementNumber(params.number)), 201)
route('GET', '/works/:id/payments', async ({ repos, ctx, params }) => payments.listPayments(repos, ctx, parse(uuidParam, params.id)))
route('GET', '/works/:id/payments/erp', async ({ repos, ctx, params }) => paymentOrders.listPaymentOrders(repos, getErpProvider(), ctx, parse(uuidParam, params.id)))
route('GET', '/payments/:id/erp', async ({ repos, ctx, params }) => paymentOrders.getPaymentOrder(repos, getErpProvider(), ctx, parse(uuidParam, params.id)))
route('GET', '/competitions/:id/payments', async ({ repos, ctx, params, url }) =>
  qcPayments.listQcPayments(repos, ctx, parse(uuidParam, params.id), url.searchParams.get('except') ?? undefined))
route('POST', '/competitions/:id/payments', async ({ repos, ctx, params, body }) =>
  qcPayments.createQcPayment(repos, ctx, parse(uuidParam, params.id), parse(createQcPaymentSchema, await body()).supplierId), 201)
route('POST', '/works/:id/payments', async ({ repos, ctx, params, body }) =>
  payments.createPayment(repos, ctx, parse(uuidParam, params.id), parse(savePaymentSchema, await body())), 201)
route('PUT', '/payments/:id', async ({ repos, ctx, params, body }) => {
  await payments.updatePayment(repos, ctx, parse(uuidParam, params.id), parse(savePaymentSchema, await body()))
  return { ok: true }
})
route('DELETE', '/payments/:id', async ({ repos, elevated, ctx, params }) => {
  await payments.deletePayment(isGlobalAdmin(ctx.actor) ? elevated() : repos, ctx, parse(uuidParam, params.id))
  return { ok: true }
})
route('POST', '/payments/:id/submit', async ({ repos, ctx, params }) => payments.submitPayment(repos, ctx, parse(uuidParam, params.id)))
route('POST', '/payments/:id/decide', async ({ repos, ctx, params, body }) =>
  payments.decidePayment(repos, ctx, parse(uuidParam, params.id), parse(decideAddendumSchema, await body())))
route('POST', '/payments/:id/cancel', async ({ repos, ctx, params, body }) => {
  await payments.cancelPayment(repos, ctx, parse(uuidParam, params.id), parse(cancelContractSchema, await body()).reason)
  return { ok: true }
})
route('POST', '/payments/:id/erp', async ({ repos, ctx, params, body }) =>
  payments.sendPaymentToErp(repos, getErpProvider(), ctx, parse(uuidParam, params.id), parse(sendPaymentSchema, await body().catch(() => ({}))).deliveryOn ?? null))
route('POST', '/contracts/:id/cancel', async ({ repos, ctx, params, body, ...r }) => {
  const id = parse(uuidParam, params.id)
  const result = await contracts.cancelContractRequest(repos, ctx, id, parse(cancelContractSchema, await body()).reason)
  await notify({ ...r, ctx }, (d) => notices.contractChanged(d, id, 'cancelled'))
  return result
})
route('POST', '/contracts/:id/addenda', async ({ repos, ctx, params, body }) =>
  addenda.createAddendum(repos, ctx, parse(uuidParam, params.id), parse(saveAddendumSchema, await body())), 201)
route('PUT', '/addenda/:aid', async ({ repos, ctx, params, body }) => {
  await addenda.saveAddendum(repos, ctx, parse(uuidParam, params.aid), parse(saveAddendumSchema, await body()))
  return { ok: true }
})
route('DELETE', '/addenda/:aid', async ({ repos, ctx, params }) => {
  await addenda.deleteAddendum(repos, ctx, parse(uuidParam, params.aid))
  return { ok: true }
})
route('POST', '/addenda/:aid/submit', async ({ repos, ctx, params, ...r }) => {
  const aid = parse(uuidParam, params.aid)
  const result = await addenda.submitAddendum(repos, ctx, aid)
  await notify({ ...r, ctx }, (d) => notices.addendumSubmitted(d, aid))
  return result
})
route('POST', '/addenda/:aid/decide', async ({ repos, ctx, params, body, ...r }) => {
  const aid = parse(uuidParam, params.aid)
  const input = parse(decideAddendumSchema, await body())
  const result = await addenda.decideAddendum(input.decision === 'returned' ? r.elevated() : repos, ctx, aid, input)
  await notify({ ...r, ctx }, (d) => (input.decision === 'returned' ? notices.addendumReturned(d, aid) : notices.addendumDecided(d, aid)))
  return result
})

route('GET', '/integration/logs', async ({ repos, ctx }) => catalog.listIntegrationLogs(repos, ctx))
route('POST', '/integration/erp-sync', async ({ repos, ctx, body }) => {
  const input = parse(erpSyncSchema, await body())
  return syncFromErp(repos, getErpProvider(), { ...ctx, origin: 'erp_sync' }, input)
})

// ----------------------------------------------------------------------------- anexos
route('GET', '/attachments', async ({ repos, ctx, url }) =>
  attachments.listAttachments(repos, ctx, {
    workId: parse(uuidParam, url.searchParams.get('workId')),
    entityType: url.searchParams.get('entityType') ? parse(z.enum(ATTACHMENT_ENTITIES), url.searchParams.get('entityType')) : undefined,
    entityId: url.searchParams.get('entityId') ? parse(uuidParam, url.searchParams.get('entityId')) : undefined,
  }),
)
route('POST', '/attachments/upload-url', async ({ repos, ctx, body }) => attachments.requestUpload(repos, ctx, parse(requestUploadSchema, await body())))
route('POST', '/attachments', async ({ repos, ctx, body }) => attachments.confirmUpload(repos, ctx, parse(confirmUploadSchema, await body())), 201)
route('GET', '/attachments/:id/download', async ({ repos, ctx, params }) => attachments.downloadUrl(repos, ctx, parse(uuidParam, params.id)))
route('DELETE', '/attachments/:id', async ({ repos, ctx, params }) => {
  await attachments.deleteAttachment(repos, ctx, parse(uuidParam, params.id))
  return { ok: true }
})

// ----------------------------------------------------------------------------- backup no SharePoint (administrador)
// A tela e o botão usam o client de serviço: as tabelas do backup não têm acesso por linha
route('GET', '/backup', async ({ elevated, ctx }) => backup.getBackupStatus(elevated(), ctx, getBackupDrive()))
route('PUT', '/backup/settings', async ({ elevated, ctx, body }) =>
  backup.saveBackupSettings(elevated(), ctx, getBackupDrive(), parse(saveBackupSettingsSchema, await body())))
route('POST', '/backup/run', async ({ elevated, ctx }) => {
  requireGlobalAdmin(ctx)
  const result = await backup.runBackup(elevated(), getBackupDrive(), { full: true })
  if (!result) throw new AppError('BACKUP_OFF', 'Escolha a pasta do SharePoint e ligue o backup antes de enviar.', 409)
  return result
})

/**
 * Depois de cada gravação: envia os QCs da fila sem segurar a resposta (waitUntil da Vercel).
 * Uma rodada por instância; pedido no meio de uma rodada pede outra ao final.
 */
let backupRun: Promise<void> | null = null
let backupAgain = false
function kickBackup() {
  if (dataSource() !== 'supabase') return
  if (backupRun) {
    backupAgain = true
    return
  }
  backupRun = (async () => {
    do {
      backupAgain = false
      const repos = await openSystemRepos({ correlationId: `backup-${Date.now()}` })
      await backup.runBackup(repos, getBackupDrive(), { full: false })
    } while (backupAgain)
  })()
    .catch((e) => console.error('[backup]', (e as Error).message))
    .finally(() => (backupRun = null))
  // shortcut: o mesmo que waitUntil() de @vercel/functions, sem a dependência; fora da Vercel a promessa segue sozinha
  const vercel = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }>)[Symbol.for('@vercel/request-context')]
  vercel?.get?.()?.waitUntil?.(backupRun)
}

/** Rotina diária (vercel.json → crons): a Vercel chama com Authorization: Bearer CRON_SECRET */
async function backupCron(req: Request, correlationId: string): Promise<Response> {
  const secret = envValue('CRON_SECRET')
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) throw new AppError('UNAUTHENTICATED', 'Rotina não autorizada.', 401)
  const result = await backup.runBackup(await openSystemRepos({ correlationId }), getBackupDrive(), { full: true })
  return json(result ?? { off: true }, 200, correlationId)
}

// ----------------------------------------------------------------------------- link de cotação (equipe)
route('GET', '/competitions/:id/quote-invites', async ({ repos, ctx, params }) => quotes.listQuoteInvites(repos, ctx, { mailer: getMailer() }, parse(uuidParam, params.id)))
route(
  'POST',
  '/competitions/:id/quote-invites',
  async ({ req, repos, ctx, params, body }) =>
    quotes.createQuoteInvite(repos, ctx, { mailer: getMailer(), baseUrl: appUrl(req) }, parse(uuidParam, params.id), parse(createQuoteInviteSchema, await body())),
  201,
)
route('PUT', '/competitions/:id/quote-deadline', async ({ repos, ctx, params, body }) => {
  await quotes.setQuoteDeadline(repos, ctx, parse(uuidParam, params.id), parse(quoteDeadlineSchema, await body()).deadline)
  return { ok: true }
})
route('DELETE', '/quote-invites/:id', async ({ repos, ctx, params }) => {
  await quotes.revokeQuoteInvite(repos, ctx, parse(uuidParam, params.id))
  return { ok: true }
})

// ----------------------------------------------------------------------------- dispatcher
function json(data: unknown, status: number, correlationId: string) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-correlation-id': correlationId, 'cache-control': 'no-store' },
  })
}

function errorResponse(err: AppError, correlationId: string) {
  const body: ApiErrorBody = { error: { code: err.code, message: err.message, details: err.details, correlationId } }
  return json(body, err.status, correlationId)
}

function resolvePath(url: URL): string {
  // Na Vercel o rewrite envia /api/router?__path=<resto>; localmente a URL chega como /api/<resto>
  const fromRewrite = url.searchParams.get('__path')
  if (fromRewrite !== null) return '/' + fromRewrite.replace(/^\/+/, '')
  return url.pathname.replace(/^\/api/, '') || '/'
}

export async function handle(req: Request): Promise<Response> {
  const res = await dispatch(req)
  if (req.method !== 'GET' && res.status < 400) kickBackup()
  return res
}

async function dispatch(req: Request): Promise<Response> {
  const correlationId = req.headers.get('x-correlation-id')?.slice(0, 64) || globalThis.crypto.randomUUID()
  const url = new URL(req.url)
  const path = resolvePath(url)

  try {
    if (path === '/health') return json({ ok: true, dataSource: dataSource(), time: new Date().toISOString() }, 200, correlationId)

    if (dataSource() === 'memory' && process.env.VERCEL_ENV === 'production' && process.env.ALLOW_DEMO_MODE !== 'true') {
      throw new AppError('DEMO_DISABLED', 'Modo demonstração desabilitado em produção. Configure DATA_SOURCE=supabase.', 503)
    }
    // Armazenamento de arquivos do modo demonstração (o token assinado é a autorização)
    if (path.startsWith('/dev-storage/')) {
      if (dataSource() !== 'memory') throw new AppError('NOT_FOUND', 'Rota inexistente.', 404)
      return handleDevStorage(req, path.slice('/dev-storage/'.length))
    }
    // Link de cotação: público (o token do link + o código por e-mail são a autorização)
    // Credencial federada da Microsoft (Vercel): o token OIDC chega em cada requisição (também no link
    // de cotação, que envia o código por e-mail pelo mesmo registro do Entra)
    rememberOidcToken(req.headers.get('x-vercel-oidc-token'))
    if (path.startsWith('/cotacao/')) return await handleQuotePortal(req, path, correlationId)
    if (path === '/backup/cron') return await backupCron(req, correlationId)
    // E-mails "enviados" no modo demonstração (os testes de tela leem o código de acesso daqui)
    if (path === '/dev-outbox') {
      if (dataSource() !== 'memory') throw new AppError('NOT_FOUND', 'Rota inexistente.', 404)
      return json(demoOutbox(), 200, correlationId)
    }
    if (path === '/demo-users') {
      if (dataSource() !== 'memory') throw new AppError('NOT_FOUND', 'Rota inexistente.', 404)
      return json(DEMO_USERS.map(({ id, fullName, roles }) => ({ id, fullName, roles })), 200, correlationId)
    }

    const match = routes
      .filter((r) => r.method === req.method)
      .map((r) => ({ r, m: r.pattern.exec(path) }))
      .find((x) => x.m)
    if (!match) {
      const exists = routes.some((r) => r.pattern.test(path))
      throw new AppError(exists ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND', exists ? 'Método não permitido.' : 'Rota inexistente.', exists ? 405 : 404)
    }

    const origin = req.headers.get('x-audit-origin') === 'api' ? 'api' : 'ui'
    const session = await openSession(
      { authorization: req.headers.get('authorization'), demoUser: req.headers.get('x-demo-user') },
      { correlationId, origin },
    )
    if (!session) throw new AppError('UNAUTHENTICATED', 'Sessão inválida ou expirada. Entre novamente.', 401)

    const ctx: RequestContext = { correlationId, origin, actor: session.actor, now: () => new Date() }
    const params = Object.fromEntries(match.r.keys.map((k, i) => [k, decodeURIComponent(match.m![i + 1]!)]))
    const body = async () => {
      try {
        return await req.json()
      } catch {
        throw new AppError('INVALID_JSON', 'Corpo da requisição inválido.', 400)
      }
    }
    const result = await match.r.handler({ req, url, params, repos: session.repos, elevated: session.elevated, ctx, body })
    return json(result ?? { ok: true }, match.r.status ?? 200, correlationId)
  } catch (err) {
    if (err instanceof ZodError) {
      // O motivo vai na mensagem: a tela mostra a mensagem, e só "Dados inválidos." não dizia o que corrigir
      const first = err.issues[0]?.message
      return errorResponse(new AppError('VALIDATION', first ? `Dados inválidos: ${first}` : 'Dados inválidos.', 422, err.flatten()), correlationId)
    }
    const appErr = toAppError(err)
    if (appErr.status >= 500) console.error(`[${correlationId}]`, err)
    return errorResponse(appErr, correlationId)
  }
}
