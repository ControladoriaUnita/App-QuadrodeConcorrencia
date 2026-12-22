/**
 * Medições de contratos do UAU pela API (modo memória, UAU simulado): contratos e estrutura lidos do
 * UAU, conferência das linhas, alçada pelo fluxo "measurement" e o envio com os anexos.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ApprovalInboxDTO, MeasurementContractDetailDTO, MeasurementContractSummaryDTO, SaveMeasurementInput, WorkDTO } from '../../shared/contracts'
import { getErpProvider } from '../infrastructure/erp'
import { getMemoryDb } from '../infrastructure/memory/memory-db'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [ADMIN, PROC, ENG, MGR] = DEMO_USERS.map((u) => u.id)

async function call<T = unknown>(method: string, path: string, body?: unknown, user = ENG): Promise<{ status: number; data: T }> {
  const res = await handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-demo-user': user! },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, data: (await res.json()) as T }
}

let work: string
const base = (n: number) => `/works/${work}/measurement-contracts/${n}`
const detail = async (n = 501, user = ENG) => (await call<MeasurementContractDetailDTO>('GET', base(n), undefined, user)).data
const line = (item: number, quantity: string, sequence: string | null = '01.01') => ({ item, quantity, percent: null, sequence })
const input = (lines: SaveMeasurementInput['lines']): SaveMeasurementInput => ({ periodStart: '2026-12-01', periodEnd: '2026-12-15', notes: 'Torre A', lines })
const error = async (lines: SaveMeasurementInput['lines'], n = 501) => (await call<{ error: { message: string } }>('POST', `${base(n)}/measurements`, input(lines))).data.error?.message

beforeAll(async () => {
  process.env.DATA_SOURCE = 'memory'
  work = (await call<WorkDTO[]>('GET', '/works', undefined, ADMIN)).data.find((w) => w.code === '2041')!.id
})

describe('medições de contratos do UAU', () => {
  it('lista os contratos de serviço da obra e abre o contrato com itens, já medido e a estrutura do UAU', async () => {
    const { data } = await call<MeasurementContractSummaryDTO[]>('GET', `/works/${work}/measurement-contracts`)
    expect(data.map((c) => c.number)).toEqual([501, 502])
    const d = await detail()
    expect(d.canManage).toBe(true)
    expect(d.contract.items.map((i) => [i.item, i.code, i.measured])).toEqual([[1, 'IS00101', '0'], [2, 'IS00102', '0']])
    expect(d.contract.structure!.entries.filter((e) => e.kind === 'item').map((e) => e.sequence)).toEqual(['01.01', '01.02', '01.03'])
    expect((await detail(502)).contract.structure).toBeNull()
    expect((await detail(501, MGR)).canManage).toBe(false)
    expect((await call('GET', base(999))).status).toBe(404)
  })

  it('confere as linhas contra o contrato e a estrutura; não mede além do contratado', async () => {
    expect(await error([line(1, '1', null)])).toContain('Informe o pavimento')
    expect(await error([line(1, '1', '01')])).toContain('fora da estrutura')
    expect(await error([line(1, '1'), line(1, '2')])).toContain('mesmo pavimento')
    expect(await error([line(9, '1')])).toContain('não é um serviço (IS)')
    expect(await error([line(1, '1201')])).toContain('passa do contratado')
    expect((await call('POST', `${base(501)}/measurements`, input([line(1, '1')]), MGR)).status).toBe(403)
    // Medição do app ainda fora do UAU conta no saldo
    const { data: a } = await call<{ id: string }>('POST', `${base(501)}/measurements`, input([line(1, '1195')]))
    expect(await error([line(1, '10', '01.02')])).toContain('passa do contratado')
    expect((await call('DELETE', `/measurements/${a.id}`)).status).toBe(200)
    // Sem estrutura, o pavimento é ignorado
    const { data: b } = await call<{ id: string }>('POST', `${base(502)}/measurements`, input([line(1, '10', '01.01')]))
    const m = (await detail(502)).measurements.find((x) => x.id === b.id)!
    expect(m.lines[0]).toMatchObject({ item: 1, code: 'IS00201', unitPrice: '15', sequence: null })
    expect(m.total).toBe('150.0000')
  })

  it('alçada: rascunho → aprovação do gerente → envio ao UAU com acompanhamentos e anexos; depois trava', async () => {
    const created = await call<{ id: string }>('POST', `${base(501)}/measurements`, input([line(1, '10'), line(2, '20', '01.02')]))
    expect(created.status, JSON.stringify(created.data)).toBe(201)
    const id = created.data.id
    const find = async (user = ENG) => (await detail(501, user)).measurements.find((x) => x.id === id)!
    expect(await find()).toMatchObject({ status: 'draft', total: '785.0000', can: { edit: true, submit: true, send: false } })
    expect((await call('POST', `/measurements/${id}/erp`, { planningMonth: '2026-12' })).status).toBe(409)

    expect((await call('POST', `/measurements/${id}/submit`)).status).toBe(200)
    expect((await call<{ error: { code: string } }>('DELETE', `/measurements/${id}`)).data.error.code).toBe('MEASUREMENT_LOCKED')
    expect((await call('POST', `/measurements/${id}/decide`, { decision: 'approved' }, PROC)).status).toBe(403)
    const inbox = (await call<ApprovalInboxDTO>('GET', '/approvals/inbox', undefined, MGR)).data
    expect(inbox.measurements.find((x) => x.id === id)).toMatchObject({ contractNumber: 501, total: '785.0000' })
    expect((await call('POST', `/measurements/${id}/decide`, { decision: 'rejected' }, MGR)).status).toBe(409)
    expect((await call('POST', `/measurements/${id}/decide`, { decision: 'approved' }, MGR)).status).toBe(200)
    expect(await find()).toMatchObject({ status: 'approved', can: { edit: false, send: true } })

    getMemoryDb().put('attachments', { id: 'anexo-medicao', workId: work, entityType: 'contract_measurement', entityId: id, category: 'other', storagePath: `${work}/m/1`, fileName: 'fotos.pdf', uploadedAt: '2026-12-15T10:00:00Z' })
    const erp = getErpProvider()
    const files = vi.spyOn(erp, 'pushAttachments')
    const push = vi.spyOn(erp, 'pushMeasurement')
    expect((await call('POST', `/measurements/${id}/erp`, { planningMonth: '2026-13' })).status).toBe(422)
    const sent = await call<{ erpNumber: number }>('POST', `/measurements/${id}/erp`, { planningMonth: '2027-01' })
    expect(sent.status, JSON.stringify(sent.data)).toBe(200)
    expect(files.mock.calls[0]![0]).toMatchObject({ erpContractId: '501', title: 'ALVENARIA E REBOCO - TORRE A' })
    expect(push.mock.calls[0]![0]).toMatchObject({ erpContractId: '501', supplierCode: '1003', planningMonth: '2027-01', lines: [{ item: 1, sequence: '01.01', structureItem: 'P1' }, { item: 2, sequence: '01.02', structureItem: 'P2', quantity: '20.0000' }] })
    files.mockRestore()
    push.mockRestore()
    const m = await find()
    expect(m.erpNumber).toBe(sent.data.erpNumber)
    expect(m.lines.every((l) => l.trackingCode)).toBe(true)
    expect((await call<{ error: { code: string } }>('POST', `/measurements/${id}/erp`, { planningMonth: '2027-01' })).data.error.code).toBe('MEASUREMENT_IN_ERP')
    expect((await call<{ error: { code: string } }>('DELETE', `/measurements/${id}`)).data.error.code).toBe('MEASUREMENT_IN_ERP')
    // O administrador exclui mesmo depois do envio, com os anexos
    expect([(await find()).can.remove, (await find(ADMIN)).can.remove]).toEqual([false, true])
    expect((await call('DELETE', `/measurements/${id}`, undefined, ADMIN)).status).toBe(200)
    expect(await find()).toBeUndefined()
    expect(getMemoryDb().get('attachments', 'anexo-medicao')).toBeFalsy()
  })

  it('falha na leitura da estrutura não trava: mede no total com aviso e não envia linha de pavimento', async () => {
    const { data } = await call<{ id: string }>('POST', `${base(501)}/measurements`, input([line(1, '2', '01.03')]))
    await call('POST', `/measurements/${data.id}/submit`)
    await call('POST', `/measurements/${data.id}/decide`, { decision: 'approved' }, MGR)
    const erp = getErpProvider()
    const fail = vi.spyOn(erp, 'listContractStructures').mockRejectedValue(new Error('HTTP 403 sem permissão'))
    const push = vi.spyOn(erp, 'pushMeasurement')
    const d = await detail()
    expect(d.contract.structure).toBeNull()
    expect(d.contract.structureWarning).toMatch(/estrutura do contrato no UAU.*HTTP 403/)
    const sent = await call<{ error: { message: string } }>('POST', `/measurements/${data.id}/erp`, { planningMonth: '2026-12' })
    expect(sent.status).toBe(422)
    expect(sent.data.error.message).toMatch(/Nada foi enviado ao UAU/)
    expect(push).not.toHaveBeenCalled()
    fail.mockRestore()
    push.mockRestore()
    expect((await detail()).contract.structureWarning).toBeNull()
  })

  it('reprovada volta a rascunho ao ser corrigida', async () => {
    const { data } = await call<{ id: string }>('POST', `${base(502)}/measurements`, input([line(1, '5', null)]))
    await call('POST', `/measurements/${data.id}/submit`)
    expect((await call('POST', `/measurements/${data.id}/decide`, { decision: 'rejected', comment: 'Quantidade a conferir' }, MGR)).status).toBe(200)
    expect((await call('PUT', `/measurements/${data.id}`, input([line(1, '4', null)]))).status).toBe(200)
    expect((await detail(502)).measurements.find((x) => x.id === data.id)).toMatchObject({ status: 'draft', approvals: [], total: '60.0000' })
  })
})
