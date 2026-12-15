import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import type { ApprovalDTO } from '../../../shared/contracts'
import type { ContractData } from '../ports'
import { approvalFlowPdf } from './approval-pdf'

const contract = {
  code: 'SC-P077C-001',
  competition: { code: 'QC-P077C-004', title: 'Ligação provisória de energia' },
  work: { code: 'P077C', name: 'Vila 197' },
  supplier: { legalName: 'INFRATECH LTDA' },
  revision: { number: 2 },
  contractType: { name: 'Empreitada' },
  totalAmount: '35000.00',
  erpContractId: null,
} as unknown as ContractData

const step = (n: number, comment: string | null): ApprovalDTO => ({
  stepOrder: n, stepName: `Etapa ${n}`, roleId: 'r', roleName: 'Diretoria', status: 'approved',
  decidedById: 'u', decidedByName: 'Fulano', decidedAt: '2026-12-10T13:20:00Z', comment,
})

describe('PDF do fluxo de aprovação', () => {
  it('aceita caracteres fora do alfabeto das fontes do PDF e quebra em páginas', async () => {
    const longo = 'Comentário com emoji 👍, seta → e texto longo. '.repeat(30)
    const bytes = await approvalFlowPdf(contract, Array.from({ length: 12 }, (_, i) => step(i + 1, longo)), '2026-12-15T12:00:00Z', '28')
    const pdf = await PDFDocument.load(bytes)
    expect(pdf.getPageCount()).toBeGreaterThan(1)
    expect(pdf.getTitle()).toBe('Fluxo de aprovação — QC-P077C-004')
  })

  it('QC sem etapas gera uma página', async () => {
    const pdf = await PDFDocument.load(await approvalFlowPdf(contract, [], '2026-12-15T12:00:00Z'))
    expect(pdf.getPageCount()).toBe(1)
  })
})
