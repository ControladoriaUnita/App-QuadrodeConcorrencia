/**
 * Acordos corporativos da obra: lidos do UAU (Consulta Geral), amarrados às linhas do orçamento
 * vigente (a verba fica reservada na hora) e acompanhados por GPs, que abatem da reserva.
 *
 * Aparece o acordo vigente com algum insumo no orçamento da obra; o que já tem verba amarrada continua
 * na tela depois de vencer. Leitura com payment.read; amarrar e gerar GP com payment.manage. O GP do
 * acordo passa sempre pela alçada (ver submitPayment).
 */
import type { AgreementDTO, AgreementListDTO, SaveAgreementInput } from '../../../shared/contracts'
import { DomainError } from '../../../shared/domain/competition/revision'
import { Decimal } from '../../../shared/domain/decimal'
import { agreementBlock, agreementUsed } from '../../../shared/domain/payment/agreement'
import { paymentCode, paymentTotal } from '../../../shared/domain/payment/payment'
import type { ErpAgreement, ERPProvider } from '../../infrastructure/erp/erp-provider'
import { AppError, can, notFound, requirePermission, type RequestContext } from '../context'
import type { Repositories, WorkAgreementRecord } from '../ports'
import { listBudgetLinesUsage } from './works'

const norm = (code: string) => code.trim().toUpperCase()
const today = (ctx: RequestContext) => ctx.now().toISOString().slice(0, 10)
const addDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10)

async function erpKey(repos: Repositories, workId: string) {
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  if (!work.erpId) throw new AppError('AGREEMENT_WORK', `A obra ${work.code} não tem a chave do UAU (empresa e obra).`, 422)
  const [company, code] = work.erpId.split(':')
  return code ? { company: company!, work: code } : { company: '', work: company! }
}

async function readErp(repos: Repositories, erp: ERPProvider, workId: string) {
  if (!erp.listAgreements) throw new AppError('AGREEMENT_ERP', 'O ERP configurado não oferece acordos corporativos.', 422)
  const key = await erpKey(repos, workId)
  return { work: key.work, agreements: await erp.listAgreements(key.company) }
}

