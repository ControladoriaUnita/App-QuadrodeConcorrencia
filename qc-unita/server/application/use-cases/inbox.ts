/**
 * Fila do aprovador ("Minhas aprovações"): os QCs em que é a vez dele decidir e os contratos
 * dos QCs em que ele decidiu a última etapa, ainda não enviados ao UAU; e os aditivos e
 * distratos, os processos do Assistente de Pagamentos e as medições de contrato em que é a vez dele.
 */
import type { ApprovalDTO, ApprovalInboxDTO } from '../../../shared/contracts'
import { can, type RequestContext } from '../context'
import type { Repositories } from '../ports'
import { directorUsers } from './approval-flows'
import { withCapabilities } from './competitions'
import { addendaWithApprovals, isAddendumTurn, isLastApprover } from './contracts'
import { toDtos as measurementDtos } from './measurements'
import { toDtos } from './payments'

const currentStepName = (approvals: ApprovalDTO[]) => approvals.filter((a) => a.status === 'pending').sort((a, b) => a.stepOrder - b.stepOrder)[0]?.stepName

export async function getApprovalInbox(repos: Repositories, ctx: RequestContext): Promise<ApprovalInboxDTO> {
  const [inApproval, contracts, users] = await Promise.all([
    repos.competitions.list({ status: 'in_approval' }),
    repos.contracts.list({}),
    directorUsers(repos),
  ])
  const competitions = await Promise.all(
    inApproval
      .filter((c) => can(ctx.actor, 'competition.read', c.workId))
      .map(async (c) => {
        const data = await repos.competitions.getData(c.id)
        const step = data?.approvals.filter((a) => a.status === 'pending').sort((a, b) => a.stepOrder - b.stepOrder)[0]
        return data && step && withCapabilities(ctx, data, users).can.decide ? { ...c, stepName: step.stepName } : null
      }),
  )
  const toSend = await Promise.all(
    contracts
      .filter((c) => c.status === 'submitted' && !c.erpContractId && can(ctx.actor, 'contract.read', c.workId))
      .map(async (c) => {
        const data = await repos.contracts.get(c.id)
        return data && (await isLastApprover(repos, ctx, data)) ? c : null
      }),
  )
  const addenda = await Promise.all(
    (await repos.contracts.listAddenda({ status: 'submitted' })).map(async ({ id, contractId }) => {
      const c = await repos.contracts.get(contractId)
      if (!c || c.status === 'cancelled' || !can(ctx.actor, 'contract.read', c.work.id)) return null
      const a = (await addendaWithApprovals(repos, c)).find((x) => x.id === id)
      if (!a || !isAddendumTurn(ctx, c.work.id, a, users)) return null
      return {
        id,
        kind: a.kind,
        number: a.number,
        contractId,
        contractCode: c.code,
        workId: c.work.id,
        workCode: c.work.code,
        supplierName: c.supplier.tradeName || c.supplier.legalName,
        total: a.totalDelta,
        stepName: currentStepName(a.approvals) ?? 'Gerência ou Diretoria',
      }
    }),
  )
  const submitted = (await repos.payments.list({ status: 'submitted' })).filter((p) => can(ctx.actor, 'payment.read', p.workId))
  const works = new Map((await repos.catalog.listWorks()).map((w) => [w.id, w.code]))
  const payments = (await toDtos(repos, ctx, submitted))
    .filter((p) => p.can.decide)
    .map((p) => ({
      id: p.id,
      workId: p.workId,
      workCode: works.get(p.workId) ?? '—',
      code: p.code,
      supplierName: p.supplier?.legalName ?? null,
      total: p.total,
      stepName: p.approvals.find((a) => a.status === 'pending')?.stepName ?? '',
    }))
  const toDecide = (await repos.measurements.list({ status: 'submitted' })).filter((m) => can(ctx.actor, 'contract.read', m.workId))
  const measurements = (await measurementDtos(repos, ctx, toDecide))
    .filter((m) => m.can.decide)
    .map((m) => ({
      id: m.id,
      workId: m.workId,
      workCode: works.get(m.workId) ?? '—',
      contractNumber: m.contractNumber,
      number: m.number,
      total: m.total,
      stepName: m.approvals.find((a) => a.status === 'pending')?.stepName ?? '',
    }))
  return { competitions: competitions.filter((c) => c !== null), contracts: toSend.filter((c) => c !== null), addenda: addenda.filter((a) => a !== null), payments, measurements }
}
