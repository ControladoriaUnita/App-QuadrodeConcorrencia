/**
 * Assistente de Pagamentos: processo de pagamento da obra ligado a linhas do orçamento vigente,
 * aprovado pelo fluxo "payment" (Fluxos de aprovação) e enviado ao UAU (GerarProcesso).
 *
 *   draft ──submit──▶ submitted ──etapas──▶ approved ──send──▶ erpNumber
 *            ▲                         └──▶ rejected ──editar──┘ (volta a rascunho)
 *
 * Leitura com payment.read; lançar, editar, enviar à aprovação, cancelar e enviar ao UAU com
 * payment.manage; decidir a etapa com approval.decide e o cargo da etapa. Cada item consome, em R$,
 * a verba da sua linha do orçamento (ver listBudgetLinesUsage em works.ts).
 *
 * Envio ao UAU só nas obras de PAYMENT_UAU_OBRAS (código da obra no UAU, separados por vírgula;
 * "*" = todas). Sem a variável, só a obra de teste CTEST.
 */
import type { ApprovalDTO, PaymentDTO, PaymentListDTO, SavePaymentInput } from '../../../shared/contracts'
import { currentStep, decide } from '../../../shared/domain/approval/approval-flow'
import { planFromFlows } from '../../../shared/domain/approval/flows'
import { DomainError } from '../../../shared/domain/competition/revision'
import { Decimal } from '../../../shared/domain/decimal'
import { INVOICE_SCOPE_CODE, PAYMENT_KIND, paymentCode, paymentIssues, paymentTotal } from '../../../shared/domain/payment/payment'
import type { ERPProvider } from '../../infrastructure/erp/erp-provider'
import { AppError, can, notFound, requirePermission, roleIdsFor, type RequestContext } from '../context'
import type { PaymentContent, PaymentRecord, Repositories } from '../ports'
import { canDecideCurrent, directorUsers } from './approval-flows'

/** Obras (código no UAU) liberadas para o envio ao UAU */
export function paymentErpAllowed(workErpId: string | null, env: string | undefined = process.env.PAYMENT_UAU_OBRAS): boolean {
  const list = (env?.trim() || 'CTEST').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
  const work = (workErpId ?? '').split(':')[1]?.toUpperCase()
  return list.includes('*') || (!!work && list.includes(work))
}

async function loadWork(repos: Repositories, workId: string) {
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  return work
}

async function loadPayment(repos: Repositories, ctx: RequestContext, id: string, permission: string) {
  const p = await repos.payments.get(id)
  if (!p) throw notFound('Processo de pagamento')
  requirePermission(ctx, permission, p.workId)
  return p
}

const label = (p: PaymentRecord) => paymentCode(p.number)

// ----------------------------------------------------------------------------- leitura
export async function listPayments(repos: Repositories, ctx: RequestContext, workId: string): Promise<PaymentListDTO> {
  requirePermission(ctx, 'payment.read', workId)
  const work = await loadWork(repos, workId)
  const records = await repos.payments.list({ workId })
  return {
    items: await toDtos(repos, ctx, records),
    canManage: can(ctx.actor, 'payment.manage', workId),
    erpAllowed: paymentErpAllowed(work.erpId),
  }
}

export async function toDtos(repos: Repositories, ctx: RequestContext, records: PaymentRecord[]): Promise<PaymentDTO[]> {
  if (!records.length) return []
  const [roles, people, users] = await Promise.all([repos.approvalFlows.listRoles(), repos.approvalFlows.listPeople(), directorUsers(repos)])
  const roleName = new Map(roles.map((r) => [r.id, r.name]))
  const personName = new Map(people.map((p) => [p.id, p.fullName]))
  const suppliers = new Map<string, Awaited<ReturnType<Repositories['catalog']['getSupplier']>>>()
  for (const id of new Set(records.map((r) => r.supplierId).filter((x): x is string => !!x))) suppliers.set(id, await repos.catalog.getSupplier(id))
  return records.map((p) => {
    const approvals: ApprovalDTO[] = p.approvals.map((a) => ({
      stepOrder: a.stepOrder,
      stepName: a.stepName,
      roleId: a.roleId,
      roleName: roleName.get(a.roleId) ?? '—',
      status: a.status,
      decidedById: a.decidedBy,
      decidedByName: a.decidedBy ? (personName.get(a.decidedBy) ?? null) : null,
      decidedAt: a.decidedAt,
      comment: a.comment,
    }))
    const supplier = p.supplierId ? suppliers.get(p.supplierId) : null
    const manage = can(ctx.actor, 'payment.manage', p.workId)
    return {
      id: p.id,
      workId: p.workId,
      number: p.number,
      code: label(p),
      kind: p.kind,
      status: p.status,
      supplier: supplier ? { id: supplier.id, legalName: supplier.legalName, taxId: supplier.taxId, erpId: supplier.erpId } : null,
      controlStock: p.controlStock,
      trackDelivery: p.trackDelivery,
      deliveryOn: p.deliveryOn,
      notes: p.notes,
      items: p.items,
      installments: p.installments,
      total: p.total,
      approvals,
      erpNumber: p.erpNumber,
      sentAt: p.sentAt,
      submittedAt: p.submittedAt,
      cancelReason: p.cancelReason,
      createdAt: p.createdAt,
      createdByName: p.createdBy ? (personName.get(p.createdBy) ?? null) : null,
      can: {
        edit: manage && (p.status === 'draft' || p.status === 'rejected'),
        decide: p.status === 'submitted' && can(ctx.actor, 'approval.decide', p.workId) && canDecideCurrent(ctx.actor, p.workId, approvals, users),
        send: manage && p.status === 'approved' && p.erpNumber === null,
        cancel: manage && p.status !== 'cancelled' && p.erpNumber === null,
      },
    }
  })
}

