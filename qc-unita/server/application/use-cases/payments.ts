/**
 * Gerador de Processos: processo de pagamento da obra ligado a linhas do orçamento vigente,
 * aprovado pelo fluxo "payment" (Fluxos de aprovação) e enviado ao UAU (GerarProcesso).
 *
 *   draft ──submit──▶ submitted ──etapas──▶ approved ──send──▶ erpNumber
 *            ▲                         └──▶ rejected ──editar──┘ (volta a rascunho)
 *
 * Leitura com payment.read; lançar, editar, enviar à aprovação, cancelar e enviar ao UAU com
 * payment.manage; decidir a etapa com approval.decide e o cargo da etapa. Cada item consome, em R$,
 * a verba da sua linha do orçamento (ver listBudgetLinesUsage em works.ts).
 */
import type { ApprovalDTO, PaymentDTO, PaymentListDTO, SavePaymentInput } from '../../../shared/contracts'
import { currentStep, decide } from '../../../shared/domain/approval/approval-flow'
import { planFromFlows } from '../../../shared/domain/approval/flows'
import { DomainError } from '../../../shared/domain/competition/revision'
import { Decimal } from '../../../shared/domain/decimal'
import { agreementKey, agreementUsed } from '../../../shared/domain/payment/agreement'
import { INVOICE_SCOPE_CODE, PAYMENT_KIND, paymentCode, paymentIssues, paymentTotal } from '../../../shared/domain/payment/payment'
import type { ERPProvider } from '../../infrastructure/erp/erp-provider'
import { AppError, can, isGlobalAdmin, notFound, requirePermission, roleIdsFor, type RequestContext } from '../context'
import type { PaymentContent, PaymentRecord, Repositories } from '../ports'
import { canDecideCurrent, directorUsers } from './approval-flows'
import { purgeAttachments } from './attachments'
import { checkQcPayment, qcPaymentItems, syncQcStatus } from './qc-payments'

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
  await loadWork(repos, workId)
  const records = await repos.payments.list({ workId })
  return {
    items: await toDtos(repos, ctx, records),
    canManage: can(ctx.actor, 'payment.manage', workId),
  }
}

export async function toDtos(repos: Repositories, ctx: RequestContext, records: PaymentRecord[]): Promise<PaymentDTO[]> {
  if (!records.length) return []
  const [roles, people, users] = await Promise.all([repos.approvalFlows.listRoles(), repos.approvalFlows.listPeople(), directorUsers(repos)])
  const roleName = new Map(roles.map((r) => [r.id, r.name]))
  const personName = new Map(people.map((p) => [p.id, p.fullName]))
  const suppliers = new Map<string, Awaited<ReturnType<Repositories['catalog']['getSupplier']>>>()
  for (const id of new Set(records.map((r) => r.supplierId).filter((x): x is string => !!x))) suppliers.set(id, await repos.catalog.getSupplier(id))
  const agreements = new Map<string, PaymentDTO['agreement']>()
  for (const p of records) {
    const a = p.agreementId ? await repos.agreements.get(p.agreementId) : null
    if (!a) continue
    const used = agreementUsed(await repos.payments.list({ workId: p.workId }), a.id, p.id)
    agreements.set(p.id, { id: a.id, number: a.number, object: a.object, lines: a.items.map((i) => {
      const key = agreementKey(i.agreementCode, i.lineKey)
      return { key, agreementCode: i.agreementCode, agreementDescription: i.agreementDescription, agreementUnit: i.agreementUnit, code: i.code, description: i.description, unitPrice: i.unitPrice, amount: i.amount, used: (used.get(key) ?? Decimal.ZERO).toDb() }
    }) })
  }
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
      competition: p.competitionId ? { id: p.competitionId, code: p.competitionCode ?? '' } : null,
      agreement: agreements.get(p.id) ?? null,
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
        remove: isGlobalAdmin(ctx.actor) || (manage && p.status === 'draft'),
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
    deliveryOn: input.deliveryOn,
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
  // GP de acordo: fornecedor e insumos do acordo, pagos só pelas linhas com verba amarrada
  const agreement = p.agreementId ? await repos.agreements.get(p.agreementId) : null
  const links = agreement && input.items.map((i) => {
    const link = agreement.items.find((l) => agreementKey(l.agreementCode, l.lineKey) === i.lineKey)
    if (!link) throw new AppError('PAYMENT_LINE', `Um dos itens não tem verba amarrada ao acordo corporativo nº ${agreement.number}.`, 422)
    return link
  })
  // GP de QC: fornecedor e insumos são os aprovados no quadro
  const items = p.competitionId ? await qcPaymentItems(repos, p, input.items) : null
  const content: PaymentContent = items
    ? { ...(await toContent(repos, p.workId, { ...input, supplierId: p.supplierId, items: [] })), items, total: paymentTotal(items).toDb() }
    : await toContent(repos, p.workId, links ? { ...input, supplierId: p.supplierId, items: input.items.map((i, k) => ({ ...i, lineKey: links[k]!.lineKey })) } : input)
  if (links) content.items = content.items.map((i, k) => ({ ...i, code: links[k]!.agreementCode, description: links[k]!.agreementDescription, unit: links[k]!.agreementUnit }))
  await repos.payments.update(id, { ...content, status: 'draft', approvals: [] }, ctx.actor.id)
}

