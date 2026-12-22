/**
 * Backup numa pasta do SharePoint, fonte independente do banco do app: cada concorrência e cada
 * registro dos outros módulos (medições, pagamentos, aditivos, distratos, fora de escopo — ver
 * backup-modules.ts) tem a sua pasta dentro da pasta da obra.
 *
 * Pasta do QC: <obra>/<QC - título>/ com o JSON completo (restaurável), o Excel legível, o histórico
 * de alterações, os anexos (Anexos/, e Contrato/<código>/ para os do contrato) e o PDF do fluxo de
 * aprovação de cada contrato. Nada é apagado no SharePoint: anexo removido vai para Removidos/ e
 * registro apagado recebe o arquivo "APAGADO NO APP.txt".
 *
 * Quando: os gatilhos do banco põem o registro na fila a cada gravação e a API envia logo depois; a rotina
 * diária confere todos os registros (o conteúdo é comparado pelo hash, só o que mudou sobe de novo).
 */
import { createHash } from 'node:crypto'
import type { AttachmentRecord, BackupDrive, BackupFolder, BackupKind, BackupState, CompetitionData, ContractData, MeasurementRecord, Repositories } from '../ports'
import type { BackupStatusDTO, OutOfScopeCostDTO, AuditLogDTO } from '../../../shared/contracts'
import { AppError, requireGlobalAdmin, type RequestContext } from '../context'
import { addendaWithApprovals } from './contracts'
import { approvalFlowPdf } from './approval-pdf'
import { MODULE_SOURCES, type BackupSource } from './backup-modules'
import { historyWorkbook, qcWorkbook } from './backup-workbook'

/** Pasta escolhida pelo usuário em 2026-12-21 (site intra-controladoria) — vem preenchida na tela */
export const DEFAULT_BACKUP_FOLDER_URL =
  'https://unitaengenharia.sharepoint.com/sites/intra-controladoria/Documentos%20Compartilhados/12%20-%20Banco%20de%20Dados/01%20-%20Gest%C3%A3o%20de%20Contratos'

/** Tempo de cada rodada (a função da Vercel tem 60 s); o que sobrar fica na fila para a próxima */
const TIME_BUDGET_MS = 40_000

export interface QcSnapshot {
  format: 'qc-unita-backup/1'
  generatedAt: string
  competitionId: string
  currentRevisionId: string
  /** Cada revisão completa (mapa, referências, fornecedores, preços, aprovações, vínculos de IP) */
  revisions: Omit<CompetitionData, 'people' | 'contractTypes'>[]
  contracts: (ContractData & { measurements: MeasurementRecord[] })[]
  attachments: AttachmentRecord[]
  quoteInvites: Record<string, unknown>[]
  outOfScope: OutOfScopeCostDTO[]
  history: AuditLogDTO[]
}

// ----------------------------------------------------------------------------- snapshot
export async function buildSnapshot(repos: Repositories, competitionId: string, now: Date): Promise<QcSnapshot | null> {
  const current = await repos.competitions.getData(competitionId)
  if (!current) return null
  const workId = current.competition.workId
  const revisions = await Promise.all(
    [...current.revisions].sort((a, b) => a.number - b.number).map(async (r) => {
      const data = r.id === current.revision.id ? current : await repos.competitions.getData(competitionId, r.id)
      const { people: _p, contractTypes: _t, ...rest } = data!
      return rest
    }),
  )
  const contracts = await Promise.all(
    (await repos.contracts.list({ competitionId })).map(async (k) => {
      const contract = (await repos.contracts.get(k.id))!
      return {
        ...contract,
        addenda: await addendaWithApprovals(repos, contract),
        // Medições do contrato no UAU lançadas pelo app
        measurements: k.erpContractId && /^\d+$/.test(k.erpContractId) ? await repos.measurements.list({ workId, contractNumber: Number(k.erpContractId) }) : [],
      }
    }),
  )
  const revisionIds = new Set(revisions.map((r) => r.revision.id))
  const supplierIds = new Set(revisions.flatMap((r) => r.suppliers.map((s) => s.id)))
  const contractIds = new Set(contracts.map((k) => k.id))
  const addendumIds = new Set(contracts.flatMap((k) => k.addenda.map((a) => a.id)))
  const attachments = (await repos.attachments.list({ workId })).filter(
    (a) =>
      (a.entityType === 'competition' && a.entityId === competitionId) ||
      (a.entityType === 'competition_revision' && revisionIds.has(a.entityId)) ||
      (a.entityType === 'supplier_proposal' && supplierIds.has(a.competitionSupplierId ?? a.entityId)) ||
      (a.entityType === 'contract_request' && contractIds.has(a.entityId)) ||
      (a.entityType === 'contract_addendum' && addendumIds.has(a.entityId)),
  )
  // Os segredos do link de cotação (hashes do token e do código) não saem do banco
  const quoteInvites = (await repos.quotes.listActive(competitionId)).map(({ tokenHash: _t, codeHash: _c, ...rest }) => rest)
  const outOfScope = (await repos.outOfScope.list(workId)).filter((x) => x.competition?.id === competitionId)
  return {
    format: 'qc-unita-backup/1',
    generatedAt: now.toISOString(),
    competitionId,
    currentRevisionId: current.revision.id,
    revisions,
    contracts,
    attachments: attachments.sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt)),
    quoteInvites,
    outOfScope,
    history: await repos.backup.history(competitionId),
  }
}

