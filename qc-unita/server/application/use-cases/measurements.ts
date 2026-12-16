/**
 * Estruturas da obra (torres e pavimentos) e medições dos contratos gravados no UAU.
 * Leitura com contract.read; gravação e envio com contract.manage (permissão própria de medição depois).
 * Depois de enviada ao UAU, a estrutura ou a medição não muda nem sai; um envio que falhou no meio
 * continua de onde parou (cada passo gravado fica salvo na hora).
 */
import type { MeasurementDTO, SaveMeasurementInput, SaveStructureInput, WorkStructureDTO } from '../../../shared/contracts'
import { Decimal } from '../../../shared/domain/decimal'
import { DomainError } from '../../../shared/domain/competition/revision'
import type { ERPProvider } from '../../infrastructure/erp/erp-provider'
import { AppError, notFound, requirePermission, type RequestContext } from '../context'
import type { Repositories } from '../ports'
import { loadContract } from './contracts'

// ----------------------------------------------------------------------------- estruturas
export async function listStructures(repos: Repositories, ctx: RequestContext, workId: string) {
  requirePermission(ctx, 'contract.read', workId)
  return repos.structures.list(workId)
}

export async function createStructure(repos: Repositories, ctx: RequestContext, workId: string, input: SaveStructureInput) {
  requirePermission(ctx, 'contract.manage', workId)
  if (!(await repos.catalog.getWork(workId))) throw notFound('Obra')
  return { id: await repos.structures.create(workId, input, ctx.actor.id) }
}

async function loadStructure(repos: Repositories, ctx: RequestContext, id: string, permission: string) {
  const s = await repos.structures.get(id)
  if (!s) throw notFound('Estrutura')
  requirePermission(ctx, permission, s.workId)
  return s
}

const assertStructureDraft = (s: WorkStructureDTO) => {
  if (s.erpCode !== null) throw new DomainError('STRUCTURE_IN_ERP', `A estrutura já foi gravada no UAU (código ${s.erpCode}) e não muda pelo app.`)
}

export async function updateStructure(repos: Repositories, ctx: RequestContext, id: string, input: SaveStructureInput) {
  const s = await loadStructure(repos, ctx, id, 'contract.manage')
  assertStructureDraft(s)
  await repos.structures.update(id, input, ctx.actor.id)
}

export async function deleteStructure(repos: Repositories, ctx: RequestContext, id: string) {
  const s = await loadStructure(repos, ctx, id, 'contract.manage')
  assertStructureDraft(s)
  await repos.structures.delete(id)
}

export async function sendStructureToErp(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string) {
  const s = await loadStructure(repos, ctx, id, 'contract.manage')
  if (s.sentAt) throw new DomainError('STRUCTURE_IN_ERP', `A estrutura já foi gravada no UAU (código ${s.erpCode}).`)
  const entries = s.entries.map((e) => ({ ...e }))
  let erpCode = s.erpCode
  await erp.pushStructure(
    { description: s.description, erpCode, entries },
    {
      async onCreated(code) {
        erpCode = code
        await repos.structures.update(id, { erpCode: code }, ctx.actor.id)
      },
      async onEntry(sequence) {
        for (const e of entries) if (e.sequence === sequence) e.sent = true
        await repos.structures.update(id, { entries }, ctx.actor.id)
      },
    },
  )
  await repos.structures.update(id, { sentAt: ctx.now().toISOString() }, ctx.actor.id)
  return { erpCode }
}

// ----------------------------------------------------------------------------- medições
export async function listMeasurements(repos: Repositories, ctx: RequestContext, contractId: string) {
  await loadContract(repos, ctx, contractId)
  return repos.measurements.list(contractId)
}

/**
 * Amarra ao contrato a estrutura da obra (torres e pavimentos) usada nas medições. Só estrutura da
 * mesma obra e já gravada no UAU; troca só antes da primeira medição do contrato.
 */
