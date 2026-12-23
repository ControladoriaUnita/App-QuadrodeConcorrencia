/**
 * Abstração do ERP (UAU / Senior).
 *
 * Executada exclusivamente no servidor (Vercel Functions). O frontend nunca
 * conhece endpoints nem credenciais do ERP. Todos os valores decimais chegam
 * como string para evitar float.
 */
import type { PaymentOrderDTO } from '../../../shared/contracts'
import { AppError } from '../../application/context'

export interface ErpWork {
  erpId: string
  code: string
  name: string
  clientName?: string | null
  city?: string | null
  state?: string | null
  status: 'not_started' | 'active' | 'completed' | 'archived'
  costCenter?: string | null
}

export interface ErpSupplier {
  erpId: string
  legalName: string
  tradeName?: string | null
  taxId: string // somente dígitos
  contactName?: string | null
  phone?: string | null
  email?: string | null
  cndValidUntil?: string | null
  city?: string | null
  state?: string | null
  active: boolean
}

export interface ErpMaterial {
  erpId?: string
  code: string
  description: string
  unit: string
  /** Situação no cadastro do ERP (ausente = ativo) */
  active?: boolean
}

export interface ErpBudget {
  erpId: string
  workErpId: string
  version: number
  description: string
  baseDate: string | null
  groups: { wbs: string; description: string }[]
  activities: { wbs: string; code: string | null; description: string; unit: string | null; quantity: string; unitCost: string }[]
  items: {
    activityWbs: string
    materialCode: string
    quantity: string
    unitCost: string
    packageCode: string | null
    packageDescription: string | null
    /** Chave estável da linha (calculada se ausente) */
    lineKey?: string
    /** Custo total oficial da linha; se ausente, quantidade × unitário */
    total?: string
  }[]
  materials: ErpMaterial[]
}

/** Contrato a criar no ERP (solicitação de contrato concluída) */
export interface ErpContractPayload {
  contractRequestId: string
  /** Chave da obra no ERP (UAU: empresa e código da obra) */
  company: string
  work: string
  /** Código do fornecedor no ERP (UAU: código de pessoa) */
  supplierCode: string
  /** Contrato com mais de um contratado: o fornecedor é escolhido em cada medição */
  multipleSuppliers?: boolean
  /** Código do tipo de contrato (o UAU usa os mesmos: CTD08…) */
  contractTypeCode: string
  /** Descrição do objeto do contrato */
  object: string
  startOn: string
  endOn: string
  /** Contrato com adiantamento (UAU: AdiantamentoParcial) */
  /** Valor do adiantamento: vai no campo de adiantamento do contrato (permite parcial + limite em R$) */
  advanceAmount?: string | null
  items: {
    code: string
    /** Só para explicar recusas do ERP */
    description?: string
    kind: 'service' | 'material'
    quantity: string
    unitPrice: string
    /** Retenção técnica (0 a 1) do item: desconto do contrato no ERP */
    pctRetention?: string
    /** Vínculos com o planejamento: IP e valor (R$) */
    links: { planningCode: string; amount: string }[]
  }[]
}

/** Arquivos anexados à solicitação, para o contrato já gravado no ERP */
export interface ErpAttachmentsPayload {
  company: string
  work: string
  erpContractId: string
  /** Nome da pasta do contrato (UAU: "<nº> - <título>") */
  title: string
  files: { fileName: string; read: () => Promise<Uint8Array> }[]
}

/** Contrato de serviço da obra no ERP, só com os itens de serviço (IS) */
export interface ErpServiceContract {
  number: number
  object: string
  supplierCode: string
  supplierName: string
  items: { item: number; code: string; description: string; unit: string; quantity: string; unitPrice: string }[]
}

/** Acordo corporativo do ERP: preços por insumo, valendo para todas as obras menos as excluídas */
export interface ErpAgreement {
  number: number
  object: string
  supplierCode: string
  startsOn: string | null
  endsOn: string | null
  /** Ativo e confirmado */
  active: boolean
  controlStock: boolean
  trackDelivery: boolean
  paymentDays: number | null
  /** Obras da empresa consultada em que o acordo não vale */
  excludedWorks: string[]
  items: { code: string; unit: string; unitPrice: string }[]
}

/** Estrutura copiada para o contrato no ERP (EstruturaContrato no UAU): nível = torre, item = pavimento */
export interface ErpContractStructure {
  entries: { sequence: string; kind: 'level' | 'item'; itemCode: string; itemDescription: string }[]
}

/** Estrutura montada no app a gravar no ERP; linhas com sent já estão lá */
export interface ErpStructurePayload {
  description: string
  erpCode: number | null
  entries: { sequence: string; kind: 'level' | 'item'; itemCode: string; itemDescription: string; sent?: boolean }[]
}

/** Medição de um contrato do ERP: acompanhamento de cada linha e a medição em aberto em cima deles */
export interface ErpMeasurementPayload {
  company: string
  work: string
  erpContractId: string
  supplierCode: string
  periodStart: string
  periodEnd: string
  /** Mês do planejamento (mes_pl) dos acompanhamentos, aaaa-mm */
  planningMonth: string
  notes: string | null
  /** item = número do item do contrato no ERP; structureItem = código do item da estrutura na sequência */
  lines: { item: number; code: string; quantity: string; sequence: string | null; structureItem: string | null; trackingCode: number | null }[]
}

