/**
 * Estruturas de contrato da obra (torres, pavimentos, apartamentos), montadas no app e gravadas no UAU.
 * Leitura com contract.read; gravação e envio com contract.manage. O UAU não tem rota que ligue a
 * estrutura ao contrato: isso é feito na tela do contrato lá, e a medição lê o resultado.
 * Linha gravada no UAU não muda mais; envio interrompido continua de onde parou.
 */
import type { SaveStructureInput, WorkStructureDTO } from '../../../shared/contracts'
import { DomainError } from '../../../shared/domain/competition/revision'
import type { ERPProvider } from '../../infrastructure/erp/erp-provider'
import { AppError, notFound, requirePermission, type RequestContext } from '../context'
import type { Repositories } from '../ports'

/** Folga para a função de 60 s: o resto vai na chamada seguinte */
const SEND_BUDGET_MS = 25_000
const SAVE_EVERY = 10

export async function listStructures(repos: Repositories, ctx: RequestContext, workId: string) {
  requirePermission(ctx, 'contract.read', workId)
  return repos.structures.list(workId)
}

export async function createStructure(repos: Repositories, ctx: RequestContext, workId: string, input: SaveStructureInput) {
  requirePermission(ctx, 'contract.manage', workId)
  if (!(await repos.catalog.getWork(workId))) throw notFound('Obra')
  return { id: await repos.structures.create(workId, input, ctx.actor.id) }
}

async function loadOpen(repos: Repositories, ctx: RequestContext, id: string): Promise<WorkStructureDTO> {
  const s = await repos.structures.get(id)
  if (!s) throw notFound('Estrutura')
  requirePermission(ctx, 'contract.manage', s.workId)
  if (s.sentAt) throw new DomainError('STRUCTURE_IN_ERP', `A estrutura já foi gravada no UAU (nº ${s.erpCode}) e não muda pelo app.`)
  return s
}

/** Com o envio pela metade, só mudam as linhas que ainda não foram: é como se corrige a que o UAU recusou */
export async function updateStructure(repos: Repositories, ctx: RequestContext, id: string, input: SaveStructureInput) {
  const s = await loadOpen(repos, ctx, id)
  const next = new Map(input.entries.map((e) => [e.sequence, e]))
  const sent = s.entries.filter((e) => e.sent)
  const changed = sent.find((e) => {
    const x = next.get(e.sequence)
    return !x || x.kind !== e.kind || x.itemCode !== e.itemCode || x.itemDescription !== e.itemDescription
  })
  if (changed || (s.erpCode !== null && input.description !== s.description)) {
    throw new DomainError('STRUCTURE_IN_ERP', `${changed ? `A linha ${changed.sequence}` : 'A descrição'} já está no UAU e não muda pelo app.`)
  }
  const done = new Set(sent.map((e) => e.sequence))
  await repos.structures.update(id, { description: input.description, entries: input.entries.map((e) => (done.has(e.sequence) ? { ...e, sent: true } : e)) }, ctx.actor.id)
}

export async function deleteStructure(repos: Repositories, ctx: RequestContext, id: string) {
  const s = await loadOpen(repos, ctx, id)
  if (s.erpCode !== null) throw new DomainError('STRUCTURE_IN_ERP', `A estrutura já foi criada no UAU (nº ${s.erpCode}): conclua o envio ou exclua-a lá.`)
  await repos.structures.delete(id)
}

/** Grava no UAU o que couber no tempo da chamada; done = false → a tela chama de novo */
export async function sendStructureToErp(repos: Repositories, erp: ERPProvider, ctx: RequestContext, id: string) {
  const s = await loadOpen(repos, ctx, id)
  if (!erp.pushStructure) throw new AppError('STRUCTURE_ERP', 'O ERP configurado não recebe estruturas.', 422)
  const entries = s.entries.map((e) => ({ ...e }))
  const started = Date.now()
  let erpCode = s.erpCode
  let unsaved = 0
  const save = async () => {
    if (unsaved) await repos.structures.update(id, { entries }, ctx.actor.id)
    unsaved = 0
  }
  try {
    await erp.pushStructure(
      { description: s.description, erpCode, entries },
      {
        async onCreated(code) {
          erpCode = code
          await repos.structures.update(id, { erpCode: code }, ctx.actor.id)
        },
        async onEntry(sequence) {
          entries.find((e) => e.sequence === sequence)!.sent = true
          if (++unsaved >= SAVE_EVERY) await save()
          return Date.now() - started < SEND_BUDGET_MS
        },
      },
    )
  } finally {
    await save()
  }
  const sent = entries.filter((e) => e.sent).length
  const done = sent === entries.length
  if (done) await repos.structures.update(id, { sentAt: ctx.now().toISOString() }, ctx.actor.id)
  return { erpCode, sent, total: entries.length, done }
}
