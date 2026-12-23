/**
 * Portas (interfaces) dos repositórios. Casos de uso dependem apenas destas
 * interfaces; implementações: memória (dev/testes) e Supabase (produção).
 */
import type {
  ApprovalDirectorDTO,
  DevEntity,
  ApprovalFlowDTO,
  SaveApprovalFlowInput,
  SaveDirectorInput,
  AttachmentDTO,
  AttachmentEntity,
  OutOfScopeCostDTO,
  PaymentDTO,
  PaymentInstallmentDTO,
  PaymentItemDTO,
  PaymentStatus,
  MeasurementLineDTO,
  MeasurementStatus,
  BudgetLineDTO,
  BudgetImportInput,
  BudgetStructureDTO,
  CreateWorkInput,
  CommitmentCategory,
  LinkCommitmentDTO,
  MaterialPageDTO,
  MaterialQuery,
  SaveStructureInput,
  WorkStructureDTO,
  ApprovalDTO,
  AuditLogDTO,
  BudgetPackageDTO,
  CompetitionDetailDTO,
  CompetitionListItemDTO,
  CompetitionStatus,
  ContractItemReferenceDTO,
  ContractListItemDTO,
  ContractProjectDTO,
  ContractRequestDTO,
  ContractRequestStatus,
  AddendumKind,
  AddendumStatus,
  ContractTypeDTO,
  IntegrationLogDTO,
  ProfileRefDTO,
  AccessConfigDTO,
  SaveUserAccessInput,
  QcItemOrigin,
  RevisionStatus,
  SupplierDTO,
  UauWorkKeyDTO,
  UpdateItemInput,
  UpdateSupplierTermsInput,
  WorkDTO,
} from '../../shared/contracts'
import type { ApprovalInstance, ApprovalStepConfig } from '../../shared/domain/approval/approval-flow'
import type { BudgetSheetEntry, BudgetSheetKey, SheetBudget } from '../../shared/domain/budget/budget-sheet'
import type { IndirectBudget } from '../../shared/domain/budget/indirect-import'
import type { BudgetMappings, Planning } from '../../shared/domain/budget/mappings'
import type { ErpBudget, ErpMaterial, ErpSupplier, ErpWork } from '../infrastructure/erp/erp-provider'
import type { Actor } from './context'

export type CompetitionData = Omit<CompetitionDetailDTO, 'can' | 'budgetLines' | 'otherCommitments'>

/** IP efetivo de uma linha do orçamento */
export interface LinePlanning {
  lineKey: string
  code: string | null
  description: string | null
}

export interface NewLink {
  /** Linha do orçamento vinculada */
  activityItemId: string
  lineKey: string
  materialId: string
  packageCode: string | null
  packageDescription: string | null
  quantity: string
  /** Percentual da linha comprometido (0..1) */
  share: string
  /** Verba puxada da linha */
  budgetValue: string
  budgetUnitCost: string
}

/** Insumo referência a criar: um insumo do orçamento com as linhas puxadas */
export interface AggregatedInput {
  materialId: string
  code: string
  description: string
  unit: string
  quantity: string
  unitCost: string
  total: string
  links: NewLink[]
}

export interface WorkCommitments {
  competitions: { competitionId: string; revisionId: string; revisionNumber: number; category: CommitmentCategory; awardedTotal: string }[]
  links: LinkCommitmentDTO[]
}

export interface NewCompetition {
  workId: string
  budgetId: string
  code: string
  title: string
  description: string | null
  packageCode: string | null
  requestedOn: string
  procurementOwnerId: string | null
  budgetAmount: string
  requestKind: 'material' | 'labor' | null
  origin: 'work' | 'procurement' | null
  directorId: string | null
  contractSupplierIds: string[]
  /** Insumos referência (do orçamento) da revisão inicial */
  references: AggregatedInput[]
}

/** Insumo do mapa (real, de contrato) a criar */
export interface NewQcItem {
  materialId: string | null
  code: string
  description: string
  unit: string
  quantity: string
  origin: QcItemOrigin
  planningCode: string | null
  planningDescription: string | null
  referenceIds: string[]
}

export interface RevisionStatusChange {
  status: RevisionStatus
  submittedAt?: string
  submittedBy?: string
  decidedAt?: string
  snapshot?: unknown
  snapshotHash?: string
  frozenAt?: string
}