// ----------------------------------------------------------------------------- lançamento
/** Itens a partir das linhas do orçamento vigente (código, descrição, unidade e IP vêm da linha) */
async function toContent(repos: Repositories, workId: string, input: SavePaymentInput): Promise<PaymentContent> {
  const work = await loadWork(repos, workId)
  if (input.items.length && !work.currentBudgetId) throw new AppError('PAYMENT_BUDGET', 'A obra não tem orçamento vigente.', 422)
  const lines = input.items.length ? new Map((await repos.catalog.listBudgetLines(work.currentBudgetId!)).map((l) => [l.lineKey, l])) : new Map()
  if (input.supplierId && !(await repos.catalog.getSupplier(input.supplierId))) throw new AppError('PAYMENT_SUPPLIER', 'Fornecedor inexistente.', 422)
  const items = input.items.map((i) => {
    const l = lines.get(i.lineKey)
    if (!l) throw new AppError('PAYMENT_LINE', 'Uma das linhas escolhidas não está no orçamento vigente da obra.', 422)
    return {
      lineKey: l.lineKey,
      code: l.code,
      description: l.description,
      unit: l.unit,
      packageCode: l.packageCode,
      quantity: Decimal.from(i.quantity).round(4).toDb(),
      amount: Decimal.from(i.amount).round(2).toDb(),
    }
  })
  return {
    kind: input.kind,
    supplierId: input.supplierId,
    controlStock: input.controlStock,
    trackDelivery: input.trackDelivery,
    deliveryOn: input.trackDelivery ? input.deliveryOn : null,
    notes: input.notes || null,
    items,
    installments: input.installments.map((i) => ({ ...i, amount: Decimal.from(i.amount).round(2).toDb() })),
    total: paymentTotal(items).toDb(),
  }
}

export async function createPayment(repos: Repositories, ctx: RequestContext, workId: string, input: SavePaymentInput) {
  requirePermission(ctx, 'payment.manage', workId)
  return repos.payments.create(workId, await toContent(repos, workId, input), ctx.actor.id)
}

export async function updatePayment(repos: Repositories, ctx: RequestContext, id: string, input: SavePaymentInput) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  if (p.status !== 'draft' && p.status !== 'rejected') throw new DomainError('PAYMENT_LOCKED', `O ${label(p)} já foi enviado e não muda mais.`)
  // Reprovado volta a rascunho ao ser corrigido; o plano é refeito no próximo envio
  await repos.payments.update(id, { ...(await toContent(repos, p.workId, input)), status: 'draft', approvals: [] }, ctx.actor.id)
}

export async function deletePayment(repos: Repositories, ctx: RequestContext, id: string) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  if (p.status !== 'draft') throw new DomainError('PAYMENT_LOCKED', 'Só rascunhos podem ser excluídos. Cancele o processo.')
  await repos.payments.delete(id)
}

export async function cancelPayment(repos: Repositories, ctx: RequestContext, id: string, reason: string) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  if (p.erpNumber !== null) throw new DomainError('PAYMENT_IN_ERP', `O ${label(p)} já está no UAU (processo nº ${p.erpNumber}): cancele lá.`)
  if (p.status === 'cancelled') return
  await repos.payments.update(id, { status: 'cancelled', cancelReason: reason }, ctx.actor.id)
}

// ----------------------------------------------------------------------------- aprovação
export async function submitPayment(repos: Repositories, ctx: RequestContext, id: string) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  if (p.status !== 'draft') throw new DomainError('PAYMENT_LOCKED', `O ${label(p)} já foi enviado.`)
  const issues = [...paymentIssues(p), ...p.items.filter((i) => !i.packageCode).map((i) => `A linha do item ${i.code} não tem IP: escolha o IP da linha no orçamento.`)]
  if (issues.length) throw new AppError('PAYMENT_INVALID', `Existem pendências no ${label(p)}.`, 422, issues)
  const plan = planFromFlows(await repos.approvalFlows.listFlows(), 'payment', { origin: null, requestKind: null, directorId: null }, Decimal.from(p.total))
  if (!plan) {
    throw new DomainError('PAYMENT_NO_FLOW', 'Não há fluxo ativo do Assistente de pagamento. O administrador configura em Fluxos de aprovação.')
  }
  await repos.payments.update(id, { status: 'submitted', approvals: plan.approvals, submittedAt: ctx.now().toISOString(), submittedBy: ctx.actor.id }, ctx.actor.id)
  return { status: 'submitted' as const, steps: plan.approvals.length }
}

