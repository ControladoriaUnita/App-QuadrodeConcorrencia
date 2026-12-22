/** Backup no SharePoint: o que sobe, quando sobe de novo e o que nunca é apagado (SharePoint simulado). */
import { beforeEach, expect, it } from 'vitest'
import { getMemoryDb } from '../../infrastructure/memory/memory-db'
import { createMemoryRepositories } from '../../infrastructure/memory/memory-repositories'
import { ensureSeeded } from '../../infrastructure/memory/seed'
import type { BackupDrive, Repositories } from '../ports'
import { runBackup, safeName, type QcSnapshot } from './backup'

let repos: Repositories
let files: Map<string, Uint8Array>
let uploads: string[]
const drive: BackupDrive = {
  async resolveFolder() {
    return { driveId: 'd', folderId: 'f', name: 'Backup', webUrl: 'https://x' }
  },
  async upload(_f, path, content) {
    files.set(path, content)
    uploads.push(path)
  },
  async move(_f, path, to) {
    const bytes = files.get(path)
    files.delete(path)
    if (bytes) files.set(`${to}/${path.slice(path.lastIndexOf('/') + 1)}`, bytes)
  },
}
const run = () => runBackup(repos, drive, { full: true })
const json = (suffix: string) => JSON.parse(new TextDecoder().decode([...files].find(([p]) => p.endsWith(suffix))![1])) as QcSnapshot

beforeEach(async () => {
  // O seed só roda uma vez por processo: o banco é o compartilhado, e o backup começa do zero em cada teste
  const db = getMemoryDb()
  await ensureSeeded(db)
  for (const t of ['backup_settings', 'backup_state']) db.tables.delete(t)
  const base = createMemoryRepositories(db, { actorId: null, origin: 'system', correlationId: 't' })
  repos = { ...base, storage: { ...base.storage, read: async () => new TextEncoder().encode('pdf') } }
  files = new Map()
  uploads = []
})

it('sem pasta escolhida não faz nada', async () => {
  expect(await run()).toBeNull()
})

it('grava JSON, Excel e histórico de cada QC; sem mudança nada sobe de novo; mudança no QC sobe só ele', async () => {
  await repos.backup.saveSettings({ driveId: 'd', folderId: 'f', folderUrl: 'u', folderName: 'Backup', enabled: true }, 'x')
  const qcs = await repos.competitions.list({})
  const first = await run()
  const total = (await repos.backup.listStates()).length
  expect(total).toBeGreaterThanOrEqual(qcs.length)
  expect(first).toMatchObject({ sent: total, failed: 0, remaining: 0 })

  const qc = qcs[0]!
  const folder = (await repos.backup.listStates()).find((s) => s.entityId === qc.id)!.folderPath
  expect(folder).toBe(`${safeName(`${qc.workCode} - ${qc.workName}`)}/${safeName(`${qc.code} - ${qc.title}`)}`)
  for (const f of [`${safeName(qc.code)}.json`, `${safeName(qc.code)}.xlsx`, 'Historico.xlsx']) expect(files.has(`${folder}/${f}`)).toBe(true)
  const snap = json(`${folder}/${safeName(qc.code)}.json`)
  expect(snap.revisions.length).toBeGreaterThan(0)
  expect(snap.history.length).toBeGreaterThan(0)

  uploads = []
  expect(await run()).toMatchObject({ sent: 0, unchanged: total })
  expect(uploads).toEqual([])

  const draft = qcs.find((c) => c.revisionStatus === 'draft')!
  const draftData = (await repos.competitions.getData(draft.id))!
  await repos.competitions.updateItem(draftData.items[0]!.id, { quantity: '123' })
  expect(await run()).toMatchObject({ sent: 1 })
  const draftFolder = (await repos.backup.listStates()).find((s) => s.entityId === draft.id)!.folderPath
  expect(uploads.length).toBeGreaterThan(0)
  expect(uploads.every((p) => p.startsWith(draftFolder))).toBe(true)
})