export async function setContractStructure(repos: Repositories, ctx: RequestContext, contractId: string, structureId: string | null) {
  const c = await loadContract(repos, ctx, contractId, 'contract.manage')
  if (structureId) {
    const s = await repos.structures.get(structureId)
    if (!s || s.workId !== c.work.id) throw new AppError('STRUCTURE_INVALID', 'Estrutura de outra obra.', 422)
    if (!s.sentAt) throw new AppError('STRUCTURE_INVALID', 'Grave a estrutura no UAU antes de usá-la no contrato.', 422)
  }
  if ((c.structureId ?? null) === structureId) return
  if ((await repos.measurements.list(contractId)).length) {
    throw new DomainError('CONTRACT_MEASURED', 'O contrato já tem medição: a estrutura não muda mais. Exclua as medições ainda não enviadas ao UAU para trocar.')
  }
  await repos.contracts.update(contractId, { structureId })
}

/** Sequências medíveis da estrutura: os itens (pavimentos), não os níveis (torres) */
export const measurableEntries = (s: WorkStructureDTO) => s.entries.filter((e) => e.kind === 'item')

/**
 * Itens medidos: do contrato e de serviço (o UAU mede serviço pelo acompanhamento). Contrato com
 * estrutura mede cada serviço por pavimento (o mesmo serviço pode vir em vários pavimentos).
 */
async function checkLines(repos: Repositories, ctx: RequestContext, contractId: string, input: SaveMeasurementInput, editingId: string | null = null) {
  const c = await loadContract(repos, ctx, contractId, 'contract.manage')
  if (!c.erpContractId) throw new DomainError('CONTRACT_NOT_IN_ERP', 'Envie o contrato ao UAU antes de medir.')
  const items = new Map(c.items.map((i) => [i.id, i]))
  const problems = input.lines.flatMap((l) => {
    const item = items.get(l.contractItemId)
    if (!item) return ['Item que não é deste contrato.']
    return /^IS/i.test(item.code) ? [] : [`O item ${item.code} não é serviço (IS): o UAU mede material pela entrega, fora do app.`]
  })
  const structure = c.structureId ? await repos.structures.get(c.structureId) : null
  if (structure) {
    const seqs = new Set(measurableEntries(structure).map((e) => e.sequence))
    for (const l of input.lines) {
      const code = items.get(l.contractItemId)?.code ?? ''
      if (!l.sequence) problems.push(`Informe o pavimento do item ${code}.`)
      else if (!seqs.has(l.sequence)) problems.push(`Pavimento ${l.sequence} fora da estrutura do contrato.`)
    }
  }
  if (input.supplierId && ![c.supplier, ...c.otherSuppliers].some((s) => s.id === input.supplierId)) problems.push('O fornecedor da medição não é deste contrato.')
  // O UAU recusa acompanhamento com data antes do início do contrato
  if (input.periodStart < c.startOn) problems.push(`O período começa antes do início do contrato (${c.startOn.split('-').reverse().join('/')}).`)
  // Não mede além do contratado: medições anteriores (menos a que está sendo editada) + esta
  const before = new Map<string, Decimal>()
  for (const m of await repos.measurements.list(contractId)) {
    if (m.id === editingId) continue
    for (const l of m.lines) before.set(l.contractItemId, (before.get(l.contractItemId) ?? Decimal.from(0)).plus(l.quantity))
  }
  const now = new Map<string, Decimal>()
  for (const l of input.lines) now.set(l.contractItemId, (now.get(l.contractItemId) ?? Decimal.from(0)).plus(l.quantity))
  for (const [itemId, q] of now) {
    const item = items.get(itemId)
    if (!item) continue
    const total = q.plus(before.get(itemId) ?? Decimal.from(0))
    if (total.gt(item.quantity)) {
      const fmt = (d: Decimal | string) => Number(Decimal.from(d).toFixed(4)).toLocaleString('pt-BR', { maximumFractionDigits: 4 })
      problems.push(`O item ${item.code} passa do contratado: ${fmt(total)} ${item.unit} medidos de ${fmt(item.quantity)} ${item.unit}.`)
    }
  }
  const keys = input.lines.map((l) => `${l.contractItemId}|${structure ? l.sequence : ''}`)
  if (new Set(keys).size !== keys.length) problems.push(structure ? 'Serviço repetido no mesmo pavimento.' : 'Item repetido na medição.')
  if (problems.length) throw new AppError('MEASUREMENT_INVALID', problems.join(' '), 422)
  return { c, structureId: structure?.id ?? null }
}

