import { expect, it } from 'vitest'
import type { ErpPaymentOrder } from '../../infrastructure/erp/erp-provider'
import type { PaymentRecord } from '../ports'
import { toOrder } from './payment-orders'

const item = (code: string, quantity: string, amount: string, packageCode = 'IP00101') => ({ lineKey: 'k', code, description: code, unit: 'kg', packageCode, quantity, amount })
const ap = { kind: 'general', controlStock: true, trackDelivery: false, items: [item('IM00012', '6', '60'), item('IM00012', '4', '40'), item('IM00013', '1', '5')] } as unknown as PaymentRecord
const order = (pending: ErpPaymentOrder['pending']): ErpPaymentOrder => ({ erpNumber: 57, orderNumber: 30, pending, processes: [] })
const p = (code: string, quantity: string, amount: string) => ({ code, quantity, amount })

it('saldo da OC por insumo: pedido (linhas somadas), entregue e o que falta', () => {
  const o = toOrder(ap, order([p('IM00012', '2.5', '25')]))
  expect(o.delivery).toBe('partial')
  expect(Number(o.pendingAmount)).toBe(25)
  expect(o.items.map((i) => [i.code, Number(i.ordered), Number(i.delivered), Number(i.pending)])).toEqual([['IM00012', 10, 7.5, 2.5], ['IM00013', 1, 1, 0]])
})

it('situação: aguardando, entregue, sem controle de entrega e excluído no UAU', () => {
  expect(toOrder(ap, order([p('IM00012', '10', '100'), p('IM00013', '1', '5')])).delivery).toBe('waiting')
  expect(toOrder(ap, order([])).delivery).toBe('done')
  expect(toOrder({ ...ap, controlStock: false }, order([])).delivery).toBe('untracked')
  expect(toOrder(ap, undefined).delivery).toBe('missing')
})

it('insumos planejados: no UAU o item é o próprio IP', () => {
  const o = toOrder({ ...ap, kind: 'planned', items: [item('IM00012', '10', '100')] } as unknown as PaymentRecord, order([p('IP00101', '4', '40')]))
  expect(o.items.map((i) => [i.code, Number(i.delivered)])).toEqual([['IP00101', 6]])
})