/** Hash do conteúdo, sem a hora da geração: sem mudança no registro, nada sobe de novo */
export function snapshotHash(s: { generatedAt: string }): string {
  const { generatedAt: _g, ...content } = s
  return createHash('sha256').update(JSON.stringify(content)).digest('hex')
}

// ----------------------------------------------------------------------------- nomes no SharePoint
/** Nome aceito pelo SharePoint (sem " * : < > ? / \ | # %, sem ponto ou espaço no fim) */
export function safeName(name: string): string {
  const clean = name.replace(/["*:<>?/\\|#%\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '')
  return clean || 'sem nome'
}

/** Subpasta do anexo dentro da pasta do QC */
function attachmentDir(a: AttachmentRecord, s: QcSnapshot): string {
  if (a.entityType === 'contract_request' || a.entityType === 'contract_addendum') {
    const k = s.contracts.find((x) => x.id === a.entityId || x.addenda.some((ad) => ad.id === a.entityId))
    return `Contrato/${safeName(k?.code ?? 'contrato')}/Anexos`
  }
  return 'Anexos'
}

/** Nome livre na subpasta: dois anexos com o mesmo nome não se sobrescrevem */
function attachmentPath(dir: string, a: AttachmentRecord, used: Set<string>): string {
  const base = safeName(a.fileName)
  let path = `${dir}/${base}`
  if (used.has(path.toLowerCase())) {
    const dot = base.lastIndexOf('.')
    const tag = ` (${a.id.slice(0, 8)})`
    path = `${dir}/${dot > 0 ? base.slice(0, dot) + tag + base.slice(dot) : base + tag}`
  }
  used.add(path.toLowerCase())
  return path
}

// ----------------------------------------------------------------------------- tipos de registro
const competitionSource: BackupSource = {
  deletedText: 'Esta concorrência foi APAGADA NO APP',
  ids: async (repos) => (await repos.competitions.list({})).map((c) => c.id),
  async load(repos, id, now) {
    const snap = await buildSnapshot(repos, id, now)
    if (!snap) return null
    const c = snap.revisions.find((r) => r.revision.id === snap.currentRevisionId)!.competition
    return {
      path: [`${c.workCode} - ${c.workName}`, `${c.code} - ${c.title}`],
      code: c.code,
      attachments: snap.attachments,
      attachmentDir: (a) => attachmentDir(a, snap),
      content: snap,
      workbook: () => qcWorkbook(snap),
      async *documents() {
        for (const k of snap.contracts) {
          const steps = snap.revisions.find((r) => r.revision.id === k.revision.id)?.approvals ?? []
          yield [`Contrato/${safeName(k.code)}/Fluxo de aprovação - ${safeName(c.code)}.pdf`, await approvalFlowPdf(k, steps, now.toISOString(), k.erpContractId)]
        }
      },
    }
  },
}

const SOURCES: Record<BackupKind, BackupSource> = { competition: competitionSource, ...MODULE_SOURCES }

// ----------------------------------------------------------------------------- envio de um registro
const encoder = new TextEncoder()

/** Pasta livre: o número de um rascunho apagado volta a ser usado, e a pasta do apagado não pode ser sobrescrita */
function freeFolder(path: string[], id: string, taken: Set<string>): string {
  const base = path.map(safeName).join('/')
  return taken.has(base.toLowerCase()) ? `${base} (${id.slice(0, 8)})` : base
}

/** Envia o que mudou no registro; devolve o novo estado (null = nada a registrar) e se algo subiu */
async function backupOne(repos: Repositories, drive: BackupDrive, folder: BackupFolder, kind: BackupKind, id: string, state: BackupState | undefined, deletedBy: string | null, taken: Set<string>, now: Date): Promise<{ state: BackupState | null; changed: boolean }> {
  const unit = await SOURCES[kind].load(repos, id, now)
  if (!unit) {
    // Apagado no app: a pasta fica, com a marca de quando e por quem
    if (!state || state.deletedAt) return { state: null, changed: false }
    const who = deletedBy ? (await repos.identity.listPeople()).find((p) => p.id === deletedBy)?.fullName ?? deletedBy : 'não registrado'
    const text = `${SOURCES[kind].deletedText} em ${brasilia(now)} por ${who}.\r\nOs arquivos desta pasta são o último backup antes da exclusão.\r\n`
    await drive.upload(folder, `${state.folderPath}/APAGADO NO APP.txt`, encoder.encode(text))
    return { state: { ...state, deletedAt: now.toISOString(), lastError: null, lastErrorAt: null, attempts: 0 }, changed: true }
  }

  const next: BackupState = state
    ? { ...state, files: { ...state.files } }
    : { kind, entityId: id, folderPath: freeFolder(unit.path, id, taken), contentHash: null, files: {}, backedUpAt: null, deletedAt: null, lastError: null, lastErrorAt: null, attempts: 0 }
  const base = next.folderPath
  taken.add(base.toLowerCase())
  let changed = false
  try {
    // Anexos novos (cada um sobe uma vez só) e removidos (vão para Removidos/)
    const used = new Set(Object.values(next.files).map((f) => f.path.toLowerCase()))
    for (const a of unit.attachments) {
      if (next.files[a.id]) continue
      const path = attachmentPath(unit.attachmentDir?.(a) ?? 'Anexos', a, used)
      await drive.upload(folder, `${base}/${path}`, await repos.storage.read(a.storagePath))
      next.files[a.id] = { path, removed: false }
      changed = true
    }
    const current = new Set(unit.attachments.map((a) => a.id))
    for (const [attId, f] of Object.entries(next.files)) {
      if (f.removed || current.has(attId)) continue
      const dir = f.path.slice(0, f.path.lastIndexOf('/'))
      await drive.move(folder, `${base}/${f.path}`, `${base}/${dir}/Removidos`)
      next.files[attId] = { path: `${dir}/Removidos/${f.path.slice(dir.length + 1)}`, removed: true }
      changed = true
    }

    const hash = snapshotHash(unit.content)
    if (hash !== next.contentHash) {
      const code = safeName(unit.code)
      // O JSON vai primeiro: é ele que garante os dados se algo falhar depois
      await drive.upload(folder, `${base}/${code}.json`, encoder.encode(JSON.stringify(unit.content, null, 2)))
      await drive.upload(folder, `${base}/${code}.xlsx`, await unit.workbook())
      await drive.upload(folder, `${base}/Historico.xlsx`, await historyWorkbook(unit.content.history))
      for await (const [path, bytes] of unit.documents?.() ?? []) await drive.upload(folder, `${base}/${path}`, bytes)
      next.contentHash = hash
      changed = true
    }
    return { state: { ...next, backedUpAt: now.toISOString(), lastError: null, lastErrorAt: null, attempts: 0 }, changed }
  } catch (e) {
    // Guarda o que já subiu (anexos) junto com o erro; o resto vai na próxima tentativa
    await repos.backup.saveState({ ...next, lastError: (e as Error).message?.slice(0, 1000) ?? String(e), lastErrorAt: now.toISOString(), attempts: next.attempts + 1 })
    throw e
  }
}

const brasilia = (d: Date) => d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })

