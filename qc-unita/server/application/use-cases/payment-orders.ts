/**
 * Situação real dos APs no UAU (só leitura): cada AP enviado vira uma ordem de compra (OC). Na entrega
 * parcial o UAU divide a OC em mais processos; o que falta entregar é o que segue na lista de entregas
 * pendentes com o número da OC. Nada é gravado no app.
 */
import type { PaymentOrderDTO } from '../../../shared/contracts'
import { Decimal } from '../../../shared/domain/decimal'
import { PAYMENT_KIND } from '../../../shared/domain/payment/payment'
import type { ErpPaymentOrder, ERPProvider } from '../../infrastructure/erp/erp-provider'
import { AppError, notFound, requirePermission, type RequestContext } from '../context'
import type { PaymentRecord, Repositories } from '../ports'

export function toOrder(p: PaymentRecord, order: ErpPaymentOrder | undefined): PaymentOrderDTO {
  // No processo de insumos planejados o item no UAU é o próprio IP
  const planned = PAYMENT_KIND[p.kind].itemType === 1
  const items = new Map<string, { code: string; description: string; unit: string; ordered: Decimal; amount: Decimal }>()
  for (const i of p.items) {
    const code = ((planned && i.packageCode) || i.code).toUpperCase()
    const e = items.get(code) ?? { code, description: i.description, unit: i.unit, ordered: Decimal.ZERO, amount: Decimal.ZERO }
    items.set(code, { ...e, ordered: e.ordered.plus(i.quantity), amount: e.amount.plus(i.amount) })
  }
  const rows = [...items.values()].map((i) => {
    const pending = (order?.pending ?? []).filter((x) => x.code.toUpperCase() === i.code)
    const left = Decimal.sum(pending.map((x) => x.quantity))
    return { ...i, left, pendingAmount: Decimal.sum(pending.map((x) => x.amount)), delivered: Decimal.max(Decimal.ZERO, i.ordered.minus(left)) }
  })
  const tracked = p.controlStock || p.trackDelivery || !!order?.pending.length
  const delivery = !order
    ? ('missing' as const)
    : !tracked
      ? ('untracked' as const)
      : !order.pending.length
        ? ('done' as const)
        : rows.some((r) => r.delivered.gt('0.001'))
          ? ('partial' as const)
          : ('waiting' as const)
  return {
    orderNumber: order?.orderNumber ?? null,
    delivery,
    pendingAmount: Decimal.sum((order?.pending ?? []).map((x) => x.amount)).toDb(),
    items: rows.map((r) => ({
      code: r.code, description: r.description, unit: r.unit, ordered: r.ordered.toDb(), amount: r.amount.toDb(),
      delivered: r.delivered.toDb(), pending: r.left.toDb(), pendingAmount: r.pendingAmount.toDb(),
    })),
    processes: order?.processes ?? [],
  }
}

async function read(repos: Repositories, erp: ERPProvider, workId: string, records: PaymentRecord[], withProcesses: boolean) {
  const sent = records.filter((p) => p.erpNumber !== null)
  if (!sent.length || !erp.readPaymentOrders) return new Map<string, PaymentOrderDTO>()
  const work = await repos.catalog.getWork(workId)
  const [company, code] = (work?.erpId ?? '').split(':')
  if (!company || !code) throw new AppError('PAYMENT_WORK', 'A obra não tem a chave do UAU (empresa e obra).', 422)
  const orders = new Map((await erp.readPaymentOrders({ company, work: code }, sent.map((p) => p.erpNumber!), withProcesses)).map((o) => [o.erpNumber, o]))
  return new Map(sent.map((p) => [p.id, toOrder(p, orders.get(p.erpNumber!))]))
}

/** APs da obra que já estão no UAU: OC e entrega (sem os pagamentos, que pedem uma leitura por AP) */
export async function listPaymentOrders(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string): Promise<Record<string, PaymentOrderDTO>> {
  requirePermission(ctx, 'payment.read', workId)
  return Object.fromEntries(await read(repos, erp, workId, await repos.payments.list({ workId }), false))
}

/** Um AP, com os processos (entregas) da OC e a situação do pagamento de cada parcela */
export async function getPaymentOrder(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string): Promise<PaymentOrderDTO | null> {
  const p = await repos.payments.get(id)
  if (!p) throw notFound('Processo de pagamento')
  requirePermission(ctx, 'payment.read', p.workId)
  return (await read(repos, erp, p.workId, [p], true)).get(id) ?? null
}
