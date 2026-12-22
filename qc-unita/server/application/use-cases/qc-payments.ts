/**
 * QC de material: em vez de contrato, gera APs (Assistente de Pagamentos) até o saldo aprovado.
 * O saldo é o da revisão aprovada, por fornecedor e insumo, menos os APs ativos do QC.
 */
import type { QcPaymentsDTO, SavePaymentInput, SupplierDTO } from '../../../shared/contracts'
import { buildQcMap } from '../../../shared/domain/competition/qc-map'
import { DomainError } from '../../../shared/domain/competition/revision'
import { Decimal } from '../../../shared/domain/decimal'
import { paymentCode, paymentTotal } from '../../../shared/domain/payment/payment'
import { amountsByKey, purchaseRows, purchasesOf, withinPurchase } from '../../../shared/domain/payment/qc-purchase'
import { AppError, can, notFound, requirePermission, type RequestContext } from '../context'
import type { PaymentRecord, Repositories } from '../ports'
import { approvalFlowPdf } from './approval-pdf'
import { qcWorkbook } from './backup-workbook'
import { competitionAttachments, contractSourceRevision } from './contracts'

/** Compras aprovadas do QC; vazio enquanto não houver revisão aprovada */
async function approvedPurchases(repos: Repositories, competitionId: string) {
  const data = await contractSourceRevision(repos, competitionId)
  if (!data) return []
  return data.revision.status === 'approved' ? purchasesOf(data, buildQcMap(data)) : []
}

const usedOf = (payments: PaymentRecord[], supplierId: string | null, statuses: PaymentRecord['status'][], exceptId?: string) =>
  amountsByKey(payments.filter((p) => p.id !== exceptId && p.supplierId === supplierId && statuses.includes(p.status)).flatMap((p) => p.items))

export async function listQcPayments(repos: Repositories, ctx: RequestContext, competitionId: string, exceptId?: string): Promise<QcPaymentsDTO> {
  const data = await repos.competitions.getData(competitionId)
  if (!data) throw notFound('Concorrência')
  const { workId } = data.competition
  requirePermission(ctx, 'competition.read', workId)
  requirePermission(ctx, 'payment.read', workId)
  const [purchases, payments] = await Promise.all([approvedPurchases(repos, competitionId), repos.payments.list({ competitionId })])
  const suppliers = await Promise.all(
    purchases.map(async ({ supplierId, items }) => {
      const used = usedOf(payments, supplierId, ['draft', 'submitted', 'approved'], exceptId)
      const s = await repos.catalog.getSupplier(supplierId)
      return {
        id: supplierId,
        name: s?.tradeName || s?.legalName || '—',
        items: items.map((i) => ({
          key: i.key, code: i.code, description: i.description, unit: i.unit,
          unitPrice: i.unitPrice.toDb(), quantity: i.quantity.toDb(),
          usedQuantity: (used.get(i.key)?.quantity ?? Decimal.ZERO).toDb(),
          usedAmount: (used.get(i.key)?.amount ?? Decimal.ZERO).toDb(),
        })),
      }
    }),
  )
  return {
    suppliers,
    payments: payments.map((p) => ({ id: p.id, code: paymentCode(p.number), status: p.status, supplierId: p.supplierId, total: p.total, erpNumber: p.erpNumber })),
    canManage: can(ctx.actor, 'payment.manage', workId),
  }
}

async function currentIps(repos: Repositories, workId: string) {
  const work = await repos.catalog.getWork(workId)
  const lines = work?.currentBudgetId ? await repos.catalog.listBudgetLines(work.currentBudgetId) : []
  return new Map(lines.map((l) => [l.lineKey ?? '', l.packageCode]))
}

/** Rascunho de AP com todo o saldo do fornecedor; quem lança ajusta para a entrega ou nota da vez */
export async function createQcPayment(repos: Repositories, ctx: RequestContext, competitionId: string, supplierId: string) {
  const data = await repos.competitions.getData(competitionId)
  if (!data) throw notFound('Concorrência')
  const { workId, requestKind } = data.competition
  requirePermission(ctx, 'payment.manage', workId)
  if (requestKind !== 'material') throw new DomainError('QC_PAYMENT_KIND', 'Só o QC de material gera processo de pagamento.')
  if ((await repos.contracts.list({ competitionId })).some((c) => c.status !== 'cancelled')) {
    throw new DomainError('QC_PAYMENT_CONTRACT', 'Este QC já tem solicitação de contrato. Cancele-a para gerar processos de pagamento.')
  }
  const purchase = (await approvedPurchases(repos, competitionId)).find((p) => p.supplierId === supplierId)
  if (!purchase) throw new DomainError('QC_PAYMENT_NOT_APPROVED', 'O processo de pagamento sai do QC aprovado, para um fornecedor vencedor.')
  const used = usedOf(await repos.payments.list({ competitionId }), supplierId, ['draft', 'submitted', 'approved'])
  const ips = await currentIps(repos, workId)
  const items = purchase.items.flatMap((i) => {
    const left = i.quantity.minus(used.get(i.key)?.quantity ?? Decimal.ZERO)
    return left.isPositive() ? purchaseRows(i, left, left.times(i.unitPrice).round(2), ips) : []
  })
  if (!items.length) throw new DomainError('QC_PAYMENT_NO_BALANCE', 'Todo o saldo deste fornecedor já está em processos de pagamento.')
  const total = paymentTotal(items).toDb()
  return repos.payments.create(
    workId,
    {
      competitionId, kind: 'general', supplierId, controlStock: false, trackDelivery: false, deliveryOn: null, notes: null, items, total,
      installments: [{ dueOn: ctx.now().toISOString().slice(0, 10), amount: total, invoice: null, barcode: null }],
    },
    ctx.actor.id,
  )
}

