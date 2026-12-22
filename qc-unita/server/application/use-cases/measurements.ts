/**
 * Medições dos contratos de serviço da obra, lidos do UAU (contrato, itens, preços e o que já foi
 * medido lá). A estrutura (torres e pavimentos) também vem do UAU, onde é ligada ao contrato.
 *
 *   draft ──submit──▶ submitted ──etapas──▶ approved ──send──▶ erpNumber (medição em aberto no UAU)
 *            ▲                         └──▶ rejected ──editar──┘ (volta a rascunho)
 *
 * Leitura com contract.read; lançar, editar, enviar à aprovação e ao UAU com measurement.manage;
 * decidir a etapa com approval.decide e o cargo da etapa (fluxo "measurement"). A aprovação final e
 * o pagamento seguem no UAU. Um envio que falhou no meio continua de onde parou.
 */
import type { ApprovalDTO, MeasurementContractDetailDTO, MeasurementContractDTO, MeasurementContractSummaryDTO, MeasurementDTO, SaveMeasurementInput } from '../../../shared/contracts'
import { currentStep, decide } from '../../../shared/domain/approval/approval-flow'
import { planFromFlows } from '../../../shared/domain/approval/flows'
import { DomainError } from '../../../shared/domain/competition/revision'
import { Decimal } from '../../../shared/domain/decimal'
import type { ERPProvider, ErpContractStructure } from '../../infrastructure/erp/erp-provider'
import { AppError, can, isGlobalAdmin, notFound, requirePermission, roleIdsFor, type RequestContext } from '../context'
import type { MeasurementContent, MeasurementRecord, Repositories } from '../ports'
import { canDecideCurrent, directorUsers } from './approval-flows'
import { purgeAttachments } from './attachments'

const label = (m: Pick<MeasurementRecord, 'number' | 'contractNumber'>) => `a medição ${m.number} do contrato ${m.contractNumber}`

/** Empresa e obra no UAU ("empresa:obra"); a obra do modo demonstração não tem empresa */
async function erpKey(repos: Repositories, workId: string) {
  const work = await repos.catalog.getWork(workId)
  if (!work) throw notFound('Obra')
  if (!work.erpId) throw new AppError('MEASUREMENT_WORK', `A obra ${work.code} não tem a chave do UAU (empresa e obra).`, 422)
  const [company, code] = work.erpId.split(':')
  return code ? { company: company!, work: code } : { company: '', work: company! }
}

// shortcut: lê todos os contratos da obra no UAU a cada abertura (1 chamada); guardar em cache se ficar lento
async function loadContract(repos: Repositories, erp: ERPProvider, workId: string, number: number): Promise<MeasurementContractDTO> {
  const key = await erpKey(repos, workId)
  let structureWarning: string | null = null
  const [contracts, structures, measured] = await Promise.all([
    erp.listServiceContracts(key),
    // Falha na Consulta Geral (permissão, atualização do UAU) não trava a medição: mede no total e avisa
    erp.listContractStructures(key).catch((e: Error) => {
      structureWarning = `Não foi possível ler a estrutura do contrato no UAU; a medição fica no total. ${e.message}`
      return new Map<number, ErpContractStructure>()
    }),
    erp.measuredQuantities({ company: key.company, contract: number }),
  ])
  const c = contracts.find((x) => x.number === number)
  if (!c) throw notFound(`Contrato ${number} (com serviço) da obra no UAU`)
  return {
    number: c.number,
    object: c.object,
    supplierCode: c.supplierCode,
    supplierName: c.supplierName,
    items: c.items.map((i) => ({ ...i, measured: measured.get(i.item) ?? '0' })),
    structure: structures.get(c.number) ?? null,
    structureWarning,
    suppliers: await appSuppliers(repos, workId, number),
  }
}

/** Contrato criado pelo app com múltiplos fornecedores: a medição pode sair em nome de qualquer um deles */
async function appSuppliers(repos: Repositories, workId: string, number: number) {
  const mine = (await repos.contracts.list({ workId })).find((c) => c.erpContractId === String(number) && c.status !== 'cancelled')
  const c = mine && (await repos.contracts.get(mine.id))
  if (!c?.otherSuppliers.length) return []
  return [c.supplier, ...c.otherSuppliers].map((s) => ({ id: s.id, name: s.tradeName || s.legalName, erpId: s.erpId }))
}

async function loadMeasurement(repos: Repositories, ctx: RequestContext, id: string, permission: string) {
  const m = await repos.measurements.get(id)
  if (!m) throw notFound('Medição')
  requirePermission(ctx, permission, m.workId)
  return m
}

