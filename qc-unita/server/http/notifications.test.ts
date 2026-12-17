/** Avisos por e-mail à equipe (modo memória: os e-mails ficam na caixa de saída da demonstração). */
import { beforeAll, expect, it, vi } from 'vitest'
import type { CompetitionDetailDTO, CompetitionListItemDTO, ContractListItemDTO, SimulationScenarioDTO, WorkDTO } from '../../shared/contracts'
import { deliver } from '../application/notifications'
import { demoOutbox } from '../infrastructure/email/mailer'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC, ENG] = DEMO_USERS.map((u) => u.id) as unknown as [string, string, string]
const EMAIL = { admin: DEMO_USERS[0].email, proc: DEMO_USERS[1].email, eng: DEMO_USERS[2].email }

async function call<T = unknown>(method: string, path: string, body?: unknown, user = ADMIN) {
  const before = demoOutbox().length
  const res = await handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-demo-user': user },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  const data = (await res.json()) as T
  return { status: res.status, data, mails: demoOutbox().slice(0, demoOutbox().length - before) }
}

let works: WorkDTO[]
beforeAll(async () => {
  works = (await call<WorkDTO[]>('GET', '/works')).data
})
const alpha = () => works.find((w) => w.code === '2041')!.id

it('envio avisa quem decide; cada decisão avisa quem acompanha e o próximo aprovador; reprovar leva o motivo; devolver chama o aprovador anterior', async () => {
  const comps = (await call<CompetitionListItemDTO[]>('GET', `/competitions?workId=${alpha()}`)).data
  let qc: CompetitionDetailDTO | undefined
  for (const c of comps.filter((x) => x.revisionStatus === 'draft')) {
    const d = (await call<CompetitionDetailDTO>('GET', `/competitions/${c.id}`)).data
    if (d.can.submit && d.revision.winnerSupplierId && d.revision.serviceStartOn) qc = d
  }
  const { id, code } = qc!.competition

  const revised = await call<{ revisionId: string }>('POST', `/competitions/${id}/revisions`, { reason: 'Nova rodada com <b>desconto</b>' }, PROC)
  expect(revised.status, JSON.stringify(revised.data)).toBe(201)
  // Quem criou a revisão não recebe o próprio aviso; o texto digitado não vira HTML no e-mail
  for (const m of revised.mails) {
    expect(m.to).not.toContain(EMAIL.proc)
    expect(m.html).toContain('&lt;b&gt;desconto')
  }
  const rid = revised.data.revisionId

  const sent = await call('POST', `/revisions/${rid}/submit`)
  expect(sent.status, JSON.stringify(sent.data)).toBe(200)
  expect(sent.mails).toHaveLength(1)
  expect(sent.mails[0]!.subject).toBe(`QC Unità — QC aguardando a sua aprovação (${code})`)
  expect(sent.mails[0]!.html).toContain(`http://localhost/obras/${alpha()}/qc/${id}`)
  const steps = (await call<CompetitionDetailDTO>('GET', `/competitions/${id}?revisionId=${rid}`)).data.approvals
  expect([steps[0]!.roleName, steps[1]!.roleName]).toEqual(['Suprimentos', 'Engenharia'])
  expect(sent.mails[0]!.to).toEqual([EMAIL.proc])

  const ok = await call('POST', `/revisions/${rid}/approvals`, { stepOrder: steps[0]!.stepOrder, decision: 'approved', comment: 'De acordo.' }, PROC)
  expect(ok.mails.find((m) => m.subject.includes('aprovada'))!.to).toContain(EMAIL.admin)
  expect(ok.mails.find((m) => m.subject.includes('aguardando'))!.to).toEqual([EMAIL.eng])

  // Engenharia devolve a Suprimentos, que aprova de novo
  const back = await call('POST', `/revisions/${rid}/approvals`, { stepOrder: steps[1]!.stepOrder, decision: 'returned', comment: 'Conferir frete.' }, ENG)
  expect(back.status, JSON.stringify(back.data)).toBe(200)
  const ask = back.mails.find((m) => m.subject.includes('devolvido para você rever'))!
  expect(ask.to).toEqual([EMAIL.proc])
  expect(ask.html).toContain('Conferir frete.')
  expect(back.mails.find((m) => m.subject.includes('devolvido à etapa'))!.to).toContain(EMAIL.admin)
  const after = (await call<CompetitionDetailDTO>('GET', `/competitions/${id}?revisionId=${rid}`)).data
  expect([after.revision.status, after.approvals[0]!.status, after.approvals[0]!.comment, after.approvals[1]!.status]).toEqual(['in_approval', 'pending', 'Conferir frete.', 'pending'])
  const early = await call('POST', `/revisions/${rid}/approvals`, { stepOrder: steps[1]!.stepOrder, decision: 'approved' }, ENG)
  expect(early.status).toBeGreaterThanOrEqual(400)
  const redo = await call('POST', `/revisions/${rid}/approvals`, { stepOrder: steps[0]!.stepOrder, decision: 'approved', comment: 'Frete conferido.' }, PROC)
  expect(redo.status).toBe(200)

  const no = await call('POST', `/revisions/${rid}/approvals`, { stepOrder: steps[1]!.stepOrder, decision: 'rejected', comment: 'Falta o escopo.' }, ENG)
  expect(no.mails).toHaveLength(1)
  expect(no.mails[0]!.subject).toContain('QC reprovado')
  expect(no.mails[0]!.html).toContain('Falta o escopo.')
  expect(no.mails[0]!.to).toContain(EMAIL.admin)
})

it('contrato cancelado avisa quem acompanha, com o motivo; o simulado não dispara avisos', async () => {
  const contract = (await call<ContractListItemDTO[]>('GET', `/contracts?workId=${alpha()}`)).data.find((c) => c.status === 'submitted' || c.status === 'draft')!
  const r = await call('POST', `/contracts/${contract.id}/cancel`, { reason: 'Escopo mudou' }, PROC)
  expect(r.status, JSON.stringify(r.data)).toBe(200)
  expect(r.mails).toHaveLength(1)
  expect(r.mails[0]!.subject).toContain('Solicitação de contrato cancelada')
  expect(r.mails[0]!.html).toContain('Escopo mudou')

  const other = works.find((w) => w.code === '2055')!.id
  const scenarios = (await call<SimulationScenarioDTO[]>('GET', `/works/${other}/simulation`)).data
  const run = await call('POST', `/works/${other}/simulation/run`, { scenario: scenarios.at(-1)!.key })
  expect(run.status, JSON.stringify(run.data)).toBe(201)
  expect(run.mails).toEqual([])
})

it('falha no envio não derruba a operação', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const mail = { to: ['a@b.c'], subject: 's', html: 'h' }
  const deps = { mailer: { mode: 'log' as const, send: () => Promise.reject(new Error('Graph 403')) }, baseUrl: '', actor: { id: 'x', fullName: 'X' } }
  await expect(deliver(() => deps as never, async () => [mail])).resolves.toBeUndefined()
  await expect(deliver(() => { throw new Error('sem chave') }, async () => [mail])).resolves.toBeUndefined()
  expect(log).toHaveBeenCalledTimes(2)
  log.mockRestore()
})