// ----------------------------------------------------------------------------- rodada
export interface BackupRunResult {
  sent: number
  unchanged: number
  failed: number
  /** Ficaram para a próxima rodada (tempo esgotado) */
  remaining: number
}

/**
 * Uma rodada de backup. `full`: confere todos os registros (rotina diária e botão "Enviar tudo agora"),
 * dos conferidos há mais tempo para os mais recentes; senão, só os da fila.
 */
export async function runBackup(repos: Repositories, drive: BackupDrive | null, opts: { full: boolean; now?: () => Date; budgetMs?: number }): Promise<BackupRunResult | null> {
  const settings = await repos.backup.getSettings()
  if (!settings?.enabled || !drive) return null
  const now = opts.now ?? (() => new Date())
  const folder = { driveId: settings.driveId, folderId: settings.folderId }
  const dirty = new Map((await repos.backup.listDirty()).map((d) => [d.entityId, d]))
  const states = new Map((await repos.backup.listStates()).map((s) => [s.entityId, s]))

  const taken = new Set([...states.values()].map((s) => s.folderPath.toLowerCase()))

  const kinds = new Map<string, BackupKind>([...states.values(), ...dirty.values()].map((x) => [x.entityId, x.kind]))
  let ids = [...dirty.keys()]
  if (opts.full) {
    const all = new Set([...ids, ...[...states.values()].filter((s) => !s.deletedAt).map((s) => s.entityId)])
    for (const kind of Object.keys(SOURCES) as BackupKind[]) {
      for (const id of await SOURCES[kind].ids(repos)) {
        all.add(id)
        kinds.set(id, kind)
      }
    }
    const checked = (id: string) => (dirty.has(id) ? '' : states.get(id)?.backedUpAt ?? '')
    ids = [...all].sort((a, b) => checked(a).localeCompare(checked(b)))
  }

  const deadline = Date.now() + (opts.budgetMs ?? TIME_BUDGET_MS)
  const result: BackupRunResult = { sent: 0, unchanged: 0, failed: 0, remaining: 0 }
  for (const id of ids) {
    if (Date.now() > deadline) {
      result.remaining++
      continue
    }
    const before = states.get(id)
    try {
      const { state, changed } = await backupOne(repos, drive, folder, kinds.get(id)!, id, before, dirty.get(id)?.deletedBy ?? null, taken, now())
      if (state) await repos.backup.saveState(state)
      if (changed) result.sent++
      else result.unchanged++
      const d = dirty.get(id)
      if (d) await repos.backup.clearDirty(id, d.dirtyAt)
    } catch (e) {
      result.failed++
      console.error(`[backup] ${kinds.get(id)} ${id}:`, (e as Error).message)
    }
  }
  return result
}

