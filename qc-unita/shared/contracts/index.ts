/**
 * Contratos da API (DTOs + schemas Zod) compartilhados entre UI e servidor.
 * Valores decimais trafegam SEMPRE como string ("1234.5600").
 */
import { structureIssues } from '../domain/structure/tower'
import { z } from 'zod'
import { BUSINESS_DAYS_MESSAGE, BUSINESS_DAYS_PATTERN, EXECUTABLE_MESSAGE, isExecutable } from '../domain/quote/proposal-terms'
import { STOCK_OR_DELIVERY } from '../domain/payment/payment'

// ----------------------------------------------------------------------------- primitivos
export const decimalString = z
  .string()
  .trim()
  .regex(/^-?\d{1,14}(\.\d{1,6})?$/, 'Número inválido (use ponto como separador decimal)')
/** Quantidade e preço: negativo baixaria o total do fornecedor (ranking e alçada de aprovação). */
export const nonNegativeDecimal = (message: string) => decimalString.refine((v) => !v.startsWith('-'), message)
export const ratioString = decimalString.refine((v) => Number(v) >= 0 && Number(v) <= 1, 'Percentual deve estar entre 0% e 100%')
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (aaaa-mm-dd)')
export const uuid = z.string().uuid()

export type RevisionStatus = 'draft' | 'in_approval' | 'approved' | 'rejected' | 'superseded'
export type CompetitionStatus = 'open' | 'in_approval' | 'approved' | 'contracted' | 'cancelled'
export type SupplierParticipation = 'invited' | 'responded' | 'declined' | 'disqualified'

// ----------------------------------------------------------------------------- leitura
export interface UserDTO {
  id: string
  fullName: string
  email: string | null
  roles: { roleId: string; roleKey: string; roleName: string; workId: string | null }[]
  permissions: string[]
  /** Desenvolvedor do sistema: único que exclui usuários e obras */
  isDev: boolean
}

export interface WorkDTO {
  id: string
  code: string
  name: string
  clientName: string | null
  city: string | null
  state: string | null
  status: 'draft' | 'not_started' | 'active' | 'completed' | 'archived'
  /** Arquivada pelo administrador: fora das listas, nada apagado (desarquivar devolve como estava) */
  archivedAt: string | null
  erpId: string | null
  erpSyncedAt: string | null
  /** Chave da obra na UAU e orçamento escolhido (obras criadas pela planilha de orçamentos) */
  uau: UauWorkKeyDTO | null
  currentBudgetId: string | null
  currentBudgetTotal: string | null
  /** Metadados da versão vigente do orçamento */
  currentBudget?: BudgetVersionDTO | null
  summary?: WorkSummaryDTO
}

export interface BudgetVersionDTO {
  id: string
  version: number
  source: 'manual' | 'erp' | 'excel' | 'sharepoint'
  fileName: string | null
  importedAt: string | null
  importedByName: string | null
  lines: number
  total: string
}

export interface SupplierDTO {
  id: string
  legalName: string
  tradeName: string | null
  taxId: string
  contactName: string | null
  phone: string | null
  email: string | null
  cndValidUntil: string | null
  city: string | null
  state: string | null
  erpId: string | null
  /** "Sem Fornecedor": quadros internos; sem CNPJ real nem CND */
  isPlaceholder?: boolean
}

export interface BudgetPackageDTO {
  packageCode: string
  description: string
  total: string
  inputs: number
}

export interface ContractTypeDTO {
  id: string
  code: string
  name: string
  /** Com faturamento direto (CTD04/CTD10): exige a lista de materiais faturados à contratante */
  directBilling?: boolean
}

export interface ProfileRefDTO {
  id: string
  fullName: string
}

export interface CompetitionListItemDTO {
  id: string
  code: string
  title: string
  workId: string
  workCode: string
  workName: string
  status: CompetitionStatus
  packageCode: string | null
  requestedOn: string
  revisionNumber: number
  revisionStatus: RevisionStatus
  budgetAmount: string
  winnerTotal: string | null
  bestMixTotal: string | null
  suppliersCount: number
  updatedAt: string
}

/** Origem do insumo do mapa: preenchido a partir de uma referência ou criado no mapa */
export type QcItemOrigin = 'reference' | 'manual'

/**
 * Insumo do mapa de cotação (insumo real, de contrato): é o que os fornecedores cotam.
 * Liga-se a um ou mais insumos referência, que dão a verba orçada para comparar.
 */
export interface QcItemDTO {
  id: string
  sortOrder: number
  materialId: string | null
  code: string
  description: string
  unit: string
  quantity: string
  scopeDescription: string | null
  contractNotes: string | null
  pctMaterial: string
  pctEquipment: string
  pctRetention: string
  origin: QcItemOrigin
  /** IP escolhido à mão (substitui os IPs herdados das referências) */
  planningCode: string | null
  planningDescription: string | null
  /** Insumos referência usados para comparar este item */
  referenceIds: string[]
  /** Fornecedor escolhido para contratar o item (cenário "Cotação escolhida"); null = sem escolha */
  chosenSupplierId: string | null
  /**
   * Quantidade fora de escopo (não prevista no orçamento) informada à mão; null = automática
   * (insumo sem referência do orçamento é 100% fora de escopo). Ver shared/domain/competition/scope.ts.
   */
  outOfScopeQuantity: string | null
}

/** Insumo referência: insumo do orçamento puxado pelo QC (suas linhas e % ficam nos vínculos) */
export interface QcReferenceDTO {
  id: string
  sortOrder: number
  materialId: string
  code: string
  description: string
  unit: string
}

export interface QcSupplierDTO {
  id: string
  supplierId: string
  sortOrder: number
  status: SupplierParticipation
  legalName: string
  tradeName: string | null
  taxId: string
  contactName: string | null
  phone: string | null
  email: string | null
  cndValidUntil: string | null
  deliveryTerms: string | null
  paymentTerms: string | null
  readjustmentTerms: string | null
  notes: string | null
  strengths: string | null
  weaknesses: string | null
  proposalRef: string | null
  proposalReceivedOn: string | null
  proposalValidUntil: string | null
  /** "Sem Fornecedor" (quadros internos): sem CNPJ real nem CND */
  isPlaceholder: boolean
  /** Sem código de pessoa no UAU (convidado por CNPJ e e-mail): o contrato só vai ao UAU depois do cadastro */
  outsideErp: boolean
}

export interface QcPriceDTO {
  competitionSupplierId: string
  itemId: string
  unitPrice: string | null
  notes: string | null
  /** O fornecedor marcou "Não possuo" (pelo link de cotação): sem preço, fora da comparação */
  unavailable?: boolean
}

export interface BestOverrideDTO {
  itemId: string
  competitionSupplierId: string
  reason: string
}

export interface RevisionDTO {
  id: string
  number: number
  status: RevisionStatus
  reason: string | null
  serviceStartOn: string | null
  serviceEndOn: string | null
  budgetAmount: string
  budgetUsedAmount: string
  budgetAdjustmentAmount: string
  engineeringNotes: string | null
  procurementNotes: string | null
  contractTypeId: string | null
  winnerSupplierId: string | null
  winnerJustification: string | null
  submittedAt: string | null
  decidedAt: string | null
  frozenAt: string | null
  snapshotHash: string | null
  createdAt: string
}

export interface ApprovalDTO {
  stepOrder: number
  stepName: string
  roleId: string
  roleName: string
  /** Etapa do diretor responsável (só ele decide quando o diretor tem usuário ligado) */
  directorId?: string | null
  directorName?: string | null
  /** Usuário ligado ao diretor da etapa (só ele decide); null = qualquer um com o papel */
  directorUserId?: string | null
  status: 'pending' | 'approved' | 'rejected' | 'skipped'
  decidedById: string | null
  decidedByName: string | null
  decidedAt: string | null
  comment: string | null
}

// ----------------------------------------------------------------------------- vínculos de planejamento
export type CommitmentCategory = 'contracted' | 'in_approval' | 'quoting'

/** Linha do orçamento: insumo de uma composição, com seu vínculo de planejamento (IP) */
export interface BudgetLineDTO {
  id: string
  lineKey: string
  activityWbs: string
  activityCode: string | null
  activityDescription: string
  materialId: string
  code: string
  description: string
  unit: string
  packageCode: string | null
  packageDescription: string | null
  quantity: string
  unitCost: string
  total: string
  /** Composição auxiliar de onde o insumo veio (aberta linha a linha), ou null para insumo direto */
  aux: AuxCompositionDTO | null
  /** IP escolhido à mão (substitui o da planilha) */
  packageManual?: boolean
}

export interface AuxCompositionDTO {
  code: string
  description: string
  unit: string | null
  /** Quantidade da auxiliar por unidade do serviço */
  coefficient: string
  unitCost: string
}

/** Estrutura do orçamento como na planilha: grupos "Item" da EAP e composições (CPU/CPO) */
export interface BudgetStructureDTO {
  budgetId: string
  /** Itens da EAP; `renamed` = nome dado no app (a planilha não traz o nome dos grupos) */
  groups: { wbs: string; description: string; renamed?: boolean }[]
  activities: { wbs: string; code: string | null; description: string; unit: string | null; quantity: string; unitCost: string; total: string }[]
}