/** Processo de pagamento do Gerador de Processos (ProcessoPagamento/GerarProcesso no UAU) */
export interface ErpPaymentPayload {
  company: string
  work: string
  supplierCode: string
  /** TipoProcesso e TipoItem do UAU (ver shared/domain/payment/payment.ts) */
  processType: number
  itemType: number
  controlStock: boolean
  trackDelivery: boolean
  deliveryOn: string
  notes: string | null
  /** planningCode = IP da linha do orçamento (vínculo com o planejamento) */
  items: { code: string; description: string; unit: string; quantity: string; amount: string; planningCode: string }[]
  installments: { dueOn: string; amount: string; invoice: { number: string | null; series: string | null; kind: string; scope: number; electronic: boolean; key: string | null } | null; barcode: string | null }[]
  files: { fileName: string; read: () => Promise<Uint8Array> }[]
}

/** Ordem de compra que o ERP criou para um processo de pagamento */
export interface ErpPaymentOrder {
  erpNumber: number
  orderNumber: number | null
  /** Itens com entrega pendente em todos os processos da ordem */
  pending: { code: string; quantity: string; amount: string }[]
  processes: PaymentOrderDTO['processes']
}

/** Empresa do ERP (lista para escolher a obra) */
export interface ErpCompany {
  code: string
  name: string
}

/** Obra ativa do ERP para escolher ao criar a obra no QC (não é sincronização) */
export interface ErpWorkOption {
  company: string
  code: string
  name: string
}

/** Insumo do orçamento de uma obra no ERP (UAU: Orcamento/ConsultarInsumosPorChave) */
export interface ErpWorkMaterial {
  code: string
  description: string
  unit: string
}

/** Operações de leitura/envio; usadas para saber o que cada provider já implementa. */
export type ErpOperation = 'works' | 'suppliers' | 'materials' | 'budget' | 'pushContract'

export interface ERPProvider {
  readonly name: 'mock' | 'uau' | 'senior'
  /**
   * O que o provider já implementa (ausente = tudo). A sincronização "Tudo" pula o que
   * não está aqui em vez de falhar; pedir um escopo não suportado diretamente dá erro claro.
   */
  readonly supports?: ReadonlySet<ErpOperation>
  getWorks(): Promise<ErpWork[]>
  getWork(erpId: string): Promise<ErpWork | null>
  getBudget(workErpId: string): Promise<ErpBudget | null>
  getSuppliers(params?: { updatedSince?: string }): Promise<ErpSupplier[]>
  getMaterials(): Promise<ErpMaterial[]>
  /** Cria no ERP o contrato da solicitação concluída; retorna o número do contrato no ERP. */
  pushContract(payload: ErpContractPayload): Promise<{ erpContractId: string }>
  /** Anexa ao contrato os arquivos que ainda não estão nele no ERP (pelo nome) */
  pushAttachments(payload: ErpAttachmentsPayload): Promise<void>
  /** Contratos da obra com itens de serviço (IS), para medir */
  listServiceContracts(key: { company: string; work: string }): Promise<ErpServiceContract[]>
  /** Quantidade já medida no ERP por item do contrato */
  measuredQuantities(key: { company: string; contract: number }): Promise<Map<number, string>>
  /** Estrutura ligada a cada contrato da obra (chave = número do contrato) */
  listContractStructures(key: { company: string; work: string }): Promise<Map<number, ErpContractStructure>>
  /** Grava os acompanhamentos que faltam (onTracking) e a medição; retorna o número da medição. */
  pushMeasurement(payload: ErpMeasurementPayload, onTracking: (lineIndex: number, code: number) => Promise<void>): Promise<{ erpNumber: number }>
  /** Listas para o seletor de "Nova obra" (empresas e obras ativas), ordenadas */
  listCompanies(): Promise<ErpCompany[]>
  listWorkOptions(): Promise<ErpWorkOption[]>
  /** Todos os acordos corporativos, com as obras excluídas da empresa; ausente = o provider não oferece */
  listAgreements?(company: string): Promise<ErpAgreement[]>
  /** Gera o processo de pagamento (com os anexos); ausente = o provider não oferece */
  pushPayment?(payload: ErpPaymentPayload): Promise<{ erpNumber: number }>
  /** Situação dos processos no ERP (só leitura); processo que não existe mais fica de fora. withProcesses: também os demais processos da ordem */
  readPaymentOrders?(key: { company: string; work: string }, erpNumbers: number[], withProcesses: boolean): Promise<ErpPaymentOrder[]>
  /** Cria a estrutura e grava as linhas que faltam, avisando cada passo para a retomada; onEntry false = para por aqui */
  pushStructure?(payload: ErpStructurePayload, progress: { onCreated(code: number): Promise<void>; onEntry(sequence: string): Promise<boolean> }): Promise<void>
  /** Insumos do orçamento da obra no ERP (inclui os IPs); ausente = o provider não oferece */
  listWorkMaterials?(key: { company: string; work: string; budget: string }): Promise<ErpWorkMaterial[]>
}

export class ErpNotConfiguredError extends AppError {
  constructor(provider: string, detail?: string) {
    super('ERP_NOT_CONFIGURED', detail ?? `Provider ERP "${provider}" ainda não implementado — aguardando documentação oficial da API.`, 501)
    this.name = 'ErpNotConfiguredError'
  }
}

/** Ordem das listas do seletor: empresa (numérica) e código da obra */
export const byCompanyAndCode = (a: ErpWorkOption, b: ErpWorkOption) =>
  Number(a.company) - Number(b.company) || a.company.localeCompare(b.company) || a.code.localeCompare(b.code)

export const erpSupports = (erp: ERPProvider, op: ErpOperation) => !erp.supports || erp.supports.has(op)
