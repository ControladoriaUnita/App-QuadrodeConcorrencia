/**
 * O que cada módulo grava no backup do SharePoint além dos QCs: um registro por pasta, separado por
 * módulo dentro da pasta da obra (Medições, Assistente de Pagamentos, Aditivos, Distratos e Fora de
 * escopo). O envio, a fila e a marca de apagado são os mesmos do QC (backup.ts).
 */
import type { ApprovalInstance } from '../../../shared/domain/approval/approval-flow'
import { OUT_OF_SCOPE_CATEGORIES } from '../../../shared/domain/budget/out-of-scope'
import { PAYMENT_KIND, paymentCode } from '../../../shared/domain/payment/payment'
import type { AttachmentRecord, BackupKind, Repositories } from '../ports'
import { addendaWithApprovals } from './contracts'
import { recordWorkbook, STATUS_LABEL, type Row } from './backup-workbook'

/** Um registro do app pronto para o envio */
export interface BackupUnit {
  /** Pasta do registro dentro da pasta do backup, um nome por nível */
  path: string[]
  /** Nome do JSON e do Excel */
  code: string
  attachments: AttachmentRecord[]
  /** Subpasta de cada anexo (padrão: Anexos) */
  attachmentDir?: (a: AttachmentRecord) => string
  /** JSON completo; `generatedAt` fica fora da comparação de conteúdo */
  content: { generatedAt: string; history: Awaited<ReturnType<Repositories['backup']['history']>> }
  workbook: () => Promise<Uint8Array>
  /** Outros documentos, por caminho dentro da pasta */
  documents?: () => AsyncIterable<[path: string, bytes: Uint8Array]>
}

export interface BackupSource {
  /** Todos os registros do app (varredura completa) */
  ids: (repos: Repositories) => Promise<string[]>
  /** null = o registro não existe mais no app */
  load: (repos: Repositories, id: string, now: Date) => Promise<BackupUnit | null>
  /** Início da frase do "APAGADO NO APP.txt" */
  deletedText: string
}

const seq = (n: number) => String(n).padStart(2, '0')
const num = (v: string | null | undefined): number | null => (v == null || v === '' ? null : Number(v))
const status = (s: string) => STATUS_LABEL[s] ?? s

async function workOf(repos: Repositories, workId: string) {
  const w = await repos.catalog.getWork(workId)
  return { id: workId, code: w?.code ?? workId, name: w?.name ?? '', erpId: w?.erpId ?? null }
}

async function supplierOf(repos: Repositories, id: string | null) {
  const s = id ? await repos.catalog.getSupplier(id) : null
  return s && { id: s.id, legalName: s.legalName, taxId: s.taxId, erpId: s.erpId }
}

/** Nome de quem lançou e de quem decidiu: fora do banco, só o id não diz nada */
async function peopleNames(repos: Repositories) {
  const names = new Map((await repos.identity.listPeople()).map((p) => [p.id, p.fullName]))
  const name = (id: string | null) => (id ? names.get(id) ?? id : null)
  return { name, approvals: (list: ApprovalInstance[]) => list.map((a) => ({ ...a, decidedByName: name(a.decidedBy) })) }
}

const approvalRows = (list: { stepOrder: number; stepName: string; status: string; decidedByName: string | null; decidedAt: string | null; comment: string | null }[]): Row[] =>
  list.map((a) => [a.stepOrder, a.stepName, status(a.status), a.decidedByName, a.decidedAt, a.comment])
const APPROVAL_HEADER = ['Etapa', 'Nome da etapa', 'Situação', 'Decidido por', 'Em', 'Comentário']