/** Linha do orçamento com o que já está comprometido em concorrências da obra */
export interface BudgetLineUsageDTO extends BudgetLineDTO {
  committedQuantity: string
  balanceQuantity: string
  /** Percentual da linha já comprometido em concorrências (0..1+) */
  committedShare: string
  /** Percentual livre (1 − comprometido; pode ser negativo) */
  balanceShare: string
  /** Verba já puxada da linha */
  committedValue: string
  /** competitionId/competitionCode = processo do Gerador de Processos quando category = 'payment', acordo corporativo quando 'agreement' */
  usage: { competitionId: string; competitionCode: string; category: CommitmentCategory | 'payment' | 'agreement'; quantity: string; share: string; budgetValue: string
    /** GP gerado por um QC ou acordo: o valor dele na linha e quem já comprometeu a verba (budgetValue traz só o que passar dela) */
    fromQc?: { code: string; amount: string } }[]
}

/** Linha do orçamento puxada por um insumo referência (com seu IP) */
export interface QcLinkDTO {
  id: string
  referenceId: string
  activityItemId: string | null
  lineKey: string | null
  materialId: string
  packageCode: string | null
  packageDescription: string | null
  quantity: string
  /** Percentual da linha comprometido por este vínculo (0..1) */
  share: string
  /** Verba puxada da linha = custo total da linha × percentual */
  budgetValue: string
  budgetUnitCost: string
  awardedUnitPrice: string | null
  awardedTotal: string | null
}

/** Compromisso de outras concorrências da obra (revisão efetiva) */
export interface LinkCommitmentDTO {
  competitionId: string
  category: CommitmentCategory
  packageCode: string | null
  materialId: string
  lineKey: string | null
  quantity: string
  /** Σ percentual da linha comprometido (0..1) */
  share: string
  /** Σ verba puxada */
  budgetValue: string
  /** Σ valor contratado/estimado */
  amount: string
}

export interface WorkCompetitionDTO extends CompetitionListItemDTO {
  /** Revisão que conta no consumo: última aprovada; senão a corrente */
  effectiveRevisionNumber: number
  category: CommitmentCategory
  committedTotal: string
}

export interface WorkOverviewDTO {
  work: WorkDTO
  budgetTotal: string
  packages: BudgetPackageDTO[]
  competitions: WorkCompetitionDTO[]
  links: LinkCommitmentDTO[]
}

export interface WorkSummaryDTO {
  budgetTotal: string
  contracted: string
  inApproval: string
  quoting: string
  competitions: number
}

export interface CompetitionDetailDTO {
  competition: {
    id: string
    code: string
    title: string
    description: string | null
    status: CompetitionStatus
    packageCode: string | null
    requestedOn: string
    workId: string
    workCode: string
    workName: string
    budgetId: string
    engineeringOwner: ProfileRefDTO | null
    procurementOwner: ProfileRefDTO | null
    /** Engenheiro e suprimentos responsáveis, digitados por extenso */
    engineeringOwnerName: string | null
    procurementOwnerName: string | null
    /** Pedido de material ou de mão de obra (null em QCs anteriores aos fluxos) */
    requestKind: RequestKind | null
    /** Quem abriu o pedido: a obra ou o time de Suprimentos */
    origin: RequestOrigin | null
    /** Diretor aprovador escolhido (RT, SR…) */
    directorId: string | null
    directorName: string | null
    /** Fornecedores do contrato, quando são múltiplos (vazio = só a vencedora) */
    contractSuppliers: ContractSupplierRefDTO[]
  }
  revision: RevisionDTO
  revisions: Pick<RevisionDTO, 'id' | 'number' | 'status' | 'decidedAt' | 'createdAt' | 'reason'>[]
  /** Insumos do mapa (reais, cotados) */
  items: QcItemDTO[]
  /** Insumos referência (do orçamento) */
  references: QcReferenceDTO[]
  suppliers: QcSupplierDTO[]
  prices: QcPriceDTO[]
  overrides: BestOverrideDTO[]
  approvals: ApprovalDTO[]
  /** Linhas do orçamento de cada insumo referência (com IP e % da linha) */
  links: QcLinkDTO[]
  /** Linhas do orçamento vigente relevantes ao QC (IPs e insumos tocados) — base do consolidador */
  budgetLines: BudgetLineDTO[]
  /** Compromissos das demais concorrências da obra */
  otherCommitments: LinkCommitmentDTO[]
  contractTypes: ContractTypeDTO[]
  people: ProfileRefDTO[]
  /** O usuário atual pode editar/enviar/decidir nesta revisão */
  can: {
    edit: boolean
    editPrices: boolean
    submit: boolean
    decide: boolean
    createRevision: boolean
    /** Gerar solicitação de contrato: QC aprovado sem solicitação, ou empresa escolhida ainda sem a dela */
    createContract: boolean
  }
}

export interface AuditLogDTO {
  id: number
  occurredAt: string
  userId: string | null
  userName: string | null
  entity: string
  entityId: string | null
  action: 'insert' | 'update' | 'delete'
  field: string | null
  oldValue: unknown
  newValue: unknown
  revisionId: string | null
  origin: string
  correlationId: string | null
}

export interface IntegrationLogDTO {
  id: string
  correlationId: string
  provider: string
  operation: string
  direction: 'inbound' | 'outbound'
  integrationId: string | null
  status: 'started' | 'success' | 'partial' | 'error'
  startedAt: string
  finishedAt: string | null
  recordsProcessed: number
  recordsFailed: number
  message: string | null
}

export interface ContractSupplierRefDTO {
  id: string
  name: string
}

// ----------------------------------------------------------------------------- escrita
/** Contrato com múltiplos fornecedores: vazio = um só */
const contractSupplierIds = z
  .array(uuid)
  .max(20)
  .refine((v) => v.length !== 1 && new Set(v).size === v.length, 'Informe ao menos dois fornecedores diferentes para o contrato')

export const createCompetitionSchema = z
  .object({
    workId: uuid,
    title: z.string().trim().min(3, 'Descreva o objeto').max(200),
    description: z.string().trim().max(2000).optional(),
    /** IPs de planejamento do QC (um ou vários) */
    packageCodes: z.array(z.string().trim().min(1).max(30)).max(100).optional(),
    /** Linhas do orçamento selecionadas (linha a linha). Se omitido, todas as linhas dos IPs com saldo. */
    lineIds: z.array(uuid).max(5000).optional(),
    /** Percentual de cada linha a comprometer (0..1). Ausente = saldo livre da linha. */
    lineShares: z.record(uuid, ratioString).optional(),
    materialCodes: z.array(z.string().trim().min(1)).max(500).optional(),
    requestedOn: isoDate.optional(),
    /** Pedido de material ou de mão de obra, origem e diretor: escolhem o fluxo de aprovação */
    requestKind: z.enum(['material', 'labor']).nullable().optional(),
    origin: z.enum(['work', 'procurement']).nullable().optional(),
    directorId: uuid.nullable().optional(),
    contractSupplierIds: contractSupplierIds.optional(),
  })
  .refine((v) => v.packageCodes?.length || v.lineIds?.length || v.materialCodes?.length, {
    message: 'Selecione ao menos um IP de planejamento ou linhas do orçamento',
    path: ['packageCodes'],
  })
export type CreateCompetitionInput = z.infer<typeof createCompetitionSchema>

export const updateRevisionSchema = z
  .object({
    serviceStartOn: isoDate.nullable(),
    serviceEndOn: isoDate.nullable(),
    budgetUsedAmount: decimalString,
    budgetAdjustmentAmount: decimalString,
    engineeringNotes: z.string().max(4000).nullable(),
    procurementNotes: z.string().max(4000).nullable(),
    contractTypeId: uuid.nullable(),
    winnerSupplierId: uuid.nullable(),
    winnerJustification: z.string().max(4000).nullable(),
    engineeringOwnerId: uuid.nullable(),
    procurementOwnerId: uuid.nullable(),
    engineeringOwnerName: z.string().trim().max(200).nullable(),
    procurementOwnerName: z.string().trim().max(200).nullable(),
    /** Pedido (vale para o QC): escolhe o fluxo do próximo envio */
    requestKind: z.enum(['material', 'labor']).nullable(),
    origin: z.enum(['work', 'procurement']).nullable(),
    directorId: uuid.nullable(),
    contractSupplierIds,
  })
  .partial()
export type UpdateRevisionInput = z.infer<typeof updateRevisionSchema>

/** O UAU só recebe no contrato insumo de material (IM) ou de serviço (IS); o IP é só vínculo de planejamento */
export const isContractItemCode = (code: string) => /^I[MS]\d/i.test(code.trim())
const CONTRACT_ITEM_CODE = 'O insumo do mapa precisa ser IM ou IS (o UAU não aceita IP no contrato).'

/** Correções do dev em qualquer situação (reabrir ou excluir) */
export const DEV_ENTITIES = ['competition', 'contract', 'addendum'] as const
export type DevEntity = (typeof DEV_ENTITIES)[number]
export const devActionSchema = z.object({ reason: z.string().trim().min(5, 'Informe o motivo').max(500) })
export type DevActionInput = z.infer<typeof devActionSchema>