export interface ComputedPersistence {
  priceTotals: { competitionSupplierId: string; itemId: string; totalPrice: string | null }[]
  proposalTotals: { competitionSupplierId: string; total: string }[]
  /** Valor contratado/estimado da revisão */
  awardedTotal?: string
  linkValues?: { linkId: string; awardedUnitPrice: string | null; awardedTotal: string | null }[]
  best: {
    itemId: string
    competitionSupplierId: string | null
    unitPrice: string | null
    totalPrice: string | null
    budgetTotal: string
    varianceAmount: string | null
    varianceRatio: string | null
    isOverride: boolean
    overrideReason: string | null
  }[]
}

/** Obra criada a partir da UAU: id no ERP e chaves da UAU/planilha de orçamentos */
export interface NewWorkOrigin {
  erpId: string
  uau: UauWorkKeyDTO
}

export interface IdentityRepository {
  /** Resolve o ator a partir do id autenticado (perfil + papéis + permissões). */
  loadActor(userId: string): Promise<Actor | null>
  listPeople(): Promise<ProfileRefDTO[]>
  /** Usuários com cargos, cargos com permissões e o cadastro de permissões */
  loadAccess(): Promise<AccessConfigDTO>
  /** Grava nome e situação e troca os cargos do usuário pelos informados */
  saveUserAccess(userId: string, input: SaveUserAccessInput, actorId: string): Promise<void>
  /** Tira o usuário do login e das listas; o nome fica no histórico (aprovações, QCs, auditoria) */
  deleteUser(userId: string): Promise<void>
  /** Troca as permissões do cargo pelas informadas */
  saveRolePermissions(roleId: string, permissionIds: string[]): Promise<void>
  /** Cargo novo criado pelo administrador; devolve o id */
  createRole(key: string, name: string, permissionIds: string[]): Promise<string>
}

export interface CatalogRepository {
  listWorks(): Promise<WorkDTO[]>
  /** Cadastro de obra (manual, ou escolhida na lista da UAU com `origin`); retorna o id */
  createWork(input: CreateWorkInput, actorId: string, origin?: NewWorkOrigin): Promise<string>
  getWork(id: string): Promise<WorkDTO | null>
  /** Arquiva (ou desarquiva) a obra; não apaga nada */
  setWorkArchived(id: string, archived: boolean, actorId: string): Promise<void>
  /**
   * Apaga de vez concorrências, contratos, aditivos e anexos da obra; sem `keepWork`, também a obra
   * com orçamentos e cadastros dela. Os binários dos anexos ficam por conta de quem chama.
   */
  purgeWork(id: string, actorId: string, opts: { keepWork: boolean }): Promise<{ competitions: number; contracts: number }>
  listSuppliers(search?: string): Promise<SupplierDTO[]>
  getSupplier(id: string): Promise<SupplierDTO | null>
  /** Pelos códigos do ERP (listSuppliers corta em 500) */
  listSuppliersByErpId(erpIds: string[]): Promise<SupplierDTO[]>
  /** Fornecedor pelo CNPJ; sem cadastro, cria um manual (fora do UAU) com o CNPJ como nome e o e-mail dado */
  ensureSupplierByTaxId(taxId: string, email: string, actorId: string): Promise<SupplierDTO>
  listContractTypes(): Promise<ContractTypeDTO[]>
  listPackages(budgetId: string): Promise<BudgetPackageDTO[]>
  /** Linhas do orçamento (opcionalmente filtradas por IPs) */
  listBudgetLines(budgetId: string, packages?: string[]): Promise<BudgetLineDTO[]>
  /** Grupos (Item) e composições do orçamento, na ordem da planilha */
  getBudgetStructure(budgetId: string): Promise<BudgetStructureDTO>
  /** Linhas por id, de qualquer versão do orçamento da obra (linhas de outra obra ficam de fora) */
  getBudgetLines(ids: string[], workId: string): Promise<BudgetLineDTO[]>
  /** Insumo do cadastro pelo código (null se não existir) */
  findMaterialIdByCode(code: string): Promise<string | null>
  /** Descrição dos insumos do cadastro, por código */
  materialDescriptions(codes: string[]): Promise<Map<string, string>>
  /** Cadastro de insumos: IPs (código "IP…") ou os demais, com busca por código ou descrição */
  listMaterials(query: MaterialQuery): Promise<MaterialPageDTO>
  /**
   * IP escolhido à mão para linhas do orçamento (pela chave da linha); null volta ao IP da planilha.
   * A leitura das linhas já devolve o IP manual (vale também para as próximas versões importadas).
   * Retorna o IP efetivo de cada linha, ou null (sem gravar nada) se alguma não existe no orçamento vigente.
   */
  setLinePlanning(workId: string, lineKeys: string[], planning: { code: string; description: string | null } | null): Promise<LinePlanning[] | null>
  /**
   * Nome de um Item da EAP dado no app (pelo código do item); null volta ao nome da planilha.
   * Vale para todas as versões do orçamento da obra. Retorna false se o item não existe no orçamento vigente.
   */
  setBudgetGroupName(workId: string, wbs: string, description: string | null): Promise<boolean>
}

