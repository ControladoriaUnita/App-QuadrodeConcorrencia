/**
 * Fluxo de aprovação sequencial com alçadas por valor.
 *
 * - O plano é gerado no envio: etapas ativas cujo `minAmount` é nulo ou ≤ valor do QC.
 * - Decisões seguem a ordem: só a primeira etapa pendente pode ser decidida.
 * - Quem decide precisa possuir o papel da etapa (global ou na obra).
 * - Reprovação exige comentário e encerra o fluxo (demais etapas → skipped).
 * - Devolução exige motivo e reabre a etapa aprovada anterior, que fica pendente com o motivo no
 *   comentário (pendente com comentário = devolvida); a etapa que devolveu espera a nova decisão.
 * - Todas aprovadas → revisão aprovada.
 */
import { Decimal } from '../decimal'
import { DomainError } from '../competition/revision'
import type { ApprovalStatus } from '../competition/types'

export interface ApprovalStepConfig {
  stepOrder: number
  name: string
  roleId: string
  minAmount: Decimal | null
  active: boolean
}

export interface ApprovalInstance {
  stepOrder: number
  stepName: string
  roleId: string
  /** Etapa do diretor responsável do pedido (ver ./flows.ts) */
  directorId?: string | null
  status: ApprovalStatus
  decidedBy: string | null
  decidedAt: string | null
  comment: string | null
}

export type FlowOutcome = 'pending' | 'approved' | 'rejected'

export function buildApprovalPlan(steps: ApprovalStepConfig[], amount: Decimal): ApprovalInstance[] {
  const plan = steps
    .filter((s) => s.active && (s.minAmount === null || amount.gte(s.minAmount)))
    .sort((a, b) => a.stepOrder - b.stepOrder)
    .map<ApprovalInstance>((s) => ({
      stepOrder: s.stepOrder,
      stepName: s.name,
      roleId: s.roleId,
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      comment: null,
    }))
  if (!plan.length) throw new DomainError('APPROVAL_PLAN_EMPTY', 'Nenhuma etapa de aprovação configurada.')
  return plan
}

export function currentStep(approvals: ApprovalInstance[]): ApprovalInstance | null {
  return [...approvals].sort((a, b) => a.stepOrder - b.stepOrder).find((a) => a.status === 'pending') ?? null
}

/** Etapa que recebe a devolução: a última aprovada antes da atual (null na primeira etapa) */
export function previousStep<T extends { stepOrder: number; status: ApprovalStatus }>(approvals: T[]): T | null {
  const sorted = [...approvals].sort((a, b) => a.stepOrder - b.stepOrder)
  const current = sorted.findIndex((a) => a.status === 'pending')
  return current < 0 ? null : (sorted.slice(0, current).reverse().find((a) => a.status === 'approved') ?? null)
}

export function flowOutcome(approvals: ApprovalInstance[]): FlowOutcome {
  if (approvals.some((a) => a.status === 'rejected')) return 'rejected'
  if (approvals.length && approvals.every((a) => a.status === 'approved' || a.status === 'skipped')) return 'approved'
  return 'pending'
}

export interface DecisionInput {
  stepOrder: number
  decision: 'approved' | 'rejected' | 'returned'
  actorId: string
  actorRoleIds: string[]
  comment?: string | null
  now: string
  /**
   * Usuário ligado ao diretor de cada etapa de diretor (directorId → userId). Diretor com usuário:
   * ele ou outro diretor (com usuário ligado) decide a etapa — os diretores aprovam os QCs uns dos
   * outros; quando outro diretor decide, o dono do pedido deve ser avisado. Diretor sem usuário:
   * qualquer um com o papel da etapa.
   */
  directorUsers?: Map<string, string | null>
}

/**
 * Quem pode decidir a etapa de diretor: o diretor dela ou outro diretor (usuário ligado a algum
 * diretor). `cross` = decidido por outro diretor (aviso ao dono do pedido).
 */
export function directorStepAccess(stepDirectorId: string | null | undefined, actorId: string, directorUsers: Map<string, string | null> | undefined) {
  const owner = stepDirectorId ? (directorUsers?.get(stepDirectorId) ?? null) : null
  if (!owner || owner === actorId) return { allowed: true, cross: false }
  const isDirector = [...(directorUsers?.values() ?? [])].includes(actorId)
  return { allowed: isDirector, cross: isDirector }
}

export function decide(approvals: ApprovalInstance[], input: DecisionInput): { approvals: ApprovalInstance[]; outcome: FlowOutcome; crossDirector: boolean } {
  const step = currentStep(approvals)
  if (!step) throw new DomainError('APPROVAL_CLOSED', 'Não há etapas pendentes.')
  if (step.stepOrder !== input.stepOrder) {
    throw new DomainError('APPROVAL_OUT_OF_ORDER', `A etapa atual é "${step.stepName}".`)
  }
  if (!input.actorRoleIds.includes(step.roleId)) {
    throw new DomainError('APPROVAL_FORBIDDEN', `Você não possui o papel exigido para "${step.stepName}".`)
  }
  const access = directorStepAccess(step.directorId, input.actorId, input.directorUsers)
  if (!access.allowed) {
    throw new DomainError('APPROVAL_FORBIDDEN', `A etapa "${step.stepName}" é do diretor responsável pelo pedido (ou de outro diretor).`)
  }
  if (input.decision === 'rejected' && !input.comment?.trim()) {
    throw new DomainError('APPROVAL_COMMENT_REQUIRED', 'Informe o motivo da reprovação.')
  }
  if (input.decision === 'returned') {
    const reason = input.comment?.trim()
    if (!reason) throw new DomainError('APPROVAL_COMMENT_REQUIRED', 'Informe o motivo da devolução.')
    const previous = previousStep(approvals)
    if (!previous) throw new DomainError('APPROVAL_NO_PREVIOUS', 'Esta é a primeira etapa: não há aprovador anterior. Para voltar a quem enviou, reprove.')
    const returned = approvals.map((a) =>
      a.stepOrder === previous.stepOrder ? { ...a, status: 'pending' as const, decidedBy: null, decidedAt: null, comment: reason } : a,
    )
    return { approvals: returned, outcome: 'pending', crossDirector: access.cross }
  }
  const { decision } = input

  const next = approvals.map((a) => {
    if (a.stepOrder === step.stepOrder) {
      return { ...a, status: decision, decidedBy: input.actorId, decidedAt: input.now, comment: input.comment ?? null }
    }
    if (decision === 'rejected' && a.status === 'pending') return { ...a, status: 'skipped' as const }
    return a
  })
  return { approvals: next, outcome: flowOutcome(next), crossDirector: access.cross }
}