/** O administrador exclui em qualquer situação, com os anexos (o router passa o repositório sem as regras por linha); nada muda no UAU */
export async function deletePayment(repos: Repositories, ctx: RequestContext, id: string) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  const admin = isGlobalAdmin(ctx.actor)
  if (!admin && p.status !== 'draft') throw new DomainError('PAYMENT_LOCKED', 'Só rascunhos podem ser excluídos. Cancele o processo.')
  const files = admin ? await repos.attachments.list({ workId: p.workId, entityType: 'payment_request', entityId: id }) : []
  await repos.payments.delete(id)
  await purgeAttachments(repos, files)
  await syncQcStatus(repos, p.competitionId)
}

export async function cancelPayment(repos: Repositories, ctx: RequestContext, id: string, reason: string) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  if (p.erpNumber !== null) throw new DomainError('PAYMENT_IN_ERP', `O ${label(p)} já está no UAU (processo nº ${p.erpNumber}): cancele lá.`)
  if (p.status === 'cancelled') return
  await repos.payments.update(id, { status: 'cancelled', cancelReason: reason }, ctx.actor.id)
  await syncQcStatus(repos, p.competitionId)
}

// ----------------------------------------------------------------------------- aprovação
export async function submitPayment(repos: Repositories, ctx: RequestContext, id: string) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  if (p.status !== 'draft') throw new DomainError('PAYMENT_LOCKED', `O ${label(p)} já foi enviado.`)
  // O IP da linha pode ter mudado no orçamento depois de o rascunho ser salvo; daqui em diante ele não muda mais
  const qc = p.competitionId ? await checkQcPayment(repos, p) : null
  const { currentBudgetId } = await loadWork(repos, p.workId)
  const lines = new Map((currentBudgetId ? await repos.catalog.listBudgetLines(currentBudgetId) : []).map((l) => [l.lineKey, l]))
  const items = qc?.items ?? p.items.map((i) => ({ ...i, packageCode: (lines.get(i.lineKey) ?? i).packageCode }))
  const issues = [...paymentIssues(p), ...items.filter((i) => !i.packageCode).map((i) => `A linha do item ${i.code} não tem IP: escolha o IP da linha no orçamento.`)]
  if (issues.length) throw new AppError('PAYMENT_INVALID', `Existem pendências no ${label(p)}.`, 422, issues)
  const submitted = { items, submittedAt: ctx.now().toISOString(), submittedBy: ctx.actor.id }
  // Dentro do saldo e dos preços do QC vale a aprovação dele; acima, segue a alçada do Assistente
  if (qc?.within) {
    await repos.payments.update(id, { ...submitted, status: 'approved', approvals: [] }, ctx.actor.id)
    await syncQcStatus(repos, p.competitionId)
    return { status: 'approved' as const, steps: 0 }
  }
  const plan = planFromFlows(await repos.approvalFlows.listFlows(), 'payment', { origin: null, requestKind: null, directorId: null }, Decimal.from(p.total))
  if (!plan) {
    throw new DomainError('PAYMENT_NO_FLOW', 'Não há fluxo ativo do Gerador de processos. O administrador configura em Fluxos de aprovação.')
  }
  await repos.payments.update(id, { ...submitted, status: 'submitted', approvals: plan.approvals }, ctx.actor.id)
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
  if (result.outcome === 'approved') await syncQcStatus(repos, p.competitionId)
  return { status: result.outcome === 'pending' ? ('submitted' as const) : result.outcome }
}