export const updateItemSchema = z
  .object({
    quantity: nonNegativeDecimal('Quantidade não pode ser negativa'),
    scopeDescription: z.string().max(4000).nullable(),
    contractNotes: z.string().max(4000).nullable(),
    pctMaterial: ratioString,
    pctEquipment: ratioString,
    pctRetention: ratioString,
    /** Identificação do insumo (só para insumos criados no mapa) */
    code: z.string().trim().min(1).max(30).refine(isContractItemCode, CONTRACT_ITEM_CODE),
    description: z.string().trim().min(2).max(300),
    unit: z.string().trim().min(1).max(10),
    /** IP manual; null volta a herdar das referências */
    planningCode: z.string().trim().min(1).max(30).nullable(),
    planningDescription: z.string().trim().max(300).nullable(),
    /** Fornecedor (competition_supplier) escolhido para contratar o item; null desmarca */
    chosenSupplierId: uuid.nullable(),
    /** Quantidade fora de escopo; null volta à regra automática */
    outOfScopeQuantity: nonNegativeDecimal('Quantidade fora de escopo não pode ser negativa').nullable(),
  })
  .partial()
export type UpdateItemInput = z.infer<typeof updateItemSchema>

/** Insumo novo no mapa: da lista de insumos da obra (UAU) ou livre, ligado às referências */
export const addQcItemSchema = z.object({
  materialCode: z.string().trim().max(30).nullable().optional(),
  code: z.string().trim().min(1, 'Informe o código').max(30).refine(isContractItemCode, CONTRACT_ITEM_CODE),
  description: z.string().trim().min(2, 'Informe a descrição').max(300),
  unit: z.string().trim().min(1, 'Informe a unidade').max(10),
  quantity: nonNegativeDecimal('Quantidade não pode ser negativa'),
  referenceIds: z.array(uuid).max(200).default([]),
  planningCode: z.string().trim().min(1).max(30).nullable().optional(),
  planningDescription: z.string().trim().max(300).nullable().optional(),
})
export type AddQcItemInput = z.infer<typeof addQcItemSchema>

export const setItemReferencesSchema = z.object({ referenceIds: z.array(uuid).max(200) })
export type SetItemReferencesInput = z.infer<typeof setItemReferencesSchema>

/** Linhas do orçamento de um insumo referência e o % de cada uma */
export const setReferenceLinesSchema = z.object({
  links: z
    .array(
      z
        .object({
          activityItemId: uuid,
          /** Percentual da linha (0..1) — define verba e quantidade */
          share: ratioString.optional(),
          quantity: decimalString.refine((v) => !v.startsWith('-'), 'Quantidade não pode ser negativa').optional(),
        })
        .refine((l) => l.share !== undefined || l.quantity !== undefined, 'Informe o percentual ou a quantidade da linha'),
    )
    .max(200),
})
export type SetReferenceLinesInput = z.infer<typeof setReferenceLinesSchema>

export const addLinesSchema = z.object({
  lineIds: z.array(uuid).min(1).max(5000),
  shares: z.record(uuid, ratioString).optional(),
  /** Cada insumo referência novo já ganha seu insumo no mapa (1:1) */
  fillMap: z.boolean().optional(),
})
export type AddLinesInput = z.infer<typeof addLinesSchema>

/** Arquivar (true) ou desarquivar (false) uma obra */
/** Simulado: um cenário (estágio do app) a gerar na obra */
export interface SimulationScenarioDTO {
  key: string
  label: string
}
export const runSimulationSchema = z.object({ scenario: z.string().trim().min(1).max(60) })

/** Exclusão definitiva de obra: o número da obra digitado confirma */
export const deleteWorkSchema = z.object({ confirmCode: z.string().trim().min(1, 'Digite o número da obra').max(30) })
export type DeleteWorkInput = z.infer<typeof deleteWorkSchema>

export const archiveWorkSchema = z.object({ archived: z.boolean() })

/** Nome de um Item da EAP do orçamento (null volta ao nome da planilha) */
export const setBudgetGroupNameSchema = z.object({
  wbs: z.string().trim().min(1).max(50),
  description: z.string().trim().min(1, 'Informe o nome').max(300).nullable(),
})
export type SetBudgetGroupNameInput = z.infer<typeof setBudgetGroupNameSchema>

/** IP escolhido à mão para uma linha do orçamento (null volta ao IP da planilha) */
export const setLinePlanningSchema = z.object({
  lineKeys: z.array(z.string().trim().min(1).max(300)).min(1).max(20000),
  code: z.string().trim().min(1).max(30).nullable(),
  description: z.string().trim().max(300).nullable().optional(),
})
export type SetLinePlanningInput = z.infer<typeof setLinePlanningSchema>

/** Vínculo de planejamento (IP) disponível para a obra */
export interface PlanningCodeDTO {
  code: string
  description: string
}

/** Insumo da obra (para criar insumos no mapa) */
export interface WorkMaterialDTO {
  code: string
  description: string
  unit: string
}

/** Insumo do cadastro (sincronizado da UAU em Integração ERP) */
export interface MaterialDTO {
  code: string
  description: string
  unit: string
  active: boolean
}

/** Página do cadastro de insumos, com a data da última sincronização com a UAU */
export interface MaterialPageDTO {
  total: number
  items: MaterialDTO[]
  syncedAt: string | null
}

/** Consulta do cadastro: IPs (vínculos de planejamento) ou os demais insumos */
export const materialQuerySchema = z.object({
  /** insumo = tudo que não é IP; im-is = só material (IM) e serviço (IS), o que vai para contrato */
  type: z.enum(['ip', 'insumo', 'im-is']),
  search: z.string().trim().max(100).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(100),
})
export type MaterialQuery = z.infer<typeof materialQuerySchema>

/** Lista para escolher: do cadastro sincronizado da UAU ou, sem ele, da UAU por obra / orçamento importado */
export interface WorkListDTO<T> {
  source: 'catalog' | 'uau' | 'budget'
  /** Motivo de não ter vindo da UAU (sem chave da obra, UAU fora do ar...) */
  warning: string | null
  items: T[]
}

// ----------------------------------------------------------------------------- fluxos de aprovação
export type RequestKind = 'material' | 'labor'
export type RequestOrigin = 'work' | 'procurement'
/** competition = contratação; deviation = desvio (somado à contratação); addendum = aditivo/distrato; deadline = só prazo */
export type ApprovalFlowKind = 'competition' | 'deviation' | 'addendum' | 'deadline' | 'payment' | 'measurement'

export interface ApprovalDirectorDTO {
  id: string
  code: string
  name: string
  userId: string | null
  userName: string | null
  active: boolean
}

export interface ApprovalFlowStepDTO {
  stepOrder: number
  name: string
  roleId: string
  roleName: string
  /** Etapa do diretor responsável do pedido */
  director: boolean
  minAmount: string | null
  active: boolean
}

export interface ApprovalFlowDTO {
  id: string
  kind: ApprovalFlowKind
  name: string
  /** Critérios (null = qualquer) */
  origin: RequestOrigin | null
  requestKind: RequestKind | null
  directorId: string | null
  active: boolean
  steps: ApprovalFlowStepDTO[]
}

export interface ApprovalConfigDTO {
  flows: ApprovalFlowDTO[]
  directors: ApprovalDirectorDTO[]
  roles: { id: string; key: string; name: string }[]
  people: { id: string; fullName: string }[]
  canManage: boolean
}

export const saveApprovalFlowSchema = z.object({
  kind: z.enum(['competition', 'deviation', 'addendum', 'deadline', 'payment', 'measurement']),
  name: z.string().trim().min(3, 'Dê um nome ao fluxo').max(120),
  origin: z.enum(['work', 'procurement']).nullable(),
  requestKind: z.enum(['material', 'labor']).nullable(),
  directorId: uuid.nullable(),
  active: z.boolean(),
  steps: z
    .array(
      z.object({
        name: z.string().trim().min(2, 'Dê um nome à etapa').max(120),
        roleId: uuid,
        director: z.boolean(),
        minAmount: nonNegativeDecimal('Alçada não pode ser negativa').nullable(),
        active: z.boolean(),
      }),
    )
    .min(1, 'O fluxo precisa de ao menos uma etapa')
    .max(20),
})
export type SaveApprovalFlowInput = z.infer<typeof saveApprovalFlowSchema>

export const saveDirectorSchema = z.object({
  code: z.string().trim().min(1, 'Informe a sigla').max(10),
  name: z.string().trim().min(2, 'Informe o nome').max(120),
  userId: uuid.nullable(),
  active: z.boolean(),
})
export type SaveDirectorInput = z.infer<typeof saveDirectorSchema>

// ----------------------------------------------------------------------------- usuários, cargos e permissões
export interface AccessUserDTO {
  id: string
  fullName: string
  email: string | null
  active: boolean
  /** Cargos do usuário; workId null = todas as obras */
  grants: { roleId: string; workId: string | null }[]
}
export interface AccessRoleDTO {
  id: string
  key: string
  name: string
  permissionIds: string[]
}
export interface AccessConfigDTO {
  users: AccessUserDTO[]
  roles: AccessRoleDTO[]
  permissions: { id: string; key: string; description: string }[]
}

export const saveUserAccessSchema = z.object({
  fullName: z.string().trim().min(1, 'Informe o nome').max(120),
  active: z.boolean(),
  grants: z
    .array(z.object({ roleId: uuid, workId: uuid.nullable() }))
    .max(200)
    .refine((g) => new Set(g.map((x) => `${x.roleId}|${x.workId}`)).size === g.length, 'Há um cargo repetido na mesma obra'),
})
export type SaveUserAccessInput = z.infer<typeof saveUserAccessSchema>

export const saveRolePermissionsSchema = z.object({ permissionIds: z.array(uuid).max(200) })
export type SaveRolePermissionsInput = z.infer<typeof saveRolePermissionsSchema>
export const createRoleSchema = z.object({ name: z.string().trim().min(3, 'Dê um nome ao cargo').max(60), permissionIds: z.array(uuid).max(200) })
export type CreateRoleInput = z.infer<typeof createRoleSchema>