/** A medição usa a estrutura do contrato; sem ela, as linhas vão sem pavimento */
const clean = (input: SaveMeasurementInput, structureId: string | null) => ({
  ...input,
  supplierId: input.supplierId ?? null,
  structureId,
  lines: input.lines.map((l) => ({ ...l, sequence: structureId ? l.sequence : null, trackingCode: null })),
})

export async function createMeasurement(repos: Repositories, ctx: RequestContext, contractId: string, input: SaveMeasurementInput) {
  const { structureId } = await checkLines(repos, ctx, contractId, input)
  return { id: await repos.measurements.create(contractId, clean(input, structureId), ctx.actor.id) }
}

async function loadMeasurement(repos: Repositories, id: string): Promise<MeasurementDTO> {
  const m = await repos.measurements.get(id)
  if (!m) throw notFound('Medição')
  return m
}

const assertMeasurementDraft = (m: MeasurementDTO) => {
  if (m.erpNumber !== null || m.lines.some((l) => l.trackingCode)) {
    throw new DomainError('MEASUREMENT_IN_ERP', 'A medição já começou a ser gravada no UAU e não muda pelo app.')
  }
}

export async function updateMeasurement(repos: Repositories, ctx: RequestContext, id: string, input: SaveMeasurementInput) {
  const m = await loadMeasurement(repos, id)
  const { structureId } = await checkLines(repos, ctx, m.contractRequestId, input, id)
  assertMeasurementDraft(m)
  await repos.measurements.update(id, clean(input, structureId), ctx.actor.id)
}

export async function deleteMeasurement(repos: Repositories, ctx: RequestContext, id: string) {
  const m = await loadMeasurement(repos, id)
  await loadContract(repos, ctx, m.contractRequestId, 'contract.manage')
  assertMeasurementDraft(m)
  await repos.measurements.delete(id)
}

export async function sendMeasurementToErp(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string) {
  const m = await loadMeasurement(repos, id)
  const c = await loadContract(repos, ctx, m.contractRequestId, 'contract.manage')
  if (m.erpNumber !== null) throw new DomainError('MEASUREMENT_IN_ERP', `A medição já foi gravada no UAU (nº ${m.erpNumber}).`)
  if (!c.erpContractId) throw new DomainError('CONTRACT_NOT_IN_ERP', 'Envie o contrato ao UAU antes de medir.')
  const [company, work] = (c.work.erpId ?? '').split(':')
  if (!(company && work)) throw new AppError('MEASUREMENT_INVALID', `A obra ${c.work.code} não tem a chave do UAU (empresa e obra).`, 422)
  const supplier = m.supplierId ? [c.supplier, ...c.otherSuppliers].find((s) => s.id === m.supplierId) : c.supplier
  if (!supplier) throw new AppError('MEASUREMENT_INVALID', 'O fornecedor da medição não é mais deste contrato. Edite a medição e escolha outro.', 422)
  if (!/^\d+$/.test(supplier.erpId ?? '')) throw new AppError('MEASUREMENT_INVALID', `O fornecedor ${supplier.legalName} não tem o código de pessoa do UAU.`, 422)
  const structure = m.structureId ? await repos.structures.get(m.structureId) : null
  const index = new Map(c.items.map((i, n) => [i.id, n]))
  const lines = m.lines.map((l) => ({ ...l }))
  const { erpNumber } = await erp.pushMeasurement(
    {
      company,
      work,
      erpContractId: c.erpContractId,
      supplierCode: supplier.erpId!,
      periodStart: m.periodStart,
      periodEnd: m.periodEnd,
      notes: m.notes,
      structureCode: structure?.erpCode ?? null,
      contractItemCodes: c.items.map((i) => i.code),
      lines: lines.map((l) => ({
        itemIndex: index.get(l.contractItemId)!,
        code: c.items[index.get(l.contractItemId)!]!.code,
        quantity: l.quantity,
        sequence: l.sequence,
        trackingCode: l.trackingCode ?? null,
      })),
    },
    async (i, code) => {
      lines[i]!.trackingCode = code
      await repos.measurements.update(id, { lines }, ctx.actor.id)
    },
  )
  await repos.measurements.update(id, { erpNumber, sentAt: ctx.now().toISOString() }, ctx.actor.id)
  return { erpNumber }
}