export interface CompetitionRepository {
  list(filter: { workId?: string; status?: CompetitionStatus }): Promise<CompetitionListItemDTO[]>
  nextCode(workId: string): Promise<string>
  create(data: NewCompetition, actorId: string): Promise<{ competitionId: string; revisionId: string; referenceIds: string[] }>
  getData(competitionId: string, revisionId?: string): Promise<CompetitionData | null>
  getRevisionRef(revisionId: string): Promise<{ competitionId: string; workId: string; status: RevisionStatus; number: number; frozenAt: string | null } | null>
  updateCompetition(id: string, patch: { engineeringOwnerId?: string | null; procurementOwnerId?: string | null; engineeringOwnerName?: string | null; procurementOwnerName?: string | null; status?: CompetitionStatus; currentRevisionId?: string; requestKind?: 'material' | 'labor' | null; origin?: 'work' | 'procurement' | null; directorId?: string | null; contractSupplierIds?: string[] }): Promise<void>
  updateRevision(revisionId: string, patch: Record<string, unknown>): Promise<void>
  updateItem(itemId: string, patch: UpdateItemInput): Promise<void>
  addSupplier(revisionId: string, supplier: SupplierDTO, sortOrder: number): Promise<string>
  updateSupplier(competitionSupplierId: string, patch: UpdateSupplierTermsInput): Promise<void>
  removeSupplier(competitionSupplierId: string): Promise<void>
  /** Fornecedor do cadastro de cada fornecedor de QC, de qualquer revisão */
  supplierIds(competitionSupplierIds: string[]): Promise<Map<string, string>>
  upsertPrices(revisionId: string, prices: { competitionSupplierId: string; itemId: string; unitPrice: string | null; notes?: string | null; unavailable?: boolean }[]): Promise<void>
  persistComputed(revisionId: string, computed: ComputedPersistence): Promise<void>
  cloneRevision(revisionId: string, reason: string): Promise<string>
  /** Inclui insumos referência (com suas linhas do orçamento) numa revisão existente */
  addReferences(revisionId: string, references: AggregatedInput[]): Promise<string[]>
  /** Remove um insumo referência (linhas e ligações com os insumos do mapa juntas) */
  removeReference(referenceId: string): Promise<void>
  /** Substitui as linhas do orçamento de um insumo referência */
  setReferenceLinks(revisionId: string, referenceId: string, links: NewLink[]): Promise<void>
  /** Inclui insumos do mapa (reais), já ligados às referências */
  addItems(revisionId: string, items: NewQcItem[]): Promise<string[]>
  /** Substitui as referências de um insumo do mapa */
  setItemReferences(revisionId: string, itemId: string, referenceIds: string[]): Promise<void>
  /** Remove um insumo do mapa (preços e ligações juntos) */
  removeItem(itemId: string): Promise<void>
  /** IP das linhas puxadas pelos QCs em rascunho da obra (revisões congeladas guardam o IP da aprovação) */
  setDraftLinksPlanning(workId: string, lines: LinePlanning[]): Promise<void>
  /** Revisões efetivas e compromissos por vínculo de todas as concorrências da obra */
  workCommitments(workId: string): Promise<WorkCommitments>
  setRevisionStatus(revisionId: string, change: RevisionStatusChange): Promise<void>
  /** Quem acompanha o QC: responsáveis e quem criou ou enviou o QC, as revisões, os contratos e os aditivos */
  followerIds(competitionId: string): Promise<string[]>
}