// ----------------------------------------------------------------------------- tela (administrador)
export async function getBackupStatus(repos: Repositories, ctx: RequestContext, drive: BackupDrive | null): Promise<BackupStatusDTO> {
  requireGlobalAdmin(ctx)
  const [settings, dirty, states] = await Promise.all([repos.backup.getSettings(), repos.backup.listDirty(), repos.backup.listStates()])
  const last = states.reduce<string | null>((m, s) => (s.backedUpAt && (!m || s.backedUpAt > m) ? s.backedUpAt : m), null)
  return {
    configured: !!drive,
    settings: settings && { folderUrl: settings.folderUrl, folderName: settings.folderName, enabled: settings.enabled, updatedAt: settings.updatedAt },
    defaultFolderUrl: DEFAULT_BACKUP_FOLDER_URL,
    pending: dirty.length,
    backedUp: states.filter((s) => s.backedUpAt && !s.deletedAt).length,
    lastBackupAt: last,
    errors: states
      .filter((s) => s.lastError)
      .sort((a, b) => (b.lastErrorAt ?? '').localeCompare(a.lastErrorAt ?? ''))
      .slice(0, 20)
      .map((s) => ({ folderPath: s.folderPath, message: s.lastError!, at: s.lastErrorAt!, attempts: s.attempts })),
  }
}

/** Grava a pasta escolhida depois de testar a gravação nela (um LEIA-ME.txt) */
export async function saveBackupSettings(repos: Repositories, ctx: RequestContext, drive: BackupDrive | null, input: { folderUrl: string; enabled: boolean }) {
  requireGlobalAdmin(ctx)
  if (!drive) throw new AppError('BACKUP_NOT_CONFIGURED', 'O app não tem as credenciais da Microsoft (MS_GRAPH_*): o backup no SharePoint não pode ser ligado.', 409)
  const folder = await drive.resolveFolder(input.folderUrl)
  const text =
    'Backup automático do Quadro de Concorrência (Unità).\r\n' +
    'Uma pasta por obra e, dentro dela, uma por concorrência, além de Medições, Assistente de Pagamentos, Aditivos, Distratos e Fora de escopo.\r\n' +
    'Cada registro tem JSON completo, Excel para leitura, histórico de alterações e anexos.\r\n' +
    'Não apague nem renomeie estas pastas: o app grava nelas a cada alteração.\r\n' +
    `Pasta ligada em ${brasilia(ctx.now())} por ${ctx.actor.fullName}.\r\n`
  await drive.upload(folder, 'LEIA-ME.txt', encoder.encode(text))
  // Pasta nova: tudo sobe de novo nela (a pasta antiga fica como está)
  const before = await repos.backup.getSettings()
  if (before && before.folderId !== folder.folderId) {
    for (const s of await repos.backup.listStates()) {
      if (!s.deletedAt) await repos.backup.saveState({ ...s, contentHash: null, files: {}, backedUpAt: null })
    }
  }
  await repos.backup.saveSettings({ driveId: folder.driveId, folderId: folder.folderId, folderUrl: folder.webUrl, folderName: folder.name, enabled: input.enabled }, ctx.actor.id)
  return getBackupStatus(repos, ctx, drive)
}
