/**
 * Versão legível do backup de um QC (Excel): quem abrir a pasta no SharePoint lê sem o app.
 * O que vale para restaurar é o JSON; aqui vai o essencial de cada parte, uma aba por assunto.
 */
import type { AuditLogDTO } from '../../../shared/contracts'
import type { AttachmentRecord } from '../ports'
import type { QcSnapshot } from './backup'

/**
 * Carregada só ao gerar o Excel: a biblioteca depende de pacote só-ESM, e o Node da Vercel não faz
 * require() de ESM. No topo do arquivo, ela derrubava a função inteira ao iniciar (v70).
 */
const excel = async () => (await import('write-excel-file/node')).default

type Cell = string | number | null
export type Row = Cell[]

const num = (v: string | null | undefined): number | null => (v == null || v === '' ? null : Number(v))
const bold = (row: string[]) => row.map((value) => ({ value, fontWeight: 'bold' as const }))

function sheet(name: string, header: string[], rows: Row[]) {
  return { sheet: name, data: [bold(header), ...rows], stickyRowsCount: 1, columns: header.map((h) => ({ width: Math.max(12, Math.min(40, h.length + 4)) })) }
}

const attachmentSheet = (list: AttachmentRecord[]) =>
  sheet(
    'Anexos',
    ['Arquivo', 'Onde', 'Categoria', 'Descrição', 'Enviado por', 'Em', 'Bytes'],
    list.map((a) => [a.fileName, a.entityType, a.category, a.description, a.uploadedBy?.fullName ?? null, a.uploadedAt, a.sizeBytes]),
  )

export const STATUS_LABEL: Record<string, string> = {
  draft: 'Rascunho', submitted: 'Em aprovação', approved: 'Aprovado', rejected: 'Reprovado', cancelled: 'Cancelado', pending: 'Pendente', skipped: 'Não aplicável',
}

/** Excel de um registro dos outros módulos: Resumo, as abas dele e os anexos */
export async function recordWorkbook(resumo: Row[], sheets: [name: string, header: string[], rows: Row[]][], attachments: AttachmentRecord[]): Promise<Uint8Array> {
  const writeXlsxFile = await excel()
  return writeXlsxFile([
    { sheet: 'Resumo', data: resumo, columns: [{ width: 28 }, { width: 60 }] },
    ...sheets.map((s) => sheet(...s)),
    attachmentSheet(attachments),
  ]).toBuffer()
}