// ----------------------------------------------------------------------------- custos fora de escopo
export type OutOfScopeCategoryKey = 'client_request' | 'budget_omission' | 'design_change' | 'technical_requirement' | 'regulatory' | 'other'

/** Item de custo não previsto no orçamento da obra */
export interface OutOfScopeCostDTO {
  id: string
  /** Sequencial da obra (FE-001…) */
  number: number
  /** Código do insumo (cadastro UAU / orçamento), quando houver */
  code: string | null
  description: string
  unit: string
  quantity: string
  unitCost: string
  total: string
  /** Item da EAP do orçamento onde o custo se encaixa (opcional) */
  wbs: string | null
  wbsDescription: string | null
  planningCode: string | null
  planningDescription: string | null
  category: OutOfScopeCategoryKey
  justification: string
  /** Quem pediu/apontou o custo (texto livre) */
  requestedBy: string | null
  occurredOn: string
  /** Concorrência (QC) a que a solicitação se refere */
  competition: { id: string; code: string; title: string } | null
  createdByName: string | null
  createdAt: string
  updatedAt: string
}

/**
 * Linha fora de escopo apontada no mapa de um QC (automática: vem da revisão corrente e
 * acompanha o mapa; não se edita na aba Fora de escopo).
 */
export interface OutOfScopeQcLineDTO {
  competitionId: string
  competitionCode: string
  competitionTitle: string
  revisionId: string
  revisionNumber: number
  revisionStatus: RevisionStatus
  itemId: string
  code: string
  description: string
  unit: string
  /** Quant. FE da linha */
  quantity: string
  /** Unit. FE = preço contratado (null sem preço) */
  unitCost: string | null
  total: string
  /** Quant. FE informada à mão (false = automática: insumo sem referência do orçamento) */
  informed: boolean
}

export interface OutOfScopeListDTO {
  items: OutOfScopeCostDTO[]
  /** Linhas fora de escopo dos mapas dos QCs da obra */
  fromCompetitions: OutOfScopeQcLineDTO[]
  /** QCs da obra para relacionar a solicitação manual */
  competitions: { id: string; code: string; title: string }[]
  /** Orçamento vigente da obra (null sem orçamento) */
  budgetTotal: string | null
  canManage: boolean
}

export const saveOutOfScopeSchema = z
  .object({
    code: z.string().trim().max(40).nullable().optional(),
    description: z.string().trim().min(3, 'Descreva o item').max(500),
    unit: z.string().trim().min(1, 'Informe a unidade').max(20),
    quantity: decimalString.refine((v) => Number(v) > 0, 'Quantidade deve ser maior que zero'),
    unitCost: decimalString.refine((v) => Number(v) >= 0, 'Custo unitário não pode ser negativo'),
    wbs: z.string().trim().regex(/^\d+(\.\d+)*$/, 'Item da EAP inválido').nullable().optional(),
    planningCode: z.string().trim().max(30).nullable().optional(),
    planningDescription: z.string().trim().max(500).nullable().optional(),
    category: z.enum(['client_request', 'budget_omission', 'design_change', 'technical_requirement', 'regulatory', 'other']),
    justification: z.string().trim().min(5, 'Justifique por que o custo não estava no orçamento').max(4000),
    requestedBy: z.string().trim().max(200).nullable().optional(),
    occurredOn: isoDate,
    /** QC a que a solicitação se refere */
    competitionId: uuid.nullable().optional(),
  })
export type SaveOutOfScopeInput = z.infer<typeof saveOutOfScopeSchema>

// Cadastro manual de obra (obras do ERP chegam pela sincronização)
export const createWorkSchema = z
  .object({
    code: z.string().trim().min(1, 'Informe o nº da obra').max(20).regex(/^[\w.-]+$/, 'Use letras, números, ponto ou hífen'),
    name: z.string().trim().min(3, 'Informe o nome da obra').max(200),
    clientName: z.string().trim().max(200).nullable().optional(),
    city: z.string().trim().max(100).nullable().optional(),
    state: z.string().trim().toUpperCase().length(2, 'UF com 2 letras').nullable().optional(),
    costCenter: z.string().trim().max(40).nullable().optional(),
    status: z.enum(['not_started', 'active']).default('not_started'),
    startedOn: isoDate.nullable().optional(),
    finishedOn: isoDate.nullable().optional(),
  })
  .refine((w) => !w.startedOn || !w.finishedOn || w.finishedOn >= w.startedOn, { path: ['finishedOn'], message: 'O término deve ser posterior ao início' })
export type CreateWorkInput = z.infer<typeof createWorkSchema>

// ----------------------------------------------------------------------------- nova obra pela planilha de orçamentos
/*
 * A aba "BD_Orcamento" (SharePoint) diz quais orçamentos existem: Empresa_pla · Obra_pla · NumOrca_pla.
 * A empresa e a obra são os códigos da UAU (o mesmo código de obra pode existir em mais de uma
 * empresa); a UAU só completa os nomes.
 */

/** Orçamento disponível na planilha para uma empresa + obra */
export interface SheetBudgetOptionDTO {
  budget: string
  services: number
  lines: number
  total: string
}

export interface WorkSetupWorkDTO {
  code: string
  /** Nome na UAU (null quando a obra não está entre as ativas da UAU) */
  name: string | null
  /** Obra já cadastrada no QC */
  existingWorkId: string | null
  budgets: SheetBudgetOptionDTO[]
}

export interface WorkSetupCompanyDTO {
  code: string
  /** Nome na UAU (null quando a UAU não respondeu ou não tem a empresa) */
  name: string | null
  works: WorkSetupWorkDTO[]
}

/** Empresas → obras → orçamentos que existem na planilha, com os nomes da UAU */
export interface WorkSetupOptionsDTO {
  companies: WorkSetupCompanyDTO[]
  warnings: string[]
}

/** Chave da obra na UAU e orçamento da planilha em uso */
export interface UauWorkKeyDTO {
  company: string
  work: string
  budget: string | null
}

export const createWorkFromUauSchema = z.object({
  /** Empresa_pla / código da empresa na UAU */
  company: z.string().trim().min(1).max(10),
  /** Obra_pla / código da obra na UAU */
  work: z.string().trim().min(1).max(20),
  /** NumOrca_pla */
  budget: z.string().trim().min(1).max(10),
  clientName: z.string().trim().max(200).nullable().optional(),
  status: z.enum(['not_started', 'active']).default('active'),
})
export type CreateWorkFromUauInput = z.input<typeof createWorkFromUauSchema>
export type CreateWorkFromUauData = z.infer<typeof createWorkFromUauSchema>

export const refreshSheetBudgetSchema = z.object({
  /** Outro nº de orçamento da mesma empresa + obra; sem ele, reimporta o atual */
  budget: z.string().trim().min(1).max(10).optional(),
})
export type RefreshSheetBudgetInput = z.infer<typeof refreshSheetBudgetSchema>

// Importação do orçamento (Excel) — estrutura produzida por shared/domain/budget/excel-import.ts
const qty = decimalString
const auxCompositionSchema = z.object({
  code: z.string().min(1).max(40),
  description: z.string().max(1000),
  unit: z.string().max(20).nullable(),
  /** Coeficientes da UAU podem ter até 8 casas */
  coefficient: z.string().trim().regex(/^\d{1,10}(\.\d{1,8})?$/, 'Coeficiente inválido'),
  unitCost: decimalString,
})
export const budgetImportSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  sheetName: z.string().trim().max(100),
  groups: z.array(z.object({ wbs: z.string().max(40), description: z.string().max(500) })).max(20000),
  activities: z
    .array(z.object({ wbs: z.string().min(1).max(40), code: z.string().max(40).nullable(), description: z.string().max(1000), unit: z.string().max(20).nullable(), quantity: qty, unitCost: qty }))
    .max(50000),
  lines: z
    .array(
      z.object({
        lineKey: z.string().min(1).max(200),
        sourceRow: z.number().int().nonnegative(),
        activityWbs: z.string().min(1).max(40),
        materialCode: z.string().min(1).max(40),
        quantity: qty,
        unitCost: qty,
        total: qty,
        packageCode: z.string().max(30).nullable(),
        packageDescription: z.string().max(500).nullable(),
        aux: auxCompositionSchema.nullable().optional(),
      }),
    )
    .min(1)
    .max(100000),
  materials: z.array(z.object({ code: z.string().min(1).max(40), description: z.string().max(1000), unit: z.string().max(20) })).max(100000),
})
export type BudgetImportInput = z.infer<typeof budgetImportSchema>

// ----------------------------------------------------------------------------- de-para do orçamento
/*
 * Primeira visão de toda obra vinda do SharePoint (shared/domain/budget/mappings.ts): nome e IP por
 * Item da EAP, e IP por insumo do indireto. Na obra, nome do Item e IP da linha continuam ajustáveis.
 */
export interface PlanningRefDTO {
  code: string
  description: string | null
}

/** Item da EAP no de-para, ou que aparece nas obras sem estar nele */
export interface ItemMappingRowDTO {
  wbs: string
  description: string | null
  planning: PlanningRefDTO | null
  /** Está no de-para (com nome ou IP) */
  mapped: boolean
  /** Obras ativas com o Item no orçamento vigente */
  works: number
  /** Nome mais usado nas obras (dado no app), para completar o de-para */
  suggestion: string | null
}

