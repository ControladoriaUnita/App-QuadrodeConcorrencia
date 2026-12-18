/**
 * Usuários e permissões (só o administrador global): liga pessoas a cargos, em todas as obras ou
 * numa obra, inativa usuários e define o que cada cargo pode fazer. O usuário aparece aqui depois
 * do primeiro login com a Microsoft.
 */
import { useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import type { AccessConfigDTO, AccessRoleDTO, AccessUserDTO } from '@shared/contracts'
import { saveUserAccessSchema } from '@shared/contracts'
import { PageHeader } from '@/components/layout/PageHeader'
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, EmptyState, Field, Input, Select, Skeleton, Tabs } from '@/components/ui'
import { useWorks } from '@/features/competitions/api'
import { useAuth } from '@/lib/auth'
import { useAccessConfig, useAccessMutations } from './api'

export function AccessPage() {
  const { isAdmin, isDev, user: me } = useAuth()
  const { deleteUser } = useAccessMutations()
  const access = useAccessConfig(isAdmin)
  const works = useWorks()
  const [tab, setTab] = useState<'users' | 'roles'>('users')
  const [search, setSearch] = useState('')
  const [user, setUser] = useState<AccessUserDTO | null>(null)
  const [role, setRole] = useState<AccessRoleDTO | 'new' | null>(null)
  const [deleting, setDeleting] = useState<AccessUserDTO | null>(null)
  const data = isAdmin ? access.data : undefined
  const workLabel = (id: string | null) => {
    if (!id) return 'todas as obras'
    const w = works.data?.find((x) => x.id === id)
    return w ? `obra ${w.code}` : 'obra arquivada'
  }
  const q = search.trim().toLowerCase()
  const users = data?.users.filter((u) => `${u.fullName} ${u.email ?? ''}`.toLowerCase().includes(q)) ?? []

  return (
    <div>
      <PageHeader title="Usuários e permissões" description="Ligue cada pessoa a um ou mais cargos, em todas as obras ou só em algumas, e defina o que cada cargo pode fazer." />
      {!isAdmin && <Alert tone="info">Só o administrador vê e altera os usuários.</Alert>}
      {isAdmin && access.error && <Alert tone="error" title={access.error.message} />}
      {access.isLoading && <Skeleton className="h-64" />}
      {data && (
        <div className="grid gap-3">
          <Tabs
            items={[{ key: 'users', label: 'Usuários', count: data.users.length }, { key: 'roles', label: 'Cargos e permissões', count: data.roles.length }]}
            value={tab}
            onChange={setTab}
          />
          {tab === 'users' ? (
            <Card>
              <CardHeader
                title="Usuários"
                description="A pessoa aparece aqui depois de entrar pela primeira vez com a conta Microsoft. Sem cargo, ela não vê nenhuma obra."
                actions={<Input aria-label="Buscar usuário" placeholder="Nome ou e-mail" value={search} onChange={(e) => setSearch(e.target.value)} />}
              />
              {users.length === 0 && <EmptyState title="Nenhum usuário encontrado" />}
              <ul className="divide-y divide-border text-sm">
                {users.map((u) => (
                  <li key={u.id} aria-label={`Usuário ${u.fullName || u.email}`} className="flex flex-wrap items-center gap-2 px-4 py-2">
                    <div className="min-w-56">
                      <p className="font-medium">{u.fullName || u.email}</p>
                      <p className="text-xs text-text-muted">{u.email}</p>
                    </div>
                    {!u.active && <Badge tone="neutral">inativo</Badge>}
                    {u.grants.length === 0 && <Badge tone="warning">sem cargo</Badge>}
                    {u.grants.map((g) => (
                      <Badge key={`${g.roleId}${g.workId}`} tone="info">
                        {data.roles.find((r) => r.id === g.roleId)?.name} · {workLabel(g.workId)}
                      </Badge>
                    ))}
                    <Button size="sm" variant="ghost" className="ml-auto" icon={<Pencil className="size-4" />} aria-label={`Editar ${u.fullName || u.email}`} onClick={() => setUser(u)}>
                      Editar
                    </Button>
                    {isDev && u.id !== me?.id && (
                      <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label={`Excluir ${u.fullName || u.email}`} onClick={() => setDeleting(u)}>
                        Excluir
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            <Card>
              <CardHeader
                title="Cargos"
                description="O que cada cargo pode fazer. Quem aprova cada etapa, e o usuário de cada diretor, ficam na tela Fluxos de aprovação."
                actions={<Button size="sm" icon={<Plus className="size-4" />} onClick={() => setRole('new')}>Novo cargo</Button>}
              />
              <ul className="divide-y divide-border text-sm">
                {data.roles.map((r) => (
                  <li key={r.id} aria-label={`Cargo ${r.name}`} className="flex flex-wrap items-center gap-3 px-4 py-2">
                    <span className="min-w-56 font-medium">{r.name}</span>
                    <span className="text-text-muted">
                      {data.users.filter((u) => u.active && u.grants.some((g) => g.roleId === r.id)).length} usuário(s) ·{' '}
                      {r.key === 'admin' ? 'todas as permissões' : `${r.permissionIds.length} de ${data.permissions.length} permissões`}
                    </span>
                    {r.key !== 'admin' && (
                      <Button size="sm" variant="ghost" className="ml-auto" icon={<Pencil className="size-4" />} aria-label={`Editar permissões de ${r.name}`} onClick={() => setRole(r)}>
                        Permissões
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      {user && data && <UserDialog user={user} config={data} onClose={() => setUser(null)} />}
      <ConfirmDialog
        open={!!deleting}
        title={`Excluir ${deleting?.fullName || deleting?.email}?`}
        description="A pessoa perde o acesso na hora e sai desta lista. O que ela já fez (QCs, aprovações, contratos) continua no histórico com o nome dela. Não há como desfazer: se entrar de novo com a Microsoft, volta como usuário novo, sem cargo."
        confirmLabel="Excluir usuário"
        tone="danger"
        loading={deleteUser.isPending}
        onCancel={() => {
          setDeleting(null)
          deleteUser.reset()
        }}
        onConfirm={() => deleting && deleteUser.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
      >
        {deleteUser.error && <Alert tone="error">{deleteUser.error.message}</Alert>}
      </ConfirmDialog>
      {role && data && <RoleDialog role={role} config={data} onClose={() => setRole(null)} />}
    </div>
  )
}

function UserDialog({ user, config, onClose }: { user: AccessUserDTO; config: AccessConfigDTO; onClose: () => void }) {
  const { saveUser } = useAccessMutations()
  const works = useWorks()
  const [fullName, setFullName] = useState(user.fullName)
  const [active, setActive] = useState(user.active)
  const [grants, setGrants] = useState(user.grants)
  const parsed = saveUserAccessSchema.safeParse({ fullName, active, grants })
  const set = (k: number, patch: Partial<(typeof grants)[number]>) => setGrants((x) => x.map((g, i) => (i === k ? { ...g, ...patch } : g)))

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Acesso de ${user.fullName || user.email}`}
      description={user.email ?? undefined}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" loading={saveUser.isPending} disabled={!parsed.success} onClick={() => parsed.success && saveUser.mutate({ id: user.id, ...parsed.data }, { onSuccess: onClose })}>
            Salvar
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {saveUser.error && <Alert tone="error" title={saveUser.error.message} />}
        {!parsed.success && <Alert tone="warning">{parsed.error.issues.map((i) => i.message).join(' · ')}</Alert>}
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <Field label="Nome" required>
            <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </Field>
          <Field label="Situação">
            <Select value={active ? '1' : '0'} onChange={(e) => setActive(e.target.value === '1')}>
              <option value="1">Ativo</option>
              <option value="0">Inativo</option>
            </Select>
          </Field>
        </div>
        <p className="text-sm font-medium text-ink-700">Cargos</p>
        {grants.length === 0 && <p className="text-sm text-text-muted">Sem cargo: a pessoa entra, mas não vê nenhuma obra.</p>}
        {grants.map((g, k) => (
          <div key={k} className="grid items-center gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Select aria-label={`Cargo ${k + 1}`} value={g.roleId} onChange={(e) => set(k, { roleId: e.target.value })}>
              {config.roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <Select aria-label={`Obra do cargo ${k + 1}`} value={g.workId ?? ''} onChange={(e) => set(k, { workId: e.target.value || null })}>
              <option value="">Todas as obras</option>
              {g.workId && !works.data?.some((w) => w.id === g.workId) && <option value={g.workId}>Obra arquivada</option>}
              {works.data?.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
            </Select>
            <button type="button" className="rounded p-1.5 text-ink-500 hover:bg-error-soft hover:text-error" aria-label={`Remover cargo ${k + 1}`} onClick={() => setGrants((x) => x.filter((_, i) => i !== k))}>
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        <Button
          size="sm"
          className="justify-self-start"
          icon={<Plus className="size-4" />}
          onClick={() => setGrants((x) => [...x, { roleId: config.roles.find((r) => r.key === 'viewer')?.id ?? config.roles[0]!.id, workId: null }])}
        >
          Incluir cargo
        </Button>
      </div>
    </Dialog>
  )
}

function RoleDialog({ role, config, onClose }: { role: AccessRoleDTO | 'new'; config: AccessConfigDTO; onClose: () => void }) {
  const { saveRole, createRole } = useAccessMutations()
  const isNew = role === 'new'
  const [ids, setIds] = useState(isNew ? [] : role.permissionIds)
  const [name, setName] = useState('')
  const mutation = isNew ? createRole : saveRole
  const save = () =>
    isNew ? createRole.mutate({ name, permissionIds: ids }, { onSuccess: onClose }) : saveRole.mutate({ id: role.id, permissionIds: ids }, { onSuccess: onClose })

  return (
    <Dialog
      open
      onClose={onClose}
      title={isNew ? 'Novo cargo' : `Permissões — ${role.name}`}
      description={isNew ? 'Depois de criado, dê o cargo às pessoas na aba Usuários e use-o nas etapas dos fluxos de aprovação.' : 'Vale na hora para todos os usuários com este cargo.'}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" loading={mutation.isPending} disabled={isNew && name.trim().length < 3} onClick={save}>
            {isNew ? 'Criar cargo' : 'Salvar'}
          </Button>
        </>
      }
    >
      <div className="grid gap-2">
        {mutation.error && <Alert tone="error" title={mutation.error.message} />}
        {isNew && (
          <Field label="Nome do cargo" required>
            <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
        )}
        {config.permissions.map((p) => (
          <label key={p.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={ids.includes(p.id)} onChange={(e) => setIds((x) => (e.target.checked ? [...x, p.id] : x.filter((i) => i !== p.id)))} />
            {p.description}
          </label>
        ))}
      </div>
    </Dialog>
  )
}
