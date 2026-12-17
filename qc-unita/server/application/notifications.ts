/**
 * Avisos por e-mail à equipe da Unità:
 *   - quem decide a etapa atual recebe o pedido de aprovação (QC, aditivo e distrato);
 *   - quem acompanha o QC (criou, enviou ou é responsável) recebe as mudanças de situação.
 * São chamados pela camada HTTP depois da operação gravada; o simulado usa os casos de uso direto e
 * não dispara e-mail. Falha ou demora no envio vai para o log e nunca derruba a operação.
 */
import type { ApprovalDTO } from '../../shared/contracts'
import { ADDENDUM_KIND_LABEL } from '../../shared/domain/contract/addendum'
import type { EmailMessage, Mailer } from '../infrastructure/email/mailer'
import { noticeEmail } from '../infrastructure/email/templates'
import type { CompetitionData, Repositories } from './ports'
import { ADDENDUM_DECIDERS } from './use-cases/contracts'

export interface NoticeDeps {
  /** Sem as regras de acesso por linha: quem age nem sempre enxerga os usuários e cargos dos outros */
  repos: Repositories
  mailer: Mailer
  baseUrl: string
  /** Quem fez a mudança (não recebe o próprio aviso de mudança) */
  actor: { id: string; fullName: string }
}

const TIMEOUT_MS = 8_000

export async function deliver(deps: () => NoticeDeps | Promise<NoticeDeps>, build: (d: NoticeDeps) => Promise<(EmailMessage | null)[]>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const work = (async () => {
      const d = await deps()
      const mails = (await build(d)).filter((m) => m !== null)
      const failed = (await Promise.allSettled(mails.map((m) => d.mailer.send(m)))).find((r) => r.status === 'rejected')
      if (failed) throw failed.reason
    })()
    await Promise.race([work, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('tempo esgotado')), TIMEOUT_MS)))])
  } catch (e) {
    console.error('[aviso por e-mail] não enviado:', e instanceof Error ? e.message : e)
  } finally {
    clearTimeout(timer)
  }
}

// ----------------------------------------------------------------------------- destinatários
/** Usuários ativos, com e-mail e com algum cargo na obra */
async function usersOf(repos: Repositories, workId: string) {
  const { users, roles, permissions } = await repos.identity.loadAccess()
  const decide = permissions.find((p) => p.key === 'approval.decide')?.id
  return users
    .filter((u) => u.active && u.email)
    .map((u) => {
      const own = roles.filter((r) => u.grants.some((g) => g.roleId === r.id && (g.workId === null || g.workId === workId)))
      return { id: u.id, email: u.email!, roles: own, canDecide: own.some((r) => r.permissionIds.includes(decide ?? '')) }
    })
    .filter((u) => u.roles.length > 0)
}

const emails = (users: { id: string; email: string }[], ids: (string | null | undefined)[], except?: string) =>
  users.filter((u) => ids.includes(u.id) && u.id !== except).map((u) => u.email)

const pendingStep = (approvals: ApprovalDTO[]) => approvals.filter((a) => a.status === 'pending').sort((a, b) => a.stepOrder - b.stepOrder)[0] ?? null
const lastDecided = (approvals: ApprovalDTO[]) =>
  approvals.filter((a) => a.status === 'approved' || a.status === 'rejected').sort((a, b) => b.stepOrder - a.stepOrder)[0] ?? null

/** Quem decide a etapa: o diretor dela, quando tem usuário ligado; senão, todos com o papel na obra */
async function approverEmails(repos: Repositories, workId: string, step: ApprovalDTO) {
  return (await usersOf(repos, workId))
    .filter((u) => u.canDecide && (step.directorUserId ? u.id === step.directorUserId : u.roles.some((r) => r.id === step.roleId)))
    .map((u) => u.email)
}

/** Quem acompanha o QC, mais os indicados; nunca quem acabou de agir */
async function followerEmails(d: NoticeDeps, workId: string, competitionId: string, extra: (string | null | undefined)[] = []) {
  const [users, ids] = await Promise.all([usersOf(d.repos, workId), d.repos.competitions.followerIds(competitionId)])
  return emails(users, [...ids, ...extra], d.actor.id)
}

// ----------------------------------------------------------------------------- mensagens
const mail = (to: string[], m: Parameters<typeof noticeEmail>[0]): EmailMessage | null => (to.length ? { to, ...noticeEmail(m) } : null)

const rev = (n: number) => `rev${String(n).padStart(2, '0')}`