export async function listAgreements(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string): Promise<AgreementListDTO> {
  requirePermission(ctx, 'payment.read', workId)
  const [lines, saved, payments, remote] = await Promise.all([
    listBudgetLinesUsage(repos, ctx, workId, {}),
    repos.agreements.list(workId),
    repos.payments.list({ workId }),
    // UAU fora do ar não esconde o que já está amarrado
    readErp(repos, erp, workId).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })),
  ])
  const live = 'error' in remote ? [] : remote.agreements
  const work = 'error' in remote ? '' : remote.work
  const byNumber = new Map(live.map((a) => [a.number, a]))
  const savedBy = new Map(saved.map((s) => [s.number, s]))
  const suppliers = await repos.catalog.listSuppliersByErpId([...new Set([...live, ...saved].map((a) => a.supplierCode))])
  const supplierBy = new Map(suppliers.map((s) => [s.erpId!, s]))
  const codes = new Set(lines.map((l) => norm(l.code)))

  const items = [...new Set([...byNumber.keys(), ...savedBy.keys()])].flatMap((number): AgreementDTO[] => {
    const a = byNumber.get(number)
    const s = savedBy.get(number)
    const own = s ? payments.filter((p) => p.agreementId === s.id) : []
    const block = a ? agreementBlock(a, work, today(ctx)) : 'error' in remote ? 'Não foi possível consultar o UAU' : 'Não encontrado no UAU'
    if (!s?.items.length && !own.length && (block || !a!.items.some((i) => codes.has(norm(i.code))))) return []

    const priceBy = new Map(a?.items.map((i) => [norm(i.code), i]))
    const linked = new Map(s?.items.map((i) => [i.lineKey, i]))
    const used = s ? agreementUsed(payments, s.id) : new Map<string, Decimal>()
    const mine = new Set([s?.id, ...own.map((p) => p.id)])
    const rows: AgreementDTO['lines'] = lines
      .filter((l) => priceBy.has(norm(l.code)) || linked.has(l.lineKey))
      .map((l) => {
        const price = priceBy.get(norm(l.code))
        const link = linked.get(l.lineKey)
        return {
          lineKey: l.lineKey, code: l.code, description: l.description, unit: l.unit, activityWbs: l.activityWbs, activityDescription: l.activityDescription,
          packageCode: l.packageCode, total: l.total, unitCost: l.unitCost,
          unitPrice: price?.unitPrice ?? link!.unitPrice, agreementUnit: price?.unit ?? link!.agreementUnit,
          free: Decimal.from(l.total).minus(Decimal.sum(l.usage.filter((u) => !mine.has(u.competitionId)).map((u) => u.budgetValue))).toDb(),
          amount: link?.amount ?? '0', used: (used.get(l.lineKey) ?? Decimal.ZERO).toDb(), missing: false,
        }
      })
    // Linha amarrada que saiu do orçamento vigente: segue à vista, para ser desfeita
    const present = new Set(rows.map((r) => r.lineKey))
    for (const i of s?.items ?? []) {
      if (present.has(i.lineKey)) continue
      rows.push({
        lineKey: i.lineKey, code: i.code, description: i.description, unit: i.unit, activityWbs: '', activityDescription: '', packageCode: null, total: '0', unitCost: '0',
        unitPrice: i.unitPrice, agreementUnit: i.agreementUnit, free: '0', amount: i.amount, used: (used.get(i.lineKey) ?? Decimal.ZERO).toDb(), missing: true,
      })
    }
    const supplierCode = a?.supplierCode ?? s!.supplierCode
    const supplier = supplierBy.get(supplierCode)
    return [{
      id: s?.id ?? null, number, object: a?.object ?? s!.object,
      supplier: { id: supplier?.id ?? null, name: supplier ? supplier.tradeName || supplier.legalName : `Fornecedor UAU nº ${supplierCode}` },
      startsOn: a?.startsOn ?? null, endsOn: a?.endsOn ?? null, block, paymentDays: a?.paymentDays ?? null,
      lines: rows,
      payments: own.map((p) => ({ id: p.id, code: paymentCode(p.number), status: p.status, total: p.total, erpNumber: p.erpNumber })),
    }]
  })
  return {
    items: items.sort((a, b) => a.object.localeCompare(b.object, 'pt-BR') || a.number - b.number),
    warning: 'error' in remote ? remote.error : null,
    canManage: can(ctx.actor, 'payment.manage', workId),
  }
}

async function loadAgreement(repos: Repositories, erp: ERPProvider, workId: string, number: number) {
  const { work, agreements } = await readErp(repos, erp, workId)
  const agreement = agreements.find((a) => a.number === number)
  if (!agreement) throw notFound('Acordo corporativo')
  const saved = (await repos.agreements.list(workId)).find((a) => a.number === number) ?? null
  return { work, agreement, saved }
}

const save = (repos: Repositories, ctx: RequestContext, workId: string, a: ErpAgreement, items: WorkAgreementRecord['items']) =>
  repos.agreements.save(workId, { number: a.number, object: a.object, supplierCode: a.supplierCode, items }, ctx.actor.id)

/** Substitui as verbas amarradas ao acordo. Passar do saldo da linha é permitido e sinalizado, como no GP. */
export async function saveAgreement(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string, number: number, input: SaveAgreementInput) {
  requirePermission(ctx, 'payment.manage', workId)
  const { work, agreement, saved } = await loadAgreement(repos, erp, workId, number)
  const block = agreementBlock(agreement, work, today(ctx))
  const budgetId = (await repos.catalog.getWork(workId))?.currentBudgetId
  const lines = new Map((budgetId ? await repos.catalog.listBudgetLines(budgetId) : []).map((l) => [l.lineKey, l]))
  const priceBy = new Map(agreement.items.map((i) => [norm(i.code), i]))
  const before = new Map(saved?.items.map((i) => [i.lineKey, i]))
  const next = new Map(input.items.map((i) => [i.lineKey, Decimal.from(i.amount).round(2)]))

  const used = saved ? agreementUsed(await repos.payments.list({ workId }), saved.id) : new Map<string, Decimal>()
  for (const [lineKey, i] of before) {
    const amount = next.get(lineKey) ?? Decimal.ZERO
    if (amount.lt(i.amount) && amount.lt(used.get(lineKey) ?? Decimal.ZERO)) {
      throw new DomainError('AGREEMENT_IN_USE', `O insumo ${i.code} já tem ${used.get(lineKey)!.toFixed(2)} em GPs deste acordo: a verba não pode ficar abaixo disso.`)
    }
  }
  const items: WorkAgreementRecord['items'] = []
  for (const [lineKey, amount] of next) {
    if (!amount.isPositive()) continue
    const old = before.get(lineKey)
    if (block && amount.gt(old?.amount ?? '0')) throw new DomainError('AGREEMENT_BLOCKED', `Este acordo não recebe mais verba: ${block.toLowerCase()}.`)
    const l = lines.get(lineKey)
    const price = priceBy.get(norm(l?.code ?? old?.code ?? ''))
    if (l && price) items.push({ lineKey, code: l.code, description: l.description, unit: l.unit, agreementUnit: price.unit, unitPrice: price.unitPrice, amount: amount.toDb() })
    // Linha fora do orçamento ou insumo que saiu do acordo: só mantém ou reduz o que já estava
    else if (old && !amount.gt(old.amount)) items.push({ ...old, amount: amount.toDb() })
    else throw new AppError('AGREEMENT_LINE', 'Uma das linhas não está no orçamento vigente ou o insumo dela não está no acordo.', 422)
  }
  return { id: await save(repos, ctx, workId, agreement, items) }
}

