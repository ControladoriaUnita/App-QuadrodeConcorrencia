/**
 * Implementação em memória de todas as portas (mesma semântica dos repositórios Supabase).
 */
import type {
  ApprovalDTO,
  AuxCompositionDTO,
  BudgetLineDTO,
  BudgetVersionDTO,
  CommitmentCategory,
  QcLinkDTO,
  BudgetPackageDTO,
  CompetitionListItemDTO,
  QcItemDTO,
  QcPriceDTO,
  QcReferenceDTO,
  QcSupplierDTO,
  RevisionDTO,
  SupplierDTO,
  WorkDTO,
} from '../../../shared/contracts'
import { Decimal } from '../../../shared/domain/decimal'
import type { Actor } from '../../application/context'
import type { AggregatedInput, CompetitionData, NewLink, Repositories, WorkCommitments } from '../../application/ports'
import type { ErpBudget } from '../erp/erp-provider'
import { uid, type AuditCtx, type MemoryDb, type Row } from './memory-db'
import { assignLineKeys } from '../../../shared/domain/budget/excel-import'
import { addedCommitments } from '../../../shared/domain/planning/links'
import { createMemoryDevAction } from './memory-dev'
import { createMemoryAttachments, createMemoryStorage } from './memory-attachments'
import { createMemoryQuotes } from './memory-quotes'
import { createMemoryBackup } from './memory-backup'
import { createMemoryBudgetMappings, createMemoryIndirect } from './memory-budget-mappings'
import { createMemoryApprovalFlows } from './memory-approval-flows'
import { formatTaxId } from '../../../shared/format'
import { createMemoryOutOfScope } from './memory-out-of-scope'
import { createMemoryContracts } from './memory-contracts'
import { createMemoryMeasurements } from './memory-measurements'
import { createMemoryAgreements } from './memory-agreements'
import { createMemoryStructures } from './memory-structures'
import { createMemoryPayments } from './memory-payments'

type R<T> = T & Row