function qcView(d: NoticeDeps, data: CompetitionData) {
  const c = data.competition
  return {
    ref: c.code,
    lines: [
      ['Obra', `${c.workCode} — ${c.workName}`],
      ['Concorrência', `${c.code} — ${c.title}`],
      ['Revisão', rev(data.revision.number)],
    ] as [string, string][],
    url: `${d.baseUrl}/obras/${c.workId}/qc/${c.id}`,
    button: 'Abrir o QC',
  }
}

async function loadQc(d: NoticeDeps, revisionId: string) {
  const ref = await d.repos.competitions.getRevisionRef(revisionId)
  return ref ? d.repos.competitions.getData(ref.competitionId, revisionId) : null
}

async function askApproval(d: NoticeDeps, workId: string, step: ApprovalDTO | null, view: ReturnType<typeof qcView>, what: string) {
  if (!step) return null
  return mail(await approverEmails(d.repos, workId, step), {
    ...view,
    title: `${what} aguardando a sua aprovação`,
    lines: [...view.lines, ['Etapa', step.stepName], ['Enviado por', d.actor.fullName]],
  })
}

/** Devolução: quem decide a etapa reaberta recebe o pedido de rever; quem acompanha fica sabendo */
async function returned(d: NoticeDeps, workId: string, competitionId: string, step: ApprovalDTO | null, view: ReturnType<typeof qcView>, what: string) {
  if (!step) return []
  const approvers = await approverEmails(d.repos, workId, step)
  const followers = (await followerEmails(d, workId, competitionId)).filter((e) => !approvers.includes(e))
  const lines: [string, string][] = [...view.lines, ['Etapa', step.stepName], ['Devolvido por', d.actor.fullName], ['Motivo da devolução', step.comment ?? '—']]
  return [
    mail(approvers, { ...view, title: `${what} devolvido para você rever`, lines }),
    mail(followers, { ...view, title: `${what} devolvido à etapa “${step.stepName}”`, lines }),
  ]
}

function decisionText(step: ApprovalDTO, next: ApprovalDTO | null, what: string) {
  if (step.status === 'rejected') return `${what} reprovado`
  return next ? `${what}: etapa “${step.stepName}” aprovada` : `${what} aprovado`
}

const decisionLines = (step: ApprovalDTO, next: ApprovalDTO | null): [string, string][] => [
  ['Etapa', step.stepName],
  ['Decidido por', step.decidedByName ?? '—'],
  ...(step.comment ? [['Comentário', step.comment] as [string, string]] : []),
  ...(next ? [['Próxima etapa', next.stepName] as [string, string]] : []),
]

// ----------------------------------------------------------------------------- QC
export async function qcSubmitted(d: NoticeDeps, revisionId: string) {
  const data = await loadQc(d, revisionId)
  return data ? [await askApproval(d, data.competition.workId, pendingStep(data.approvals), qcView(d, data), 'QC')] : []
}

export async function qcDecided(d: NoticeDeps, revisionId: string) {
  const data = await loadQc(d, revisionId)
  const step = data && lastDecided(data.approvals)
  if (!step) return []
  const { workId, id } = data.competition
  const next = pendingStep(data.approvals)
  const view = qcView(d, data)
  // O diretor da etapa é avisado quando outro diretor decide no lugar dele
  const to = await followerEmails(d, workId, id, [step.directorUserId])
  return [
    mail(to, { ...view, title: decisionText(step, next, 'QC'), lines: [...view.lines, ...decisionLines(step, next)] }),
    await askApproval(d, workId, next, view, 'QC'),
  ]
}

export async function qcReturned(d: NoticeDeps, revisionId: string) {
  const data = await loadQc(d, revisionId)
  return data ? returned(d, data.competition.workId, data.competition.id, pendingStep(data.approvals), qcView(d, data), 'QC') : []
}

export async function qcRevised(d: NoticeDeps, revisionId: string) {
  const data = await loadQc(d, revisionId)
  if (!data) return []
  const view = qcView(d, data)
  return [
    mail(await followerEmails(d, data.competition.workId, data.competition.id), {
      ...view,
      title: 'Nova revisão do mapa de cotação',
      lines: [...view.lines, ['Motivo', data.revision.reason ?? '—'], ['Criada por', d.actor.fullName]],
    }),
  ]
}

