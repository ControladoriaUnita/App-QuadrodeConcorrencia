/** Revisões do mapa antes da aprovação (rodadas de negociação). */
import { expect, it } from 'vitest'
import type { BudgetLineUsageDTO, CompetitionDetailDTO, CompetitionListItemDTO, ContractListItemDTO } from '../../shared/contracts'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

process.env.DATA_SOURCE = 'memory'
const PROC = DEMO_USERS[1]!.id

async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-demo-user': PROC },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, data: (await res.json()) as T }
}

it('rascunho vira revisão anterior só para consulta; a nova copia tudo e é a única editável', async () => {
  const list = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data
  const qc = list.find((c) => c.title.startsWith('Pavimentação'))!
  const get = async (rev?: string) => (await call<CompetitionDetailDTO>('GET', `/competitions/${qc.id}${rev ? `?revisionId=${rev}` : ''}`)).data
  const first = await get()
  const commitments = async () => (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data.map((c) => `${c.id} ${c.budgetAmount}`).sort()
  const before = await commitments()
  const supplierId = first.suppliers[0]!.supplierId
  await call('PATCH', `/revisions/${first.revision.id}`, { winnerSupplierId: supplierId, winnerJustification: 'Menor preço', contractTypeId: first.revision.contractTypeId, serviceStartOn: '2027-01-10', serviceEndOn: '2027-03-10' })

  expect(first.can.createRevision).toBe(true)
  const created = await call<{ revisionId: string }>('POST', `/competitions/${qc.id}/revisions`, { reason: 'Segunda rodada de negociação' })
  expect(created.status).toBeLessThan(300)
  const second = await get()
  expect(second.revision).toMatchObject({ id: created.data.revisionId, number: 1, status: 'draft', winnerSupplierId: supplierId, winnerJustification: 'Menor preço' })
  expect(second.revisions.map((r) => r.status).sort()).toEqual(['draft', 'superseded'])
  expect(second.prices.length).toBe(first.prices.length)
  expect(await commitments()).toEqual(before)

  // Preço negociado na nova não altera a anterior, e a anterior não aceita edição
  const price = second.prices.find((p) => p.unitPrice)!
  const put = (rev: string, p: typeof price, unitPrice: string) =>
    call('PUT', `/revisions/${rev}/prices`, { prices: [{ competitionSupplierId: p.competitionSupplierId, itemId: p.itemId, unitPrice }] })
  expect((await put(second.revision.id, price, '1.23')).status).toBe(200)
  const old = await get(first.revision.id)
  expect(old.can).toMatchObject({ edit: false, editPrices: false, submit: false, createRevision: false })
  expect(old.prices.map((p) => p.unitPrice).sort()).toEqual(first.prices.map((p) => p.unitPrice).sort())
  expect((await put(first.revision.id, first.prices[0]!, '9')).status).toBeGreaterThanOrEqual(400)

  // Outra rodada em seguida; a solicitação em rascunho (se houver) não é cancelada
  expect((await call('POST', `/competitions/${qc.id}/revisions`, { reason: 'Terceira rodada' })).status).toBeLessThan(300)
  expect((await get()).revision.number).toBe(2)
  const contracts = (await call<ContractListItemDTO[]>('GET', `/contracts?competitionId=${qc.id}`)).data
  expect(contracts.filter((c) => c.status === 'cancelled')).toEqual([])
})

it('em aprovação, a nova revisão continua bloqueada', async () => {
  const qc = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data.find((c) => c.revisionStatus === 'in_approval')!
  expect((await call<CompetitionDetailDTO>('GET', `/competitions/${qc.id}`)).data.can.createRevision).toBe(false)
  expect((await call('POST', `/competitions/${qc.id}/revisions`, { reason: 'Mais uma rodada' })).status).toBeGreaterThanOrEqual(400)
})

it('QC já aprovado: a linha incluída na revisão nova consome a verba na hora, e volta a ficar livre se sair', async () => {
  const qc = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data.find((c) => c.status === 'contracted')!
  const lines = async () => (await call<BudgetLineUsageDTO[]>('GET', `/works/${qc.workId}/budget-lines`)).data
  const detail = async () => (await call<CompetitionDetailDTO>('GET', `/competitions/${qc.id}`)).data
  if ((await detail()).revision.status !== 'draft') await call('POST', `/competitions/${qc.id}/revisions`, { reason: 'Incluir insumo' })
  const before = await lines()
  const free = before.find((l) => !l.usage.length && Number(l.total) > 0 && l.packageCode)!
  const rev = (await detail()).revision.id
  expect((await call('POST', `/revisions/${rev}/lines`, { lineIds: [free.id], fillMap: true })).status).toBe(200)

  const after = await lines()
  const added = after.find((l) => l.id === free.id)!
  expect(added.usage).toMatchObject([{ competitionId: qc.id, competitionCode: qc.code, category: 'quoting' }])
  expect(Number(added.committedValue)).toBe(Number(free.total))
  // O que já estava aprovado conta uma vez só
  expect(after.filter((l) => l.id !== free.id)).toEqual(before.filter((l) => l.id !== free.id))
  // Outra concorrência não puxa a mesma linha
  const other = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data.find((c) => c.workId === qc.workId && c.id !== qc.id && c.revisionStatus === 'draft')!
  const otherRev = (await call<CompetitionDetailDTO>('GET', `/competitions/${other.id}`)).data.revision.id
  expect((await call<{ error: { code: string } }>('POST', `/revisions/${otherRev}/lines`, { lineIds: [free.id] })).data.error.code).toBe('NO_BALANCE')

  const now = await detail()
  const ref = now.links.find((l) => l.lineKey === free.lineKey)!.referenceId
  expect((await call('DELETE', `/revisions/${rev}/references/${ref}`)).status).toBe(200)
  expect((await lines()).find((l) => l.id === free.id)!.usage).toEqual([])
})