/** Fluxos de aprovação configuráveis, diretores e etapas de aprovação dos aditivos (migration 028) */
export interface ApprovalFlowRepository {
  listFlows(): Promise<ApprovalFlowDTO[]>
  saveFlow(id: string | null, input: SaveApprovalFlowInput): Promise<string>
  deleteFlow(id: string): Promise<void>
  listDirectors(): Promise<ApprovalDirectorDTO[]>
  saveDirector(id: string | null, input: SaveDirectorInput): Promise<string>
  listRoles(): Promise<{ id: string; key: string; name: string }[]>
  listPeople(): Promise<{ id: string; fullName: string }[]>
  listForAddenda(addendumIds: string[]): Promise<Map<string, ApprovalDTO[]>>
  createAddendumPlan(addendumId: string, plan: ApprovalInstance[]): Promise<void>
  saveAddendumDecision(addendumId: string, step: ApprovalInstance): Promise<void>
}

export interface ApprovalRepository {
  listSteps(): Promise<ApprovalStepConfig[]>
  listForRevision(revisionId: string): Promise<ApprovalDTO[]>
  createPlan(revisionId: string, plan: ApprovalInstance[]): Promise<void>
  saveDecision(revisionId: string, step: ApprovalInstance): Promise<void>
}

export interface AuditRepository {
  listForCompetition(competitionId: string, limit?: number): Promise<AuditLogDTO[]>
  /** Eventos de negócio adicionais (envio, decisão). Alterações de campo são capturadas por trigger no banco. */
  recordEvent(event: { entity: string; entityId: string; field: string; oldValue: unknown; newValue: unknown; revisionId?: string | null; workId?: string | null }): Promise<void>
}

export interface IntegrationLogRepository {
  start(entry: { correlationId: string; provider: string; operation: string; direction: 'inbound' | 'outbound'; triggeredBy: string | null; integrationId?: string | null }): Promise<string>
  finish(id: string, result: { status: 'success' | 'partial' | 'error'; recordsProcessed: number; recordsFailed: number; message?: string | null; errorDetail?: unknown; payloadSummary?: unknown }): Promise<void>
  list(limit?: number): Promise<IntegrationLogDTO[]>
}

/** Escrita de dados vindos do ERP (somente service_role). Nunca toca revisões de QC. */
export interface ErpSyncWriter {
  upsertWorks(works: ErpWork[]): Promise<number>
  /**
   * Grava por CNPJ (adota cadastro manual com o mesmo CNPJ), sem apagar CND/telefone já preenchidos.
   * `deactivateMissing`: leitura completa → inativa fornecedores do ERP que não vieram nela.
   */
  upsertSuppliers(suppliers: ErpSupplier[], opts?: { deactivateMissing?: boolean }): Promise<{ upserted: number; deactivated: number }>
  upsertMaterials(materials: ErpMaterial[]): Promise<number>
  /** Cria/atualiza a versão do orçamento da obra; retorna o id do orçamento. */
  upsertBudget(budget: ErpBudget): Promise<{ budgetId: string; lines: number }>
}

export type BudgetImportSource = 'excel' | 'sharepoint'

/** Importação de orçamento (Excel ou planilha do SharePoint) — cria nova versão vigente; escrita server-side (service_role). */
export interface BudgetWriter {
  importBudget(
    workId: string,
    input: BudgetImportInput,
    meta: {
      actorId: string
      source?: BudgetImportSource
      /** Planilha do SharePoint: guarda na obra o orçamento usado (empresa, obra e nº) */
      sheet?: BudgetSheetKey
    },
  ): Promise<{ budgetId: string; version: number; lines: number }>
}

/** Orçamentos da aba Orçamento (Excel "BD_Orçamentos" no SharePoint, ou exemplo no modo demonstração) */
export interface BudgetSheetSource {
  readonly name: 'sharepoint' | 'mock'
  /** Nome da aba (para o nome do "arquivo" da versão importada) */
  readonly sheetName: string
  /** Orçamentos disponíveis na aba (um por empresa + obra + nº) */
  listBudgets(): Promise<BudgetSheetEntry[]>
  /** Orçamento completo e estruturado (lança erro claro se não existir) */
  loadBudget(key: BudgetSheetKey): Promise<SheetBudget>
}

/**
 * De-para do orçamento (global): nome e IP por Item da EAP, IP por insumo do indireto. Escrita
 * server-side (service_role), depois de conferida a permissão.
 */
export interface BudgetMappingRepository {
  list(): Promise<BudgetMappings>
  /** Nome e IP de um Item; os dois vazios tiram o Item do de-para */
  setItem(wbs: string, mapping: { description: string | null; planning: Planning | null }, actorId: string): Promise<void>
  /** IP de um insumo do indireto (pela descrição); null tira do de-para */
  setIndirect(description: string, planning: Planning | null, actorId: string): Promise<void>
  /** Itens dos orçamentos vigentes das obras ativas, com o nome dado no app em cada obra */
  listWorkItems(): Promise<{ workId: string; wbs: string; name: string | null }[]>
}