// ----------------------------------------------------------------------------- leitura
export async function listMeasurementContracts(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string): Promise<MeasurementContractSummaryDTO[]> {
  requirePermission(ctx, 'contract.read', workId)
  return (await erp.listServiceContracts(await erpKey(repos, workId))).map((c) => ({ number: c.number, object: c.object, supplierName: c.supplierName }))
}

export async function getMeasurementContract(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string, number: number): Promise<MeasurementContractDetailDTO> {
  requirePermission(ctx, 'contract.read', workId)
  const [contract, records] = await Promise.all([loadContract(repos, erp, workId, number), repos.measurements.list({ workId, contractNumber: number })])
  return { contract, measurements: await toDtos(repos, ctx, records), canManage: can(ctx.actor, 'measurement.manage', workId) }
}

export async function toDtos(repos: Repositories, ctx: RequestContext, records: MeasurementRecord[]): Promise<MeasurementDTO[]> {
  if (!records.length) return []
  const [roles, people, users] = await Promise.all([repos.approvalFlows.listRoles(), repos.approvalFlows.listPeople(), directorUsers(repos)])
  const roleName = new Map(roles.map((r) => [r.id, r.name]))
  const personName = new Map(people.map((p) => [p.id, p.fullName]))
  return records.map((m) => {
    const approvals: ApprovalDTO[] = m.approvals.map((a) => ({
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
    const manage = can(ctx.actor, 'measurement.manage', m.workId)
    const started = m.erpNumber !== null || m.lines.some((l) => l.trackingCode)
    const open = m.status === 'draft' || m.status === 'rejected'
    return {
      id: m.id,
      workId: m.workId,
      contractNumber: m.contractNumber,
      number: m.number,
      status: m.status,
      periodStart: m.periodStart,
      periodEnd: m.periodEnd,
      supplierId: m.supplierId,
      notes: m.notes,
      lines: m.lines,
      total: m.total,
      approvals,
      erpNumber: m.erpNumber,
      sentAt: m.sentAt,
      createdAt: m.createdAt,
      createdByName: m.createdBy ? (personName.get(m.createdBy) ?? null) : null,
      can: {
        edit: manage && open,
        remove: isGlobalAdmin(ctx.actor) || (manage && m.status !== 'submitted' && !started),
        submit: manage && m.status === 'draft',
        decide: m.status === 'submitted' && can(ctx.actor, 'approval.decide', m.workId) && canDecideCurrent(ctx.actor, m.workId, approvals, users),
        send: manage && m.status === 'approved' && m.erpNumber === null,
      },
    }
  })
}

// ----------------------------------------------------------------------------- lançamento
/**
 * Linhas conferidas contra o contrato do UAU: só itens de serviço do contrato; com estrutura, cada
 * linha num pavimento dela; sem passar do contratado (medido no UAU + medições do app ainda fora dele).
 */
async function toContent(repos: Repositories, erp: ERPProvider, workId: string, number: number, input: SaveMeasurementInput, editingId: string | null): Promise<MeasurementContent> {
  const c = await loadContract(repos, erp, workId, number)
  const items = new Map(c.items.map((i) => [i.item, i]))
  const problems: string[] = []
  for (const l of input.lines) if (!items.has(l.item)) problems.push(`O item ${l.item} não é um serviço (IS) do contrato ${number}.`)
  const seqs = c.structure && new Set(c.structure.entries.filter((e) => e.kind === 'item').map((e) => e.sequence))
  if (seqs) {
    for (const l of input.lines) {
      if (!l.sequence) problems.push(`Informe o pavimento do item ${items.get(l.item)?.code ?? l.item}.`)
      else if (!seqs.has(l.sequence)) problems.push(`Pavimento ${l.sequence} fora da estrutura do contrato.`)
    }
  }
  if (input.supplierId && !c.suppliers.some((s) => s.id === input.supplierId)) problems.push('O fornecedor da medição não é deste contrato.')
  const keys = input.lines.map((l) => `${l.item}|${seqs ? l.sequence : ''}`)
  if (new Set(keys).size !== keys.length) problems.push(seqs ? 'Serviço repetido no mesmo pavimento.' : 'Item repetido na medição.')

  // Já medido: o que está no UAU + as medições do app que ainda não viraram medição lá (menos a editada)
  const pending = (await repos.measurements.list({ workId, contractNumber: number })).filter((m) => m.id !== editingId && m.erpNumber === null)
  const sum = (lines: { item: number; quantity: string }[], item: number) => Decimal.sum(lines.filter((l) => l.item === item).map((l) => Decimal.from(l.quantity)))
  for (const i of c.items) {
    const total = Decimal.from(i.measured).plus(sum(pending.flatMap((m) => m.lines), i.item)).plus(sum(input.lines, i.item))
    if (sum(input.lines, i.item).isPositive() && total.gt(i.quantity)) {
      const fmt = (d: Decimal | string) => Number(Decimal.from(d).toFixed(4)).toLocaleString('pt-BR', { maximumFractionDigits: 4 })
      problems.push(`O item ${i.code} passa do contratado: ${fmt(total)} ${i.unit} medidos de ${fmt(i.quantity)} ${i.unit}.`)
    }
  }
  if (problems.length) throw new AppError('MEASUREMENT_INVALID', problems.join(' '), 422)

  const lines = input.lines.map((l) => {
    const i = items.get(l.item)!
    return { item: l.item, code: i.code, unitPrice: i.unitPrice, quantity: Decimal.from(l.quantity).round(4).toDb(), percent: l.percent, sequence: seqs ? l.sequence : null, trackingCode: null }
  })
  return {
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    supplierId: input.supplierId ?? null,
    notes: input.notes || null,
    lines,
    total: Decimal.sum(lines.map((l) => Decimal.from(l.quantity).times(l.unitPrice))).round(2).toDb(),
  }
}

export async function createMeasurement(repos: Repositories, erp: ERPProvider, ctx: RequestContext, workId: string, number: number, input: SaveMeasurementInput) {
  requirePermission(ctx, 'measurement.manage', workId)
  return { id: await repos.measurements.create(workId, number, await toContent(repos, erp, workId, number, input, null), ctx.actor.id) }
}

export async function updateMeasurement(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string, input: SaveMeasurementInput) {
  const m = await loadMeasurement(repos, ctx, id, 'measurement.manage')
  if (m.status !== 'draft' && m.status !== 'rejected') throw new DomainError('MEASUREMENT_LOCKED', `${label(m)} já foi enviada e não muda mais.`)
  // Reprovada volta a rascunho ao ser corrigida; o plano é refeito no próximo envio
  await repos.measurements.update(id, { ...(await toContent(repos, erp, m.workId, m.contractNumber, input, id)), status: 'draft', approvals: [] }, ctx.actor.id)
}

/** O administrador exclui em qualquer situação, com os anexos (o router passa o repositório sem as regras por linha); nada muda no UAU */
export async function deleteMeasurement(repos: Repositories, ctx: RequestContext, id: string) {
  const m = await loadMeasurement(repos, ctx, id, 'measurement.manage')
  const admin = isGlobalAdmin(ctx.actor)
  if (!admin && (m.erpNumber !== null || m.lines.some((l) => l.trackingCode))) throw new DomainError('MEASUREMENT_IN_ERP', 'A medição já começou a ser gravada no UAU e não sai pelo app.')
  if (!admin && m.status === 'submitted') throw new DomainError('MEASUREMENT_LOCKED', 'A medição está em aprovação: peça para reprovar antes de excluir.')
  const files = admin ? await repos.attachments.list({ workId: m.workId, entityType: 'contract_measurement', entityId: id }) : []
  await repos.measurements.delete(id)
  await purgeAttachments(repos, files)
}

// ----------------------------------------------------------------------------- aprovação
export async function submitMeasurement(repos: Repositories, ctx: RequestContext, id: string) {
  const m = await loadMeasurement(repos, ctx, id, 'measurement.manage')
  if (m.status !== 'draft') throw new DomainError('MEASUREMENT_LOCKED', `${label(m)} já foi enviada.`)
  const plan = planFromFlows(await repos.approvalFlows.listFlows(), 'measurement', { origin: null, requestKind: null, directorId: null }, Decimal.from(m.total))
  if (!plan) throw new DomainError('MEASUREMENT_NO_FLOW', 'Não há fluxo ativo de Medição de contrato. O administrador configura em Fluxos de aprovação.')
  await repos.measurements.update(id, { status: 'submitted', approvals: plan.approvals, submittedAt: ctx.now().toISOString(), submittedBy: ctx.actor.id }, ctx.actor.id)
  return { status: 'submitted' as const, steps: plan.approvals.length }
}

export async function decideMeasurement(repos: Repositories, ctx: RequestContext, id: string, input: { decision: 'approved' | 'rejected' | 'returned'; comment?: string | null }) {
  const m = await loadMeasurement(repos, ctx, id, 'contract.read')
  if (m.status !== 'submitted') throw new DomainError('MEASUREMENT_NOT_SUBMITTED', `${label(m)} não está aguardando aprovação.`)
  if (!can(ctx.actor, 'approval.decide', m.workId)) throw new AppError('FORBIDDEN', 'Você não pode aprovar etapas.', 403)
  const comment = input.comment?.trim() || null
  if (input.decision === 'rejected' && !comment) throw new DomainError('MEASUREMENT_REJECT_COMMENT', 'Informe o motivo da reprovação.')
  const step = currentStep(m.approvals)
  if (!step) throw new DomainError('APPROVAL_CLOSED', 'Não há etapas pendentes.')
  const result = decide(m.approvals, {
    stepOrder: step.stepOrder,
    decision: input.decision,
    comment,
    actorId: ctx.actor.id,
    actorRoleIds: roleIdsFor(ctx.actor, m.workId),
    now: ctx.now().toISOString(),
    directorUsers: await directorUsers(repos),
  })
  await repos.measurements.update(id, { approvals: result.approvals, ...(result.outcome !== 'pending' && { status: result.outcome }) }, ctx.actor.id)
  return { status: result.outcome === 'pending' ? ('submitted' as const) : result.outcome }
}

// ----------------------------------------------------------------------------- UAU
/** Grava no UAU os anexos (no contrato), os acompanhamentos e a medição em aberto */
export async function sendMeasurementToErp(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string, planningMonth: string) {
  const m = await loadMeasurement(repos, ctx, id, 'measurement.manage')
  if (m.erpNumber !== null) throw new DomainError('MEASUREMENT_IN_ERP', `A medição já foi gravada no UAU (nº ${m.erpNumber}).`)
  if (m.status !== 'approved') throw new DomainError('MEASUREMENT_NOT_APPROVED', 'Só a medição aprovada vai ao UAU.')
  const key = await erpKey(repos, m.workId)
  const c = await loadContract(repos, erp, m.workId, m.contractNumber)
  const supplier = m.supplierId ? c.suppliers.find((s) => s.id === m.supplierId) : null
  if (m.supplierId && !supplier) throw new AppError('MEASUREMENT_INVALID', 'O fornecedor da medição não é mais deste contrato. Edite a medição e escolha outro.', 422)
  const supplierCode = supplier ? supplier.erpId : c.supplierCode
  if (!/^\d+$/.test(supplierCode ?? '')) throw new AppError('MEASUREMENT_INVALID', `O fornecedor ${supplier?.name ?? c.supplierName} não tem o código de pessoa do UAU.`, 422)

  const lines = m.lines.map((l) => ({ ...l }))
  const structureItemOf = (seq: string | null) => (seq && c.structure?.entries.find((e) => e.sequence === seq)?.itemCode) || null
  // Linha lançada num pavimento que a estrutura lida agora não tem (ou a leitura falhou): o UAU gravaria sem pavimento
  const lost = lines.filter((l) => l.sequence && !structureItemOf(l.sequence)).map((l) => l.sequence)
  if (lost.length) {
    throw new AppError('MEASUREMENT_INVALID', `${c.structureWarning ?? `A estrutura do contrato no UAU não tem mais ${[...new Set(lost)].join(', ')}.`} Nada foi enviado ao UAU.`, 422)
  }

  // Anexos primeiro: o UAU só recebe os que ainda não estão no contrato (pelo nome), então repetir é seguro
  const files = await repos.attachments.list({ workId: m.workId, entityType: 'contract_measurement', entityId: m.id })
  if (files.length) {
    await erp.pushAttachments({
      ...key,
      erpContractId: String(m.contractNumber),
      title: c.object,
      files: files.map((a) => ({ fileName: a.fileName, read: () => repos.storage.read(a.storagePath) })),
    })
  }
  const { erpNumber } = await erp.pushMeasurement(
    {
      ...key,
      erpContractId: String(m.contractNumber),
      supplierCode: supplierCode!,
      periodStart: m.periodStart,
      periodEnd: m.periodEnd,
      planningMonth,
      notes: m.notes,
      lines: lines.map((l) => ({ item: l.item, code: l.code, quantity: l.quantity, sequence: l.sequence, structureItem: structureItemOf(l.sequence), trackingCode: l.trackingCode ?? null })),
    },
    async (i, code) => {
      lines[i]!.trackingCode = code
      await repos.measurements.update(id, { lines }, ctx.actor.id)
    },
  )
  await repos.measurements.update(id, { erpNumber, sentAt: ctx.now().toISOString() }, ctx.actor.id)
  return { erpNumber }
}
