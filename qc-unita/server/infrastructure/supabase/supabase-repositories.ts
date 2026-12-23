/**
 * Repositórios Supabase (PostgreSQL).
 *
 * - Toda leitura/escrita de negócio usa o client do usuário (RLS ativo).
 * - Colunas numeric são lidas com cast ::text para não passarem por float.
 * - A auditoria campo a campo é feita pelo trigger audit_row_changes() no banco.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  ApprovalDTO,
  AuxCompositionDTO,
  BudgetLineDTO,
  BudgetVersionDTO,
  CommitmentCategory,
  QcLinkDTO,
  AuditLogDTO,
  CompetitionListItemDTO,
  IntegrationLogDTO,
  MaterialDTO,
  QcItemDTO,
  QcReferenceDTO,
  QcSupplierDTO,
  RevisionDTO,
  SupplierDTO,
  WorkDTO,
  LinkCommitmentDTO,
} from '../../../shared/contracts'
import { Decimal } from '../../../shared/domain/decimal'
import type { Actor } from '../../application/context'
import type { AggregatedInput, CompetitionData, NewLink, Repositories, WorkCommitments } from '../../application/ports'
import { assignLineKeys } from '../../../shared/domain/budget/excel-import'
import { addedCommitments } from '../../../shared/domain/planning/links'
import { formatTaxId } from '../../../shared/format'
import { createSupabaseAttachments, createSupabaseStorage } from './supabase-attachments'
import { createSupabaseBudgetMappings, createSupabaseIndirect } from './supabase-budget-mappings'
import { createSupabaseApprovalFlows } from './supabase-approval-flows'
import { createSupabaseOutOfScope } from './supabase-out-of-scope'
import { createSupabaseContracts } from './supabase-contracts'
import { createSupabaseQuotes } from './supabase-quotes'
import { createSupabaseBackup } from './supabase-backup'
import { createSupabaseMeasurements } from './supabase-measurements'
import { createSupabaseAgreements } from './supabase-agreements'
import { createSupabaseStructures } from './supabase-structures'
import { createSupabasePayments } from './supabase-payments'
import { allPages, inParallel } from './pages'

type Json = Record<string, unknown>

/** Valores numéricos do banco ("12.5000") × do domínio ("12.5"): iguais se ambos nulos ou numericamente iguais */
function sameAmount(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null
  return Decimal.from(a).eq(b)
}

// Sem tipos gerados do banco (supabase gen types) o retorno é tratado como `any` e tipado nos pontos de uso.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function must<T = any>(res: { data: unknown; error: { message: string; code?: string } | null }): T {
  if (res.error) throw new Error(res.error.message)
  return res.data as T
}

const WORK_COLS =
  `id, code, name, clientName:client_name, city, state, status, archivedAt:archived_at, erpId:erp_id, erpSyncedAt:erp_synced_at,
   uau_company_code, uau_work_code, uau_budget_number,
   budgets(id, version, source, totalAmount:total_amount::text, isCurrent:is_current, importFileName:import_file_name,
           importedAt:imported_at, erpSyncedAt:erp_synced_at, linesCount:lines_count)`
const SUPPLIER_COLS =
  'id, legalName:legal_name, tradeName:trade_name, taxId:tax_id, contactName:contact_name, phone, email, cndValidUntil:cnd_valid_until, city, state, erpId:erp_id, isPlaceholder:is_placeholder'
const REVISION_COLS = `id, number, status, reason, serviceStartOn:service_start_on, serviceEndOn:service_end_on,
  budgetAmount:budget_amount::text, budgetUsedAmount:budget_used_amount::text, budgetAdjustmentAmount:budget_adjustment_amount::text,
  engineeringNotes:engineering_notes, procurementNotes:procurement_notes, contractTypeId:contract_type_id,
  winnerSupplierId:winner_supplier_id, winnerJustification:winner_justification, submittedAt:submitted_at,
  decidedAt:decided_at, frozenAt:frozen_at, snapshotHash:snapshot_hash, createdAt:created_at, competitionId:competition_id`
const ITEM_COLS = `id, sortOrder:sort_order, materialId:material_id, code, description, unit, quantity:quantity::text,
  scopeDescription:scope_description, contractNotes:contract_notes, pctMaterial:pct_material::text,
  pctEquipment:pct_equipment::text, pctRetention:pct_retention::text, origin, planningCode:planning_code,
  planningDescription:planning_description, chosenSupplierId:chosen_supplier_id, outOfScopeQuantity:out_of_scope_quantity::text,
  competition_item_references(reference_id)`
const REF_COLS = 'id, sortOrder:sort_order, materialId:material_id, code, description, unit'
const CS_COLS = `id, supplierId:supplier_id, sortOrder:sort_order, status, legalName:legal_name, tradeName:trade_name, taxId:tax_id,
  contactName:contact_name, phone, email, cndValidUntil:cnd_valid_until, deliveryTerms:delivery_terms,
  paymentTerms:payment_terms, readjustmentTerms:readjustment_terms, notes, strengths, weaknesses,
  supplier_proposals(id, proposalRef:proposal_ref, receivedOn:received_on, validUntil:valid_until), suppliers!supplier_id(is_placeholder, erp_id)`

const LINK_COLS = `id, referenceId:reference_id, activityItemId:activity_item_id, lineKey:line_key, materialId:material_id, packageCode:package_code, packageDescription:package_description,
  quantity:quantity::text, share:budget_share::text, budgetValue:budget_value::text, budgetUnitCost:budget_unit_cost::text, awardedUnitPrice:awarded_unit_price::text, awardedTotal:awarded_total::text`

const linkRow = (revisionId: string, referenceId: string, l: NewLink, sortOrder: number) => ({
  revision_id: revisionId, reference_id: referenceId, activity_item_id: l.activityItemId, line_key: l.lineKey,
  material_id: l.materialId, package_code: l.packageCode, package_description: l.packageDescription,
  quantity: l.quantity, budget_share: l.share, budget_value: l.budgetValue, budget_unit_cost: l.budgetUnitCost, sort_order: sortOrder,
})

const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
const toSnake = (o: Json) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [snake(k), v]))

function toWork(w: Json): WorkDTO {
  const budgets = (w.budgets as Json[]) ?? []
  const current = budgets.find((b) => b.isCurrent) as Json | undefined
  const { budgets: _b, uau_company_code: company, uau_work_code: work, uau_budget_number: budget, ...rest } = w
  return {
    ...(rest as unknown as WorkDTO),
    uau: company && work ? { company: company as string, work: work as string, budget: (budget as string) ?? null } : null,
    currentBudgetId: (current?.id as string) ?? null,
    currentBudgetTotal: (current?.totalAmount as string) ?? null,
    currentBudget: current
      ? {
          id: current.id as string,
          version: current.version as number,
          source: current.source as BudgetVersionDTO['source'],
          fileName: (current.importFileName as string) ?? null,
          importedAt: (current.importedAt as string) ?? (current.erpSyncedAt as string) ?? null,
          importedByName: null,
          lines: (current.linesCount as number) ?? 0,
          total: current.totalAmount as string,
        }
      : null,
  }
}

const LINE_SELECT = `id, lineKey:line_key, quantity:quantity::text, unitCost:unit_cost::text, total:total_cost::text,
  packageCode:package_code, packageDescription:package_description, sortOrder:sort_order,
  aux_code, aux_description, aux_unit, aux_coefficient:aux_coefficient::text, aux_unit_cost:aux_unit_cost::text,
  activities(wbs_code, composition_code, description), materials(id, code, description, unit), budgets(work_id)`

function toLine(r: Json): BudgetLineDTO {
  const a = r.activities as { wbs_code: string; composition_code: string | null; description: string } | null
  const m = r.materials as { id: string; code: string; description: string; unit: string }
  return {
    id: r.id as string,
    lineKey: r.lineKey as string,
    activityWbs: a?.wbs_code ?? '',
    activityCode: a?.composition_code ?? null,
    activityDescription: a?.description ?? '',
    materialId: m.id,
    code: m.code,
    description: m.description,
    unit: m.unit,
    packageCode: (r.packageCode as string) ?? null,
    packageDescription: (r.packageDescription as string) ?? null,
    packageManual: false,
    quantity: r.quantity as string,
    unitCost: r.unitCost as string,
    total: r.total as string,
    aux: auxOf(r),
  }
}