const payment: BackupSource = {
  deletedText: 'Este processo de pagamento foi APAGADO NO APP',
  ids: async (repos) => (await repos.payments.list({})).map((p) => p.id),
  async load(repos, id, now) {
    const p = await repos.payments.get(id)
    if (!p) return null
    const [work, supplier, people, attachments, history] = await Promise.all([
      workOf(repos, p.workId),
      supplierOf(repos, p.supplierId),
      peopleNames(repos),
      repos.attachments.list({ workId: p.workId, entityType: 'payment_request', entityId: id }),
      repos.backup.history(id),
    ])
    const code = paymentCode(p.number)
    const record = { ...p, approvals: people.approvals(p.approvals), createdByName: people.name(p.createdBy) }
    return {
      path: [`${work.code} - ${work.name}`, 'Assistente de Pagamentos', code],
      code,
      attachments,
      content: { format: 'qc-unita-backup-pagamento/1', generatedAt: now.toISOString(), work, supplier, payment: record, attachments, history } as BackupUnit['content'],
      workbook: () =>
        recordWorkbook(
          [
            ['Processo', code], ['Concorrência', p.competitionCode], ['Obra', `${work.code} - ${work.name}`], ['Situação', status(p.status)], ['Tipo', PAYMENT_KIND[p.kind].label],
            ['Fornecedor', supplier?.legalName ?? null], ['CNPJ', supplier?.taxId ?? null], ['Total', num(p.total)], ['Previsão de entrega', p.deliveryOn],
            ['Controla estoque', p.controlStock ? 'sim' : 'não'], ['Acompanha entrega', p.trackDelivery ? 'sim' : 'não'], ['Observações', p.notes],
            ['Nº do processo no UAU', p.erpNumber], ['Enviado ao UAU em', p.sentAt], ['Enviado à aprovação em', p.submittedAt], ['Motivo do cancelamento', p.cancelReason],
            ['Lançado por', record.createdByName], ['Lançado em', p.createdAt], ['Backup gerado em', now.toISOString()],
          ],
          [
            ['Itens', ['Código', 'Descrição', 'Un', 'IP', 'Quantidade', 'Valor'], p.items.map((i) => [i.code, i.description, i.unit, i.packageCode, num(i.quantity), num(i.amount)])],
            ['Parcelas', ['Vencimento', 'Valor', 'Tipo da nota', 'Nota', 'Série', 'Chave', 'Código de barras'],
              p.installments.map((i) => [i.dueOn, num(i.amount), i.invoice?.kind ?? null, i.invoice?.number ?? null, i.invoice?.series ?? null, i.invoice?.key ?? null, i.barcode])],
            ['Aprovações', APPROVAL_HEADER, approvalRows(record.approvals)],
          ],
          attachments,
        ),
    }
  },
}

const measurement: BackupSource = {
  deletedText: 'Esta medição foi APAGADA NO APP',
  ids: async (repos) => (await repos.measurements.list({})).map((m) => m.id),
  async load(repos, id, now) {
    const m = await repos.measurements.get(id)
    if (!m) return null
    const [work, supplier, people, contracts, attachments, history] = await Promise.all([
      workOf(repos, m.workId),
      supplierOf(repos, m.supplierId),
      peopleNames(repos),
      repos.contracts.list({ workId: m.workId }),
      repos.attachments.list({ workId: m.workId, entityType: 'contract_measurement', entityId: id }),
      repos.backup.history(id),
    ])
    // Contrato criado pelo app; o lançado direto no UAU só tem o número
    const k = contracts.find((c) => c.erpContractId === String(m.contractNumber) && c.status !== 'cancelled')
    const contract = { number: m.contractNumber, code: k?.code ?? null, supplierName: k?.supplierName ?? null, competitionCode: k?.competitionCode ?? null }
    const code = `Medição ${seq(m.number)}`
    const record = { ...m, approvals: people.approvals(m.approvals), createdByName: people.name(m.createdBy) }
    return {
      path: [`${work.code} - ${work.name}`, 'Medições', `Contrato ${m.contractNumber}`, code],
      code,
      attachments,
      content: { format: 'qc-unita-backup-medicao/1', generatedAt: now.toISOString(), work, contract, supplier, measurement: record, attachments, history } as BackupUnit['content'],
      workbook: () =>
        recordWorkbook(
          [
            ['Medição', m.number], ['Contrato no UAU', m.contractNumber], ['Contrato no app', contract.code], ['Concorrência', contract.competitionCode],
            ['Fornecedor', supplier?.legalName ?? contract.supplierName], ['Obra', `${work.code} - ${work.name}`], ['Situação', status(m.status)],
            ['Período de', m.periodStart], ['Período até', m.periodEnd], ['Total', num(m.total)], ['Observações', m.notes],
            ['Nº da medição no UAU', m.erpNumber], ['Enviada ao UAU em', m.sentAt], ['Enviada à aprovação em', m.submittedAt],
            ['Lançada por', record.createdByName], ['Lançada em', m.createdAt], ['Backup gerado em', now.toISOString()],
          ],
          [
            ['Itens medidos', ['Item', 'Código', 'Pavimento (sequência)', 'Quantidade', '% do contratado', 'Unitário', 'Total', 'Acompanhamento no UAU'],
              m.lines.map((l) => [l.item, l.code, l.sequence, num(l.quantity), num(l.percent), num(l.unitPrice), Number(l.quantity) * Number(l.unitPrice), l.trackingCode ?? null])],
            ['Aprovações', APPROVAL_HEADER, approvalRows(record.approvals)],
          ],
          attachments,
        ),
    }
  },
}