/** Indireto aberto importado por obra: reaplicado a cada nova versão do orçamento do SharePoint */
export interface StoredIndirect {
  fileName: string
  importedAt: string
  importedByName: string | null
  budget: IndirectBudget
}

export interface IndirectRepository {
  get(workId: string): Promise<StoredIndirect | null>
  save(workId: string, data: { fileName: string; budget: IndirectBudget }, actorId: string): Promise<void>
  /** Indiretos de todas as obras (para completar o de-para do indireto) */
  listAll(): Promise<{ workId: string; budget: IndirectBudget }[]>
}

// ----------------------------------------------------------------------------- contratos
export type ContractData = Omit<ContractRequestDTO, 'can' | 'contractTypes' | 'issues' | 'qcApproved'>

export interface NewContractItem {
  competitionItemId: string
  materialId: string | null
  code: string
  description: string
  specification: string | null
  unit: string
  quantity: string
  unitPrice: string
  pctRetention: string
  pctMaterial: string
  pctEquipment: string
  allocations: { packageCode: string | null; quantity: string }[]
  /** Insumos referência usados no QC (para a solicitação mostrar) */
  references: ContractItemReferenceDTO[]
}

export interface NewContractRequest {
  competitionId: string
  revisionId: string
  supplierId: string
  contractTypeId: string
  code: string
  startOn: string
  endOn: string
  totalAmount: string
  pctMaterial: string
  pctEquipment: string
  pctService: string
  budgetAmount: string
  availableAmount: string
  scopeDefinitions: string | null
  notes: string | null
  items: NewContractItem[]
}

export interface ContractPatch {
  /** Revisão do QC de origem (a solicitação acompanha a revisão enviada à aprovação) */
  revisionId?: string
  totalAmount?: string
  pctMaterial?: string
  pctEquipment?: string
  pctService?: string
  budgetAmount?: string
  availableAmount?: string
  contractTypeId?: string
  secondSupplierId?: string | null
  startOn?: string
  endOn?: string
  projects?: ContractProjectDTO[]
  scopeDefinitions?: string | null
  directBillingMaterials?: string | null
  measurementCriteria?: string | null
  notes?: string | null
  advanceAmount?: string | null
  advanceOn?: string | null
  advanceCap?: string | null
  erpAdvanceOrders?: string | null
  status?: ContractRequestStatus
  submittedAt?: string
  submittedBy?: string
  sentToErpAt?: string
  erpContractId?: string | null
  signedOn?: string
  cancelReason?: string
}

export interface NewAddendumItem {
  contractItemId: string | null
  materialId: string | null
  code: string
  description: string
  unit: string
  /** Com sinal: positivo no aditivo, negativo no distrato */
  quantityDelta: string
  unitPrice: string
  /** Vínculos de planejamento (IP), com o mesmo sinal do item */
  allocations: { packageCode: string; locationCode: string | null; quantity: string }[]
}

export interface AddendumContent {
  /** Fixado na criação (saveAddendum ignora) */
  kind: AddendumKind
  reason: string
  requestedOn: string
  newEndOn: string | null
  totalDelta: string
  items: NewAddendumItem[]
}

export interface AddendumPatch {
  status: AddendumStatus
  submittedAt?: string
  submittedBy?: string
  decidedAt?: string
  decidedBy?: string
  decisionComment?: string | null
}