/** Também vai ao UAU com o AP do QC, só com a revisão aprovada */
export async function qcWorkbook(s: Pick<QcSnapshot, 'revisions' | 'currentRevisionId' | 'contracts' | 'attachments' | 'generatedAt'>): Promise<Uint8Array> {
  const writeXlsxFile = await excel()
  const cur = s.revisions.find((r) => r.revision.id === s.currentRevisionId) ?? s.revisions.at(-1)!
  const c = cur.competition
  const supplierName = new Map(s.revisions.flatMap((r) => r.suppliers.map((x) => [x.id, x.tradeName || x.legalName] as const)))

  const resumo: Row[] = [
    ['Código', c.code], ['Título', c.title], ['Descrição', c.description], ['Situação', c.status],
    ['Obra', `${c.workCode} - ${c.workName}`], ['Pedido em', c.requestedOn], ['Tipo de pedido', c.requestKind], ['Origem', c.origin],
    ['Engenharia', c.engineeringOwnerName ?? c.engineeringOwner?.fullName ?? null], ['Suprimentos', c.procurementOwnerName ?? c.procurementOwner?.fullName ?? null],
    ['Diretor', c.directorName], ['Revisão atual', cur.revision.number], ['Verba', num(cur.revision.budgetAmount)],
    ['Vencedora', cur.revision.winnerSupplierId ? supplierName.get(cur.revision.winnerSupplierId) ?? cur.revision.winnerSupplierId : null],
    ['Justificativa da vencedora', cur.revision.winnerJustification], ['Gerado em', s.generatedAt],
  ]

  const mapa: Row[] = []
  const verbas: Row[] = []
  const fornecedores: Row[] = []
  const aprovacoes: Row[] = []
  for (const r of s.revisions) {
    const rev = r.revision.number
    const refs = new Map(r.references.map((x) => [x.id, x]))
    for (const it of r.items) {
      for (const sup of r.suppliers) {
        const p = r.prices.find((x) => x.itemId === it.id && x.competitionSupplierId === sup.id)
        const unit = num(p?.unitPrice)
        mapa.push([rev, it.code, it.description, it.unit, num(it.quantity), it.planningCode, sup.tradeName || sup.legalName,
          p?.unavailable ? 'Não possui' : unit, unit == null ? null : unit * Number(it.quantity), it.chosenSupplierId === sup.id ? 'sim' : null, p?.notes ?? null])
      }
    }
    for (const l of r.links) {
      const ref = refs.get(l.referenceId)
      verbas.push([rev, ref?.code ?? null, ref?.description ?? null, l.packageCode, l.packageDescription, num(l.quantity), num(l.share), num(l.budgetValue), num(l.awardedTotal)])
    }
    for (const x of r.suppliers) {
      fornecedores.push([rev, x.legalName, x.tradeName, x.taxId, x.status, x.contactName, x.email, x.phone, x.paymentTerms, x.deliveryTerms, x.proposalRef, x.proposalValidUntil, x.notes])
    }
    for (const a of r.approvals) {
      aprovacoes.push([`Revisão ${rev}`, a.stepOrder, a.stepName, a.directorName ?? a.roleName, a.status, a.decidedByName, a.decidedAt, a.comment])
    }
  }

  const contratos: Row[] = []
  const contratoItens: Row[] = []
  const aditivos: Row[] = []
  for (const k of s.contracts) {
    contratos.push([k.code, k.status, k.supplier.legalName, k.supplier.taxId, k.contractType.name, k.startOn, k.endOn, num(k.totalAmount), k.erpContractId, k.submittedAt, k.cancelReason])
    for (const it of k.items) {
      contratoItens.push([k.code, it.code, it.description, it.unit, num(it.quantity), num(it.unitPrice), num(it.totalPrice), it.allocations.map((a) => `${a.packageCode ?? '-'}: ${a.quantity}`).join('; ')])
    }
    for (const a of k.addenda) {
      aditivos.push([k.code, a.number, a.kind, a.status, a.reason, num(a.totalDelta), a.newEndOn, a.decidedByName, a.decidedAt, a.decisionComment])
      for (const ap of a.approvals) aprovacoes.push([`${k.code} aditivo ${a.number}`, ap.stepOrder, ap.stepName, ap.directorName ?? ap.roleName, ap.status, ap.decidedByName, ap.decidedAt, ap.comment])
    }
  }

  return writeXlsxFile([
    { sheet: 'Resumo', data: resumo, columns: [{ width: 28 }, { width: 60 }] },
    sheet('Mapa', ['Revisão', 'Código', 'Descrição', 'Un', 'Quantidade', 'IP', 'Fornecedor', 'Unitário', 'Total', 'Escolhido', 'Observação'], mapa),
    sheet('Verbas e IPs', ['Revisão', 'Insumo referência', 'Descrição', 'IP', 'Descrição do IP', 'Quantidade', '% da linha', 'Verba', 'Contratado'], verbas),
    sheet('Fornecedores', ['Revisão', 'Razão social', 'Nome fantasia', 'CNPJ', 'Situação', 'Contato', 'E-mail', 'Telefone', 'Pagamento', 'Prazo', 'Proposta', 'Validade', 'Observações'], fornecedores),
    sheet('Aprovações', ['Fluxo', 'Etapa', 'Nome da etapa', 'Aprovador', 'Situação', 'Decidido por', 'Em', 'Comentário'], aprovacoes),
    sheet('Contratos', ['Contrato', 'Situação', 'Fornecedor', 'CNPJ', 'Tipo', 'Início', 'Fim', 'Total', 'Nº UAU', 'Enviado em', 'Motivo do cancelamento'], contratos),
    sheet('Itens do contrato', ['Contrato', 'Código', 'Descrição', 'Un', 'Quantidade', 'Unitário', 'Total', 'IPs'], contratoItens),
    sheet('Aditivos', ['Contrato', 'Nº', 'Tipo', 'Situação', 'Motivo', 'Valor', 'Novo término', 'Decidido por', 'Em', 'Comentário'], aditivos),
    attachmentSheet(s.attachments),
  ]).toBuffer()
}

/** Todas as alterações do registro, campo a campo (auditoria do app) */
export async function historyWorkbook(history: AuditLogDTO[]): Promise<Uint8Array> {
  const writeXlsxFile = await excel()
  const text = (v: unknown) => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v).slice(0, 32_000))
  const action = { insert: 'inclusão', update: 'alteração', delete: 'exclusão' } as const
  return writeXlsxFile([
    sheet(
      'Histórico',
      ['Quando', 'Quem', 'O quê', 'Ação', 'Campo', 'De', 'Para', 'Origem', 'Id do registro'],
      history.map((h) => [h.occurredAt, h.userName ?? h.userId, h.entity, action[h.action], h.field, text(h.oldValue), text(h.newValue), h.origin, h.entityId]),
    ),
  ]).toBuffer()
}