/** Composição auxiliar da linha (colunas aux_* de activity_items) */
function auxOf(r: Json): AuxCompositionDTO | null {
  if (!r.aux_code) return null
  return {
    code: r.aux_code as string,
    description: (r.aux_description as string) ?? '',
    unit: (r.aux_unit as string) ?? null,
    coefficient: (r.aux_coefficient as string) ?? '0',
    unitCost: (r.aux_unit_cost as string) ?? '0',
  }
}

const chunk = <T,>(arr: T[], n: number) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n))

/**
 * Grava EAP/composições/linhas de uma versão do orçamento (service_role), preservando ids pela
 * chave da linha. Linhas já vinculadas a QCs nunca são apagadas.
 */
async function writeBudgetLines(
  service: SupabaseClient,
  budgetId: string,
  b: {
    groups: { wbs: string; description: string }[]
    activities: { wbs: string; code: string | null; description: string; unit: string | null; quantity: string; unitCost: string }[]
    items: {
      activityWbs: string; materialCode: string; quantity: string; unitCost: string; total?: string; packageCode: string | null
      packageDescription: string | null; lineKey?: string; sourceRow?: number; aux?: AuxCompositionDTO | null
    }[]
  },
): Promise<{ total: Decimal; count: number }> {
  const groups: { id: string; wbs_code: string }[] = []
  for (const part of chunk(b.groups.map((g, i) => ({ budget_id: budgetId, wbs_code: g.wbs, description: g.description, sort_order: i })), 1000)) {
    groups.push(...(must(await service.from('budget_items').upsert(part, { onConflict: 'budget_id,wbs_code' }).select('id, wbs_code')) as { id: string; wbs_code: string }[]))
  }
  const groupId = new Map(groups.map((g) => [g.wbs_code, g.id]))
  const groupOf = (wbs: string) => {
    const parts = wbs.split('.')
    for (let n = parts.length - 1; n > 0; n--) {
      const g = groupId.get(parts.slice(0, n).join('.'))
      if (g) return g
    }
    return null
  }
  const acts: { id: string; wbs_code: string }[] = []
  for (const part of chunk(b.activities.map((a, i) => ({
    budget_id: budgetId, budget_item_id: groupOf(a.wbs), wbs_code: a.wbs, composition_code: a.code, description: a.description,
    unit: a.unit, quantity: a.quantity, unit_cost: a.unitCost, sort_order: i,
  })), 1000)) {
    acts.push(...(must(await service.from('activities').upsert(part, { onConflict: 'budget_id,wbs_code' }).select('id, wbs_code')) as { id: string; wbs_code: string }[]))
  }
  const actId = new Map(acts.map((a) => [a.wbs_code, a.id]))

  const codes = [...new Set(b.items.map((i) => i.materialCode))]
  const matId = new Map<string, string>()
  for (const part of chunk(codes, 300)) {
    for (const m of must(await service.from('materials').select('id, code').in('code', part)) as { id: string; code: string }[]) matId.set(m.code, m.id)
  }

  let total = Decimal.ZERO
  const rows = assignLineKeys(b.items)
    .filter((i) => matId.has(i.materialCode) && actId.has(i.activityWbs))
    .map((i, idx) => {
      const t = i.total ? Decimal.from(i.total) : Decimal.from(i.quantity).times(i.unitCost).round(4)
      total = total.plus(t)
      return {
        budget_id: budgetId, activity_id: actId.get(i.activityWbs), material_id: matId.get(i.materialCode), quantity: i.quantity,
        unit_cost: i.unitCost, total_cost: t.toDb(), package_code: i.packageCode, package_description: i.packageDescription,
        line_key: i.lineKey, source_row: i.sourceRow ?? null, sort_order: idx,
        aux_code: i.aux?.code ?? null, aux_description: i.aux?.description ?? null, aux_unit: i.aux?.unit ?? null,
        aux_coefficient: i.aux?.coefficient ?? null, aux_unit_cost: i.aux?.unitCost ?? null,
      }
    })
  for (const part of chunk(rows, 1000)) must(await service.from('activity_items').upsert(part, { onConflict: 'budget_id,line_key' }))

  // Remove linhas que saíram do orçamento — exceto as vinculadas a QCs
  const keep = new Set(rows.map((r) => r.line_key))
  // Em páginas: orçamento grande (U050C: 3.530 linhas) passava de 1.000 e as linhas excedentes nunca saíam
  const existing = await allPages<{ id: string; line_key: string }>((a, b) => service.from('activity_items').select('id, line_key').eq('budget_id', budgetId).order('id').range(a, b))
  const removed = existing.filter((e) => !keep.has(e.line_key)).map((e) => e.id)
  for (const part of chunk(removed, 200)) {
    const used = new Set((must(await service.from('competition_item_links').select('activity_item_id').in('activity_item_id', part)) as { activity_item_id: string }[]).map((x) => x.activity_item_id))
    const free = part.filter((id) => !used.has(id))
    if (free.length) must(await service.from('activity_items').delete().in('id', free))
  }
  return { total, count: rows.length }
}