export async function decidePayment(repos: Repositories, ctx: RequestContext, id: string, input: { decision: 'approved' | 'rejected' | 'returned'; comment?: string | null }) {
  const p = await loadPayment(repos, ctx, id, 'payment.read')
  if (p.status !== 'submitted') throw new DomainError('PAYMENT_NOT_SUBMITTED', `O ${label(p)} não está aguardando aprovação.`)
  if (!can(ctx.actor, 'approval.decide', p.workId)) throw new AppError('FORBIDDEN', 'Você não pode aprovar etapas.', 403)
  const comment = input.comment?.trim() || null
  if (input.decision === 'rejected' && !comment) throw new DomainError('PAYMENT_REJECT_COMMENT', 'Informe o motivo da reprovação.')
  const step = currentStep(p.approvals)
  if (!step) throw new DomainError('APPROVAL_CLOSED', 'Não há etapas pendentes.')
  const nowIso = ctx.now().toISOString()
  const result = decide(p.approvals, {
    stepOrder: step.stepOrder,
    decision: input.decision,
    comment,
    actorId: ctx.actor.id,
    actorRoleIds: roleIdsFor(ctx.actor, p.workId),
    now: nowIso,
    directorUsers: await directorUsers(repos),
  })
  await repos.payments.update(id, { approvals: result.approvals, ...(result.outcome !== 'pending' && { status: result.outcome }) }, ctx.actor.id)
  return { status: result.outcome === 'pending' ? ('submitted' as const) : result.outcome }
}

// ----------------------------------------------------------------------------- UAU
export async function sendPaymentToErp(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  if (p.erpNumber !== null) throw new DomainError('PAYMENT_IN_ERP', `O ${label(p)} já está no UAU (processo nº ${p.erpNumber}).`)
  if (p.status !== 'approved') throw new DomainError('PAYMENT_NOT_APPROVED', 'Só o processo aprovado vai ao UAU.')
  const work = await loadWork(repos, p.workId)
  const [company, workCode] = (work.erpId ?? '').split(':')
  const supplier = p.supplierId ? await repos.catalog.getSupplier(p.supplierId) : null
  const problems = [
    !(company && workCode) && `A obra ${work.code} não tem a chave do UAU (empresa e obra).`,
    company && workCode && !paymentErpAllowed(work.erpId) && `O envio ao UAU do Assistente de Pagamentos ainda não está liberado para a obra ${workCode} (só ${process.env.PAYMENT_UAU_OBRAS?.trim() || 'CTEST'}).`,
    (!supplier || supplier.isPlaceholder || !/^\d+$/.test(supplier.erpId ?? '')) &&
      `O fornecedor ${supplier?.legalName ?? ''} não tem o código de pessoa do UAU: cadastre-o no UAU e sincronize os fornecedores.`.replace('  ', ' '),
    !erp.pushPayment && 'O ERP configurado não recebe processos de pagamento.',
  ].filter((m): m is string => !!m)
  if (problems.length) throw new AppError('PAYMENT_ERP_INVALID', `Não dá para enviar ao UAU: ${problems.join(' ')}`, 422)

  const attachments = await repos.attachments.list({ workId: p.workId, entityType: 'payment_request', entityId: p.id })
  const kind = PAYMENT_KIND[p.kind]
  const { erpNumber } = await erp.pushPayment!({
    company: company!,
    work: workCode!,
    supplierCode: supplier!.erpId!,
    processType: kind.processType,
    itemType: kind.itemType,
    controlStock: p.controlStock,
    trackDelivery: p.trackDelivery,
    deliveryOn: p.deliveryOn,
    notes: p.notes ? `${label(p)} · ${p.notes}` : label(p),
    items: p.items.map((i) => ({ code: i.code, description: i.description, unit: i.unit, quantity: i.quantity, amount: i.amount, planningCode: i.packageCode! })),
    installments: p.installments.map((i) => ({
      dueOn: i.dueOn,
      amount: i.amount,
      barcode: i.barcode,
      invoice: i.invoice && { ...i.invoice, scope: INVOICE_SCOPE_CODE[i.invoice.scope] },
    })),
    files: attachments.map((a) => ({ fileName: a.fileName, read: () => repos.storage.read(a.storagePath) })),
  })
  await repos.payments.update(id, { erpNumber, sentAt: ctx.now().toISOString() }, ctx.actor.id)
  return { erpNumber }
}