/** Insumo do indireto no de-para, ou que aparece nos indiretos importados sem estar nele */
export interface IndirectMappingRowDTO {
  description: string
  planning: PlanningRefDTO | null
  /** Itens do orçamento onde o insumo aparece (16.05 MÃO DE OBRA INDIRETA - CLT…) */
  items: string[]
  works: number
}

export interface BudgetMappingsDTO {
  items: ItemMappingRowDTO[]
  indirect: IndirectMappingRowDTO[]
  /** IPs do cadastro da UAU para escolher */
  planningCodes: PlanningCodeDTO[]
}

const itemCode = z.string().trim().max(40).regex(/^\d+(\.\d+)*$/, 'Código do Item inválido (ex.: 02.06)')
const planningCode = z.string().trim().min(1).max(30)

/** Nome e IP de um Item; os dois vazios tiram o Item do de-para */
export const setItemMappingSchema = z.object({
  wbs: itemCode,
  description: z.string().trim().min(1).max(300).nullable(),
  planningCode: planningCode.nullable(),
  planningDescription: z.string().trim().max(300).nullable().optional(),
})
export type SetItemMappingInput = z.infer<typeof setItemMappingSchema>

/** IP de um insumo do indireto (pela descrição); null tira do de-para */
export const setIndirectMappingSchema = z.object({
  description: z.string().trim().min(1).max(1000),
  planningCode: planningCode.nullable(),
  planningDescription: z.string().trim().max(300).nullable().optional(),
})
export type SetIndirectMappingInput = z.infer<typeof setIndirectMappingSchema>

// ----------------------------------------------------------------------------- indireto aberto da obra
/** Indireto lido do arquivo da obra (shared/domain/budget/indirect-import.ts); o servidor refaz os totais */
const positiveAmount = decimalString.refine((v) => !v.startsWith('-'), 'Valor negativo')
export const indirectImportSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  items: z
    .array(
      z.object({
        wbs: itemCode,
        description: z.string().trim().max(300),
        declaredTotal: decimalString,
        total: positiveAmount,
        lines: z
          .array(
            z.object({
              description: z.string().trim().min(1).max(1000),
              unit: z.string().trim().min(1).max(20),
              quantity: positiveAmount,
              total: positiveAmount,
              sheet: z.string().max(100),
              row: z.number().int().positive(),
            }),
          )
          .max(5000),
      }),
    )
    .min(1)
    .max(100),
  total: positiveAmount,
  warnings: z.array(z.string().max(1000)).max(200),
})
export type IndirectImportInput = z.infer<typeof indirectImportSchema>

/** Indireto aberto em uso na obra */
export interface WorkIndirectDTO {
  fileName: string
  importedAt: string
  importedByName: string | null
  total: string
  items: { wbs: string; description: string; total: string; lines: number }[]
}

export const addSupplierSchema = z.object({ supplierId: uuid })

/** CNPJ com dígitos verificadores certos (só números) */
export function isValidCnpj(digits: string): boolean {
  if (!/^\d{14}$/.test(digits) || /^(\d)\1+$/.test(digits)) return false
  const dv = (len: number) => {
    const sum = [...digits.slice(0, len)].reduce((s, d, i) => s + Number(d) * (((len - 1 - i) % 8) + 2), 0) // pesos 5,4,3,2,9,8…2 e 6,5,4,3,2,9…2
    const r = sum % 11
    return r < 2 ? 0 : 11 - r
  }
  return dv(12) === Number(digits[12]) && dv(13) === Number(digits[13])
}

/** Convite a fornecedor fora do UAU: só CNPJ e e-mail (o link de cotação vai para esse e-mail) */
export const addExternalSupplierSchema = z.object({
  taxId: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine(isValidCnpj, 'CNPJ inválido.'),
  email: z.string().trim().toLowerCase().email('E-mail inválido.'),
})
export type AddExternalSupplierInput = z.infer<typeof addExternalSupplierSchema>

export const updateSupplierTermsSchema = z
  .object({
    status: z.enum(['invited', 'responded', 'declined', 'disqualified']),
    /** Prazo de execução em dias úteis (só números) */
    deliveryTerms: z.string().regex(BUSINESS_DAYS_PATTERN, BUSINESS_DAYS_MESSAGE).nullable(),
    paymentTerms: z.string().max(2000).nullable(),
    readjustmentTerms: z.string().max(2000).nullable(),
    notes: z.string().max(4000).nullable(),
    strengths: z.string().max(4000).nullable(),
    weaknesses: z.string().max(4000).nullable(),
    proposalRef: z.string().max(100).nullable(),
    proposalReceivedOn: isoDate.nullable(),
    proposalValidUntil: isoDate.nullable(),
  })
  .partial()
export type UpdateSupplierTermsInput = z.infer<typeof updateSupplierTermsSchema>

export const upsertPricesSchema = z.object({
  prices: z
    .array(
      z.object({
        competitionSupplierId: uuid,
        itemId: uuid,
        unitPrice: nonNegativeDecimal('Preço não pode ser negativo').nullable(),
        notes: z.string().max(1000).nullable().optional(),
      }),
    )
    .min(1)
    .max(5000),
})
export type UpsertPricesInput = z.infer<typeof upsertPricesSchema>

export const overrideSchema = z.object({
  itemId: uuid,
  competitionSupplierId: uuid.nullable(), // null remove o override
  reason: z.string().trim().max(1000).optional(),
})

export const createRevisionSchema = z.object({
  reason: z.string().trim().min(5, 'Explique o motivo da nova revisão').max(1000),
})

export const decideApprovalSchema = z.object({
  stepOrder: z.number().int().positive(),
  decision: z.enum(['approved', 'rejected', 'returned']),
  comment: z.string().trim().max(2000).nullable().optional(),
})
export type DecideApprovalInput = z.infer<typeof decideApprovalSchema>

export const erpSyncSchema = z.object({
  scope: z.enum(['works', 'suppliers', 'materials', 'budget', 'all']),
  workId: uuid.optional(),
})
export type ErpSyncInput = z.infer<typeof erpSyncSchema>

// ----------------------------------------------------------------------------- solicitação de contrato e aditivos
export type ContractRequestStatus = 'draft' | 'submitted' | 'sent_to_erp' | 'signed' | 'cancelled'
export type AddendumStatus = 'draft' | 'submitted' | 'approved' | 'rejected'
/** Aditivo (soma) ou distrato (subtrai) */
export type AddendumKind = 'addendum' | 'termination'

/** Vínculo de quantidade do item contratado (Vínculo PL) */
export interface ContractAllocationDTO {
  packageCode: string | null
  locationCode: string | null
  quantity: string
  /** quantidade × R$ unitário do item */
  amount: string
}

export interface ContractItemDTO {
  id: string
  competitionItemId: string | null
  materialId: string | null
  code: string
  description: string
  specification: string | null
  unit: string
  quantity: string
  unitPrice: string
  totalPrice: string
  pctRetention: string
  pctMaterial: string
  pctEquipment: string
  allocations: ContractAllocationDTO[]
  /** Insumos referência (do orçamento) usados para comparar este item no QC */
  references: ContractItemReferenceDTO[]
  /** Itens do orçamento (Item da EAP › composição) de onde a linha vem; vazio = fora do orçamento */
  budgetItems?: ContractItemBudgetDTO[]
}

export interface ContractItemBudgetDTO {
  /** Item da EAP (ex.: "05") e o nome dele */
  itemWbs: string
  itemName: string
  /** Composição do orçamento (ex.: "05.02") */
  activityWbs: string
  activityDescription: string
}

/** Insumo referência de um item contratado: insumo do orçamento, seus IPs e a verba usada */
export interface ContractItemReferenceDTO {
  code: string
  description: string
  unit: string
  packageCodes: string[]
  /** Verba da referência (Σ linhas puxadas do orçamento) */
  budget: string
}

export interface ContractProjectDTO {
  sheet: string
  fileName: string
  revision: string
}

export interface ContractPartyDTO {
  id: string
  legalName: string
  tradeName: string | null
  taxId: string
  contactName: string | null
  phone: string | null
  email: string | null
  cndValidUntil: string | null
  erpId: string | null
  /** "Sem Fornecedor" (quadros internos): sem CNPJ real nem CND */
  isPlaceholder: boolean
}

/** Vínculo de planejamento (IP) de um item do aditivo/distrato; quantidade com o sinal do item */
export interface AddendumAllocationDTO {
  packageCode: string
  locationCode: string | null
  quantity: string
}

export interface AddendumItemDTO {
  id: string
  contractItemId: string | null
  code: string
  description: string
  unit: string
  /** Com sinal: positivo no aditivo, negativo no distrato */
  quantityDelta: string
  unitPrice: string
  totalDelta: string
  allocations: AddendumAllocationDTO[]
}

export interface AddendumDTO {
  id: string
  kind: AddendumKind
  number: number
  reason: string
  requestedOn: string
  newEndOn: string | null
  status: AddendumStatus
  totalDelta: string
  submittedAt: string | null
  decidedAt: string | null
  decidedByName: string | null
  decisionComment: string | null
  createdAt: string
  items: AddendumItemDTO[]
  /** Etapas do fluxo de aprovação (vazio no rascunho) */
  approvals: ApprovalDTO[]
}

export interface ContractListItemDTO {
  id: string
  code: string
  status: ContractRequestStatus
  workId: string
  competitionId: string
  competitionCode: string
  competitionTitle: string
  revisionNumber: number
  supplierId: string
  supplierName: string
  totalAmount: string
  /** Σ aditivos aprovados */
  addendaTotal: string
  startOn: string
  endOn: string
  erpContractId: string | null
  updatedAt: string
}