export function createSupabaseRepositories(db: SupabaseClient, service: SupabaseClient): Repositories {
  const proposalIdFor = async (competitionSupplierId: string): Promise<string> => {
    const r = must(await db.from('supplier_proposals').select('id').eq('competition_supplier_id', competitionSupplierId).maybeSingle()) as { id: string } | null
    if (r) return r.id
    const cs = must(await db.from('competition_suppliers').select('revision_id').eq('id', competitionSupplierId).single()) as { revision_id: string }
    const created = must(await db.from('supplier_proposals').insert({ revision_id: cs.revision_id, competition_supplier_id: competitionSupplierId }).select('id').single())
    return (created as { id: string }).id
  }

  const approvalsFor = async (revisionId: string): Promise<ApprovalDTO[]> => {
    const rows = must(
      await db
        .from('approvals')
        .select('stepOrder:step_order, stepName:step_name, roleId:role_id, directorId:director_id, status, decidedById:decided_by, decidedAt:decided_at, comment, roles(name), approval_directors(name, user_id)')
        .eq('revision_id', revisionId)
        .order('step_order'),
    ) as unknown as (ApprovalDTO & { roles: { name: string } | null; approval_directors: { name: string; user_id: string | null } | null })[]
    const ids = rows.map((r) => r.decidedById).filter(Boolean) as string[]
    const names = ids.length ? (must(await db.from('profiles').select('id, full_name').in('id', ids)) as { id: string; full_name: string }[]) : []
    return rows.map(({ roles, approval_directors: director, ...a }) => ({ ...a, roleName: roles?.name ?? '', directorName: director?.name ?? null, directorUserId: director?.user_id ?? null, decidedByName: names.find((n) => n.id === a.decidedById)?.full_name ?? null }))
  }

  /** Próximo sort_order livre de uma tabela filha da revisão */
  const nextSortOrder = async (table: 'competition_items' | 'competition_references', revisionId: string): Promise<number> => {
    const last = must(await db.from(table).select('sort_order').eq('revision_id', revisionId).order('sort_order', { ascending: false }).limit(1)) as { sort_order: number }[]
    return (last[0]?.sort_order ?? 0) + 1
  }

  /** Ligações insumo do mapa ↔ referência, em lote */
  const insertItemReferences = async (revisionId: string, pairs: (readonly [string, string])[]) => {
    for (const part of chunk(pairs, 500)) {
      must(await db.from('competition_item_references').insert(part.map(([itemId, referenceId]) => ({ revision_id: revisionId, competition_item_id: itemId, reference_id: referenceId }))))
    }
  }

  /** Insumos referência e suas linhas do orçamento */
  const insertReferences = async (revisionId: string, refs: AggregatedInput[]): Promise<string[]> => {
    if (!refs.length) return []
    const base = await nextSortOrder('competition_references', revisionId)
    const inserted = must(await db.from('competition_references').insert(
      refs.map((r, k) => ({ revision_id: revisionId, material_id: r.materialId, sort_order: base + k, code: r.code, description: r.description, unit: r.unit })),
    ).select('id, sort_order')) as { id: string; sort_order: number }[]
    const idByOrder = new Map(inserted.map((x) => [x.sort_order, x.id]))
    const ids = refs.map((_, k) => idByOrder.get(base + k)!)
    const links = refs.flatMap((r, k) => r.links.map((l, li) => linkRow(revisionId, ids[k]!, l, li)))
    for (const part of chunk(links, 500)) must(await db.from('competition_item_links').insert(part))
    return ids
  }

  /** IP manual das linhas (budget_line_planning) por obra → chave da linha */
  const manualPlanning = async (workIds: string[]) => {
    const out = new Map<string, { code: string; description: string | null }>()
    for (const part of chunk([...new Set(workIds)], 100)) {
      const rows = must(await db.from('budget_line_planning').select('work_id, line_key, package_code, package_description').in('work_id', part)) as
        { work_id: string; line_key: string; package_code: string; package_description: string | null }[]
      for (const r of rows) out.set(`${r.work_id}|${r.line_key}`, { code: r.package_code, description: r.package_description })
    }
    return out
  }

  return {
    backup: createSupabaseBackup(service),
    contracts: createSupabaseContracts(db),
    attachments: createSupabaseAttachments(db),
    storage: createSupabaseStorage(db),
    budgetMappings: createSupabaseBudgetMappings(service),
    indirect: createSupabaseIndirect(service),
    outOfScope: createSupabaseOutOfScope(db),
    approvalFlows: createSupabaseApprovalFlows(db),
    quotes: createSupabaseQuotes(db),
    measurements: createSupabaseMeasurements(db),
    payments: createSupabasePayments(db),
    agreements: createSupabaseAgreements(db),
    structures: createSupabaseStructures(db),
    async devAction(entity, id, action, actorId, reason) {
      // Função SQL só para a service_role: as travas são suspensas dentro dela (036)
      return must(await service.rpc('qc_dev_action', { p_entity: entity, p_id: id, p_action: action, p_actor: actorId, p_reason: reason })) as string[]
    },

    // ------------------------------------------------------------------ identidade
    identity: {
      async loadActor(userId): Promise<Actor | null> {
        const profile = must(await db.from('profiles').select('id, full_name, email, active').eq('id', userId).maybeSingle()) as Json | null
        if (!profile || profile.active === false) return null
        const roles = must(await db.from('user_roles').select('role_id, work_id, roles(key, name)').eq('user_id', userId)) as unknown as {
          role_id: string
          work_id: string | null
          roles: { key: string; name: string }
        }[]
        const perms = must(await db.rpc('auth_my_permissions')) as { permission: string; work_id: string | null }[]
        return {
          id: userId,
          fullName: (profile.full_name as string) || (profile.email as string) || 'Usuário',
          email: (profile.email as string) ?? null,
          roles: roles.map((r) => ({ roleId: r.role_id, roleKey: r.roles.key, roleName: r.roles.name, workId: r.work_id })),
          permissions: perms.map((p) => ({ key: p.permission, workId: p.work_id })),
        }
      },
      async listPeople() {
        const rows = must(await db.from('profiles').select('id, fullName:full_name').eq('active', true).order('full_name')) as unknown as { id: string; fullName: string }[]
        return rows
      },
      async loadAccess() {
        const [p, ur, r, rp, perms] = await Promise.all([
          db.from('profiles').select('id, full_name, email, active').order('full_name'),
          db.from('user_roles').select('user_id, role_id, work_id').order('created_at'),
          db.from('roles').select('id, key, name').order('name'),
          db.from('role_permissions').select('role_id, permission_id'),
          db.from('permissions').select('id, key, description').order('key'),
        ])
        const userRoles = must(ur) as unknown as { user_id: string; role_id: string; work_id: string | null }[]
        const rolePerms = must(rp) as unknown as { role_id: string; permission_id: string }[]
        return {
          // Inativo e sem e-mail = excluído (deleteUser): fora das telas, o nome segue no histórico
          users: (must(p) as unknown as { id: string; full_name: string; email: string | null; active: boolean }[]).filter((x) => x.active || x.email).map((x) => ({
            id: x.id, fullName: x.full_name, email: x.email, active: x.active,
            grants: userRoles.filter((g) => g.user_id === x.id).map((g) => ({ roleId: g.role_id, workId: g.work_id })),
          })),
          roles: (must(r) as unknown as { id: string; key: string; name: string }[]).map((x) => ({
            ...x, permissionIds: rolePerms.filter((y) => y.role_id === x.id).map((y) => y.permission_id),
          })),
          permissions: must(perms) as unknown as { id: string; key: string; description: string }[],
        }
      },
      async saveUserAccess(userId, input, actorId) {
        must(await db.from('profiles').update({ full_name: input.fullName, active: input.active }).eq('id', userId).select('id').single())
        const current = must(await db.from('user_roles').select('id, role_id, work_id').eq('user_id', userId)) as unknown as { id: string; role_id: string; work_id: string | null }[]
        const same = (ur: (typeof current)[number], g: { roleId: string; workId: string | null }) => ur.role_id === g.roleId && ur.work_id === g.workId
        const add = input.grants.filter((g) => !current.some((ur) => same(ur, g)))
        const drop = current.filter((ur) => !input.grants.some((g) => same(ur, g)))
        // Tira antes de incluir: se a segunda parte falhar, sobra acesso de menos, nunca de mais
        if (drop.length) must(await db.from('user_roles').delete().in('id', drop.map((ur) => ur.id)))
        if (add.length) must(await db.from('user_roles').insert(add.map((g) => ({ user_id: userId, role_id: g.roleId, work_id: g.workId, granted_by: actorId }))))
      },
      async deleteUser(userId) {
        // Exclusão lógica no Auth: o id continua (as aprovações e QCs apontam para ele), a conta e o e-mail
        // são apagados; se a pessoa voltar a entrar, nasce um usuário novo, sem cargo. Primeiro o Auth: se
        // o resto falhar, a pessoa segue na lista e dá para repetir.
        const { error } = await service.auth.admin.deleteUser(userId, true)
        if (error && error.status !== 404) throw error
        must(await db.from('user_roles').delete().eq('user_id', userId))
        must(await db.from('profiles').update({ active: false, email: null }).eq('id', userId).select('id').single())
      },
      async createRole(key, name, permissionIds) {
        const { id } = must(await db.from('roles').insert({ key, name }).select('id').single()) as { id: string }
        if (permissionIds.length) must(await db.from('role_permissions').insert(permissionIds.map((p) => ({ role_id: id, permission_id: p }))))
        return id
      },
      async saveRolePermissions(roleId, permissionIds) {
        const current = (must(await db.from('role_permissions').select('permission_id').eq('role_id', roleId)) as unknown as { permission_id: string }[]).map((x) => x.permission_id)
        const add = permissionIds.filter((id) => !current.includes(id))
        const drop = current.filter((id) => !permissionIds.includes(id))
        if (drop.length) must(await db.from('role_permissions').delete().eq('role_id', roleId).in('permission_id', drop))
        if (add.length) must(await db.from('role_permissions').insert(add.map((id) => ({ role_id: roleId, permission_id: id }))))
      },
    },

    // ------------------------------------------------------------------ cadastros
    catalog: {
      async listWorks() {
        return (must(await db.from('works').select(WORK_COLS).order('code')) as unknown as Json[]).map(toWork)
      },
      async createWork(input, actorId, origin) {
        const row = must(await db.from('works').insert({
          code: input.code, name: input.name, client_name: input.clientName ?? null, city: input.city ?? null, state: input.state ?? null,
          cost_center: input.costCenter ?? null, status: input.status, started_on: input.startedOn ?? null, finished_on: input.finishedOn ?? null,
          source: origin ? 'erp' : 'manual', created_by: actorId,
          ...(origin
            ? {
                erp_id: origin.erpId, erp_synced_at: new Date().toISOString(), uau_company_code: origin.uau.company, uau_work_code: origin.uau.work,
                uau_budget_number: origin.uau.budget,
              }
            : {}),
        }).select('id').single()) as { id: string }
        return row.id
      },
      async getWork(id) {
        const w = must(await db.from('works').select(WORK_COLS).eq('id', id).maybeSingle()) as unknown as Json | null
        return w ? toWork(w) : null
      },
      async listSuppliers(search) {
        let q = db.from('suppliers').select(SUPPLIER_COLS).eq('active', true).order('is_placeholder', { ascending: false }).order('legal_name').limit(500)
        if (search?.trim()) {
          const s = search.trim().replace(/[%,()]/g, ' ')
          q = q.or(`legal_name.ilike.%${s}%,trade_name.ilike.%${s}%,tax_id.ilike.%${s}%`)
        }
        return must(await q) as unknown as SupplierDTO[]
      },
      async getSupplier(id) {
        return must(await db.from('suppliers').select(SUPPLIER_COLS).eq('id', id).maybeSingle()) as unknown as SupplierDTO | null
      },
      async listSuppliersByErpId(erpIds) {
        return erpIds.length ? (must(await db.from('suppliers').select(SUPPLIER_COLS).in('erp_id', erpIds)) as unknown as SupplierDTO[]) : []
      },
      async ensureSupplierByTaxId(taxId, email, actorId) {
        // Pelo serviço: quem convida tem competition.edit, não supplier.manage (o caso de uso já conferiu a permissão)
        const found = must(await service.from('suppliers').select(SUPPLIER_COLS).eq('tax_id', taxId).maybeSingle()) as unknown as SupplierDTO | null
        if (found) return found
        return must(
          await service
            .from('suppliers')
            .insert({ legal_name: formatTaxId(taxId), tax_id: taxId, tax_id_kind: 'cnpj', email, source: 'manual', created_by: actorId, updated_by: actorId })
            .select(SUPPLIER_COLS)
            .single(),
        ) as unknown as SupplierDTO
      },
      async listContractTypes() {
        return must(await db.from('contract_types').select('id, code, name, directBilling:direct_billing').eq('active', true).order('code')) as { id: string; code: string; name: string; directBilling: boolean }[]
      },
      async listPackages(budgetId) {
        const rows = must(await db.rpc('qc_budget_packages', { p_budget_id: budgetId })) as { package_code: string; description: string; total: string; inputs: number }[]
        return rows.map((r) => ({ packageCode: r.package_code, description: r.description, total: r.total, inputs: r.inputs }))
      },
      async listBudgetLines(budgetId, packages) {
        // PostgREST limita cada resposta (padrão 1.000 linhas): lê em páginas, na ordem da função
        const rows = await allPages<Json>((from, to) => db.rpc('qc_budget_lines', { p_budget_id: budgetId, p_packages: packages?.length ? packages : null }).range(from, to))
        return rows.map((r) => ({
          id: r.id as string, lineKey: r.line_key as string, activityWbs: r.activity_wbs as string, activityCode: (r.activity_code as string) ?? null,
          activityDescription: r.activity_description as string, materialId: r.material_id as string, code: r.code as string,
          description: r.description as string, unit: r.unit as string, packageCode: (r.package_code as string) ?? null,
          packageDescription: (r.package_description as string) ?? null, packageManual: r.package_manual === true,
          quantity: r.quantity as string, unitCost: r.unit_cost as string, total: r.total as string,
          aux: auxOf(r),
        }))
      },
      async getBudgetStructure(budgetId) {
        // PostgREST limita cada resposta (padrão 1.000 linhas): lê em páginas
        const all = (table: string, cols: string) =>
          allPages<Json>((from, to) => db.from(table).select(cols).eq('budget_id', budgetId).order('sort_order').range(from, to))
        const [groups, acts, budget] = await Promise.all([
          all('budget_items', 'wbs_code, description, sort_order'),
          all('activities', 'wbs_code, composition_code, description, unit, quantity::text, unit_cost::text, total_cost::text, sort_order'),
          db.from('budgets').select('work_id').eq('id', budgetId).maybeSingle(),
        ])
        // Nomes dados no app aos Itens da EAP (a planilha não traz o nome dos grupos)
        const workId = (must(budget) as { work_id: string } | null)?.work_id
        const names = workId
          ? new Map((must(await db.from('budget_group_names').select('wbs_code, description').eq('work_id', workId)) as { wbs_code: string; description: string }[]).map((n) => [n.wbs_code, n.description]))
          : new Map<string, string>()
        return {
          budgetId,
          groups: groups.map((g) => {
            const name = names.get(g.wbs_code as string)
            return { wbs: g.wbs_code as string, description: name ?? (g.description as string), renamed: !!name }
          }),
          activities: acts.map((a) => ({
            wbs: a.wbs_code as string, code: (a.composition_code as string) ?? null, description: a.description as string,
            unit: (a.unit as string) ?? null, quantity: a.quantity as string, unitCost: a.unit_cost as string, total: a.total_cost as string,
          })),
        }
      },
      async getBudgetLines(ids, workId) {
        const rows: Json[] = []
        const workOf = (r: Json) => (r.budgets as { work_id: string }).work_id
        for (const part of chunk(ids, 150)) rows.push(...(must(await db.from('activity_items').select(LINE_SELECT).in('id', part)) as Json[]).filter((r) => workOf(r) === workId))
        // IP manual da obra no lugar do IP da planilha (como em qc_budget_lines)
        const manual = await manualPlanning(rows.map(workOf))
        return rows.map((r) => {
          const line = toLine(r)
          const m = manual.get(`${workOf(r)}|${line.lineKey}`)
          return m ? { ...line, packageCode: m.code, packageDescription: m.description, packageManual: true } : line
        })
      },
      async setWorkArchived(id, archived, actorId) {
        must(await db.from('works').update(archived ? { archived_at: new Date().toISOString(), archived_by: actorId } : { archived_at: null, archived_by: null }).eq('id', id))
      },
      async purgeWork(id, actorId, opts) {
        // Função SQL só para a service_role: as travas de revisão/contrato são suspensas dentro dela
        return must(await service.rpc('qc_purge_work', { p_work_id: id, p_actor: actorId, p_keep_work: opts.keepWork })) as {
          competitions: number
          contracts: number
        }
      },
      async findMaterialIdByCode(code) {
        const r = must(await db.from('materials').select('id').eq('code', code).maybeSingle()) as { id: string } | null
        return r?.id ?? null
      },
      async materialDescriptions(codes) {
        const pages = await Promise.all(chunk(codes, 200).map(async (part) => must(await db.from('materials').select('code, description').in('code', part)) as { code: string; description: string }[]))
        return new Map(pages.flat().map((m) => [m.code, m.description]))
      },
      async listMaterials(q) {
        let query = db.from('materials').select('code, description, unit, active', { count: 'exact' })
        query = q.type === 'ip' ? query.ilike('code', 'IP%') : q.type === 'im-is' ? query.or('code.ilike.IM%,code.ilike.IS%') : query.not('code', 'ilike', 'IP%')
        for (const term of (q.search ?? '').split(/\s+/).filter(Boolean)) {
          const t = term.replace(/[%,()]/g, ' ').trim()
          if (t) query = query.or(`code.ilike.%${t}%,description.ilike.%${t}%`)
        }
        const [page, last] = await Promise.all([
          query.order('code').range(q.offset, q.offset + q.limit - 1),
          db.from('materials').select('erp_synced_at').not('erp_synced_at', 'is', null).order('erp_synced_at', { ascending: false }).limit(1),
        ])
        return {
          total: page.count ?? 0,
          items: must(page) as MaterialDTO[],
          syncedAt: (must(last) as { erp_synced_at: string }[])[0]?.erp_synced_at ?? null,
        }
      },
      async setBudgetGroupName(workId, wbs, description) {
        const current = must(await db.from('budgets').select('id').eq('work_id', workId).eq('is_current', true).maybeSingle()) as { id: string } | null
        if (!current) return false
        const group = must(await db.from('budget_items').select('id').eq('budget_id', current.id).eq('wbs_code', wbs).limit(1)) as { id: string }[]
        if (!group.length) return false
        if (description) {
          must(await db.from('budget_group_names').upsert(
            { work_id: workId, wbs_code: wbs, description, updated_at: new Date().toISOString() },
            { onConflict: 'work_id,wbs_code' },
          ))
        } else {
          must(await db.from('budget_group_names').delete().eq('work_id', workId).eq('wbs_code', wbs))
        }
        return true
      },
      async setLinePlanning(workId, lineKeys, planning) {
        const work = must(await db.from('works').select('budgets(id, is_current)').eq('id', workId).maybeSingle()) as { budgets: { id: string; is_current: boolean }[] } | null
        const current = work?.budgets.find((b) => b.is_current)
        if (!current) return null
        // Em blocos: as chaves vão na URL da consulta
        const blocks = chunk(lineKeys, 100)
        const lines: { line_key: string; package_code: string | null; package_description: string | null }[] = []
        for (const keys of blocks) {
          lines.push(...(must(await db.from('activity_items').select('line_key, package_code, package_description').eq('budget_id', current.id).in('line_key', keys)) as typeof lines))
        }
        if (new Set(lines.map((l) => l.line_key)).size < lineKeys.length) return null
        if (planning) {
          const updated_at = new Date().toISOString()
          must(await service.from('budget_line_planning').upsert(
            lineKeys.map((line_key) => ({ work_id: workId, line_key, package_code: planning.code, package_description: planning.description, updated_at })),
            { onConflict: 'work_id,line_key' },
          ))
        } else {
          for (const keys of blocks) must(await service.from('budget_line_planning').delete().eq('work_id', workId).in('line_key', keys))
        }
        return lines.map((l) => ({ lineKey: l.line_key, ...(planning ?? { code: l.package_code, description: l.package_description }) }))
      },
    },

    // ------------------------------------------------------------------ concorrências
    competitions: {
      async list(filter) {
        let q = db
          .from('qc_competition_list')
          .select(`id, code, title, workId:work_id, workCode:work_code, workName:work_name, status, packageCode:package_code,
            requestedOn:requested_on, revisionNumber:revision_number, revisionStatus:revision_status, budgetAmount:budget_amount,
            winnerTotal:winner_total, bestMixTotal:best_mix_total, suppliersCount:suppliers_count, updatedAt:updated_at`)
          .order('updated_at', { ascending: false })
        if (filter.workId) q = q.eq('work_id', filter.workId)
        if (filter.status) q = q.eq('status', filter.status)
        return must(await q) as unknown as CompetitionListItemDTO[]
      },

      async nextCode(workId) {
        const { count, error } = await db.from('competitions').select('id', { count: 'exact', head: true }).eq('work_id', workId)
        if (error) throw new Error(error.message)
        return `QC-${String((count ?? 0) + 1).padStart(4, '0')}`
      },

      async create(data, actorId) {
        const competitionId = globalThis.crypto.randomUUID()
        const revisionId = globalThis.crypto.randomUUID()
        must(await db.from('competitions').insert({
          id: competitionId, work_id: data.workId, budget_id: data.budgetId, code: data.code, title: data.title,
          description: data.description, package_code: data.packageCode, requested_on: data.requestedOn,
          procurement_owner_id: data.procurementOwnerId, created_by: actorId,
          request_kind: data.requestKind, origin: data.origin, director_id: data.directorId,
          contract_supplier_ids: data.contractSupplierIds,
        }))
        must(await db.from('competition_revisions').insert({
          id: revisionId, competition_id: competitionId, number: 0, budget_amount: data.budgetAmount, created_by: actorId,
        }))
        must(await db.from('competitions').update({ current_revision_id: revisionId }).eq('id', competitionId))
        const referenceIds = await insertReferences(revisionId, data.references)
        return { competitionId, revisionId, referenceIds }
      },

      async getData(competitionId, revisionId): Promise<CompetitionData | null> {
        const c = must(
          await db
            .from('competitions')
            .select(`id, code, title, description, status, packageCode:package_code, requestedOn:requested_on, workId:work_id,
              budgetId:budget_id, currentRevisionId:current_revision_id, engineeringOwnerId:engineering_owner_id,
              procurementOwnerId:procurement_owner_id, engineeringOwnerName:engineering_owner_name,
              procurementOwnerName:procurement_owner_name, requestKind:request_kind, origin, directorId:director_id, contractSupplierIds:contract_supplier_ids,
              approval_directors(name), works(code, name)`)
            .eq('id', competitionId)
            .maybeSingle(),
        ) as unknown as (Json & { works: { code: string; name: string } }) | null
        if (!c) return null
        const revId = revisionId ?? (c.currentRevisionId as string)
        const contractSupplierIds = (c.contractSupplierIds as string[] | null) ?? []

        const [rev, revisions, items, sups, best, approvals, contractTypes, people, links, refs, contractSups] = await Promise.all([
          db.from('competition_revisions').select(REVISION_COLS).eq('id', revId).eq('competition_id', competitionId).maybeSingle(),
          db.from('competition_revisions').select('id, number, status, decidedAt:decided_at, createdAt:created_at, reason').eq('competition_id', competitionId).order('number'),
          // Insumos, vínculos, referências e preços em páginas: acima de 1.000 linhas o PostgREST cortava calado
          allPages((a, b) => db.from('competition_items').select(ITEM_COLS).eq('revision_id', revId).order('sort_order').order('id').range(a, b)),
          db.from('competition_suppliers').select(CS_COLS).eq('revision_id', revId).order('sort_order'),
          db.from('best_conditions').select('itemId:competition_item_id, competitionSupplierId:competition_supplier_id, reason:override_reason').eq('revision_id', revId).eq('is_override', true),
          approvalsFor(revId),
          db.from('contract_types').select('id, code, name').eq('active', true).order('code'),
          db.from('profiles').select('id, fullName:full_name').eq('active', true).order('full_name'),
          allPages((a, b) => db.from('competition_item_links').select(LINK_COLS).eq('revision_id', revId).order('sort_order').order('id').range(a, b)),
          allPages((a, b) => db.from('competition_references').select(REF_COLS).eq('revision_id', revId).order('sort_order').order('id').range(a, b)),
          contractSupplierIds.length ? db.from('suppliers').select('id, legal_name, trade_name').in('id', contractSupplierIds) : { data: [], error: null },
        ])
        const revision = must(rev) as unknown as (RevisionDTO & { competitionId: string }) | null
        if (!revision) return null

        const supRows = must(sups) as unknown as (Json & { supplier_proposals: Json[] | Json | null; suppliers: { is_placeholder: boolean; erp_id: string | null } | null })[]
        const proposalIds: string[] = []
        const suppliers: QcSupplierDTO[] = supRows.map(({ supplier_proposals, suppliers: catalog, ...s }) => {
          const p = (Array.isArray(supplier_proposals) ? supplier_proposals[0] : supplier_proposals) ?? null
          if (p) proposalIds.push(p.id as string)
          return {
            ...(s as unknown as QcSupplierDTO),
            proposalRef: (p?.proposalRef as string) ?? null,
            proposalReceivedOn: (p?.receivedOn as string) ?? null,
            proposalValidUntil: (p?.validUntil as string) ?? null,
            isPlaceholder: catalog?.is_placeholder === true,
            outsideErp: catalog?.is_placeholder !== true && !catalog?.erp_id,
          }
        })
        type PriceRow = { itemId: string; unitPrice: string | null; notes: string | null; unavailable: boolean | null; supplier_proposals: { competition_supplier_id: string } }
        const priceRows = proposalIds.length
          ? await allPages<PriceRow>((a, b) =>
              db
                .from('supplier_proposal_items')
                .select('itemId:competition_item_id, unitPrice:unit_price::text, notes, unavailable, supplier_proposals(competition_supplier_id)')
                .in('proposal_id', proposalIds)
                .order('id')
                .range(a, b),
            )
          : []

        const people_ = must(people) as unknown as { id: string; fullName: string }[]
        const ref = (id: unknown) => people_.find((p) => p.id === id) ?? null
        const { competitionId: _cid, ...revisionDto } = revision

        return {
          competition: {
            id: c.id as string,
            code: c.code as string,
            title: c.title as string,
            description: (c.description as string) ?? null,
            status: c.status as CompetitionData['competition']['status'],
            packageCode: (c.packageCode as string) ?? null,
            requestedOn: c.requestedOn as string,
            workId: c.workId as string,
            workCode: c.works.code,
            workName: c.works.name,
            budgetId: c.budgetId as string,
            engineeringOwner: ref(c.engineeringOwnerId),
            procurementOwner: ref(c.procurementOwnerId),
            engineeringOwnerName: (c.engineeringOwnerName as string) ?? ref(c.engineeringOwnerId)?.fullName ?? null,
            procurementOwnerName: (c.procurementOwnerName as string) ?? ref(c.procurementOwnerId)?.fullName ?? null,
            requestKind: (c.requestKind as CompetitionData['competition']['requestKind']) ?? null,
            origin: (c.origin as CompetitionData['competition']['origin']) ?? null,
            directorId: (c.directorId as string) ?? null,
            directorName: (c.approval_directors as { name: string } | null)?.name ?? null,
            contractSuppliers: (must(contractSups) as { id: string; legal_name: string; trade_name: string | null }[]).map((s) => ({ id: s.id, name: s.trade_name || s.legal_name })),
          },
          revision: revisionDto,
          revisions: must(revisions) as unknown as CompetitionData['revisions'],
          items: (items as unknown as (Omit<QcItemDTO, 'referenceIds'> & { competition_item_references: { reference_id: string }[] | null })[]).map(
            ({ competition_item_references: refsOf, ...i }) => ({ ...i, referenceIds: (refsOf ?? []).map((x) => x.reference_id) }),
          ),
          references: refs as unknown as QcReferenceDTO[],
          suppliers,
          prices: priceRows.map((p) => ({
            competitionSupplierId: p.supplier_proposals.competition_supplier_id,
            itemId: p.itemId,
            unitPrice: p.unitPrice,
            notes: p.notes,
            unavailable: p.unavailable === true,
          })),
          overrides: must(best) as unknown as CompetitionData['overrides'],
          approvals,
          links: links as unknown as QcLinkDTO[],
          contractTypes: must(contractTypes) as { id: string; code: string; name: string }[],
          people: people_,
        }
      },

      async getRevisionRef(revisionId) {
        const r = must(
          await db
            .from('competition_revisions')
            .select('competition_id, status, number, frozen_at, competitions!competition_id(work_id)')
            .eq('id', revisionId)
            .maybeSingle(),
        ) as unknown as { competition_id: string; status: RevisionDTO['status']; number: number; frozen_at: string | null; competitions: { work_id: string } } | null
        return r ? { competitionId: r.competition_id, workId: r.competitions.work_id, status: r.status, number: r.number, frozenAt: r.frozen_at } : null
      },

      async updateCompetition(id, patch) {
        const row = toSnake(patch as Json)
        if (Object.keys(row).length) must(await db.from('competitions').update(row).eq('id', id))
      },

      async updateRevision(revisionId, patch) {
        must(await db.from('competition_revisions').update(toSnake(patch)).eq('id', revisionId))
      },

      async updateItem(itemId, patch) {
        must(await db.from('competition_items').update(toSnake(patch as Json)).eq('id', itemId))
      },

      async addSupplier(revisionId, s, sortOrder) {
        const cs = must(
          await db
            .from('competition_suppliers')
            .insert({
              revision_id: revisionId, supplier_id: s.id, sort_order: sortOrder, legal_name: s.legalName, trade_name: s.tradeName,
              tax_id: s.taxId, contact_name: s.contactName, phone: s.phone, email: s.email, cnd_valid_until: s.cndValidUntil,
            })
            .select('id')
            .single(),
        ) as { id: string }
        must(await db.from('supplier_proposals').insert({ revision_id: revisionId, competition_supplier_id: cs.id }))
        return cs.id
      },

      async updateSupplier(id, patch) {
        const { proposalRef, proposalReceivedOn, proposalValidUntil, ...terms } = patch
        const csRow = toSnake(terms as Json)
        if (Object.keys(csRow).length) must(await db.from('competition_suppliers').update(csRow).eq('id', id))
        const pRow = toSnake({ proposalRef, receivedOn: proposalReceivedOn, validUntil: proposalValidUntil })
        if (Object.keys(pRow).length) {
          const proposalId = await proposalIdFor(id)
          must(await db.from('supplier_proposals').update(pRow).eq('id', proposalId))
        }
      },

      async removeSupplier(id) {
        must(await db.from('competition_suppliers').delete().eq('id', id))
      },

      async supplierIds(ids) {
        if (!ids.length) return new Map()
        const rows = must(await db.from('competition_suppliers').select('id, supplier_id').in('id', [...new Set(ids)])) as { id: string; supplier_id: string }[]
        return new Map(rows.map((r) => [r.id, r.supplier_id]))
      },

      async upsertPrices(_revisionId, prices) {
        const byProposal = new Map<string, string>()
        const rows = []
        for (const p of prices) {
          let proposalId = byProposal.get(p.competitionSupplierId)
          if (!proposalId) byProposal.set(p.competitionSupplierId, (proposalId = await proposalIdFor(p.competitionSupplierId)))
          rows.push({
            proposal_id: proposalId, competition_item_id: p.itemId, unit_price: p.unitPrice,
            ...(p.notes !== undefined ? { notes: p.notes } : {}),
            // Preço digitado tira o "Não possuo" (check proposal_item_unavailable_no_price)
            ...(p.unavailable !== undefined ? { unavailable: p.unavailable } : p.unitPrice !== null ? { unavailable: false } : {}),
          })
        }
        // O PostgREST grava null nas colunas que faltam em parte das linhas: um lote por conjunto de colunas
        const groups = new Map<string, typeof rows>()
        for (const r of rows) {
          const key = Object.keys(r).sort().join()
          groups.set(key, [...(groups.get(key) ?? []), r])
        }
        for (const group of groups.values()) must(await db.from('supplier_proposal_items').upsert(group, { onConflict: 'proposal_id,competition_item_id' }))
      },

      async persistComputed(revisionId, computed) {
        // Só grava o que mudou e em lote: antes era um pedido por preço × fornecedor, em sequência
        // (cada gravação no mapa levava segundos) e cada linha regravada ia para a auditoria.
        const proposals = must(
          await db.from('supplier_proposals').select('id, competition_supplier_id, total_amount::text').eq('revision_id', revisionId),
        ) as { id: string; competition_supplier_id: string; total_amount: string | null }[]
        const pid = new Map(proposals.map((p) => [p.competition_supplier_id, p.id]))
        type PriceRow = { proposal_id: string; competition_item_id: string; total_price: string | null }
        type BestRow = { competition_item_id: string; competition_supplier_id: string | null; unit_price: string | null; total_price: string | null; budget_total: string | null; variance_amount: string | null; variance_ratio: string | null; is_override: boolean; override_reason: string | null }
        const [priceRows, bestRows] = await Promise.all([
          proposals.length && computed.priceTotals.length
            ? allPages<PriceRow>((a, b) =>
                db.from('supplier_proposal_items').select('proposal_id, competition_item_id, total_price::text').in('proposal_id', proposals.map((p) => p.id)).order('id').range(a, b),
              )
            : Promise.resolve([] as PriceRow[]),
          allPages<BestRow>((a, b) =>
            db
              .from('best_conditions')
              .select('competition_item_id, competition_supplier_id, unit_price::text, total_price::text, budget_total::text, variance_amount::text, variance_ratio::text, is_override, override_reason')
              .eq('revision_id', revisionId)
              .order('id')
              .range(a, b),
          ),
        ])

        const proposalUpdates = computed.proposalTotals
          .map((t) => ({ t, p: proposals.find((p) => p.competition_supplier_id === t.competitionSupplierId) }))
          .filter(({ t, p }) => p && !sameAmount(p.total_amount, t.total))
        const currentTotal = new Map(priceRows.map((r) => [`${r.proposal_id}|${r.competition_item_id}`, r.total_price]))
        const priceUpdates = computed.priceTotals
          .map((t) => ({ t, proposalId: pid.get(t.competitionSupplierId) }))
          .filter(({ t, proposalId }) => {
            const key = `${proposalId}|${t.itemId}`
            return proposalId && currentTotal.has(key) && !sameAmount(currentTotal.get(key)!, t.totalPrice)
          })
        const bestNow = new Map(bestRows.map((b) => [b.competition_item_id, b]))
        const bestWanted = computed.best.map((b) => ({
          revision_id: revisionId, competition_item_id: b.itemId, competition_supplier_id: b.competitionSupplierId,
          unit_price: b.unitPrice, total_price: b.totalPrice, budget_total: b.budgetTotal, variance_amount: b.varianceAmount,
          variance_ratio: b.varianceRatio, is_override: b.isOverride, override_reason: b.overrideReason,
          computed_at: new Date().toISOString(),
        }))
        const bestChanged = bestWanted.filter((w) => {
          const b = bestNow.get(w.competition_item_id)
          return (
            !b ||
            b.competition_supplier_id !== w.competition_supplier_id ||
            b.is_override !== w.is_override ||
            (b.override_reason ?? null) !== (w.override_reason ?? null) ||
            !sameAmount(b.unit_price, w.unit_price) ||
            !sameAmount(b.total_price, w.total_price) ||
            !sameAmount(b.budget_total, w.budget_total) ||
            !sameAmount(b.variance_amount, w.variance_amount) ||
            !sameAmount(b.variance_ratio, w.variance_ratio)
          )
        })
        const wantedItems = new Set(bestWanted.map((w) => w.competition_item_id))
        const bestGone = bestRows.map((b) => b.competition_item_id).filter((id) => !wantedItems.has(id))

        await Promise.all([
          inParallel(proposalUpdates, async ({ t, p }) => must(await db.from('supplier_proposals').update({ total_amount: t.total }).eq('id', p!.id))),
          inParallel(priceUpdates, async ({ t, proposalId }) =>
            must(await db.from('supplier_proposal_items').update({ total_price: t.totalPrice }).eq('proposal_id', proposalId!).eq('competition_item_id', t.itemId)),
          ),
          computed.awardedTotal !== undefined
            ? db.from('competition_revisions').update({ awarded_total: computed.awardedTotal }).eq('id', revisionId).then(must)
            : null,
          inParallel(computed.linkValues ?? [], async (v) =>
            must(await db.from('competition_item_links').update({ awarded_unit_price: v.awardedUnitPrice, awarded_total: v.awardedTotal }).eq('id', v.linkId)),
          ),
          (async () => {
            if (bestGone.length) must(await db.from('best_conditions').delete().eq('revision_id', revisionId).in('competition_item_id', bestGone))
            // Um insumo tem uma única melhor condição (competition_item_id é único): upsert, sem apagar
            // e reinserir tudo — duas gravações seguidas no mapa não colidem mais na chave
            if (bestChanged.length) must(await db.from('best_conditions').upsert(bestChanged, { onConflict: 'competition_item_id' }))
          })(),
        ])
      },

      addReferences: insertReferences,

      async removeReference(referenceId) {
        must(await db.from('competition_references').delete().eq('id', referenceId))
      },

      async setReferenceLinks(revisionId, referenceId, links) {
        must(await db.from('competition_item_links').delete().eq('reference_id', referenceId))
        if (links.length) {
          must(await db.from('competition_item_links').insert(links.map((l, i) => linkRow(revisionId, referenceId, l, i))))
        }
      },

      async addItems(revisionId, items) {
        if (!items.length) return []
        const base = await nextSortOrder('competition_items', revisionId)
        const inserted = must(await db.from('competition_items').insert(
          items.map((i, k) => ({
            revision_id: revisionId, material_id: i.materialId, sort_order: base + k, code: i.code, description: i.description,
            unit: i.unit, quantity: i.quantity, origin: i.origin, planning_code: i.planningCode, planning_description: i.planningDescription,
          })),
        ).select('id, sort_order')) as { id: string; sort_order: number }[]
        const idByOrder = new Map(inserted.map((x) => [x.sort_order, x.id]))
        const ids = items.map((_, k) => idByOrder.get(base + k)!)
        await insertItemReferences(revisionId, items.flatMap((i, k) => [...new Set(i.referenceIds)].map((r) => [ids[k]!, r] as const)))
        return ids
      },

      async setItemReferences(revisionId, itemId, referenceIds) {
        must(await db.from('competition_item_references').delete().eq('competition_item_id', itemId))
        await insertItemReferences(revisionId, [...new Set(referenceIds)].map((r) => [itemId, r] as const))
      },

      async removeItem(itemId) {
        must(await db.from('competition_items').delete().eq('id', itemId))
      },

      async setDraftLinksPlanning(workId, lines) {
        const drafts = must(await db.from('competition_revisions').select('id, competitions!competition_id!inner(work_id)')
          .eq('competitions.work_id', workId).eq('status', 'draft').is('frozen_at', null)) as { id: string }[]
        if (!drafts.length) return
        // Um IP por vez (na escolha em massa é um só); as chaves vão na URL, em blocos
        const byPlanning = new Map<string, typeof lines>()
        for (const l of lines) byPlanning.set(`${l.code}|${l.description}`, [...(byPlanning.get(`${l.code}|${l.description}`) ?? []), l])
        for (const group of byPlanning.values()) {
          for (const part of chunk(group, 100)) {
            must(await db.from('competition_item_links').update({ package_code: part[0]!.code, package_description: part[0]!.description })
              .in('revision_id', drafts.map((r) => r.id)).in('line_key', part.map((l) => l.lineKey)))
          }
        }
      },

      async workCommitments(workId) {
        const [comps, links, current] = await Promise.all([
          db.rpc('qc_effective_revisions', { p_work_id: workId }),
          // Vínculos de todos os QCs da obra: em páginas, na ordem da chave do agrupamento
          allPages((a, b) =>
            db
              .rpc('qc_work_link_commitments', { p_work_id: workId })
              .order('competition_id')
              .order('package_code', { nullsFirst: true })
              .order('material_id')
              .order('line_key', { nullsFirst: true })
              .range(a, b),
          ),
          db.from('competitions').select('id, revisionId:current_revision_id').eq('work_id', workId).neq('status', 'cancelled'),
        ])
        const result: WorkCommitments = {
          competitions: (must(comps) as { competition_id: string; revision_id: string; revision_number: number; category: CommitmentCategory; awarded_total: string }[]).map((r) => ({
            competitionId: r.competition_id, revisionId: r.revision_id, revisionNumber: r.revision_number, category: r.category, awardedTotal: r.awarded_total,
          })),
          links: (links as { competition_id: string; category: CommitmentCategory; package_code: string | null; material_id: string; line_key: string | null; quantity: string; share: string; budget_value: string; amount: string }[]).map((r) => ({
            competitionId: r.competition_id, category: r.category, packageCode: r.package_code, materialId: r.material_id, lineKey: r.line_key,
            quantity: r.quantity, share: r.share, budgetValue: r.budget_value, amount: r.amount,
          })),
        }
        // QC aprovado com revisão nova em andamento: soma o que ela puxou além da aprovada
        const effective = new Set(result.competitions.map((c) => c.revisionId))
        const openIds = (must(current) as { id: string; revisionId: string }[]).map((c) => c.revisionId).filter((r) => r && !effective.has(r))
        if (openIds.length) {
          const [revs, openLinks] = await Promise.all([
            db.from('competition_revisions').select('id, status, competitionId:competition_id').in('id', openIds).in('status', ['draft', 'in_approval']),
            allPages((a, b) =>
              db.from('competition_item_links')
                .select('revisionId:revision_id, packageCode:package_code, materialId:material_id, lineKey:line_key, quantity:quantity::text, share:budget_share::text, budgetValue:budget_value::text')
                .in('revision_id', openIds).order('id').range(a, b),
            ),
          ])
          type OpenLink = Omit<LinkCommitmentDTO, 'competitionId' | 'category' | 'amount'> & { revisionId: string }
          for (const r of must(revs) as { id: string; status: string; competitionId: string }[]) {
            const own = (openLinks as OpenLink[]).filter((l) => l.revisionId === r.id).map(({ revisionId: _r, ...l }) => ({ ...l, competitionId: r.competitionId }))
            const approved = result.links.filter((l) => l.competitionId === r.competitionId)
            result.links.push(...addedCommitments(approved, own, r.status === 'draft' ? 'quoting' : 'in_approval'))
          }
        }
        return result
      },

      async cloneRevision(revisionId, reason) {
        return must(await db.rpc('qc_clone_revision', { p_revision_id: revisionId, p_reason: reason })) as string
      },

      async setRevisionStatus(revisionId, change) {
        must(await db.from('competition_revisions').update(toSnake(change as unknown as Json)).eq('id', revisionId))
      },
      async followerIds(id) {
        const [c, revisions, contracts] = await Promise.all([
          db.from('competitions').select('created_by, engineering_owner_id, procurement_owner_id').eq('id', id).maybeSingle(),
          db.from('competition_revisions').select('created_by, submitted_by').eq('competition_id', id),
          db.from('contract_requests').select('created_by, submitted_by, contract_addenda(created_by, submitted_by)').eq('competition_id', id),
        ])
        type By = { created_by: string | null; submitted_by: string | null }
        const contractRows = must(contracts) as unknown as (By & { contract_addenda: By[] })[]
        const rows = [...(must(revisions) as unknown as By[]), ...contractRows, ...contractRows.flatMap((r) => r.contract_addenda)]
        return [...new Set([...Object.values((must(c) as Record<string, string | null> | null) ?? {}), ...rows.flatMap((r) => [r.created_by, r.submitted_by])].filter((x) => x !== null))]
      },
    },

    // ------------------------------------------------------------------ aprovações
    approvals: {
      async listSteps() {
        const rows = must(await db.from('approval_steps').select('step_order, name, role_id, min_amount::text, active').order('step_order')) as {
          step_order: number; name: string; role_id: string; min_amount: string | null; active: boolean
        }[]
        return rows.map((s) => ({ stepOrder: s.step_order, name: s.name, roleId: s.role_id, minAmount: s.min_amount ? Decimal.from(s.min_amount) : null, active: s.active }))
      },
      listForRevision: approvalsFor,
      async createPlan(revisionId, plan) {
        must(await db.from('approvals').delete().eq('revision_id', revisionId).eq('status', 'pending'))
        must(await db.from('approvals').insert(plan.map((p) => ({ revision_id: revisionId, step_order: p.stepOrder, step_name: p.stepName, role_id: p.roleId, director_id: p.directorId ?? null, status: p.status }))))
      },
      async saveDecision(revisionId, step) {
        must(
          await db
            .from('approvals')
            .update({ status: step.status, decided_by: step.decidedBy, decided_at: step.decidedAt, comment: step.comment })
            .eq('revision_id', revisionId)
            .eq('step_order', step.stepOrder),
        )
      },
    },

    // ------------------------------------------------------------------ auditoria
    audit: {
      async listForCompetition(competitionId, limit = 300) {
        const rows = must(await db.rpc('qc_competition_audit', { p_competition_id: competitionId, p_limit: limit })) as Json[]
        return rows.map<AuditLogDTO>((r) => ({
          id: Number(r.id), occurredAt: r.occurred_at as string, userId: (r.user_id as string) ?? null, userName: (r.user_name as string) ?? null,
          entity: r.entity as string, entityId: (r.entity_id as string) ?? null, action: r.action as AuditLogDTO['action'],
          field: (r.field as string) ?? null, oldValue: r.old_value, newValue: r.new_value, revisionId: (r.revision_id as string) ?? null,
          origin: r.origin as string, correlationId: (r.correlation_id as string) ?? null,
        }))
      },
      async recordEvent() {
        // Eventos já são capturados pelos triggers do banco (status, decisões, snapshot).
      },
    },

    // ------------------------------------------------------------------ integração (service_role)
    integrationLogs: {
      async start(entry) {
        const r = must(
          await service
            .from('integration_logs')
            .insert({ correlation_id: entry.correlationId, provider: entry.provider, operation: entry.operation, direction: entry.direction, triggered_by: entry.triggeredBy, integration_id: entry.integrationId ?? null })
            .select('id')
            .single(),
        ) as { id: string }
        return r.id
      },
      async finish(id, r) {
        must(
          await service
            .from('integration_logs')
            .update({
              status: r.status, records_processed: r.recordsProcessed, records_failed: r.recordsFailed, message: r.message ?? null,
              error_detail: r.errorDetail ?? null, payload_summary: r.payloadSummary ?? null, finished_at: new Date().toISOString(),
            })
            .eq('id', id),
        )
      },
      async list(limit = 100) {
        const rows = must(
          await db
            .from('integration_logs')
            .select(`id, correlationId:correlation_id, provider, operation, direction, integrationId:integration_id, status,
              startedAt:started_at, finishedAt:finished_at, recordsProcessed:records_processed, recordsFailed:records_failed, message`)
            .order('started_at', { ascending: false })
            .limit(limit),
        )
        return rows as unknown as IntegrationLogDTO[]
      },
    },

    // ------------------------------------------------------------------ ERP → base (service_role)
    erpWriter: {
      async upsertWorks(works) {
        const now = new Date().toISOString()
        must(await service.from('works').upsert(
          works.map((w) => ({ erp_id: w.erpId, code: w.code, name: w.name, client_name: w.clientName, city: w.city, state: w.state, status: w.status, cost_center: w.costCenter, source: 'erp', erp_synced_at: now })),
          { onConflict: 'erp_id' },
        ))
        return works.length
      },
      async upsertSuppliers(suppliers, opts) {
        const now = new Date().toISOString()
        // Um CNPJ e um erp_id por linha: o upsert falha se o mesmo CNPJ aparece duas vezes no lote
        const byTaxId = new Map(suppliers.map((s) => [s.taxId, s]))
        const unique = [...new Map([...byTaxId.values()].reverse().map((s) => [s.erpId, s])).values()]

        for (const part of chunk(unique, 500)) {
          // erp_id que hoje está em outro CNPJ (CNPJ trocado no ERP): libera antes, senão viola o unique
          const taxIdOf = new Map(part.map((s) => [s.erpId, s.taxId]))
          const holders = must(await service.from('suppliers').select('id, erp_id, tax_id').in('erp_id', [...taxIdOf.keys()])) as { id: string; erp_id: string; tax_id: string }[]
          const stale = holders.filter((h) => taxIdOf.get(h.erp_id) !== h.tax_id).map((h) => h.id)
          if (stale.length) must(await service.from('suppliers').update({ erp_id: null }).in('id', stale))

          // Telefone e CND só vão quando o ERP traz; senão o valor já cadastrado fica.
          // Linhas agrupadas pelo mesmo conjunto de colunas (o upsert em lote usa a união delas).
          const groups = new Map<string, Record<string, unknown>[]>()
          for (const s of part) {
            const row: Record<string, unknown> = {
              erp_id: s.erpId, legal_name: s.legalName, trade_name: s.tradeName ?? null, tax_id: s.taxId, tax_id_kind: s.taxId.length === 11 ? 'cpf' : 'cnpj',
              contact_name: s.contactName ?? null, email: s.email ?? null, city: s.city ?? null, state: s.state ?? null,
              active: s.active, source: 'erp', erp_synced_at: now,
            }
            if (s.phone) row.phone = s.phone
            if (s.cndValidUntil) row.cnd_valid_until = s.cndValidUntil
            const key = Object.keys(row).join()
            groups.set(key, [...(groups.get(key) ?? []), row])
          }
          for (const rows of groups.values()) must(await service.from('suppliers').upsert(rows, { onConflict: 'tax_id' }))
        }

        // Leitura completa: fornecedores do ERP que não vieram agora ficam inativos (nunca com lista vazia)
        let deactivated = 0
        if (opts?.deactivateMissing && unique.length) {
          const missing = () => service.from('suppliers').update({ active: false }).eq('source', 'erp').eq('active', true)
          deactivated += (must(await missing().lt('erp_synced_at', now).select('id')) as unknown[]).length
          deactivated += (must(await missing().is('erp_synced_at', null).select('id')) as unknown[]).length
        }
        return { upserted: unique.length, deactivated }
      },
      async upsertMaterials(materials) {
        const now = new Date().toISOString()
        for (let i = 0; i < materials.length; i += 500) {
          must(await service.from('materials').upsert(
            materials.slice(i, i + 500).map((m) => ({ erp_id: m.erpId ?? null, code: m.code, description: m.description, unit: m.unit, active: m.active ?? true, source: 'erp', erp_synced_at: now })),
            { onConflict: 'code' },
          ))
        }
        return materials.length
      },
      async upsertBudget(b) {
        const work = must(await service.from('works').select('id').eq('erp_id', b.workErpId).single()) as { id: string }
        const existing = must(await service.from('budgets').select('id').eq('work_id', work.id).eq('version', b.version).maybeSingle()) as { id: string } | null

        let budgetId = existing?.id
        if (!budgetId) {
          must(await service.from('budgets').update({ is_current: false, status: 'superseded' }).eq('work_id', work.id).eq('is_current', true))
          budgetId = (must(await service.from('budgets').insert({ work_id: work.id, version: b.version, erp_id: b.erpId, source: 'erp' }).select('id').single()) as { id: string }).id
        }
        // Linhas preservadas pela chave (QCs vinculados continuam apontando para a mesma linha)
        const { total, count } = await writeBudgetLines(service, budgetId!, b)
        must(await service.from('budgets').update({ is_current: true, status: 'active', description: b.description, base_date: b.baseDate, total_amount: total.toDb(), lines_count: count, erp_synced_at: new Date().toISOString() }).eq('id', budgetId))
        return { budgetId: budgetId!, lines: count }
      },
    },

    // ------------------------------------------------------------------ importação (Excel) — service_role
    budgetWriter: {
      async importBudget(workId, input, meta) {
        for (const part of chunk(input.materials, 500)) {
          must(await service.from('materials').upsert(
            part.map((m) => ({ code: m.code, description: m.description, unit: m.unit })),
            { onConflict: 'code', ignoreDuplicates: false },
          ))
        }
        const last = must(await service.from('budgets').select('version').eq('work_id', workId).order('version', { ascending: false }).limit(1)) as { version: number }[]
        const version = (last[0]?.version ?? 0) + 1
        const budget = must(await service.from('budgets').insert({
          work_id: workId, version, description: `Importado de ${input.fileName}`, status: 'draft', is_current: false, source: meta.source ?? 'excel',
          import_file_name: input.fileName, imported_at: new Date().toISOString(), imported_by: meta.actorId,
        }).select('id').single()) as { id: string }
        const { total, count } = await writeBudgetLines(service, budget.id, { groups: input.groups, activities: input.activities, items: input.lines })
        must(await service.from('budgets').update({ is_current: false, status: 'superseded' }).eq('work_id', workId).eq('is_current', true))
        must(await service.from('budgets').update({ is_current: true, status: 'active', total_amount: total.toDb(), lines_count: count }).eq('id', budget.id))
        if (meta.sheet) {
          must(await service.from('works').update({
            uau_company_code: meta.sheet.company, uau_work_code: meta.sheet.work, uau_budget_number: meta.sheet.budget,
          }).eq('id', workId))
        }
        return { budgetId: budget.id, version, lines: count }
      },
    },
  }
}
