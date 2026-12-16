import { decodePDFRawStream, PDFDocument, PDFRawStream } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import type { ApprovalDTO } from '../../../shared/contracts'
import type { ContractData } from '../ports'
import { approvalFlowPdf } from './approval-pdf'

const contract = {
  code: 'SC-P077C-001',
  competition: { code: 'QC-P077C-004', title: 'Ligação provisória de energia' },
  work: { code: 'P077C', name: 'Vila 197' },
  supplier: { legalName: 'INFRATECH LTDA', taxId: '11222333000181', erpId: '5030' },
  otherSuppliers: [],
  revision: { number: 2 },
  contractType: { name: 'Empreitada' },
  totalAmount: '35000.00',
  erpContractId: null,
} as unknown as ContractData

const step = (n: number, comment: string | null): ApprovalDTO => ({
  stepOrder: n, stepName: `Etapa ${n}`, roleId: 'r', roleName: 'Diretoria', status: 'approved',
  decidedById: 'u', decidedByName: 'Fulano', decidedAt: '2026-12-10T13:20:00Z', comment,
})

/** Texto escrito nas páginas (pdf-lib grava cada trecho em hexadecimal) */
async function textOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes)
  return doc.context
    .enumerateIndirectObjects()
    .flatMap(([, o]) => (o instanceof PDFRawStream && !o.dict.toString().includes('/Image') ? [Buffer.from(decodePDFRawStream(o).decode()).toString('latin1')] : []))
    .flatMap((s) => [...s.matchAll(/<([0-9A-F]+)> Tj/g)].map((m) => Buffer.from(m[1]!, 'hex').toString('latin1')))
    .join('\n')
}

describe('PDF do fluxo de aprovação', () => {
  it('aceita caracteres fora do alfabeto das fontes do PDF e quebra em páginas', async () => {
    const longo = 'Comentário com emoji 👍, seta → e texto longo. '.repeat(30)
    const bytes = await approvalFlowPdf(contract, Array.from({ length: 12 }, (_, i) => step(i + 1, longo)), '2026-12-15T12:00:00Z', '28')
    const pdf = await PDFDocument.load(bytes)
    expect(pdf.getPageCount()).toBeGreaterThan(1)
    expect(pdf.getTitle()).toBe('Fluxo de aprovação — QC-P077C-004')
  })

  it('múltiplos fornecedores: lista o principal e os que devem ser vinculados no UAU; com um só, não há lista', async () => {
    const other = (n: number, erpId: string | null) => ({ legalName: `FORNECEDOR ${n} LTDA`, taxId: '11444777000161', erpId })
    const many = { ...contract, otherSuppliers: [other(1, '7670'), other(2, null), ...Array.from({ length: 18 }, (_, i) => other(i + 3, '9'))] } as unknown as ContractData
    const bytes = await approvalFlowPdf(many, [step(1, null)], '2026-12-15T12:00:00Z', '31')
    const text = await textOf(bytes)
    expect(text).toContain('Código no UAU: 5030 · CNPJ: 11.222.333/0001-81')
    expect(text).toContain('FORNECEDOR 1 LTDA')
    expect(text).toContain('Código no UAU: 7670 · CNPJ: 11.444.777/0001-61')
    expect(text).toContain('Código no UAU: sem cadastro')
    expect(text).toContain('FORNECEDOR 20 LTDA')
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(1)
    expect(await textOf(await approvalFlowPdf(contract, [], '2026-12-15T12:00:00Z'))).not.toContain('Fornecedores do contrato')
  })

  it('QC sem etapas gera uma página', async () => {
    const pdf = await PDFDocument.load(await approvalFlowPdf(contract, [], '2026-12-15T12:00:00Z'))
    expect(pdf.getPageCount()).toBe(1)
  })
})
