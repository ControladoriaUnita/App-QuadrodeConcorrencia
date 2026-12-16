/**
 * Fornecedor fora do UAU: convidado no QC só com CNPJ e e-mail (modo memória).
 */
import { describe, expect, it } from 'vitest'
import type { CompetitionDetailDTO, CompetitionListItemDTO, SupplierDTO } from '../../shared/contracts'
import { getMemoryDb } from '../infrastructure/memory/memory-db'
import { createMemoryRepositories } from '../infrastructure/memory/memory-repositories'
import { DEMO_USERS } from '../infrastructure/memory/seed'
import { handle } from './router'

const [, PROC, ENG, , DIR] = DEMO_USERS.map((u) => u.id)

async function call<T = unknown>(method: string, path: string, body?: unknown, user = PROC): Promise<{ status: number; data: T }> {
  const res = await handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-demo-user': user! },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, data: (await res.json()) as T }
}

/** QC em rascunho da semente (editável) */
const draftQc = async () => {
  const list = (await call<CompetitionListItemDTO[]>('GET', '/competitions')).data
  const c = list.find((x) => x.code === 'QC-0003')!
  return (await call<CompetitionDetailDTO>('GET', `/competitions/${c.id}`)).data
}

describe('convite a fornecedor fora do UAU', () => {
  it('cria o fornecedor pelo CNPJ (sem código do UAU) e o link sai para o e-mail informado', async () => {
    const qc = await draftQc()
    // Engenharia edita o QC mas não cadastra fornecedores: o convite funciona mesmo assim
    const r = await call('POST', `/revisions/${qc.revision.id}/suppliers/external`, { taxId: '11.222.333/0001-81', email: ' Cotacao@Fora.example ' }, ENG)
    expect(r.status, JSON.stringify(r.data)).toBe(201)
    const s = (await draftQc()).suppliers.find((x) => x.taxId === '11222333000181')!
    expect(s).toMatchObject({ legalName: '11.222.333/0001-81', email: 'cotacao@fora.example', outsideErp: true })
  })

  it('CNPJ já cadastrado no UAU é reaproveitado (não vira fora do UAU) e usa o e-mail informado', async () => {
    const qc = await draftQc()
    // Fornecedor do UAU com CNPJ válido (os da semente são fictícios)
    const repos = createMemoryRepositories(getMemoryDb(), { actorId: 'u1', origin: 'erp_sync', correlationId: 'c1' })
    await repos.erpWriter.upsertSuppliers([{ erpId: '5555', legalName: 'Do UAU Ltda', tradeName: null, taxId: '11444777000161', active: true } as never])
    const erp = (await call<SupplierDTO[]>('GET', '/suppliers?search=11444777000161')).data[0]!
    const r = await call('POST', `/revisions/${qc.revision.id}/suppliers/external`, { taxId: erp.taxId, email: 'outro@erp.example' })
    expect(r.status, JSON.stringify(r.data)).toBe(201)
    const s = (await draftQc()).suppliers.find((x) => x.supplierId === erp.id)!
    expect(s).toMatchObject({ outsideErp: false, email: 'outro@erp.example', legalName: erp.legalName })
    // Mesmo CNPJ de novo no mesmo QC é recusado
    expect((await call('POST', `/revisions/${qc.revision.id}/suppliers/external`, { taxId: erp.taxId, email: 'x@erp.example' })).status).toBe(409)
  })

  it('recusa CNPJ inválido, e-mail inválido e quem não edita o QC', async () => {
    const qc = await draftQc()
    const path = `/revisions/${qc.revision.id}/suppliers/external`
    expect((await call('POST', path, { taxId: '11.222.333/0001-82', email: 'a@b.example' })).status).toBe(422)
    expect((await call('POST', path, { taxId: '45997418000153', email: 'sem-arroba' })).status).toBe(422)
    expect((await call('POST', path, { taxId: '45997418000153', email: 'a@b.example' }, DIR)).status).toBe(403)
  })

  it('quando o fornecedor entra no UAU, a sincronização reconhece o CNPJ e ele deixa de estar fora', async () => {
    const qc = await draftQc()
    const repos = createMemoryRepositories(getMemoryDb(), { actorId: 'u1', origin: 'erp_sync', correlationId: 'c1' })
    const before = (await repos.catalog.listSuppliers('11222333000181')).length
    await repos.erpWriter.upsertSuppliers([{ erpId: '9876', legalName: 'Fora Ltda', tradeName: null, taxId: '11222333000181', active: true } as never])
    expect((await repos.catalog.listSuppliers('11222333000181')).length).toBe(before)
    expect((await draftQc()).suppliers.find((x) => x.taxId === '11222333000181')?.outsideErp).toBe(false)
    expect(qc.revision.id).toBeTruthy()
  })
})