export interface ContractRepository {
  list(filter: { workId?: string; competitionId?: string }): Promise<ContractListItemDTO[]>
  get(id: string): Promise<ContractData | null>
  nextCode(workId: string, workCode: string): Promise<string>
  create(data: NewContractRequest, actorId: string): Promise<string>
  update(id: string, patch: ContractPatch): Promise<void>
  updateItem(contractId: string, itemId: string, patch: { specification?: string | null }): Promise<void>
  /** Troca os itens de uma solicitação em rascunho (sincronização com o mapa do QC) */
  replaceItems(contractId: string, items: NewContractItem[]): Promise<void>
  /** Troca os vínculos de planejamento (IP · quantidade) de um item */
  /** Troca os vínculos do item; a aprovação do Planejamento cai */
  setAllocations(contractId: string, itemId: string, allocations: { packageCode: string; quantity: string }[]): Promise<void>
  /** Grava a aprovação do Planejamento (actorId) */
  approvePlanning(contractId: string, actorId: string): Promise<void>
  createAddendum(contractId: string, number: number, content: AddendumContent, actorId: string): Promise<string>
  /** Substitui o conteúdo de um aditivo em rascunho */
  saveAddendum(addendumId: string, content: AddendumContent): Promise<void>
  updateAddendum(addendumId: string, patch: AddendumPatch): Promise<void>
  deleteAddendum(addendumId: string): Promise<void>
  getAddendumRef(addendumId: string): Promise<{ contractId: string; status: AddendumStatus } | null>
  /** Aditivos e distratos de todos os contratos */
  listAddenda(filter: { status?: AddendumStatus }): Promise<{ id: string; contractId: string }[]>
  /** Σ aditivos aprovados por concorrência da obra */
  approvedAddendaTotals(workId: string): Promise<{ competitionId: string; total: string }[]>
}

// ----------------------------------------------------------------------------- anexos
export interface AttachmentRecord extends Omit<AttachmentDTO, 'canDelete'> {
  storagePath: string
}

export interface AttachmentRepository {
  list(filter: { workId: string; entityType?: AttachmentEntity; entityId?: string }): Promise<AttachmentRecord[]>
  get(id: string): Promise<AttachmentRecord | null>
  /** actorId null = enviado pelo fornecedor no link de cotação */
  create(data: Omit<AttachmentRecord, 'id' | 'uploadedBy' | 'uploadedAt'>, actorId: string | null): Promise<string>
  delete(id: string): Promise<void>
}

/** Binários dos anexos (Supabase Storage em produção; memória no modo demonstração) */
export interface FileStorage {
  /** URL assinada para o navegador enviar o arquivo com PUT */
  createUploadUrl(path: string, mimeType: string): Promise<{ uploadUrl: string; headers: Record<string, string> }>
  /** URL assinada de download (curta duração) */
  createDownloadUrl(path: string, fileName: string): Promise<string>
  /** Conteúdo do arquivo (envio dos anexos ao ERP) */
  read(path: string): Promise<Uint8Array>
  /** Tamanho do objeto, ou null se ainda não foi enviado */
  stat(path: string): Promise<{ size: number | null } | null>
  remove(path: string): Promise<void>
}

// ----------------------------------------------------------------------------- custos fora de escopo
/** Conteúdo gravado de um custo fora de escopo (o total é calculado: quantidade × unitário) */
export interface OutOfScopeWrite {
  code: string | null
  description: string
  unit: string
  quantity: string
  unitCost: string
  wbs: string | null
  wbsDescription: string | null
  planningCode: string | null
  planningDescription: string | null
  category: OutOfScopeCostDTO['category']
  justification: string
  requestedBy: string | null
  occurredOn: string
  /** QC a que a solicitação se refere */
  competitionId: string | null
}

export interface OutOfScopeRepository {
  list(workId: string): Promise<OutOfScopeCostDTO[]>
  get(id: string): Promise<(OutOfScopeCostDTO & { workId: string }) | null>
  /** Número sequencial da obra atribuído na gravação */
  create(workId: string, data: OutOfScopeWrite, actorId: string): Promise<{ id: string; number: number }>
  update(id: string, data: OutOfScopeWrite, actorId: string): Promise<void>
  delete(id: string): Promise<void>
}

// ----------------------------------------------------------------------------- gerador de processos
/** Processo do Gerador de Processos como fica gravado (migration 039); o plano de aprovação vai junto */
export interface PaymentRecord {
  id: string
  /** QC de material que gerou o processo (migration 042) */
  competitionId: string | null
  competitionCode: string | null
  /** Acordo corporativo que gerou o processo (migration 045) */
  agreementId: string | null
  workId: string
  number: number
  kind: PaymentDTO['kind']
  status: PaymentStatus
  supplierId: string | null
  controlStock: boolean
  trackDelivery: boolean
  deliveryOn: string | null
  notes: string | null
  items: PaymentItemDTO[]
  installments: PaymentInstallmentDTO[]
  approvals: ApprovalInstance[]
  total: string
  erpNumber: number | null
  sentAt: string | null
  submittedAt: string | null
  cancelReason: string | null
  createdAt: string
  createdBy: string | null
}

