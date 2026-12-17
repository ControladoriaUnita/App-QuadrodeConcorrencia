/**
 * Correções do dev em qualquer situação do processo. Reabrir volta o registro a rascunho, e daí em
 * diante valem as telas e as regras normais; excluir apaga de vez (e devolve a verba usada).
 * Nada muda no UAU. O motivo fica na auditoria.
 */
import type { DevActionInput, DevEntity } from '../../../shared/contracts'
import { AppError, notFound, requireDev, type RequestContext } from '../context'
import type { Repositories } from '../ports'

const blocked = (message: string) => new AppError('DEV_ACTION_BLOCKED', message, 409)

export async function devAction(repos: Repositories, ctx: RequestContext, entity: DevEntity, id: string, action: 'reopen' | 'delete', input: DevActionInput) {
  requireDev(ctx)
  await check(repos, entity, id, action)
  const files = await repos.devAction(entity, id, action, ctx.actor.id, input.reason)
  // Arquivos depois do banco: se algum falhar, sobra só o binário órfão
  await Promise.allSettled(files.map((path) => repos.storage.remove(path)))
  return { ok: true }
}

async function check(repos: Repositories, entity: DevEntity, id: string, action: 'reopen' | 'delete') {
  const reopen = action === 'reopen'
  const draft = (status: string) => {
    if (reopen && status === 'draft') throw blocked('Já está em rascunho: edite direto.')
  }
  if (entity === 'competition') {
    const data = await repos.competitions.getData(id)
    if (!data) throw notFound('Concorrência')
    draft([...data.revisions].sort((a, b) => b.number - a.number)[0]!.status)
  } else if (entity === 'contract') {
    const c = await repos.contracts.get(id)
    if (!c) throw notFound('Solicitação de contrato')
    if (!reopen) return
    draft(c.status)
    // Editar refaz os itens do contrato, e aditivos e medições apontam para eles
    if (c.addenda.length || (await repos.measurements.list(id)).length) {
      throw blocked('Este contrato tem aditivo, distrato ou medição ligados aos itens. Exclua-os antes de reabrir o contrato.')
    }
    const others = (await repos.contracts.list({ competitionId: c.competition.id })).filter((x) => x.id !== id && x.status !== 'cancelled')
    if (c.status === 'cancelled' && others.some((x) => x.supplierId === c.supplier.id)) throw blocked('Já existe outra solicitação ativa desta empresa neste QC.')
  } else if (entity === 'addendum') {
    const ref = await repos.contracts.getAddendumRef(id)
    const addenda = ref ? (await repos.contracts.get(ref.contractId))!.addenda : []
    const a = addenda.find((x) => x.id === id)
    if (!a) throw notFound('Aditivo')
    draft(a.status)
    if (reopen && addenda.some((x) => x.id !== id && (x.status === 'draft' || x.status === 'submitted'))) {
      throw blocked('Há outro aditivo ou distrato em aberto neste contrato. Conclua ou exclua o outro antes.')
    }
  } else {
    if (reopen) throw blocked('Medição não é reaberta: exclua e lance de novo.')
    if (!(await repos.measurements.get(id))) throw notFound('Medição')
  }
}