it('anexo sobe uma vez; removido no app vai para Removidos; QC apagado recebe a marca e a pasta fica', async () => {
  await repos.backup.saveSettings({ driveId: 'd', folderId: 'f', folderUrl: 'u', folderName: 'Backup', enabled: true }, 'x')
  const qc = (await repos.competitions.list({}))[0]!
  const attId = await repos.attachments.create(
    { workId: qc.workId, entityType: 'competition', entityId: qc.id, category: 'other', fileName: 'Proposta: final.pdf', mimeType: 'application/pdf', sizeBytes: 3, description: null, competitionSupplierId: null, storagePath: 'p' } as never,
    null,
  )
  await run()
  const folder = (await repos.backup.listStates()).find((s) => s.entityId === qc.id)!.folderPath
  expect(files.has(`${folder}/Anexos/Proposta- final.pdf`)).toBe(true)

  await repos.attachments.delete(attId)
  await run()
  expect(files.has(`${folder}/Anexos/Proposta- final.pdf`)).toBe(false)
  expect(files.has(`${folder}/Anexos/Removidos/Proposta- final.pdf`)).toBe(true)

  await repos.devAction('competition', qc.id, 'delete', 'x', 'teste')
  await run()
  expect(new TextDecoder().decode(files.get(`${folder}/APAGADO NO APP.txt`))).toMatch(/APAGADA NO APP/)
  expect(files.has(`${folder}/${safeName(qc.code)}.json`)).toBe(true)
  uploads = []
  await run()
  expect(uploads.some((p) => p.startsWith(folder))).toBe(false)
})