export type PaymentContent = Pick<PaymentRecord, 'kind' | 'supplierId' | 'controlStock' | 'trackDelivery' | 'deliveryOn' | 'notes' | 'items' | 'installments' | 'total'>
export type PaymentPatch = Partial<PaymentContent & Pick<PaymentRecord, 'status' | 'approvals' | 'erpNumber' | 'sentAt' | 'submittedAt' | 'cancelReason'> & { submittedBy: string }>

export interface PaymentRepository {
  list(filter: { workId?: string; status?: PaymentStatus; competitionId?: string }): Promise<PaymentRecord[]>
  get(id: string): Promise<PaymentRecord | null>
  /** Número sequencial da obra atribuído na gravação */
  create(workId: string, data: PaymentContent & { competitionId?: string; agreementId?: string }, actorId: string): Promise<{ id: string; number: number }>
  update(id: string, patch: PaymentPatch, actorId: string): Promise<void>
  delete(id: string): Promise<void>
}

// ----------------------------------------------------------------------------- acordos corporativos
/** Acordo do UAU com verba amarrada na obra (migration 045); unitPrice = preço do acordo na última gravação */
export interface WorkAgreementRecord {
  id: string
  workId: string
  number: number
  object: string
  supplierCode: string
  /** agreement… = insumo do acordo; os demais são da linha do orçamento que o paga */
  items: { agreementCode: string; agreementDescription: string; agreementUnit: string; unitPrice: string; lineKey: string; code: string; description: string; unit: string; amount: string }[]
}

export interface StructureRepository {
  list(workId: string): Promise<WorkStructureDTO[]>
  get(id: string): Promise<WorkStructureDTO | null>
  create(workId: string, data: SaveStructureInput, actorId: string): Promise<string>
  update(id: string, patch: Partial<Pick<WorkStructureDTO, 'description' | 'entries' | 'erpCode' | 'sentAt'>>, actorId: string): Promise<void>
  delete(id: string): Promise<void>
}

export interface AgreementRepository {
  list(workId: string): Promise<WorkAgreementRecord[]>
  get(id: string): Promise<WorkAgreementRecord | null>
  /** Cria ou substitui o acordo da obra; devolve o id */
  save(workId: string, data: Omit<WorkAgreementRecord, 'id' | 'workId'>, actorId: string): Promise<string>
}

// ----------------------------------------------------------------------------- link de cotação
/** Convite do link de cotação (migration 030). Token e código só como hash. */
export interface QuoteInviteRecord {
  id: string
  competitionId: string
  supplierId: string
  email: string
  tokenHash: string
  deadline: string
  codeHash: string | null
  codeExpiresAt: string | null
  codeAttempts: number
  verifiedAt: string | null
  lastAccessAt: string | null
  submittedAt: string | null
  submitCount: number
  sentAt: string | null
  revokedAt: string | null
  createdAt: string
  createdBy: string | null
}

export type QuoteInvitePatch = Partial<
  Pick<QuoteInviteRecord, 'codeHash' | 'codeExpiresAt' | 'codeAttempts' | 'verifiedAt' | 'lastAccessAt' | 'submittedAt' | 'submitCount' | 'sentAt' | 'revokedAt' | 'deadline'>
>

export interface QuoteRepository {
  /** Links ativos (não cancelados) do QC */
  listActive(competitionId: string): Promise<QuoteInviteRecord[]>
  get(id: string): Promise<QuoteInviteRecord | null>
  getByTokenHash(tokenHash: string): Promise<QuoteInviteRecord | null>
  /** Cria o link; o link ativo anterior do mesmo fornecedor no QC é cancelado antes */
  create(data: Pick<QuoteInviteRecord, 'competitionId' | 'supplierId' | 'email' | 'tokenHash' | 'deadline'>, actorId: string | null): Promise<string>
  update(id: string, patch: QuoteInvitePatch): Promise<void>
  /** Muda a data limite de todos os links ativos do QC */
  setDeadline(competitionId: string, deadline: string): Promise<void>
}

// ----------------------------------------------------------------------------- medições (migration 040)
/** Medição de um contrato do UAU como fica gravada; o plano de aprovação vai junto */
export interface MeasurementRecord {
  id: string
  workId: string
  contractNumber: number
  number: number
  status: MeasurementStatus
  periodStart: string
  periodEnd: string
  supplierId: string | null
  notes: string | null
  lines: MeasurementLineDTO[]
  total: string
  approvals: ApprovalInstance[]
  erpNumber: number | null
  sentAt: string | null
  submittedAt: string | null
  createdAt: string
  createdBy: string | null
}