/** Fila do aprovador ("Minhas aprovações") */
export interface ApprovalInboxDTO {
  /** QCs em que é a vez do usuário decidir; stepName = etapa atual */
  competitions: (CompetitionListItemDTO & { stepName: string })[]
  /** Contratos dos QCs em que o usuário decidiu a última etapa, ainda não enviados ao UAU */
  contracts: ContractListItemDTO[]
  /** Aditivos e distratos em que é a vez do usuário decidir */
  addenda: { id: string; kind: AddendumKind; number: number; contractId: string; contractCode: string; workId: string; workCode: string; supplierName: string; total: string; stepName: string }[]
  /** Processos do Gerador de Processos em que é a vez do usuário decidir */
  payments: { id: string; workId: string; workCode: string; code: string; supplierName: string | null; total: string; stepName: string }[]
  /** Medições de contrato em que é a vez do usuário decidir */
  measurements: { id: string; workId: string; workCode: string; contractNumber: number; number: number; total: string; stepName: string }[]
}

export interface ContractRequestDTO {
  id: string
  code: string
  status: ContractRequestStatus
  work: { id: string; code: string; name: string; erpId: string | null }
  competition: { id: string; code: string; title: string; requestedOn: string; procurementOwnerName: string | null }
  revision: { id: string; number: number; frozenAt: string | null; snapshotHash: string | null }
  supplier: ContractPartyDTO
  secondSupplier: ContractPartyDTO | null
  /** Contratados além do principal: os múltiplos fornecedores do QC e o 2º contratado */
  otherSuppliers: ContractPartyDTO[]
  contractType: ContractTypeDTO & { directBilling: boolean }
  startOn: string
  endOn: string
  totalAmount: string
  pctMaterial: string
  pctEquipment: string
  pctService: string
  /** Verba do QC na revisão aprovada */
  budgetAmount: string
  availableAmount: string
  erpContractId: string | null
  projects: ContractProjectDTO[]
  scopeDefinitions: string | null
  directBillingMaterials: string | null
  measurementCriteria: string | null
  notes: string | null
  /** Adiantamento: vira pedido de compra de adiantamento no envio ao UAU */
  advanceAmount: string | null
  advanceOn: string | null
  advanceCap: string | null
  /** Pedidos de adiantamento gravados no UAU ("material:123,servico:456") */
  erpAdvanceOrders: string | null
  submittedAt: string | null
  submittedByName: string | null
  sentToErpAt: string | null
  signedOn: string | null
  cancelReason: string | null
  /** Aprovação dos vínculos de planejamento, à parte do fluxo do QC; exigida para enviar ao UAU. Cai se os vínculos mudarem. */
  planningApproval: { approvedAt: string; approvedByName: string | null } | null
  createdAt: string
  createdByName: string | null
  items: ContractItemDTO[]
  addenda: AddendumDTO[]
  contractTypes: ContractTypeDTO[]
  /** Pendências para envio (somente em rascunho) */
  issues: { field: string; message: string }[]
  /** A revisão do QC de origem já foi aprovada (só então o contrato é concluído) */
  qcApproved: boolean
  can: {
    manage: boolean
    edit: boolean
    submit: boolean
    cancel: boolean
    addendum: boolean
    decideAddendum: boolean
    /** Atualizar os itens pelo mapa do QC (rascunho) */
    sync: boolean
    /** Editar os vínculos de planejamento (IP · Qtd) dos itens */
    planning: boolean
    /** Aprovar os vínculos de planejamento (Planejamento, a qualquer momento antes do UAU) */
    approvePlanning: boolean
    /** Criar o contrato no UAU (concluída e ainda sem número do UAU) */
    sendToErp: boolean
  }
}

/** Envio do QC à aprovação: o fluxo escolhido (sem ele, o que combina com o pedido) */
export const submitRevisionSchema = z.object({ flowId: uuid.nullable().optional() })

export const createContractRequestSchema = z.object({ competitionId: uuid })

const projectSchema = z.object({
  sheet: z.string().trim().max(40),
  fileName: z.string().trim().min(1, 'Informe o nome do arquivo').max(255),
  revision: z.string().trim().max(20),
})

export const updateContractRequestSchema = z
  .object({
    contractTypeId: uuid,
    secondSupplierId: uuid.nullable(),
    startOn: isoDate,
    endOn: isoDate,
    projects: z.array(projectSchema).max(200),
    scopeDefinitions: z.string().max(8000).nullable(),
    directBillingMaterials: z.string().max(8000).nullable(),
    measurementCriteria: z.string().max(8000).nullable(),
    notes: z.string().max(4000).nullable(),
    advanceAmount: nonNegativeDecimal('Adiantamento negativo').nullable(),
    advanceOn: isoDate.nullable(),
    advanceCap: z.string().trim().max(20).nullable(),
  })
  .partial()
export type UpdateContractRequestInput = z.infer<typeof updateContractRequestSchema>

export const updateContractItemSchema = z
  .object({ specification: z.string().max(2000).nullable() })
  .partial()
export type UpdateContractItemInput = z.infer<typeof updateContractItemSchema>

export const contractItemAllocationsSchema = z.object({
  allocations: z
    .array(z.object({ packageCode: z.string().trim().min(1, 'Informe o IP').max(40), quantity: decimalString }))
    .min(1, 'Informe ao menos um vínculo')
    .max(100),
})
export type ContractItemAllocationsInput = z.infer<typeof contractItemAllocationsSchema>

export const cancelContractSchema = z.object({ reason: z.string().trim().min(5, 'Explique o motivo do cancelamento').max(1000) })

/** Quantidade digitada: sempre positiva; o sinal vem do tipo (aditivo +, distrato −). */
const positiveQuantity = decimalString.refine((v) => !v.startsWith('-') && !/^0+(\.0+)?$/.test(v), 'Informe uma quantidade maior que zero')

const addendumAllocationSchema = z.object({
  packageCode: z.string().trim().min(1, 'Informe o IP').max(40),
  locationCode: z.string().trim().max(40).nullable().optional(),
  quantity: positiveQuantity,
})

const addendumItemSchema = z.union([
  z.object({
    contractItemId: uuid,
    quantity: positiveQuantity,
    /** Só no aditivo: true reduz o item (remanejamento), ao preço contratado */
    reduce: z.boolean().optional(),
    /** Ignorado: o item do contrato usa sempre o preço contratado (novo unitário = linha duplicada) */
    unitPrice: decimalString.optional(),
    allocations: z.array(addendumAllocationSchema).max(100),
  }),
  /**
   * Só no aditivo: linha duplicada de um item do contrato com NOVO R$ unitário. O item original é
   * zerado no mesmo aditivo (fica no histórico com o unitário original) e a linha nova recebe o saldo
   * (editável). Não há como incluir insumo novo: só duplicar a linha para mudar o unitário.
   */
  z.object({
    contractItemId: z.null().optional(),
    sourceItemId: uuid,
    quantity: positiveQuantity,
    unitPrice: decimalString,
    allocations: z.array(addendumAllocationSchema).max(100),
  }),
])
export type AddendumItemInput = z.infer<typeof addendumItemSchema>

export const saveAddendumSchema = z.object({
  /** Só na criação; depois o tipo não muda */
  kind: z.enum(['addendum', 'termination']).default('addendum'),
  reason: z.string().trim().min(5, 'Descreva o motivo').max(2000),
  requestedOn: isoDate.optional(),
  newEndOn: isoDate.nullable().optional(),
  items: z.array(addendumItemSchema).max(500),
})
/** Corpo enviado pela tela (kind opcional) */
export type SaveAddendumInput = z.input<typeof saveAddendumSchema>
/** Corpo já validado no servidor */
export type SaveAddendumData = z.infer<typeof saveAddendumSchema>

export const decideAddendumSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'returned']),
  comment: z.string().trim().max(2000).nullable().optional(),
})

// ----------------------------------------------------------------------------- erros
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown; correlationId: string }
}

// ----------------------------------------------------------------------------- anexos
/** Onde o anexo está pendurado (mesma lista do check em public.attachments) */
export const ATTACHMENT_ENTITIES = ['work', 'budget', 'competition', 'competition_revision', 'supplier_proposal', 'supplier', 'contract_request', 'contract_addendum', 'payment_request', 'contract_measurement'] as const
export type AttachmentEntity = (typeof ATTACHMENT_ENTITIES)[number]
export const ATTACHMENT_CATEGORIES = ['proposal', 'memorial', 'addendum', 'supplier_document', 'contract', 'other'] as const
export type AttachmentCategory = (typeof ATTACHMENT_CATEGORIES)[number]
/** Mesmo limite e tipos do bucket qc-attachments (007_storage.sql) */
export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024
export const ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/zip',
  'text/csv',
] as const

export interface AttachmentDTO {
  id: string
  workId: string
  entityType: AttachmentEntity
  entityId: string
  category: AttachmentCategory
  fileName: string
  mimeType: string | null
  sizeBytes: number | null
  description: string | null
  competitionSupplierId: string | null
  uploadedBy: ProfileRefDTO | null
  uploadedAt: string
  /** Quem pede pode remover (dono enquanto não congelado, ou administrador) */
  canDelete: boolean
}