it('medição, pagamento, aditivo, distrato e fora de escopo: pasta do módulo dentro da obra, com anexos e marca de apagado', async () => {
  await repos.backup.saveSettings({ driveId: 'd', folderId: 'f', folderUrl: 'u', folderName: 'Backup', enabled: true }, 'x')
  const actor = (await repos.identity.listPeople())[0]!.id
  const contract = (await repos.contracts.list({}))[0]!
  const workId = contract.workId
  const work = (await repos.catalog.getWork(workId))!
  const obra = safeName(`${work.code} - ${work.name}`)
  const payment = { kind: 'general', supplierId: contract.supplierId, controlStock: false, trackDelivery: false, deliveryOn: '2027-01-10', notes: null, items: [], installments: [], total: '10' } as const
  const pay = await repos.payments.create(workId, { ...payment, items: [], installments: [] }, actor)
  const line = { item: 1, code: 'IS1', unitPrice: '10', quantity: '2', percent: null, sequence: null }
  const med = await repos.measurements.create(workId, 501, { periodStart: '2027-01-01', periodEnd: '2027-01-31', supplierId: null, notes: null, lines: [line], total: '20' }, actor)
  const add = { reason: 'Mais serviço', requestedOn: '2027-01-01', newEndOn: null, totalDelta: '0', items: [] }
  const aditivo = await repos.contracts.createAddendum(contract.id, 91, { ...add, kind: 'addendum' } as never, actor)
  const distrato = await repos.contracts.createAddendum(contract.id, 92, { ...add, kind: 'termination' } as never, actor)
  const fe = await repos.outOfScope.create(workId, { code: null, description: 'Muro', unit: 'un', quantity: '1', unitCost: '5', wbs: null, wbsDescription: null, planningCode: null, planningDescription: null, category: 'other', justification: 'Teste', requestedBy: null, occurredOn: '2027-01-01', competitionId: null } as never, actor)
  for (const [entityType, entityId] of [['payment_request', pay.id], ['contract_measurement', med], ['contract_addendum', aditivo]]) {
    await repos.attachments.create({ workId, entityType, entityId, category: 'other', fileName: 'nota.pdf', mimeType: 'application/pdf', sizeBytes: 3, description: null, competitionSupplierId: null, storagePath: `p/${entityId}` } as never, null)
  }
  await repos.approvalFlows.createAddendumPlan(aditivo, [{ stepOrder: 1, stepName: 'Gerência', roleId: (await repos.approvalFlows.listRoles())[0]!.id, status: 'pending', decidedBy: null, decidedAt: null, comment: null }])
  expect(await run()).toMatchObject({ failed: 0, remaining: 0 })
  // As etapas de aprovação do aditivo vão na pasta dele e na do QC (saíam vazias até a v84)
  const parsed = (suffix: string) => JSON.parse(new TextDecoder().decode([...files].find(([p]) => p.endsWith(suffix))![1]))
  expect(parsed('Aditivo 91.json').addendum.approvals).toMatchObject([{ stepName: 'Gerência' }])
  const noQc = parsed(`${safeName(contract.competitionCode)}.json`).contracts.flatMap((k: { addenda: { id: string }[] }) => k.addenda).find((a: { id: string }) => a.id === aditivo)
  expect(noQc.approvals).toHaveLength(1)

  const ap = `AP-${String(pay.number).padStart(3, '0')}`
  const number = (await repos.measurements.get(med))!.number
  const medicao = `Medição ${String(number).padStart(2, '0')}`
  const folders: [string, string, string, boolean][] = [
    [pay.id, `${obra}/Assistente de Pagamentos/${ap}`, ap, true],
    [med, `${obra}/Medições/Contrato 501/${medicao}`, medicao, true],
    [aditivo, `${obra}/Aditivos/${contract.code} - Aditivo 91`, `${contract.code} - Aditivo 91`, true],
    [distrato, `${obra}/Distratos/${contract.code} - Distrato 92`, `${contract.code} - Distrato 92`, false],
    [fe.id, `${obra}/Fora de escopo/FE-${String(fe.number).padStart(3, '0')}`, `FE-${String(fe.number).padStart(3, '0')}`, false],
  ]
  for (const [id, folder, code, file] of folders) {
    expect((await repos.backup.listStates()).find((s) => s.entityId === id)?.folderPath).toBe(folder)
    for (const f of [`${code}.json`, `${code}.xlsx`, 'Historico.xlsx', ...(file ? ['Anexos/nota.pdf'] : [])]) expect([...files.keys()]).toContain(`${folder}/${f}`)
  }
  expect(json(`${ap}.json`).history.length).toBeGreaterThan(0)

  // Nada mudou: nada sobe. Decisão gravada: sobe só o processo
  uploads = []
  expect(await run()).toMatchObject({ sent: 0 })
  await repos.payments.update(pay.id, { status: 'approved' }, actor)
  expect(await run()).toMatchObject({ sent: 1 })
  expect(uploads.every((p) => p.startsWith(folders[0]![1]))).toBe(true)

  // Rascunho apagado: a pasta fica marcada, e o próximo processo, que reusa o número, não grava nela
  await repos.payments.delete(pay.id)
  const again = await repos.payments.create(workId, { ...payment, items: [], installments: [] }, actor)
  expect(again.number).toBe(pay.number)
  await run()
  expect(new TextDecoder().decode(files.get(`${folders[0]![1]}/APAGADO NO APP.txt`))).toMatch(/processo de pagamento foi APAGADO/)
  expect(files.has(`${folders[0]![1]} (${again.id.slice(0, 8)})/${ap}.json`)).toBe(true)
  expect(JSON.parse(new TextDecoder().decode(files.get(`${folders[0]![1]}/${ap}.json`))).payment.id).toBe(pay.id)
})

it('nome aceito pelo SharePoint', () => {
  expect(safeName('QC-0001 - Aço: barras / 10mm?')).toBe('QC-0001 - Aço- barras - 10mm-')
  expect(safeName('  fim com ponto. ')).toBe('fim com ponto')
  expect(safeName('')).toBe('sem nome')
})