/** Itens do AP do QC a partir do que foi digitado por insumo (lineKey = chave do insumo no QC) */
export async function qcPaymentItems(repos: Repositories, p: PaymentRecord, input: SavePaymentInput['items']) {
  const purchase = (await approvedPurchases(repos, p.competitionId!)).find((x) => x.supplierId === p.supplierId)
  const byKey = new Map(purchase?.items.map((i) => [i.key, i]))
  const ips = await currentIps(repos, p.workId)
  return input.flatMap((i) => {
    const item = byKey.get(i.lineKey)
    if (!item) throw new AppError('PAYMENT_LINE', `O insumo ${i.lineKey.split('|')[0]} não está no aprovado deste fornecedor no QC.`, 422)
    return purchaseRows(item, Decimal.from(i.quantity).round(4), Decimal.from(i.amount).round(2), ips)
  })
}

/**
 * No envio: itens com o IP atual e se o AP cabe no saldo aprovado (aí vale a aprovação do QC).
 * shortcut: dois envios no mesmo instante leem o mesmo saldo; travar no banco se acontecer.
 */
export async function checkQcPayment(repos: Repositories, p: PaymentRecord) {
  const ap = amountsByKey(p.items)
  const items = await qcPaymentItems(repos, p, [...ap].map(([lineKey, a]) => ({ lineKey, quantity: a.quantity.toDb(), amount: a.amount.toDb() })))
  const purchase = (await approvedPurchases(repos, p.competitionId!)).find((x) => x.supplierId === p.supplierId)!
  const used = usedOf(await repos.payments.list({ competitionId: p.competitionId! }), p.supplierId, ['submitted', 'approved'], p.id)
  return { items, within: withinPurchase(purchase.items, ap, used) }
}

/**
 * A concorrência que vai ao UAU com o AP: o quadro aprovado (planilha), o PDF das aprovações e os
 * anexos do QC (os gerais e os do fornecedor do AP, como no contrato).
 */
export async function qcErpFiles(repos: Repositories, ctx: RequestContext, p: PaymentRecord, supplier: SupplierDTO) {
  const data = await contractSourceRevision(repos, p.competitionId!)
  if (!data) throw new AppError('PAYMENT_QC_FILES', 'Não deu para ler a concorrência deste processo e anexá-la. Nada foi enviado ao UAU.', 422)
  const { competition: c, revision } = data
  const generatedAt = ctx.now().toISOString()
  const attachments = await competitionAttachments(repos, p.workId, c.id, [supplier.id])
  const flow = {
    code: paymentCode(p.number), totalAmount: p.total, otherSuppliers: [], competition: c, supplier, revision, work: { code: c.workCode, name: c.workName },
  }
  return [
    { fileName: `Concorrência ${c.code}.xlsx`, read: () => qcWorkbook({ revisions: [data], currentRevisionId: revision.id, contracts: [], attachments, generatedAt }) },
    { fileName: `Fluxo de aprovação - ${c.code}.pdf`, read: () => approvalFlowPdf(flow, data.approvals, generatedAt) },
    ...attachments.map((a) => ({ fileName: a.fileName, read: () => repos.storage.read(a.storagePath) })),
  ]
}

/** QC aprovado com AP aprovado aparece como contratado; sem nenhum, volta à situação da revisão */
export async function syncQcStatus(repos: Repositories, competitionId: string | null) {
  const data = competitionId ? await repos.competitions.getData(competitionId) : null
  if (!data) return
  const [payments, contracts] = await Promise.all([repos.payments.list({ competitionId: competitionId! }), repos.contracts.list({ competitionId: competitionId! })])
  const done = payments.some((p) => p.status === 'approved') || contracts.some((c) => c.status !== 'draft' && c.status !== 'cancelled')
  const { status } = data.competition
  const rev = data.revision.status
  const next = done && status === 'approved' ? 'contracted' : !done && status === 'contracted' ? (rev === 'approved' || rev === 'in_approval' ? rev : 'open') : status
  if (next !== status) await repos.competitions.updateCompetition(competitionId!, { status: next })
}