// ----------------------------------------------------------------------------- UAU
/** GP de QC ou acordo tem um item por linha do orçamento: o mesmo insumo no mesmo IP vai ao UAU como um item só */
function erpItems({ items, agreementId }: PaymentRecord) {
  const out = new Map<string, { code: string; description: string; unit: string; quantity: string; amount: string; planningCode: string }>()
  for (const [k, i] of items.entries()) {
    const source = i.qcKey ?? (agreementId && i.code)
    const key = source ? `${source}|${i.packageCode}` : String(k)
    const e = out.get(key)
    if (e) Object.assign(e, { quantity: Decimal.from(e.quantity).plus(i.quantity).toDb(), amount: Decimal.from(e.amount).plus(i.amount).toDb() })
    else out.set(key, { code: i.code, description: i.description, unit: i.unit, quantity: i.quantity, amount: i.amount, planningCode: i.packageCode! })
  }
  return [...out.values()]
}

/** deliveryOn: previsão de entrega informada no envio, para o processo aprovado antes de ela ser obrigatória */
export async function sendPaymentToErp(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string, deliveryOn: string | null = null) {
  const p = await loadPayment(repos, ctx, id, 'payment.manage')
  if (p.erpNumber !== null) throw new DomainError('PAYMENT_IN_ERP', `O ${label(p)} já está no UAU (processo nº ${p.erpNumber}).`)
  if (p.status !== 'approved') throw new DomainError('PAYMENT_NOT_APPROVED', 'Só o processo aprovado vai ao UAU.')
  const work = await loadWork(repos, p.workId)
  const [company, workCode] = (work.erpId ?? '').split(':')
  const supplier = p.supplierId ? await repos.catalog.getSupplier(p.supplierId) : null
  const problems = [
    !(company && workCode) && `A obra ${work.code} não tem a chave do UAU (empresa e obra).`,
    !(p.deliveryOn ?? deliveryOn) && 'Informe a data prevista de entrega.',
    (!supplier || supplier.isPlaceholder || !/^\d+$/.test(supplier.erpId ?? '')) &&
      `O fornecedor ${supplier?.legalName ?? ''} não tem o código de pessoa do UAU: cadastre-o no UAU e sincronize os fornecedores.`.replace('  ', ' '),
    !erp.pushPayment && 'O ERP configurado não recebe processos de pagamento.',
  ].filter((m): m is string => !!m)
  if (problems.length) throw new AppError('PAYMENT_ERP_INVALID', `Não dá para enviar ao UAU: ${problems.join(' ')}`, 422)

  const kind = PAYMENT_KIND[p.kind]
  const { erpNumber } = await erp.pushPayment!({
    company: company!,
    work: workCode!,
    supplierCode: supplier!.erpId!,
    processType: kind.processType,
    itemType: kind.itemType,
    controlStock: p.controlStock,
    trackDelivery: p.trackDelivery,
    deliveryOn: (p.deliveryOn ?? deliveryOn)!,
    notes: p.notes ? `${label(p)} · ${p.notes}` : label(p),
    items: erpItems(p),
    installments: p.installments.map((i) => ({
      dueOn: i.dueOn,
      amount: i.amount,
      barcode: i.barcode,
      invoice: i.invoice && { ...i.invoice, scope: INVOICE_SCOPE_CODE[i.invoice.scope] },
    })),
    // O GP não leva anexos: a tela não os oferece, e um antigo (que ninguém mais vê) faria o UAU recusar o envio
    files: [],
  })
  await repos.payments.update(id, { erpNumber, sentAt: ctx.now().toISOString(), deliveryOn: p.deliveryOn ?? deliveryOn }, ctx.actor.id)
  return { erpNumber }
}