const attachmentMeta = {
  workId: uuid,
  entityType: z.enum(ATTACHMENT_ENTITIES),
  entityId: uuid,
  category: z.enum(ATTACHMENT_CATEGORIES).default('other'),
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.enum(ATTACHMENT_MIME_TYPES, { errorMap: () => ({ message: 'Tipo de arquivo não aceito (PDF, imagem, Excel, Word, ZIP ou CSV).' }) }),
  sizeBytes: z.number().int().positive().max(ATTACHMENT_MAX_BYTES, 'Arquivo acima de 50 MB.'),
  description: z.string().trim().max(500).nullable().optional(),
  competitionSupplierId: uuid.nullable().optional(),
}
export const requestUploadSchema = z.object(attachmentMeta)
export type RequestUploadInput = z.infer<typeof requestUploadSchema>

/** Autorização de envio: o navegador faz PUT do arquivo direto no Storage */
export interface UploadTicketDTO {
  storagePath: string
  uploadUrl: string
  headers: Record<string, string>
}

export const confirmUploadSchema = z.object({ ...attachmentMeta, storagePath: z.string().min(10).max(600) })
export type ConfirmUploadInput = z.infer<typeof confirmUploadSchema>

// ----------------------------------------------------------------------------- link de cotação
/**
 * Link de cotação para os fornecedores do mapa (migration 030). O fornecedor abre o link, recebe um
 * código de 6 dígitos no e-mail e preenche o unitário (ou "Não possuo") de cada insumo do mapa.
 */
export type QuoteInviteStatus = 'sent' | 'opened' | 'submitted' | 'expired'

export interface QuoteInviteDTO {
  id: string
  supplierId: string
  /** Fornecedor na revisão corrente (null se saiu do QC) */
  competitionSupplierId: string | null
  supplierName: string
  email: string
  deadline: string
  status: QuoteInviteStatus
  sentAt: string | null
  verifiedAt: string | null
  lastAccessAt: string | null
  submittedAt: string | null
  submitCount: number
  createdAt: string
}

export interface QuoteInvitesDTO {
  /** Data limite em uso (a do link mais recente), para sugerir nos próximos */
  deadline: string | null
  invites: QuoteInviteDTO[]
  /** graph = e-mail enviado pelo Microsoft 365; log = envio ainda não configurado (só registrado) */
  emailMode: 'graph' | 'log'
}

/** Resposta ao gerar um link: o endereço completo só existe neste momento (no banco fica só o hash) */
export interface QuoteInviteCreatedDTO {
  invite: QuoteInviteDTO
  url: string
  emailSent: boolean
  emailError: string | null
}

export const createQuoteInviteSchema = z.object({
  competitionSupplierId: uuid,
  email: z.string().trim().toLowerCase().email('E-mail inválido'),
  deadline: isoDate,
})
export type CreateQuoteInviteInput = z.infer<typeof createQuoteInviteSchema>

export const quoteDeadlineSchema = z.object({ deadline: isoDate })

// --- portal do fornecedor (sem login)
export interface QuotePortalStateDTO {
  stage: 'needs_code' | 'ready'
  emailHint: string
  supplierName: string
  competitionTitle: string
  workName: string
  deadline: string
}

export interface QuotePortalItemDTO {
  id: string
  code: string
  description: string
  unit: string
  quantity: string
  unitPrice: string | null
  unavailable: boolean
  notes: string | null
}

export interface QuotePortalTermsDTO {
  deliveryTerms: string | null
  paymentTerms: string | null
  readjustmentTerms: string | null
  notes: string | null
  proposalRef: string | null
  proposalValidUntil: string | null
}

export interface QuotePortalDataDTO {
  supplierName: string
  competition: { code: string; title: string; description: string | null }
  workName: string
  deadline: string
  canEdit: boolean
  /** Por que não dá mais para alterar (prazo encerrado, QC em aprovação…) */
  lockedReason: string | null
  items: QuotePortalItemDTO[]
  terms: QuotePortalTermsDTO
  submittedAt: string | null
  attachments: { id: string; fileName: string; sizeBytes: number | null; uploadedAt: string }[]
}

export const quoteCodeSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'O código tem 6 dígitos.') })

const optionalText = (max: number) => z.string().trim().max(max).nullable().transform((v) => (v ? v : null))

export const quoteSubmitSchema = z.object({
  prices: z
    .array(
      z.object({
        itemId: uuid,
        unitPrice: nonNegativeDecimal('Preço não pode ser negativo').nullable(),
        unavailable: z.boolean(),
        notes: optionalText(1000),
      }),
    )
    .max(5000),
  terms: z.object({
    /** Prazo de execução em dias úteis (só números) */
    deliveryTerms: z.string().trim().regex(BUSINESS_DAYS_PATTERN, BUSINESS_DAYS_MESSAGE).nullable(),
    paymentTerms: optionalText(2000),
    readjustmentTerms: optionalText(2000),
    notes: optionalText(4000),
    proposalRef: optionalText(100),
    proposalValidUntil: isoDate.nullable(),
  }),
})
export type QuoteSubmitInput = z.infer<typeof quoteSubmitSchema>

export const QUOTE_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
const quoteFile = {
  fileName: z.string().trim().min(1).max(200).refine((n) => !isExecutable(n), EXECUTABLE_MESSAGE),
  // Qualquer formato: o que não está na lista do bucket sobe como binário genérico (migration 044)
  mimeType: z.enum([...ATTACHMENT_MIME_TYPES, 'application/octet-stream']),
  sizeBytes: z.number().int().positive().max(QUOTE_ATTACHMENT_MAX_BYTES, 'Arquivo acima de 20 MB.'),
}
export const quoteUploadSchema = z.object(quoteFile)
export const quoteConfirmUploadSchema = z.object({ ...quoteFile, storagePath: z.string().min(10).max(600) })

// ----------------------------------------------------------------------------- medições
/** Linha da estrutura do contrato no UAU: nível (torre) ou item (pavimento) */
export interface StructureEntryDTO {
  sequence: string
  kind: 'level' | 'item'
  itemCode: string
  itemDescription: string
  /** Estrutura montada no app: linha já gravada no UAU */
  sent?: boolean
}

/** Estrutura de contrato montada no app (tela Estruturas); erpCode = nº no UAU */
export interface WorkStructureDTO {
  id: string
  workId: string
  description: string
  entries: StructureEntryDTO[]
  erpCode: number | null
  /** Todas as linhas gravadas no UAU */
  sentAt: string | null
  updatedAt: string
}

export const saveStructureSchema = z.object({
  description: z.string().trim().min(1, 'Informe a descrição').max(120),
  entries: z
    .array(
      z.object({
        sequence: z.string().trim().regex(/^\d{2,3}(\.\d{2,3})*$/, 'Sequência como 01, 01.01, 01.01.01'),
        kind: z.enum(['level', 'item']),
        itemCode: z.string().trim().min(1, 'Informe o código do item').max(20),
        itemDescription: z.string().trim().min(1, 'Informe a descrição do item').max(120),
      }),
    )
    .min(1, 'Inclua ao menos uma linha')
    .max(2000)
    .superRefine((entries, c) => structureIssues(entries).forEach((message) => c.addIssue({ code: 'custom', message }))),
})
export type SaveStructureInput = z.infer<typeof saveStructureSchema>

/** Contrato de serviço da obra lido do UAU (lista para escolher) */
export interface MeasurementContractSummaryDTO {
  number: number
  object: string
  supplierName: string
}

/** Item de serviço (IS) do contrato no UAU; measured = já medido no UAU */
export interface MeasurementContractItemDTO {
  item: number
  code: string
  description: string
  unit: string
  quantity: string
  unitPrice: string
  measured: string
}

export interface MeasurementContractDTO extends MeasurementContractSummaryDTO {
  supplierCode: string
  items: MeasurementContractItemDTO[]
  /** Estrutura ligada ao contrato no UAU (Consulta Geral); null = mede no total */
  structure: { entries: StructureEntryDTO[] } | null
  /** A leitura da estrutura falhou: mede no total e avisa */
  structureWarning: string | null
  /** Contrato do app com múltiplos fornecedores: quem pode receber a medição; vazio = o contratado */
  suppliers: { id: string; name: string; erpId: string | null }[]
}

export type MeasurementStatus = 'draft' | 'submitted' | 'approved' | 'rejected'

/** Linha da medição: item do contrato no UAU, quantidade medida (e o % do contratado, se foi por %) */
export interface MeasurementLineDTO {
  item: number
  code: string
  unitPrice: string
  quantity: string
  /** 0 a 1, quando a quantidade veio de um percentual do contratado */
  percent: string | null
  /** Sequência da estrutura (torre/pavimento) */
  sequence: string | null
  /** Código do acompanhamento gravado no UAU */
  trackingCode?: number | null
}

export interface MeasurementDTO {
  id: string
  workId: string
  contractNumber: number
  number: number
  status: MeasurementStatus
  periodStart: string
  periodEnd: string
  /** Fornecedor da medição em contrato com múltiplos (null = o contratado principal) */
  supplierId: string | null
  notes: string | null
  lines: MeasurementLineDTO[]
  total: string
  approvals: ApprovalDTO[]
  /** Número da medição no UAU */
  erpNumber: number | null
  sentAt: string | null
  createdAt: string
  createdByName: string | null
  can: { edit: boolean; remove: boolean; submit: boolean; decide: boolean; send: boolean }
}

export interface MeasurementContractDetailDTO {
  contract: MeasurementContractDTO
  measurements: MeasurementDTO[]
  canManage: boolean
}

