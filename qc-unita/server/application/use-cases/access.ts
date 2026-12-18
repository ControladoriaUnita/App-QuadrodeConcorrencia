/** Administração de usuários, cargos (papéis) e permissões. Só o administrador global. */
import type { AccessConfigDTO, CreateRoleInput, SaveRolePermissionsInput, SaveUserAccessInput } from '../../../shared/contracts'
import { AppError, notFound, requireDev, requireGlobalAdmin, type RequestContext } from '../context'
import type { Repositories } from '../ports'

export async function getAccessConfig(repos: Repositories, ctx: RequestContext): Promise<AccessConfigDTO> {
  requireGlobalAdmin(ctx)
  return repos.identity.loadAccess()
}

export async function saveUserAccess(repos: Repositories, ctx: RequestContext, userId: string, input: SaveUserAccessInput) {
  requireGlobalAdmin(ctx)
  const [{ users, roles }, works] = await Promise.all([repos.identity.loadAccess(), repos.catalog.listWorks()])
  if (!users.some((u) => u.id === userId)) throw notFound('Usuário')
  if (input.grants.some((g) => !roles.some((r) => r.id === g.roleId))) throw new AppError('ACCESS_ROLE', 'Cargo inexistente.', 422)
  if (input.grants.some((g) => g.workId && !works.some((w) => w.id === g.workId))) throw new AppError('ACCESS_WORK', 'Obra inexistente.', 422)
  // Quem salva continua administrador: assim sempre sobra ao menos um
  const admin = roles.find((r) => r.key === 'admin')!.id
  if (userId === ctx.actor.id && !(input.active && input.grants.some((g) => g.roleId === admin && g.workId === null))) {
    throw new AppError('ACCESS_SELF', 'Você não pode se inativar nem tirar o seu próprio acesso de administrador. Peça a outro administrador.', 422)
  }
  await repos.identity.saveUserAccess(userId, input, ctx.actor.id)
}

/** Exclui o usuário (só o dev). O que ele já fez continua no histórico, com o nome dele. */
export async function deleteUser(repos: Repositories, ctx: RequestContext, userId: string) {
  requireDev(ctx)
  if (userId === ctx.actor.id) throw new AppError('ACCESS_SELF', 'Você não pode excluir o seu próprio usuário.', 422)
  const [{ users }, directors] = await Promise.all([repos.identity.loadAccess(), repos.approvalFlows.listDirectors()])
  if (!users.some((u) => u.id === userId)) throw notFound('Usuário')
  const director = directors.find((d) => d.userId === userId)
  if (director) throw new AppError('ACCESS_DIRECTOR', `Este usuário está ligado a ${director.name}. Troque o usuário do diretor em Fluxos de aprovação antes de excluir.`, 422)
  await repos.identity.deleteUser(userId)
}

export async function saveRolePermissions(repos: Repositories, ctx: RequestContext, roleId: string, input: SaveRolePermissionsInput) {
  requireGlobalAdmin(ctx)
  const { roles, permissions } = await repos.identity.loadAccess()
  const role = roles.find((r) => r.id === roleId)
  if (!role) throw notFound('Cargo')
  if (role.key === 'admin') throw new AppError('ACCESS_ADMIN_ROLE', 'O Administrador sempre tem todas as permissões.', 422)
  if (input.permissionIds.some((id) => !permissions.some((p) => p.id === id))) throw new AppError('ACCESS_PERMISSION', 'Permissão inexistente.', 422)
  await repos.identity.saveRolePermissions(roleId, [...new Set(input.permissionIds)])
}

/** Cargo novo: nome único; a chave interna sai do nome (sem acento) e nunca repete uma existente */
export async function createRole(repos: Repositories, ctx: RequestContext, input: CreateRoleInput) {
  requireGlobalAdmin(ctx)
  const { roles, permissions } = await repos.identity.loadAccess()
  const same = (a: string, b: string) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }) === 0
  if (roles.some((r) => same(r.name, input.name))) throw new AppError('ACCESS_ROLE_DUPLICATED', `Já existe o cargo ${input.name}.`, 409)
  if (input.permissionIds.some((id) => !permissions.some((p) => p.id === id))) throw new AppError('ACCESS_PERMISSION', 'Permissão inexistente.', 422)
  const base = `custom_${input.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`
  let key = base
  for (let n = 2; roles.some((r) => r.key === key); n++) key = `${base}_${n}`
  return { id: await repos.identity.createRole(key, input.name, [...new Set(input.permissionIds)]) }
}