/** Rascunho de GP com o saldo amarrado, ao preço atual do acordo; quem lança ajusta para a entrega ou nota da vez */
export async function createAgreementPayment(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string, number: number) {
  requirePermission(ctx, 'payment.manage', workId)
  const { work, agreement, saved } = await loadAgreement(repos, erp, workId, number)
  const block = agreementBlock(agreement, work, today(ctx))
  if (block) throw new DomainError('AGREEMENT_BLOCKED', `Este acordo não gera mais processos: ${block.toLowerCase()}.`)
  if (!saved?.items.length) throw new DomainError('AGREEMENT_NO_BUDGET', 'Amarre a verba dos insumos antes de gerar o processo.')
  const supplier = (await repos.catalog.listSuppliersByErpId([agreement.supplierCode]))[0]
  if (!supplier) throw new AppError('AGREEMENT_SUPPLIER', `O fornecedor do acordo (UAU nº ${agreement.supplierCode}) não está no app: sincronize os fornecedores.`, 422)

  const priceBy = new Map(agreement.items.map((i) => [norm(i.code), i]))
  const links = saved.items.map((i) => ({ ...i, unitPrice: priceBy.get(norm(i.code))?.unitPrice ?? i.unitPrice }))
  // Preço reajustado no UAU: o GP e a tela passam a conferir pelo atual
  if (links.some((l, k) => l.unitPrice !== saved.items[k]!.unitPrice)) await save(repos, ctx, workId, agreement, links)

  const budgetId = (await repos.catalog.getWork(workId))?.currentBudgetId
  const lines = new Map((budgetId ? await repos.catalog.listBudgetLines(budgetId) : []).map((l) => [l.lineKey, l]))
  const used = agreementUsed(await repos.payments.list({ workId }), saved.id)
  const items = links.flatMap((i) => {
    const l = lines.get(i.lineKey)
    const left = Decimal.from(i.amount).minus(used.get(i.lineKey) ?? Decimal.ZERO)
    if (!l || !priceBy.has(norm(i.code)) || !left.isPositive()) return []
    return [{ lineKey: i.lineKey, code: l.code, description: l.description, unit: l.unit, packageCode: l.packageCode, quantity: left.div(i.unitPrice, 4).toDb(), amount: left.toDb() }]
  })
  if (!items.length) throw new DomainError('AGREEMENT_NO_BALANCE', 'Toda a verba amarrada a este acordo já está em processos.')
  const total = paymentTotal(items).toDb()
  return repos.payments.create(
    workId,
    {
      agreementId: saved.id, kind: 'general', supplierId: supplier.id,
      // No GP um exclui o outro; com os dois marcados no acordo, fica a entrega, que dá o saldo da OC
      controlStock: agreement.controlStock && !agreement.trackDelivery, trackDelivery: agreement.trackDelivery,
      deliveryOn: null, notes: `Acordo corporativo nº ${number}`, items, total,
      installments: [{ dueOn: addDays(today(ctx), agreement.paymentDays ?? 0), amount: total, invoice: null, barcode: null }],
    },
    ctx.actor.id,
  )
}