export async function quoteReceived(d: NoticeDeps, competitionId: string, supplierName: string) {
  const data = await d.repos.competitions.getData(competitionId)
  if (!data) return []
  const view = qcView(d, data)
  return [
    mail(await followerEmails(d, data.competition.workId, competitionId), {
      ...view,
      title: 'Cotação recebida de fornecedor',
      lines: [...view.lines, ['Fornecedor', supplierName]],
    }),
  ]
}

// ----------------------------------------------------------------------------- contrato
async function contractView(d: NoticeDeps, contractId: string) {
  const c = await d.repos.contracts.get(contractId)
  if (!c) return null
  const view = {
    ref: c.code,
    lines: [
      ['Obra', `${c.work.code} — ${c.work.name}`],
      ['Contrato', `${c.code} — ${c.supplier.legalName}`],
      ['Concorrência', `${c.competition.code} — ${c.competition.title}`],
    ] as [string, string][],
    url: `${d.baseUrl}/obras/${c.work.id}/contratos/${c.id}`,
    button: 'Abrir o contrato',
  }
  return { c, view }
}

export async function contractChanged(d: NoticeDeps, contractId: string, change: 'submitted' | 'sent' | 'cancelled') {
  const v = await contractView(d, contractId)
  if (!v) return []
  const { c, view } = v
  // Contrato concluído: o último aprovador do QC também pode enviar ao UAU
  const sender = change === 'submitted' ? lastDecided(await d.repos.approvals.listForRevision(c.revision.id))?.decidedById : null
  const title = {
    submitted: 'Contrato concluído: falta enviar ao UAU',
    sent: 'Contrato enviado ao UAU',
    cancelled: 'Solicitação de contrato cancelada',
  }[change]
  const detail: [string, string][] = change === 'sent' ? [['Nº no UAU', c.erpContractId ?? '—']] : change === 'cancelled' ? [['Motivo', c.cancelReason ?? '—']] : []
  return [
    mail(await followerEmails(d, c.work.id, c.competition.id, [sender]), { ...view, title, lines: [...view.lines, ...detail, ['Por', d.actor.fullName]] }),
  ]
}

// ----------------------------------------------------------------------------- aditivo e distrato
async function addendumView(d: NoticeDeps, addendumId: string) {
  const ref = await d.repos.contracts.getAddendumRef(addendumId)
  const v = ref && (await contractView(d, ref.contractId))
  const a = v?.c.addenda.find((x) => x.id === addendumId)
  if (!v || !a) return null
  const label = ADDENDUM_KIND_LABEL[a.kind].singular
  const what = label.charAt(0).toUpperCase() + label.slice(1)
  return { c: v.c, a, what, view: { ...v.view, lines: [...v.view.lines, [what, `nº ${a.number}`], ['Motivo', a.reason]] as [string, string][] } }
}

export async function addendumSubmitted(d: NoticeDeps, addendumId: string) {
  const v = await addendumView(d, addendumId)
  if (!v) return []
  const step = pendingStep(v.a.approvals)
  if (step) return [await askApproval(d, v.c.work.id, step, v.view, v.what)]
  // Sem fluxo configurado: decisão única da Gerência/Diretoria
  const to = (await usersOf(d.repos, v.c.work.id)).filter((u) => u.canDecide && u.roles.some((r) => ADDENDUM_DECIDERS.has(r.key))).map((u) => u.email)
  return [mail(to, { ...v.view, title: `${v.what} aguardando a sua aprovação`, lines: [...v.view.lines, ['Enviado por', d.actor.fullName]] })]
}

export async function addendumReturned(d: NoticeDeps, addendumId: string) {
  const v = await addendumView(d, addendumId)
  return v ? returned(d, v.c.work.id, v.c.competition.id, pendingStep(v.a.approvals), v.view, v.what) : []
}

export async function addendumDecided(d: NoticeDeps, addendumId: string) {
  const v = await addendumView(d, addendumId)
  if (!v) return []
  const { c, a, what, view } = v
  const step = lastDecided(a.approvals)
  const next = pendingStep(a.approvals)
  const to = await followerEmails(d, c.work.id, c.competition.id, [step?.directorUserId])
  const notice = step
    ? { title: decisionText(step, next, what), lines: decisionLines(step, next) }
    : {
        title: `${what} ${a.status === 'rejected' ? 'reprovado' : 'aprovado'}`,
        lines: [['Decidido por', d.actor.fullName], ...(a.decisionComment ? [['Comentário', a.decisionComment]] : [])] as [string, string][],
      }
  return [mail(to, { ...view, title: notice.title, lines: [...view.lines, ...notice.lines] }), await askApproval(d, c.work.id, next, view, what)]
}