/** Envio ao UAU: mês do planejamento (mes_pl) dos acompanhamentos, aaaa-mm */
export const sendMeasurementSchema = z.object({ planningMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês PL inválido') })
export type SendMeasurementInput = z.infer<typeof sendMeasurementSchema>

export const saveMeasurementSchema = z
  .object({
    periodStart: isoDate,
    periodEnd: isoDate,
    supplierId: uuid.nullable().optional(),
    notes: z.string().trim().max(2000).nullable(),
    lines: z
      .array(
        z.object({
          item: z.number().int().positive(),
          quantity: decimalString.refine((v) => Number(v) > 0, 'Quantidade deve ser maior que zero'),
          percent: ratioString.nullable(),
          sequence: z.string().trim().max(40).nullable(),
        }),
      )
      .min(1, 'Meça ao menos um item')
      .max(500),
  })
  .refine((d) => d.periodEnd >= d.periodStart, { message: 'O fim do período vem antes do início', path: ['periodEnd'] })
export type SaveMeasurementInput = z.infer<typeof saveMeasurementSchema>

// ----------------------------------------------------------------------------- backup no SharePoint
export const saveBackupSettingsSchema = z.object({
  folderUrl: z.string().trim().url('Cole o link da pasta do SharePoint').max(2000),
  enabled: z.boolean(),
})
export type SaveBackupSettingsInput = z.infer<typeof saveBackupSettingsSchema>

export interface BackupStatusDTO {
  /** O servidor tem as credenciais da Microsoft (MS_GRAPH_*) */
  configured: boolean
  settings: { folderUrl: string; folderName: string; enabled: boolean; updatedAt: string } | null
  defaultFolderUrl: string
  /** Registros alterados esperando envio */
  pending: number
  backedUp: number
  lastBackupAt: string | null
  errors: { folderPath: string; message: string; at: string; attempts: number }[]
}

// ----------------------------------------------------------------------------- gerador de processos
export const PAYMENT_KINDS = ['general', 'planned', 'asset', 'site_cash'] as const
export type PaymentStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'cancelled'

/** Item do processo: uma linha do orçamento vigente (com seu IP) e o valor que ela consome */
export interface PaymentItemDTO {
  lineKey: string
  code: string
  description: string
  unit: string
  packageCode: string | null
  quantity: string
  amount: string
  /** GP gerado por QC de material: insumo do QC de onde o item sai (shared/domain/payment/qc-purchase.ts) */
  qcKey?: string | null
}

/** Situação do GP no UAU, lida na hora: a ordem de compra (OC) dele, o que falta entregar e o pagamento */
export interface PaymentOrderDTO {
  orderNumber: number | null
  /** missing: o processo não existe mais no UAU; untracked: GP sem estoque e sem acompanhar entrega */
  delivery: 'waiting' | 'partial' | 'done' | 'untracked' | 'missing'
  /** Saldo da OC em R$ */
  pendingAmount: string
  items: { code: string; description: string; unit: string; ordered: string; amount: string; delivered: string; pending: string; pendingAmount: string }[]
  /** Processos em que o UAU dividiu a OC (um por entrega); só na leitura de um GP */
  processes: { number: number; amount: string; pending: boolean; installments: { dueOn: string | null; amount: string; invoice: string | null; status: 'open' | 'issuing' | 'paid' | 'bank' }[] }[]
}

/** Saldo de compra do QC de material aprovado e os GPs que saíram dele */
export interface QcPaymentsDTO {
  suppliers: {
    id: string
    name: string
    items: { key: string; code: string; description: string; unit: string; unitPrice: string; quantity: string; usedQuantity: string; usedAmount: string }[]
  }[]
  payments: { id: string; code: string; status: PaymentStatus; supplierId: string | null; total: string; erpNumber: number | null }[]
  canManage: boolean
}

export interface PaymentInvoiceDTO {
  number: string | null
  series: string | null
  kind: 'NF' | 'CT' | 'RE' | 'CF' | 'OU'
  scope: 'state' | 'city' | 'mixed'
  electronic: boolean
  key: string | null
}

export interface PaymentInstallmentDTO {
  dueOn: string
  amount: string
  invoice: PaymentInvoiceDTO | null
  barcode: string | null
}

export interface PaymentDTO {
  id: string
  workId: string
  number: number
  code: string
  /** QC de material que gerou o processo */
  competition: { id: string; code: string } | null
  /** Acordo corporativo que gerou o processo: cada insumo do acordo, a linha do orçamento que o paga e o já usado em outros GPs */
  agreement: { id: string; number: number; object: string; lines: { key: string; agreementCode: string; agreementDescription: string; agreementUnit: string; code: string; description: string; unitPrice: string; amount: string; used: string }[] } | null
  kind: (typeof PAYMENT_KINDS)[number]
  status: PaymentStatus
  supplier: Pick<SupplierDTO, 'id' | 'legalName' | 'taxId' | 'erpId'> | null
  controlStock: boolean
  trackDelivery: boolean
  deliveryOn: string | null
  notes: string | null
  items: PaymentItemDTO[]
  installments: PaymentInstallmentDTO[]
  total: string
  approvals: ApprovalDTO[]
  erpNumber: number | null
  sentAt: string | null
  submittedAt: string | null
  cancelReason: string | null
  createdAt: string
  createdByName: string | null
  can: { edit: boolean; decide: boolean; send: boolean; cancel: boolean; remove: boolean }
}

/** Envio ao UAU: previsão de entrega para o processo aprovado sem ela */
export const sendPaymentSchema = z.object({ deliveryOn: isoDate.nullable().optional() })

export interface PaymentListDTO {
  items: PaymentDTO[]
  canManage: boolean
}

const paymentInvoiceSchema = z.object({
  number: z.string().trim().regex(/^\d{1,9}$/, 'Número da nota: só dígitos').nullable(),
  series: z.string().trim().max(5).nullable(),
  kind: z.enum(['NF', 'CT', 'RE', 'CF', 'OU']),
  scope: z.enum(['state', 'city', 'mixed']),
  electronic: z.boolean(),
  key: z.string().trim().regex(/^\d{44}$/, 'A chave da NF-e tem 44 dígitos').nullable(),
})

export const createQcPaymentSchema = z.object({ supplierId: uuid })

export const savePaymentSchema = z.object({
  kind: z.enum(PAYMENT_KINDS),
  supplierId: uuid.nullable(),
  controlStock: z.boolean(),
  trackDelivery: z.boolean(),
  deliveryOn: isoDate.nullable(),
  notes: z.string().trim().max(2000).nullable(),
  items: z
    .array(
      z.object({
        /** Linha do orçamento; no GP de um QC, a chave do insumo do QC (código + descrição); no de um acordo, a do vínculo (agreementKey) */
        lineKey: z.string().trim().min(1).max(2500),
        quantity: nonNegativeDecimal('Quantidade não pode ser negativa'),
        amount: nonNegativeDecimal('Valor não pode ser negativo'),
      }),
    )
    .max(200),
  installments: z
    .array(
      z.object({
        dueOn: isoDate,
        amount: nonNegativeDecimal('Valor não pode ser negativo'),
        invoice: paymentInvoiceSchema.nullable(),
        barcode: z.string().trim().regex(/^[\d .]{20,60}$/, 'Código de barras inválido').nullable(),
      }),
    )
    .max(60),
}).refine((p) => !(p.controlStock && p.trackDelivery), { message: STOCK_OR_DELIVERY, path: ['trackDelivery'] })
export type SavePaymentInput = z.infer<typeof savePaymentSchema>

// ----------------------------------------------------------------------------- acordos corporativos
/** Insumo do acordo; inBudget = o mesmo código está no orçamento da obra */
export interface AgreementItemDTO {
  code: string
  description: string
  unit: string
  unitPrice: string
  inBudget: boolean
}

/** Linha do orçamento (code, description…) que paga um insumo do acordo (agreement…): verba reservada (amount) e já em GPs (used), em R$ */
export interface AgreementLineDTO {
  /** agreementKey */
  key: string
  agreementCode: string
  agreementDescription: string
  lineKey: string
  code: string
  description: string
  unit: string
  activityWbs: string
  activityDescription: string
  packageCode: string | null
  total: string
  unitCost: string
  unitPrice: string
  agreementUnit: string
  amount: string
  used: string
  /** A linha amarrada não está mais no orçamento vigente */
  missing: boolean
}

export interface AgreementDTO {
  /** null = ainda sem verba amarrada na obra */
  id: string | null
  number: number
  object: string
  supplier: { id: string | null; name: string }
  startsOn: string | null
  endsOn: string | null
  /** Por que não recebe verba nem gera GP (vencido, obra excluída…); null = vigente */
  block: string | null
  paymentDays: number | null
  items: AgreementItemDTO[]
  /** Só as linhas com verba amarrada */
  lines: AgreementLineDTO[]
  payments: { id: string; code: string; status: PaymentStatus; total: string; erpNumber: number | null }[]
}

export interface AgreementListDTO {
  items: AgreementDTO[]
  /** UAU indisponível: aparecem só os acordos já amarrados */
  warning: string | null
  canManage: boolean
}

export const saveAgreementSchema = z.object({
  items: z.array(z.object({ agreementCode: z.string().trim().min(1).max(60), lineKey: z.string().trim().min(1).max(2500), amount: nonNegativeDecimal('Valor não pode ser negativo') })).max(2000),
})
export type SaveAgreementInput = z.infer<typeof saveAgreementSchema>