export type MeasurementContent = Pick<MeasurementRecord, 'periodStart' | 'periodEnd' | 'supplierId' | 'notes' | 'lines' | 'total'>
export type MeasurementPatch = Partial<MeasurementContent & Pick<MeasurementRecord, 'status' | 'approvals' | 'erpNumber' | 'sentAt' | 'submittedAt'> & { submittedBy: string }>

export interface MeasurementRepository {
  list(filter: { workId?: string; contractNumber?: number; status?: MeasurementStatus }): Promise<MeasurementRecord[]>
  get(id: string): Promise<MeasurementRecord | null>
  /** Número sequencial por contrato atribuído na gravação */
  create(workId: string, contractNumber: number, data: MeasurementContent, actorId: string): Promise<string>
  update(id: string, patch: MeasurementPatch, actorId: string): Promise<void>
  delete(id: string): Promise<void>
}

// ----------------------------------------------------------------------------- backup no SharePoint (migration 038)
export interface BackupSettings {
  driveId: string
  folderId: string
  folderUrl: string
  folderName: string
  enabled: boolean
  updatedAt: string
}

/** Tipos de registro com pasta própria no backup */
export type BackupKind = 'competition' | 'payment' | 'measurement' | 'addendum' | 'out_of_scope'

export interface BackupState {
  kind: BackupKind
  entityId: string
  /** Caminho da pasta do registro dentro da pasta de backup (fixado no 1º envio) */
  folderPath: string
  contentHash: string | null
  /** Anexos enviados, por id do anexo */
  files: Record<string, { path: string; removed: boolean }>
  backedUpAt: string | null
  deletedAt: string | null
  lastError: string | null
  lastErrorAt: string | null
  attempts: number
}

/** Tabelas do backup (só a API, com service_role) */
export interface BackupRepository {
  getSettings(): Promise<BackupSettings | null>
  saveSettings(s: Omit<BackupSettings, 'updatedAt'>, actorId: string): Promise<void>
  /** Registros alterados desde o último envio (marcados pelos gatilhos do banco) */
  listDirty(): Promise<{ kind: BackupKind; entityId: string; dirtyAt: string; deletedBy: string | null }[]>
  /** Tira o registro da fila, se nada mudou depois de `upTo` */
  clearDirty(entityId: string, upTo: string): Promise<void>
  listStates(): Promise<BackupState[]>
  saveState(state: BackupState): Promise<void>
  /** Histórico completo de alterações do registro (auditoria), do mais antigo ao mais novo */
  history(entityId: string): Promise<AuditLogDTO[]>
}

/** Pasta no SharePoint/OneDrive onde o backup é gravado */
export interface BackupFolder {
  driveId: string
  folderId: string
}

/** Gravação de arquivos no SharePoint (Microsoft Graph) */
export interface BackupDrive {
  /** Pasta a partir do link colado na tela (lança erro claro se não for pasta ou sem acesso) */
  resolveFolder(url: string): Promise<{ driveId: string; folderId: string; name: string; webUrl: string }>
  /** Grava (ou substitui) o arquivo no caminho relativo à pasta; as subpastas são criadas */
  upload(folder: BackupFolder, path: string, content: Uint8Array): Promise<void>
  /** Move o arquivo para outra subpasta (criada se faltar), mantendo o nome */
  move(folder: BackupFolder, path: string, toFolderPath: string): Promise<void>
}

export interface Repositories {
  backup: BackupRepository
  identity: IdentityRepository
  attachments: AttachmentRepository
  storage: FileStorage
  contracts: ContractRepository
  catalog: CatalogRepository
  competitions: CompetitionRepository
  approvals: ApprovalRepository
  audit: AuditRepository
  integrationLogs: IntegrationLogRepository
  erpWriter: ErpSyncWriter
  budgetWriter: BudgetWriter
  budgetMappings: BudgetMappingRepository
  indirect: IndirectRepository
  outOfScope: OutOfScopeRepository
  approvalFlows: ApprovalFlowRepository
  quotes: QuoteRepository
  measurements: MeasurementRepository
  payments: PaymentRepository
  agreements: AgreementRepository
  structures: StructureRepository
  /** Correção do dev, sem as travas de situação (quem chama confere); devolve os arquivos dos anexos apagados */
  devAction(entity: DevEntity, id: string, action: 'reopen' | 'delete', actorId: string, reason: string): Promise<string[]>
}