export function createMemoryRepositories(db: MemoryDb, audit: AuditCtx): Repositories {
  const workOfRevision = (revisionId: string): string | null => {
    const rev = db.get('competition_revisions', revisionId)
    const comp = rev ? db.get('competitions', rev.competitionId as string) : undefined
    return (comp?.workId as string) ?? null
  }

  /** Insumos referência e suas linhas do orçamento */
  const insertReferences = (revisionId: string, refs: AggregatedInput[], scope: { workId: string | null }): string[] => {
    let order = db.find('competition_references', (x) => x.revisionId === revisionId).reduce((m, r) => Math.max(m, r.sortOrder as number), 0)
    return refs.map((r) => {
      const ref = db.insert('competition_references', {
        revisionId, materialId: r.materialId, sortOrder: ++order, code: r.code, description: r.description, unit: r.unit,
      }, audit, scope)
      insertLinks(revisionId, ref.id, r.links, scope)
      return ref.id
    })
  }

  /** Linhas do orçamento de uma referência */
  const insertLinks = (revisionId: string, referenceId: string, links: NewLink[], scope: { workId: string | null }) =>
    links.forEach((l, i) =>
      db.insert('competition_item_links', { revisionId, referenceId, ...l, awardedUnitPrice: null, awardedTotal: null, sortOrder: i }, audit, scope),
    )
  const removeLinksOf = (referenceId: string, scope: { workId: string | null }) => {
    for (const l of db.find('competition_item_links', (x) => x.referenceId === referenceId)) db.remove('competition_item_links', l.id, audit, scope)
  }
  /** Ligações insumo do mapa ↔ referência */
  const insertItemReferences = (revisionId: string, itemId: string, referenceIds: string[], scope: { workId: string | null }) => {
    for (const referenceId of new Set(referenceIds)) db.insert('competition_item_references', { revisionId, itemId, referenceId }, audit, scope)
  }

  /** IP manual (budget_line_planning) de uma linha do orçamento */
  const manualPlanningOf = (budgetId: string, lineKey: string) => db.get('budget_line_planning', `${db.get('budgets', budgetId)?.workId}|${lineKey}`)

  const toWork = (w: Row): WorkDTO => {
    const budget = db.find('budgets', (b) => b.workId === w.id && b.isCurrent === true)[0]
    return {
      id: w.id,
      code: w.code as string,
      name: w.name as string,
      clientName: (w.clientName as string) ?? null,
      city: (w.city as string) ?? null,
      state: (w.state as string) ?? null,
      status: w.status as WorkDTO['status'],
      archivedAt: (w.archivedAt as string) ?? null,
      erpId: (w.erpId as string) ?? null,
      erpSyncedAt: (w.erpSyncedAt as string) ?? null,
      uau: w.uauCompanyCode && w.uauWorkCode
        ? { company: w.uauCompanyCode as string, work: w.uauWorkCode as string, budget: (w.uauBudgetNumber as string) ?? null }
        : null,
      currentBudgetId: budget?.id ?? null,
      currentBudgetTotal: (budget?.totalAmount as string) ?? null,
      currentBudget: budget
        ? {
            id: budget.id,
            version: budget.version as number,
            source: ((budget.source as string) ?? 'erp') as BudgetVersionDTO['source'],
            fileName: (budget.importFileName as string) ?? null,
            importedAt: (budget.importedAt as string) ?? (budget.erpSyncedAt as string) ?? null,
            importedByName: profileRef(budget.importedBy)?.fullName ?? null,
            lines: (budget.linesCount as number) ?? 0,
            total: (budget.totalAmount as string) ?? '0.0000',
          }
        : null,
    }
  }

  const toLine = (l: Row): BudgetLineDTO => {
    const m = db.get('materials', l.materialId as string)!
    const a = db.get('activities', l.activityId as string)
    const manual = manualPlanningOf(l.budgetId as string, l.lineKey as string)
    return {
      id: l.id,
      lineKey: l.lineKey as string,
      activityWbs: (a?.wbs as string) ?? '',
      activityCode: (a?.code as string) ?? null,
      activityDescription: (a?.description as string) ?? '',
      materialId: m.id,
      code: m.code as string,
      description: m.description as string,
      unit: m.unit as string,
      ...(manual
        ? { packageCode: manual.packageCode as string, packageDescription: (manual.packageDescription as string) ?? null, packageManual: true }
        : { packageCode: (l.packageCode as string) ?? null, packageDescription: (l.packageDescription as string) ?? null, packageManual: false }),
      quantity: l.quantity as string,
      unitCost: l.unitCost as string,
      total: l.totalCost as string,
      aux: l.auxCode
        ? {
            code: l.auxCode as string,
            description: (l.auxDescription as string) ?? '',
            unit: (l.auxUnit as string) ?? null,
            coefficient: l.auxCoefficient as string,
            unitCost: l.auxUnitCost as string,
          }
        : null,
    }
  }

  /**
   * Grava EAP/composições/linhas de uma versão do orçamento preservando ids por chave
   * (linhas já vinculadas a QCs nunca são apagadas).
   */
  const writeBudget = (
    budgetId: string,
    groups: { wbs: string; description: string }[],
    activities: { wbs: string; code: string | null; description: string; unit: string | null; quantity: string; unitCost: string }[],
    items: (Omit<ErpBudget['items'][number], 'total'> & { total?: string; sourceRow?: number; aux?: AuxCompositionDTO | null })[],
  ) => {
    const oldGroups = new Map(db.find('budget_items', (x) => x.budgetId === budgetId).map((g) => [g.wbs as string, g.id]))
    const seenGroups = new Set<string>()
    groups.forEach((g, i) => {
      const id = oldGroups.get(g.wbs) ?? uid()
      seenGroups.add(id)
      db.put('budget_items', { id, budgetId, wbs: g.wbs, description: g.description, sortOrder: i })
    })
    for (const [, id] of oldGroups) if (!seenGroups.has(id)) db.t('budget_items').delete(id)
    const oldActs = new Map(db.find('activities', (x) => x.budgetId === budgetId).map((a) => [a.wbs as string, a.id]))
    const actByWbs = new Map<string, string>()
    activities.forEach((a, i) => {
      const id = oldActs.get(a.wbs) ?? uid()
      actByWbs.set(a.wbs, id)
      db.put('activities', { id, budgetId, ...a, sortOrder: i })
    })
    const oldLines = new Map(db.find('activity_items', (x) => x.budgetId === budgetId).map((l) => [l.lineKey as string, l.id]))
    const referenced = new Set(db.all('competition_item_links').map((l) => l.activityItemId as string))
    const seen = new Set<string>()
    let total = Decimal.ZERO
    let count = 0
    assignLineKeys(items).forEach((it, i) => {
      const m = db.find('materials', (x) => x.code === it.materialCode)[0]
      if (!m) return
      const lineTotal = it.total ? Decimal.from(it.total) : Decimal.from(it.quantity).times(it.unitCost).round(4)
      total = total.plus(lineTotal)
      const id = oldLines.get(it.lineKey) ?? uid()
      seen.add(id)
      count++
      db.put('activity_items', {
        id, budgetId, activityId: actByWbs.get(it.activityWbs), materialId: m.id, quantity: it.quantity, unitCost: it.unitCost,
        totalCost: lineTotal.toDb(), packageCode: it.packageCode, packageDescription: it.packageDescription, lineKey: it.lineKey,
        sourceRow: it.sourceRow ?? null, sortOrder: i,
        auxCode: it.aux?.code ?? null, auxDescription: it.aux?.description ?? null, auxUnit: it.aux?.unit ?? null,
        auxCoefficient: it.aux?.coefficient ?? null, auxUnitCost: it.aux?.unitCost ?? null,
      })
    })
    for (const [, id] of oldLines) if (!seen.has(id) && !referenced.has(id)) db.t('activity_items').delete(id)
    return { total, count }
  }

  const toSupplier = (s: Row): SupplierDTO => ({
    id: s.id,
    legalName: s.legalName as string,
    tradeName: (s.tradeName as string) ?? null,
    taxId: s.taxId as string,
    contactName: (s.contactName as string) ?? null,
    phone: (s.phone as string) ?? null,
    email: (s.email as string) ?? null,
    cndValidUntil: (s.cndValidUntil as string) ?? null,
    city: (s.city as string) ?? null,
    state: (s.state as string) ?? null,
    erpId: (s.erpId as string) ?? null,
    isPlaceholder: s.isPlaceholder === true,
  })

  const profileRef = (id: unknown) => {
    if (typeof id !== 'string') return null
    const p = db.get('profiles', id)
    return p ? { id: p.id, fullName: p.fullName as string } : null
  }

  const approvalsFor = (revisionId: string): ApprovalDTO[] =>
    db
      .find('approvals', (a) => a.revisionId === revisionId)
      .sort((a, b) => (a.stepOrder as number) - (b.stepOrder as number))
      .map((a) => ({
        stepOrder: a.stepOrder as number,
        stepName: a.stepName as string,
        roleId: a.roleId as string,
        roleName: (db.get('roles', a.roleId as string)?.name as string) ?? '',
        directorId: (a.directorId as string) ?? null,
        directorName: typeof a.directorId === 'string' ? ((db.get('approval_directors', a.directorId)?.name as string) ?? null) : null,
        directorUserId: typeof a.directorId === 'string' ? ((db.get('approval_directors', a.directorId)?.userId as string) ?? null) : null,
        status: a.status as ApprovalDTO['status'],
        decidedById: (a.decidedBy as string) ?? null,
        decidedByName: profileRef(a.decidedBy)?.fullName ?? null,
        decidedAt: (a.decidedAt as string) ?? null,
        comment: (a.comment as string) ?? null,
      }))

  return {
    backup: createMemoryBackup(db),
    contracts: createMemoryContracts(db, audit),
    attachments: createMemoryAttachments(db, audit),
    storage: createMemoryStorage(),
    budgetMappings: createMemoryBudgetMappings(db),
    indirect: createMemoryIndirect(db),
    outOfScope: createMemoryOutOfScope(db, audit),
    approvalFlows: createMemoryApprovalFlows(db, audit),
    quotes: createMemoryQuotes(db, audit),
    measurements: createMemoryMeasurements(db, audit),
    payments: createMemoryPayments(db, audit),
    agreements: createMemoryAgreements(db, audit),
    structures: createMemoryStructures(db, audit),
    devAction: createMemoryDevAction(db, audit),

    // ------------------------------------------------------------------ identidade
    identity: {
      async loadActor(userId): Promise<Actor | null> {
        const p = db.get('profiles', userId)
        if (!p || p.active === false) return null
        const userRoles = db.find('user_roles', (ur) => ur.userId === userId)
        const roles = userRoles.map((ur) => {
          const role = db.get('roles', ur.roleId as string)!
          return { roleId: role.id, roleKey: role.key as string, roleName: role.name as string, workId: (ur.workId as string) ?? null }
        })
        const permissions = userRoles.flatMap((ur) =>
          db
            .find('role_permissions', (rp) => rp.roleId === ur.roleId)
            .map((rp) => ({ key: db.get('permissions', rp.permissionId as string)!.key as string, workId: (ur.workId as string) ?? null })),
        )
        return { id: p.id, fullName: p.fullName as string, email: (p.email as string) ?? null, roles, permissions }
      },
      async listPeople() {
        return db.all('profiles').map((p) => ({ id: p.id, fullName: p.fullName as string })).sort((a, b) => a.fullName.localeCompare(b.fullName))
      },
      async loadAccess() {
        return {
          users: db.all('profiles').filter((p) => p.active !== false || p.email).map((p) => ({
            id: p.id, fullName: p.fullName as string, email: (p.email as string) ?? null, active: p.active !== false,
            grants: db.find('user_roles', (ur) => ur.userId === p.id).map((ur) => ({ roleId: ur.roleId as string, workId: (ur.workId as string) ?? null })),
          })).sort((a, b) => a.fullName.localeCompare(b.fullName)),
          roles: db.all('roles').map((r) => ({
            id: r.id, key: r.key as string, name: r.name as string,
            permissionIds: db.find('role_permissions', (rp) => rp.roleId === r.id).map((rp) => rp.permissionId as string),
          })).sort((a, b) => a.name.localeCompare(b.name)),
          permissions: db.all('permissions').map((p) => ({ id: p.id, key: p.key as string, description: p.description as string })),
        }
      },
      async saveUserAccess(userId, input, actorId) {
        db.update('profiles', userId, { fullName: input.fullName, active: input.active }, audit)
        const current = db.find('user_roles', (ur) => ur.userId === userId)
        const same = (ur: Record<string, unknown>, g: { roleId: string; workId: string | null }) => ur.roleId === g.roleId && (ur.workId ?? null) === g.workId
        for (const g of input.grants) if (!current.some((ur) => same(ur, g))) db.insert('user_roles', { userId, ...g, grantedBy: actorId }, audit)
        for (const ur of current) if (!input.grants.some((g) => same(ur, g))) db.remove('user_roles', ur.id, audit)
      },
      async deleteUser(userId) {
        for (const ur of db.find('user_roles', (r) => r.userId === userId)) db.remove('user_roles', ur.id, audit)
        db.update('profiles', userId, { active: false, email: null }, audit)
      },
      async createRole(key, name, permissionIds) {
        const { id } = db.insert('roles', { key, name, description: null }, audit)
        for (const permissionId of permissionIds) db.insert('role_permissions', { roleId: id, permissionId }, audit)
        return id
      },
      async saveRolePermissions(roleId, permissionIds) {
        const current = db.find('role_permissions', (rp) => rp.roleId === roleId)
        for (const permissionId of permissionIds) if (!current.some((rp) => rp.permissionId === permissionId)) db.insert('role_permissions', { roleId, permissionId }, audit)
        for (const rp of current) if (!permissionIds.includes(rp.permissionId as string)) db.remove('role_permissions', rp.id, audit)
      },
    },

    // ------------------------------------------------------------------ cadastros
    catalog: {
      async listWorks() {
        return db.all('works').map(toWork).sort((a, b) => a.code.localeCompare(b.code))
      },
      async createWork(input, actorId, origin) {
        if (db.find('works', (w) => w.code === input.code).length) throw new Error('duplicate key value violates unique constraint "works_code_key"')
        const row = db.insert('works', {
          erpId: origin?.erpId ?? null, code: input.code, name: input.name, clientName: input.clientName ?? null, city: input.city ?? null,
          state: input.state ?? null, costCenter: input.costCenter ?? null, status: input.status, startedOn: input.startedOn ?? null,
          finishedOn: input.finishedOn ?? null, source: origin ? 'erp' : 'manual', erpSyncedAt: origin ? new Date().toISOString() : null, createdBy: actorId,
          uauCompanyCode: origin?.uau.company ?? null, uauWorkCode: origin?.uau.work ?? null,
          uauBudgetNumber: origin?.uau.budget ?? null,
        }, audit)
        return row.id
      },
      async getWork(id) {
        const w = db.get('works', id)
        return w ? toWork(w) : null
      },
      async listSuppliers(search) {
        const q = search?.toLowerCase().trim()
        return db
          .all('suppliers')
          .filter((s) => s.active !== false)
          .map(toSupplier)
          .filter((s) => !q || `${s.legalName} ${s.tradeName ?? ''} ${s.taxId}`.toLowerCase().includes(q))
          .sort((a, b) => Number(!!b.isPlaceholder) - Number(!!a.isPlaceholder) || a.legalName.localeCompare(b.legalName))
      },
      async getSupplier(id) {
        const s = db.get('suppliers', id)
        return s ? toSupplier(s) : null
      },
      async listSuppliersByErpId(erpIds) {
        return db.find('suppliers', (s) => erpIds.includes(s.erpId as string)).map(toSupplier)
      },
      async ensureSupplierByTaxId(taxId, email) {
        const found = db.find('suppliers', (s) => s.taxId === taxId)[0]
        if (found) return toSupplier(found)
        const now = new Date().toISOString()
        return toSupplier(
          db.insert('suppliers', { erpId: null, legalName: formatTaxId(taxId), tradeName: null, taxId, email, active: true, isPlaceholder: false, source: 'manual', createdAt: now, updatedAt: now }, audit),
        )
      },
      async listContractTypes() {
        return db.all('contract_types').map((c) => ({ id: c.id, code: c.code as string, name: c.name as string, directBilling: c.directBilling === true })).sort((a, b) => a.code.localeCompare(b.code))
      },
      async listPackages(budgetId) {
        const map = new Map<string, BudgetPackageDTO & { _t: Decimal }>()
        for (const ai of db.find('activity_items', (a) => a.budgetId === budgetId && !!a.packageCode)) {
          const k = ai.packageCode as string
          const e = map.get(k) ?? { packageCode: k, description: (ai.packageDescription as string) ?? k, total: '0', inputs: 0, _t: Decimal.ZERO }
          e._t = e._t.plus(ai.totalCost as string)
          e.inputs++
          map.set(k, e)
        }
        return [...map.values()]
          .map(({ _t, ...p }) => ({ ...p, total: _t.toDb() }))
          .sort((a, b) => a.packageCode.localeCompare(b.packageCode))
      },
      async listBudgetLines(budgetId, packages) {
        return db
          .find('activity_items', (a) => a.budgetId === budgetId && (!packages || packages.includes(a.packageCode as string)))
          .sort((a, b) => ((a.sortOrder as number) ?? 0) - ((b.sortOrder as number) ?? 0))
          .map(toLine)
      },
      async getBudgetStructure(budgetId) {
        const bySort = (a: Row, b: Row) => ((a.sortOrder as number) ?? 0) - ((b.sortOrder as number) ?? 0)
        const workId = db.get('budgets', budgetId)?.workId as string
        const nameOf = (wbs: string) => db.get('budget_group_names', `${workId}|${wbs}`)?.description as string | undefined
        return {
          budgetId,
          groups: db.find('budget_items', (g) => g.budgetId === budgetId).sort(bySort).map((g) => {
            const name = nameOf(g.wbs as string)
            return { wbs: g.wbs as string, description: name ?? (g.description as string), renamed: !!name }
          }),
          activities: db
            .find('activities', (a) => a.budgetId === budgetId)
            .sort(bySort)
            .map((a) => ({
              wbs: a.wbs as string,
              code: (a.code as string) ?? null,
              description: a.description as string,
              unit: (a.unit as string) ?? null,
              quantity: Decimal.from(a.quantity as string).toDb(),
              unitCost: Decimal.from(a.unitCost as string).toDb(),
              total: Decimal.from(a.quantity as string).times(a.unitCost as string).round(4).toDb(),
            })),
        }
      },
      async getBudgetLines(ids, workId) {
        return ids
          .map((id) => db.get('activity_items', id))
          .filter((x): x is Row => !!x && db.get('budgets', x.budgetId as string)?.workId === workId)
          .map(toLine)
      },
      async setWorkArchived(id, archived, actorId) {
        db.update('works', id, archived ? { archivedAt: new Date().toISOString(), archivedBy: actorId } : { archivedAt: null, archivedBy: null }, audit, { workId: id })
      },
      async purgeWork(id, actorId, opts) {
        // Como qc_purge_work: sem as travas de revisão congelada/contrato e com um registro único
        const work = db.get('works', id)
        if (!work) throw new Error(`QC_WORK_NOT_FOUND: obra ${id} não encontrada`)
        const comps = new Set(db.find('competitions', (c) => c.workId === id).map((c) => c.id))
        const contracts = new Set(db.find('contract_requests', (c) => comps.has(c.competitionId as string)).map((c) => c.id))
        db.log(audit, opts.keepWork ? 'competitions' : 'works', id, 'delete', null, { workCode: work.code, keepWork: opts.keepWork, competitions: comps.size, contracts: contracts.size }, null, null, id)

        const revisions = new Set(db.find('competition_revisions', (r) => comps.has(r.competitionId as string)).map((r) => r.id))
        const contractItems = new Set(db.find('contract_request_items', (i) => contracts.has(i.contractRequestId as string)).map((i) => i.id))
        const addenda = new Set(db.find('contract_addenda', (a) => contracts.has(a.contractRequestId as string)).map((a) => a.id))
        const budgets = new Set(opts.keepWork ? [] : db.find('budgets', (b) => b.workId === id).map((b) => b.id))
        const gone = (r: Row, table: string) =>
          (table === 'competitions' && comps.has(r.id)) ||
          (table === 'contract_requests' && contracts.has(r.id)) ||
          (table === 'attachments' && r.workId === id) ||
          revisions.has(r.revisionId as string) ||
          (table === 'competition_revisions' && revisions.has(r.id)) ||
          contracts.has(r.contractRequestId as string) ||
          contractItems.has(r.contractRequestItemId as string) ||
          addenda.has(r.addendumId as string) ||
          (table === 'contract_addenda' && addenda.has(r.id)) ||
          budgets.has(r.budgetId as string) ||
          (!opts.keepWork && (r.workId === id || (table === 'budgets' && budgets.has(r.id)) || ((table === 'works' || table === 'work_indirect_costs') && r.id === id)))
        for (const [table, rows] of db.tables) for (const r of [...rows.values()]) if (gone(r, table)) rows.delete(r.id)
        void actorId
        return { competitions: comps.size, contracts: contracts.size }
      },
      async findMaterialIdByCode(code) {
        return db.find('materials', (m) => m.code === code)[0]?.id ?? null
      },
      async materialDescriptions(codes) {
        return new Map(db.find('materials', (m) => codes.includes(m.code as string)).map((m) => [m.code as string, m.description as string]))
      },
      async listMaterials(q) {
        const terms = (q.search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
        const all = db
          .all('materials')
          .filter((m) => (q.type === 'im-is' ? /^I[MS]/i.test(String(m.code)) : String(m.code).startsWith('IP') === (q.type === 'ip')))
          .filter((m) => terms.every((t) => `${m.code} ${m.description}`.toLowerCase().includes(t)))
          .sort((a, b) => String(a.code).localeCompare(String(b.code)))
        const syncedAt = db.all('materials').map((m) => m.erpSyncedAt as string | undefined).filter(Boolean).sort().at(-1) ?? null
        return {
          total: all.length,
          syncedAt,
          items: all.slice(q.offset, q.offset + q.limit).map((m) => ({ code: m.code as string, description: m.description as string, unit: m.unit as string, active: m.active !== false })),
        }
      },
      async setBudgetGroupName(workId, wbs, description) {
        const budget = db.find('budgets', (b) => b.workId === workId && b.isCurrent === true)[0]
        if (!budget || !db.find('budget_items', (g) => g.budgetId === budget.id && g.wbs === wbs).length) return false
        const key = `${workId}|${wbs}`
        if (description) db.put('budget_group_names', { id: key, workId, wbs, description })
        else db.t('budget_group_names').delete(key)
        return true
      },
      async setLinePlanning(workId, lineKeys, planning) {
        const budget = db.find('budgets', (b) => b.workId === workId && b.isCurrent === true)[0]
        const wanted = new Set(lineKeys)
        const lines = budget ? db.find('activity_items', (a) => a.budgetId === budget.id && wanted.has(a.lineKey as string)) : []
        if (lines.length < wanted.size) return null
        return lines.map((line) => {
          const lineKey = line.lineKey as string
          const key = `${workId}|${lineKey}`
          if (planning) db.put('budget_line_planning', { id: key, workId, lineKey, packageCode: planning.code, packageDescription: planning.description })
          else db.t('budget_line_planning').delete(key)
          return { lineKey, ...(planning ?? { code: (line.packageCode as string) ?? null, description: (line.packageDescription as string) ?? null }) }
        })
      },
    },

    // ------------------------------------------------------------------ concorrências
    competitions: {
      async list(filter) {
        return db
          .all('competitions')
          .filter((c) => (!filter.workId || c.workId === filter.workId) && (!filter.status || c.status === filter.status))
          .map<CompetitionListItemDTO>((c) => {
            const rev = db.get('competition_revisions', c.currentRevisionId as string)!
            const work = db.get('works', c.workId as string)!
            const sups = db.find('competition_suppliers', (s) => s.revisionId === rev.id)
            const winner = sups.find((s) => s.supplierId === rev.winnerSupplierId)
            const best = db.find('best_conditions', (b) => b.revisionId === rev.id)
            return {
              id: c.id,
              code: c.code as string,
              title: c.title as string,
              workId: work.id,
              workCode: work.code as string,
              workName: work.name as string,
              status: c.status as CompetitionListItemDTO['status'],
              packageCode: (c.packageCode as string) ?? null,
              requestedOn: c.requestedOn as string,
              revisionNumber: rev.number as number,
              revisionStatus: rev.status as CompetitionListItemDTO['revisionStatus'],
              budgetAmount: rev.budgetAmount as string,
              winnerTotal: (winner?.proposalTotal as string) ?? null,
              bestMixTotal: best.length ? Decimal.sum(best.map((b) => (b.totalPrice as string) ?? '0')).toDb() : null,
              suppliersCount: sups.length,
              updatedAt: (rev.updatedAt as string) > (c.updatedAt as string) ? (rev.updatedAt as string) : (c.updatedAt as string),
            }
          })
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      },

      async nextCode(workId) {
        const n = db.find('competitions', (c) => c.workId === workId).length + 1
        return `QC-${String(n).padStart(4, '0')}`
      },

      async create(data, actorId) {
        const competitionId = uid()
        const revisionId = uid()
        const scope = { workId: data.workId }
        db.insert('competitions', {
          id: competitionId, workId: data.workId, budgetId: data.budgetId, code: data.code, title: data.title,
          description: data.description, status: 'open', packageCode: data.packageCode, requestedOn: data.requestedOn,
          currentRevisionId: revisionId, engineeringOwnerId: null, procurementOwnerId: data.procurementOwnerId, createdBy: actorId,
          requestKind: data.requestKind, origin: data.origin, directorId: data.directorId,
          contractSupplierIds: data.contractSupplierIds,
        }, audit, scope)
        db.insert('competition_revisions', {
          id: revisionId, competitionId, number: 0, status: 'draft', reason: null, serviceStartOn: null, serviceEndOn: null,
          budgetAmount: data.budgetAmount, budgetUsedAmount: '0.0000', budgetAdjustmentAmount: '0.0000',
          engineeringNotes: null, procurementNotes: null, contractTypeId: null, winnerSupplierId: null, winnerJustification: null,
          submittedAt: null, decidedAt: null, frozenAt: null, snapshot: null, snapshotHash: null, createdBy: actorId,
        }, audit, scope)
        const referenceIds = insertReferences(revisionId, data.references, scope)
        return { competitionId, revisionId, referenceIds }
      },

      async getData(competitionId, revisionId): Promise<CompetitionData | null> {
        const c = db.get('competitions', competitionId)
        if (!c) return null
        const revId = revisionId ?? (c.currentRevisionId as string)
        const rev = db.get<R<RevisionDTO & { competitionId: string }>>('competition_revisions', revId)
        if (!rev || rev.competitionId !== competitionId) return null
        const work = db.get('works', c.workId as string)!
        const itemRefs = db.find('competition_item_references', (x) => x.revisionId === revId)
        const items = db
          .find<R<QcItemDTO & { revisionId: string }>>('competition_items', (i) => i.revisionId === revId)
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map(({ revisionId: _r, createdAt: _c, updatedAt: _u, ...i }) => ({
            ...i,
            origin: i.origin ?? 'reference',
            planningCode: i.planningCode ?? null,
            planningDescription: i.planningDescription ?? null,
            chosenSupplierId: i.chosenSupplierId ?? null,
            outOfScopeQuantity: i.outOfScopeQuantity ?? null,
            referenceIds: itemRefs.filter((x) => x.itemId === i.id).map((x) => x.referenceId as string),
          }) as QcItemDTO)
        const references = db
          .find<R<QcReferenceDTO & { revisionId: string }>>('competition_references', (x) => x.revisionId === revId)
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map(({ revisionId: _r, createdAt: _c, updatedAt: _u, ...x }) => x as QcReferenceDTO)
        const suppliers = db
          .find<R<QcSupplierDTO & { revisionId: string }>>('competition_suppliers', (s) => s.revisionId === revId)
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map(({ revisionId: _r, createdAt: _c, updatedAt: _u, proposalTotal: _p, ...s }) => ({
            ...s,
            isPlaceholder: db.get('suppliers', s.supplierId)?.isPlaceholder === true,
            outsideErp: db.get('suppliers', s.supplierId)?.isPlaceholder !== true && !db.get('suppliers', s.supplierId)?.erpId,
          }) as QcSupplierDTO)
        const prices = db
          .find('prices', (p) => p.revisionId === revId)
          .map<QcPriceDTO>((p) => ({
            competitionSupplierId: p.competitionSupplierId as string,
            itemId: p.itemId as string,
            unitPrice: (p.unitPrice as string) ?? null,
            notes: (p.notes as string) ?? null,
            unavailable: p.unavailable === true,
          }))
        const overrides = db
          .find('best_conditions', (b) => b.revisionId === revId && b.isOverride === true)
          .map((b) => ({ itemId: b.itemId as string, competitionSupplierId: b.competitionSupplierId as string, reason: b.overrideReason as string }))
        const revisions = db
          .find<R<RevisionDTO & { competitionId: string }>>('competition_revisions', (r) => r.competitionId === competitionId)
          .sort((a, b) => a.number - b.number)
          .map((r) => ({ id: r.id, number: r.number, status: r.status, decidedAt: r.decidedAt, createdAt: r.createdAt as string, reason: r.reason }))

        const { competitionId: _cid, snapshot: _s, updatedAt: _u, createdBy: _cb, ...revision } = rev as Row & RevisionDTO
        return {
          competition: {
            id: c.id,
            code: c.code as string,
            title: c.title as string,
            description: (c.description as string) ?? null,
            status: c.status as CompetitionData['competition']['status'],
            packageCode: (c.packageCode as string) ?? null,
            requestedOn: c.requestedOn as string,
            workId: work.id,
            workCode: work.code as string,
            workName: work.name as string,
            budgetId: c.budgetId as string,
            engineeringOwner: profileRef(c.engineeringOwnerId),
            procurementOwner: profileRef(c.procurementOwnerId),
            engineeringOwnerName: (c.engineeringOwnerName as string) ?? profileRef(c.engineeringOwnerId)?.fullName ?? null,
            procurementOwnerName: (c.procurementOwnerName as string) ?? profileRef(c.procurementOwnerId)?.fullName ?? null,
            requestKind: (c.requestKind as CompetitionData['competition']['requestKind']) ?? null,
            origin: (c.origin as CompetitionData['competition']['origin']) ?? null,
            directorId: (c.directorId as string) ?? null,
            directorName: typeof c.directorId === 'string' ? ((db.get('approval_directors', c.directorId)?.name as string) ?? null) : null,
            contractSuppliers: ((c.contractSupplierIds as string[]) ?? []).flatMap((id) => {
              const s = db.get('suppliers', id)
              return s ? [{ id, name: (s.tradeName as string) || (s.legalName as string) }] : []
            }),
          },
          revision: revision as unknown as RevisionDTO,
          revisions,
          items,
          references,
          suppliers,
          prices,
          overrides,
          approvals: approvalsFor(revId),
          links: db
            .find('competition_item_links', (l) => l.revisionId === revId)
            .sort((a, b) => (a.sortOrder as number) - (b.sortOrder as number))
            .map<QcLinkDTO>((l) => ({
              id: l.id,
              referenceId: l.referenceId as string,
              activityItemId: (l.activityItemId as string) ?? null,
              lineKey: (l.lineKey as string) ?? null,
              materialId: l.materialId as string,
              packageCode: (l.packageCode as string) ?? null,
              packageDescription: (l.packageDescription as string) ?? null,
              quantity: l.quantity as string,
              share: (l.share as string) ?? '1.000000',
              budgetValue: (l.budgetValue as string) ?? Decimal.from(l.quantity as string).times(l.budgetUnitCost as string).round(4).toDb(),
              budgetUnitCost: l.budgetUnitCost as string,
              awardedUnitPrice: (l.awardedUnitPrice as string) ?? null,
              awardedTotal: (l.awardedTotal as string) ?? null,
            })),
          contractTypes: db.all('contract_types').map((t) => ({ id: t.id, code: t.code as string, name: t.name as string })).sort((a, b) => a.code.localeCompare(b.code)),
          people: db.all('profiles').map((p) => ({ id: p.id, fullName: p.fullName as string })),
        }
      },

      async getRevisionRef(revisionId) {
        const r = db.get('competition_revisions', revisionId)
        if (!r) return null
        return {
          competitionId: r.competitionId as string,
          workId: workOfRevision(revisionId)!,
          status: r.status as RevisionDTO['status'],
          number: r.number as number,
          frozenAt: (r.frozenAt as string) ?? null,
        }
      },

      async updateCompetition(id, patch) {
        const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))
        if (Object.keys(clean).length) db.update('competitions', id, clean, audit, { workId: db.get('competitions', id)?.workId as string })
      },

      async updateRevision(revisionId, patch) {
        db.update('competition_revisions', revisionId, patch, audit, { workId: workOfRevision(revisionId) })
      },

      async updateItem(itemId, patch) {
        const item = db.get('competition_items', itemId)
        if (!item) throw new Error('Item não encontrado')
        db.update('competition_items', itemId, patch, audit, { workId: workOfRevision(item.revisionId as string) })
      },

      async addSupplier(revisionId, s, sortOrder) {
        const row = db.insert('competition_suppliers', {
          revisionId, supplierId: s.id, sortOrder, status: 'invited', legalName: s.legalName, tradeName: s.tradeName,
          taxId: s.taxId, contactName: s.contactName, phone: s.phone, email: s.email, cndValidUntil: s.cndValidUntil,
          deliveryTerms: null, paymentTerms: null, readjustmentTerms: null, notes: null, strengths: null, weaknesses: null,
          proposalRef: null, proposalReceivedOn: null, proposalValidUntil: null, proposalTotal: '0.0000',
        }, audit, { workId: workOfRevision(revisionId) })
        return row.id
      },

      async updateSupplier(id, patch) {
        const s = db.get('competition_suppliers', id)!
        db.update('competition_suppliers', id, patch, audit, { workId: workOfRevision(s.revisionId as string) })
      },

      async removeSupplier(id) {
        const s = db.get('competition_suppliers', id)
        if (!s) return
        const workId = workOfRevision(s.revisionId as string)
        for (const p of db.find('prices', (p) => p.competitionSupplierId === id)) db.remove('prices', p.id, audit, { workId })
        // Como o "on delete set null" do banco: os insumos escolhidos com ele ficam sem escolha
        for (const i of db.find('competition_items', (i) => i.chosenSupplierId === id)) db.update('competition_items', i.id, { chosenSupplierId: null }, audit, { workId })
        db.remove('competition_suppliers', id, audit, { workId })
      },

      async supplierIds(ids) {
        return new Map(db.find('competition_suppliers', (s) => ids.includes(s.id)).map((s) => [s.id, s.supplierId as string]))
      },

      async upsertPrices(revisionId, prices) {
        const workId = workOfRevision(revisionId)
        for (const p of prices) {
          const existing = db.find('prices', (x) => x.competitionSupplierId === p.competitionSupplierId && x.itemId === p.itemId)[0]
          const patch: Record<string, unknown> = { unitPrice: p.unitPrice }
          if (p.notes !== undefined) patch.notes = p.notes
          // Preço digitado tira o "Não possuo" (como o check do banco: não possuo ⇒ sem preço)
          const unavailable = p.unavailable ?? (p.unitPrice !== null ? false : undefined)
          if (unavailable !== undefined) patch.unavailable = unavailable
          if (existing) db.update('prices', existing.id, patch, audit, { workId })
          else db.insert('prices', { revisionId, competitionSupplierId: p.competitionSupplierId, itemId: p.itemId, unitPrice: p.unitPrice, totalPrice: null, notes: p.notes ?? null, unavailable: unavailable ?? false }, audit, { workId })
        }
      },

      async persistComputed(revisionId, computed) {
        // Valores derivados: gravados sem trilha campo a campo para não poluir a auditoria
        if (db.get('competition_revisions', revisionId)?.frozenAt) throw new Error('QC_REVISION_FROZEN')
        for (const t of computed.priceTotals) {
          const p = db.find('prices', (x) => x.competitionSupplierId === t.competitionSupplierId && x.itemId === t.itemId)[0]
          if (p) db.put('prices', { ...p, totalPrice: t.totalPrice })
        }
        for (const t of computed.proposalTotals) {
          const s = db.get('competition_suppliers', t.competitionSupplierId)
          if (s) db.put('competition_suppliers', { ...s, proposalTotal: t.total })
        }
        for (const b of db.find('best_conditions', (x) => x.revisionId === revisionId)) db.t('best_conditions').delete(b.id)
        for (const b of computed.best) db.put('best_conditions', { id: uid(), revisionId, ...b, computedAt: new Date().toISOString() })
        if (computed.awardedTotal !== undefined) {
          db.put('competition_revisions', { ...db.get('competition_revisions', revisionId)!, awardedTotal: computed.awardedTotal })
        }
        for (const v of computed.linkValues ?? []) {
          const l = db.get('competition_item_links', v.linkId)
          if (l) db.put('competition_item_links', { ...l, awardedUnitPrice: v.awardedUnitPrice, awardedTotal: v.awardedTotal })
        }
      },

      async addReferences(revisionId, references) {
        return insertReferences(revisionId, references, { workId: workOfRevision(revisionId) })
      },

      async removeReference(referenceId) {
        const ref = db.get('competition_references', referenceId)
        if (!ref) return
        const workId = workOfRevision(ref.revisionId as string)
        removeLinksOf(referenceId, { workId })
        for (const x of db.find('competition_item_references', (x) => x.referenceId === referenceId)) db.remove('competition_item_references', x.id, audit, { workId })
        db.remove('competition_references', referenceId, audit, { workId })
      },

      async setReferenceLinks(revisionId, referenceId, links) {
        const workId = workOfRevision(revisionId)
        removeLinksOf(referenceId, { workId })
        insertLinks(revisionId, referenceId, links, { workId })
      },

      async addItems(revisionId, items) {
        const workId = workOfRevision(revisionId)
        let order = db.find('competition_items', (x) => x.revisionId === revisionId).reduce((m, i) => Math.max(m, i.sortOrder as number), 0)
        return items.map((i) => {
          const { referenceIds, ...rest } = i
          const item = db.insert('competition_items', {
            revisionId, ...rest, sortOrder: ++order,
            scopeDescription: null, contractNotes: null, pctMaterial: '0', pctEquipment: '0', pctRetention: '0',
          }, audit, { workId })
          insertItemReferences(revisionId, item.id, referenceIds, { workId })
          return item.id
        })
      },

      async setItemReferences(revisionId, itemId, referenceIds) {
        const workId = workOfRevision(revisionId)
        for (const x of db.find('competition_item_references', (x) => x.itemId === itemId)) db.remove('competition_item_references', x.id, audit, { workId })
        insertItemReferences(revisionId, itemId, referenceIds, { workId })
      },

      async setDraftLinksPlanning(workId, lines) {
        const byKey = new Map(lines.map((l) => [l.lineKey, l]))
        const drafts = new Set(db.find('competition_revisions', (r) => r.status === 'draft' && !r.frozenAt && workOfRevision(r.id) === workId).map((r) => r.id))
        for (const l of db.find('competition_item_links', (x) => drafts.has(x.revisionId as string) && byKey.has(x.lineKey as string))) {
          const planning = byKey.get(l.lineKey as string)!
          db.update('competition_item_links', l.id, { packageCode: planning.code, packageDescription: planning.description }, audit, { workId })
        }
      },

      async removeItem(itemId) {
        const item = db.get('competition_items', itemId)
        if (!item) return
        const workId = workOfRevision(item.revisionId as string)
        for (const p of db.find('prices', (x) => x.itemId === itemId)) db.remove('prices', p.id, audit, { workId })
        for (const x of db.find('competition_item_references', (x) => x.itemId === itemId)) db.remove('competition_item_references', x.id, audit, { workId })
        for (const b of db.find('best_conditions', (x) => x.itemId === itemId)) db.t('best_conditions').delete(b.id)
        db.remove('competition_items', itemId, audit, { workId })
      },

      async workCommitments(workId): Promise<WorkCommitments> {
        const result: WorkCommitments = { competitions: [], links: [] }
        for (const c of db.find('competitions', (x) => x.workId === workId && x.status !== 'cancelled')) {
          const revs = db.find('competition_revisions', (r) => r.competitionId === c.id)
          const approved = revs
            .filter((r) => (r.status === 'approved' || r.status === 'superseded') && r.frozenAt)
            .sort((a, b) => Number(b.status === 'approved') - Number(a.status === 'approved') || (b.number as number) - (a.number as number))[0]
          const eff = approved ?? db.get('competition_revisions', c.currentRevisionId as string)!
          const category: CommitmentCategory =
            eff.status === 'approved' || eff.status === 'superseded' ? 'contracted' : eff.status === 'in_approval' ? 'in_approval' : 'quoting'
          result.competitions.push({
            competitionId: c.id, revisionId: eff.id, revisionNumber: eff.number as number, category,
            awardedTotal: (eff.awardedTotal as string) ?? '0.0000',
          })
          const agg = new Map<string, { q: Decimal; a: Decimal; s: Decimal; v: Decimal; packageCode: string | null; materialId: string; lineKey: string | null }>()
          for (const l of db.find('competition_item_links', (x) => x.revisionId === eff.id)) {
            const k = `${l.packageCode}::${l.materialId}::${l.lineKey}`
            const e = agg.get(k) ?? { q: Decimal.ZERO, a: Decimal.ZERO, s: Decimal.ZERO, v: Decimal.ZERO, packageCode: (l.packageCode as string) ?? null, materialId: l.materialId as string, lineKey: (l.lineKey as string) ?? null }
            e.q = e.q.plus(l.quantity as string)
            e.a = e.a.plus((l.awardedTotal as string) ?? '0')
            e.s = e.s.plus((l.share as string) ?? '1')
            e.v = e.v.plus((l.budgetValue as string) ?? Decimal.from(l.quantity as string).times(l.budgetUnitCost as string).round(4))
            agg.set(k, e)
          }
          const own = [...agg.values()].map((e) => ({ competitionId: c.id, category, packageCode: e.packageCode, materialId: e.materialId, lineKey: e.lineKey, quantity: e.q.toDb(), share: e.s.toFixed(6), budgetValue: e.v.toDb(), amount: e.a.toDb() }))
          result.links.push(...own)
          const open = revs.find((r) => r.id === c.currentRevisionId && r.id !== eff.id && (r.status === 'draft' || r.status === 'in_approval'))
          if (open) {
            const links = db.find('competition_item_links', (x) => x.revisionId === open.id).map((l) => ({
              competitionId: c.id, packageCode: (l.packageCode as string) ?? null, materialId: l.materialId as string, lineKey: (l.lineKey as string) ?? null,
              quantity: l.quantity as string, share: (l.share as string) ?? '1',
              budgetValue: (l.budgetValue as string) ?? Decimal.from(l.quantity as string).times(l.budgetUnitCost as string).round(4).toDb(),
            }))
            result.links.push(...addedCommitments(own, links, open.status === 'draft' ? 'quoting' : 'in_approval'))
          }
        }
        return result
      },

      async cloneRevision(revisionId, reason) {
        const src = db.get('competition_revisions', revisionId)!
        const competitionId = src.competitionId as string
        const workId = workOfRevision(revisionId)
        const number = Math.max(...db.find('competition_revisions', (r) => r.competitionId === competitionId).map((r) => r.number as number)) + 1
        const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = src
        const newRev = db.insert('competition_revisions', {
          ...rest, number, status: 'draft', reason, submittedAt: null, decidedAt: null, frozenAt: null, snapshot: null,
          snapshotHash: null, basedOnRevisionId: revisionId, createdBy: audit.actorId,
        }, audit, { workId })
        const itemMap = new Map<string, string>()
        for (const i of db.find('competition_items', (x) => x.revisionId === revisionId)) {
          const { id, createdAt: _a, updatedAt: _b, ...r } = i
          itemMap.set(id, db.insert('competition_items', { ...r, revisionId: newRev.id }, audit, { workId }).id)
        }
        const supMap = new Map<string, string>()
        for (const s of db.find('competition_suppliers', (x) => x.revisionId === revisionId)) {
          const { id, createdAt: _a, updatedAt: _b, ...r } = s
          supMap.set(id, db.insert('competition_suppliers', { ...r, revisionId: newRev.id }, audit, { workId }).id)
        }
        // A escolha de cada insumo acompanha o fornecedor copiado
        for (const [oldId, newId] of itemMap) {
          const chosen = db.get('competition_items', oldId)?.chosenSupplierId as string | undefined
          if (chosen) db.update('competition_items', newId, { chosenSupplierId: supMap.get(chosen) ?? null }, audit, { workId })
        }
        for (const p of db.find('prices', (x) => x.revisionId === revisionId)) {
          const { id: _id, createdAt: _a, updatedAt: _b, ...r } = p
          db.insert('prices', { ...r, revisionId: newRev.id, itemId: itemMap.get(p.itemId as string), competitionSupplierId: supMap.get(p.competitionSupplierId as string) }, audit, { workId })
        }
        const refMap = new Map<string, string>()
        for (const x of db.find('competition_references', (x) => x.revisionId === revisionId)) {
          const { id, createdAt: _a, updatedAt: _b, ...r } = x
          refMap.set(id, db.insert('competition_references', { ...r, revisionId: newRev.id }, audit, { workId }).id)
        }
        for (const l of db.find('competition_item_links', (x) => x.revisionId === revisionId)) {
          const { id: _id, createdAt: _a, updatedAt: _b, ...r } = l
          db.insert('competition_item_links', { ...r, revisionId: newRev.id, referenceId: refMap.get(l.referenceId as string) }, audit, { workId })
        }
        for (const x of db.find('competition_item_references', (x) => x.revisionId === revisionId)) {
          db.insert('competition_item_references', { revisionId: newRev.id, itemId: itemMap.get(x.itemId as string), referenceId: refMap.get(x.referenceId as string) }, audit, { workId })
        }
        db.update('competitions', competitionId, { currentRevisionId: newRev.id, status: 'open' }, audit, { workId })
        return newRev.id
      },

      async setRevisionStatus(revisionId, change) {
        const patch = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined))
        db.update('competition_revisions', revisionId, patch, audit, { workId: workOfRevision(revisionId) })
      },
      async followerIds(id) {
        const c = db.get('competitions', id)
        const contracts = db.find('contract_requests', (r) => r.competitionId === id)
        const addenda = db.find('contract_addenda', (a) => contracts.some((r) => r.id === a.contractRequestId))
        const rows = [...db.find('competition_revisions', (r) => r.competitionId === id), ...contracts, ...addenda]
        return [...new Set([c?.createdBy, c?.engineeringOwnerId, c?.procurementOwnerId, ...rows.flatMap((r) => [r.createdBy, r.submittedBy])].filter((x) => typeof x === 'string'))]
      },
    },

    // ------------------------------------------------------------------ aprovações
    approvals: {
      async listSteps() {
        return db
          .all('approval_steps')
          .map((s) => ({
            stepOrder: s.stepOrder as number,
            name: s.name as string,
            roleId: s.roleId as string,
            minAmount: s.minAmount ? Decimal.from(s.minAmount as string) : null,
            active: s.active !== false,
          }))
          .sort((a, b) => a.stepOrder - b.stepOrder)
      },
      async listForRevision(revisionId) {
        return approvalsFor(revisionId)
      },
      async createPlan(revisionId, plan) {
        const workId = workOfRevision(revisionId)
        for (const a of db.find('approvals', (x) => x.revisionId === revisionId)) db.remove('approvals', a.id, audit, { workId })
        for (const step of plan) db.insert('approvals', { revisionId, ...step }, audit, { workId })
      },
      async saveDecision(revisionId, step) {
        const row = db.find('approvals', (a) => a.revisionId === revisionId && a.stepOrder === step.stepOrder)[0]!
        db.update('approvals', row.id, { status: step.status, decidedBy: step.decidedBy, decidedAt: step.decidedAt, comment: step.comment }, audit, { workId: workOfRevision(revisionId) })
      },
    },

    // ------------------------------------------------------------------ auditoria
    audit: {
      async listForCompetition(competitionId, limit = 300) {
        const revs = new Set(db.find('competition_revisions', (r) => r.competitionId === competitionId).map((r) => r.id))
        const supIds = new Set(db.find('competition_suppliers', (s) => revs.has(s.revisionId as string)).map((s) => s.id))
        return db.auditLogs
          .filter((l) => (l.revisionId && revs.has(l.revisionId)) || l.entityId === competitionId || (l.entityId && supIds.has(l.entityId)))
          .slice(-limit)
          .reverse()
          .map((l) => ({ ...l, userName: profileRef(l.userId)?.fullName ?? null }))
      },
      async recordEvent(e) {
        db.log(audit, e.entity, e.entityId, 'update', e.field, e.oldValue, e.newValue, e.revisionId ?? null, e.workId ?? null)
      },
    },

    // ------------------------------------------------------------------ integração
    integrationLogs: {
      async start(entry) {
        const id = uid()
        db.integrationLogs.unshift({
          id, correlationId: entry.correlationId, provider: entry.provider, operation: entry.operation, direction: entry.direction,
          integrationId: entry.integrationId ?? null, status: 'started', startedAt: new Date().toISOString(), finishedAt: null,
          recordsProcessed: 0, recordsFailed: 0, message: null,
        })
        return id
      },
      async finish(id, r) {
        const log = db.integrationLogs.find((l) => l.id === id)
        if (log) Object.assign(log, { status: r.status, recordsProcessed: r.recordsProcessed, recordsFailed: r.recordsFailed, message: r.message ?? null, finishedAt: new Date().toISOString() })
      },
      async list(limit = 100) {
        return db.integrationLogs.slice(0, limit)
      },
    },

    // ------------------------------------------------------------------ ERP (lote)
    erpWriter: {
      async upsertWorks(works) {
        const now = new Date().toISOString()
        for (const w of works) {
          const existing = db.find('works', (x) => x.erpId === w.erpId)[0]
          db.put('works', { ...(existing ?? { id: uid(), createdAt: now }), ...w, source: 'erp', erpSyncedAt: now, updatedAt: now })
        }
        return works.length
      },
      async upsertSuppliers(suppliers, opts) {
        const now = new Date().toISOString()
        const synced = new Set<string>()
        for (const s of suppliers) {
          // CNPJ manda (adota cadastro manual); erp_id solto em outro registro é liberado
          const existing = db.find('suppliers', (x) => x.taxId === s.taxId)[0]
          for (const stale of db.find('suppliers', (x) => x.erpId === s.erpId && x.taxId !== s.taxId)) db.put('suppliers', { ...stale, erpId: null })
          // Não apaga CND/telefone já preenchidos quando o ERP não traz
          const data = { ...s, phone: s.phone ?? existing?.phone ?? null, cndValidUntil: s.cndValidUntil ?? existing?.cndValidUntil ?? null }
          const row = { ...(existing ?? { id: uid(), createdAt: now }), ...data, source: 'erp', erpSyncedAt: now, updatedAt: now }
          db.put('suppliers', row)
          synced.add(row.id as string)
        }
        let deactivated = 0
        if (opts?.deactivateMissing && suppliers.length) {
          for (const x of db.find('suppliers', (x) => x.source === 'erp' && x.active === true && !synced.has(x.id as string))) {
            db.put('suppliers', { ...x, active: false, updatedAt: now })
            deactivated++
          }
        }
        return { upserted: synced.size, deactivated }
      },
      async upsertMaterials(materials) {
        const now = new Date().toISOString()
        for (const m of materials) {
          const existing = db.find('materials', (x) => x.code === m.code)[0]
          db.put('materials', { ...(existing ?? { id: uid(), createdAt: now }), ...m, active: m.active ?? true, kind: kindFromCode(m.code), erpSyncedAt: now, updatedAt: now })
        }
        return materials.length
      },
      async upsertBudget(b) {
        const work = db.find('works', (w) => w.erpId === b.workErpId)[0]
        if (!work) throw new Error(`Obra ${b.workErpId} não sincronizada`)
        const now = new Date().toISOString()
        let budget = db.find('budgets', (x) => x.workId === work.id && x.version === b.version)[0]
        if (!budget) {
          for (const old of db.find('budgets', (x) => x.workId === work.id && x.isCurrent === true)) db.put('budgets', { ...old, isCurrent: false, status: 'superseded' })
          budget = { id: uid(), workId: work.id, version: b.version, createdAt: now }
        }
        const { total, count } = writeBudget(budget.id, b.groups, b.activities, b.items)
        db.put('budgets', { ...budget, erpId: b.erpId, description: b.description, baseDate: b.baseDate, status: 'active', isCurrent: true, source: 'erp', totalAmount: total.toDb(), linesCount: count, erpSyncedAt: now, updatedAt: now })
        return { budgetId: budget.id, lines: count }
      },
    },

    // ------------------------------------------------------------------ importação (Excel)
    budgetWriter: {
      async importBudget(workId, input, meta) {
        const now = new Date().toISOString()
        for (const m of input.materials) {
          const existing = db.find('materials', (x) => x.code === m.code)[0]
          db.put('materials', { ...(existing ?? { id: uid(), createdAt: now, kind: kindFromCode(m.code) }), ...m, updatedAt: now })
        }
        const version = db.find('budgets', (b) => b.workId === workId).reduce((m, b) => Math.max(m, b.version as number), 0) + 1
        for (const old of db.find('budgets', (x) => x.workId === workId && x.isCurrent === true)) db.put('budgets', { ...old, isCurrent: false, status: 'superseded' })
        const budget = db.insert('budgets', {
          workId, version, description: `Importado de ${input.fileName}`, status: 'active', isCurrent: false, source: meta.source ?? 'excel',
          importFileName: input.fileName, importedAt: now, importedBy: meta.actorId, totalAmount: '0', linesCount: 0,
        }, audit, { workId })
        const { total, count } = writeBudget(budget.id, input.groups, input.activities, input.lines)
        db.put('budgets', { ...db.get('budgets', budget.id)!, isCurrent: true, totalAmount: total.toDb(), linesCount: count })
        if (meta.sheet) {
          db.update('works', workId, { uauCompanyCode: meta.sheet.company, uauWorkCode: meta.sheet.work, uauBudgetNumber: meta.sheet.budget }, audit, { workId })
        }
        return { budgetId: budget.id, version, lines: count }
      },
    },
  }
}

function kindFromCode(code: string) {
  if (code.startsWith('IM')) return 'material'
  if (code.startsWith('IS')) return 'service'
  if (code.startsWith('IP')) return 'labor'
  if (code.startsWith('XE')) return 'equipment'
  return 'other'
}
