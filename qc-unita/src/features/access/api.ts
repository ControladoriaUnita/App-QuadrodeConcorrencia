/** Hooks de dados (TanStack Query) de usuários, cargos e permissões. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AccessConfigDTO, CreateRoleInput, SaveRolePermissionsInput, SaveUserAccessInput } from '@shared/contracts'
import { api } from '@/lib/api'

export const useAccessConfig = (enabled: boolean) => useQuery({ queryKey: ['access'], queryFn: () => api<AccessConfigDTO>('/access'), enabled })

export function useAccessMutations() {
  const qc = useQueryClient()
  // O acesso muda o menu, as obras visíveis e quem aprova: recarrega tudo
  const onSuccess = () => qc.invalidateQueries()
  return {
    saveUser: useMutation({
      mutationFn: ({ id, ...b }: SaveUserAccessInput & { id: string }) => api(`/access/users/${id}`, { method: 'PUT', body: b }),
      onSuccess,
    }),
    deleteUser: useMutation({ mutationFn: (id: string) => api(`/access/users/${id}`, { method: 'DELETE' }), onSuccess }),
    createRole: useMutation({ mutationFn: (b: CreateRoleInput) => api<{ id: string }>('/access/roles', { method: 'POST', body: b }), onSuccess }),
    saveRole: useMutation({
      mutationFn: ({ id, ...b }: SaveRolePermissionsInput & { id: string }) => api(`/access/roles/${id}`, { method: 'PUT', body: b }),
      onSuccess,
    }),
  }
}