const addendum: BackupSource = {
  deletedText: 'Este aditivo ou distrato foi APAGADO NO APP',
  ids: async (repos) => (await repos.contracts.listAddenda({})).map((a) => a.id),
  async load(repos, id, now) {
    const ref = await repos.contracts.getAddendumRef(id)
    const c = ref && (await repos.contracts.get(ref.contractId))
    const a = c && (await addendaWithApprovals(repos, c)).find((x) => x.id === id)
    if (!c || !a) return null
    const [attachments, history] = await Promise.all([
      repos.attachments.list({ workId: c.work.id, entityType: 'contract_addendum', entityId: id }),
      repos.backup.history(id),
    ])
    const [folder, name] = a.kind === 'termination' ? ['Distratos', 'Distrato'] : ['Aditivos', 'Aditivo']
    const code = `${c.code} - ${name} ${seq(a.number)}`
    const contract = {
      id: c.id, code: c.code, erpContractId: c.erpContractId, supplier: c.supplier, startOn: c.startOn, endOn: c.endOn, totalAmount: c.totalAmount,
      competition: { id: c.competition.id, code: c.competition.code, title: c.competition.title },
    }
    return {
      path: [`${c.work.code} - ${c.work.name}`, folder, code],
      code,
      attachments,
      content: { format: 'qc-unita-backup-aditivo/1', generatedAt: now.toISOString(), work: c.work, contract, addendum: a, attachments, history } as BackupUnit['content'],
      workbook: () =>
        recordWorkbook(
          [
            [name, a.number], ['Contrato', c.code], ['Contrato no UAU', c.erpContractId], ['Concorrência', `${c.competition.code} - ${c.competition.title}`],
            ['Fornecedor', c.supplier.legalName], ['CNPJ', c.supplier.taxId], ['Obra', `${c.work.code} - ${c.work.name}`], ['Situação', status(a.status)],
            ['Motivo', a.reason], ['Pedido em', a.requestedOn], ['Valor', num(a.totalDelta)], ['Total original do contrato', num(c.totalAmount)], ['Novo término', a.newEndOn],
            ['Enviado à aprovação em', a.submittedAt], ['Decidido por', a.decidedByName], ['Decidido em', a.decidedAt], ['Comentário da decisão', a.decisionComment],
            ['Lançado em', a.createdAt], ['Backup gerado em', now.toISOString()],
          ],
          [
            ['Itens', ['Código', 'Descrição', 'Un', 'Quantidade (+/-)', 'Unitário', 'Total', 'IPs'],
              a.items.map((i) => [i.code, i.description, i.unit, num(i.quantityDelta), num(i.unitPrice), num(i.totalDelta), JSON.stringify(i.allocations)])],
            ['Aprovações', APPROVAL_HEADER, approvalRows(a.approvals)],
          ],
          attachments,
        ),
    }
  },
}

const outOfScope: BackupSource = {
  deletedText: 'Este custo fora de escopo foi APAGADO NO APP',
  ids: async (repos) => (await Promise.all((await repos.catalog.listWorks()).map((w) => repos.outOfScope.list(w.id)))).flat().map((x) => x.id),
  async load(repos, id, now) {
    const x = await repos.outOfScope.get(id)
    if (!x) return null
    const [work, history] = await Promise.all([workOf(repos, x.workId), repos.backup.history(id)])
    const code = `FE-${String(x.number).padStart(3, '0')}`
    return {
      path: [`${work.code} - ${work.name}`, 'Fora de escopo', code],
      code,
      attachments: [],
      content: { format: 'qc-unita-backup-fora-de-escopo/1', generatedAt: now.toISOString(), work, outOfScope: x, history } as BackupUnit['content'],
      workbook: () =>
        recordWorkbook(
          [
            ['Lançamento', code], ['Obra', `${work.code} - ${work.name}`], ['Código', x.code], ['Descrição', x.description], ['Unidade', x.unit],
            ['Quantidade', num(x.quantity)], ['Unitário', num(x.unitCost)], ['Total', num(x.total)], ['Item da EAP', x.wbs], ['Nome do item', x.wbsDescription],
            ['IP', x.planningCode], ['Descrição do IP', x.planningDescription], ['Motivo', OUT_OF_SCOPE_CATEGORIES[x.category]], ['Justificativa', x.justification],
            ['Pedido por', x.requestedBy], ['Data', x.occurredOn], ['Concorrência', x.competition ? `${x.competition.code} - ${x.competition.title}` : null],
            ['Lançado por', x.createdByName], ['Lançado em', x.createdAt], ['Backup gerado em', now.toISOString()],
          ],
          [],
          [],
        ),
    }
  },
}

export const MODULE_SOURCES: Record<Exclude<BackupKind, 'competition'>, BackupSource> = { payment, measurement, addendum, out_of_scope: outOfScope }
