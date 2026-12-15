/**
 * Abstração do ERP (UAU / Senior).
 *
 * Executada exclusivamente no servidor (Vercel Functions). O frontend nunca
 * conhece endpoints nem credenciais do ERP. Todos os valores decimais chegam
 * como string para evitar float.
 */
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
  /** Código do tipo de contrato (o UAU usa os mesmos: CTD08…) */
  contractTypeCode: string
  /** Descrição do objeto do contrato */
  object: string
  startOn: string
  endOn: string
  /** Contrato com adiantamento (UAU: AdiantamentoParcial) */
  advance?: boolean
  items: {
    code: string
    /** Só para explicar recusas do ERP */
    description?: string
    kind: 'service' | 'material'
    quantity: string
    unitPrice: string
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

/** Tipo do pedido de adiantamento no UAU: um pedido para os materiais e outro para os serviços */
export type AdvanceOrderKind = 'material' | 'service'

/**
 * Adiantamento de um contrato já gravado no ERP: vira pedido de compra de adiantamento, com cada
 * item na proporção adiantamento ÷ total do contrato e o vínculo de cada IP no planejamento.
 */
export interface ErpAdvancePayload {
  company: string
  work: string
  erpContractId: string
  amount: string
  contractTotal: string
  /** Data do adiantamento (aaaa-mm-dd); também define o mês do planejamento */
  on: string
  cap: string
  items: (ErpContractPayload['items'][number] & { unit: string })[]
  /** Pedidos já gravados (retomada depois de uma falha) */
  done: Partial<Record<AdvanceOrderKind, string>>
}

/** Estrutura (torres e pavimentos) a gravar no ERP; retoma de onde parou */
export interface ErpStructurePayload {
  description: string
  erpCode: number | null
  entries: { sequence: string; kind: 'level' | 'item'; itemCode: string; itemDescription: string; sent?: boolean }[]
}

/** Medição de um contrato já gravado no ERP: acompanhamento de cada item e a medição em cima deles */
export interface ErpMeasurementPayload {
  company: string
  work: string
  erpContractId: string
  supplierCode: string
  periodStart: string
  periodEnd: string
  notes: string | null
  structureCode: number | null
  /** Todos os itens do contrato, na ordem do app (a mesma da gravação no ERP) */
  contractItemCodes: string[]
  lines: { itemIndex: number; code: string; quantity: string; sequence: string | null; trackingCode: number | null }[]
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
  /** Grava os pedidos de adiantamento que faltam; cada um é avisado em onOrder assim que gravado. */
  pushAdvance(payload: ErpAdvancePayload, onOrder: (kind: AdvanceOrderKind, number: string) => Promise<void>): Promise<void>
  /** Grava a estrutura e as linhas que faltam, avisando cada passo para a retomada. */
  pushStructure(payload: ErpStructurePayload, progress: { onCreated(code: number): Promise<void>; onEntry(sequence: string): Promise<void> }): Promise<void>
  /** Grava os acompanhamentos que faltam (onTracking) e a medição; retorna o número da medição. */
  pushMeasurement(payload: ErpMeasurementPayload, onTracking: (lineIndex: number, code: number) => Promise<void>): Promise<{ erpNumber: number }>
  /** Listas para o seletor de "Nova obra" (empresas e obras ativas), ordenadas */
  listCompanies(): Promise<ErpCompany[]>
  listWorkOptions(): Promise<ErpWorkOption[]>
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
