-- =============================================================================
-- 034_access_admin.sql
-- Tela de administração de usuários e cargos. Inativar alguém pela tela precisa valer
-- também para quem fala direto com o banco (token ainda válido):
--   * administrador e cargo só contam com o perfil ativo;
--   * só o administrador altera perfis (antes a própria pessoa podia se reativar);
--   * mudanças no perfil (nome, situação) entram na auditoria, como as de cargo e permissão.
-- =============================================================================

create or replace function public.auth_is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
      from public.user_roles ur
      join public.roles r on r.id = ur.role_id
      join public.profiles pr on pr.id = ur.user_id and pr.active
     where ur.user_id = auth.uid()
       and r.key = 'admin'
       and ur.work_id is null
  );
$$;

create or replace function public.auth_has_role(p_role_id uuid, p_work_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
      from public.user_roles ur
      join public.profiles pr on pr.id = ur.user_id and pr.active
     where ur.user_id = auth.uid()
       and ur.role_id = p_role_id
       and (ur.work_id is null or ur.work_id = p_work_id)
  );
$$;

drop policy if exists profiles_update_self on public.profiles;
drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_update_admin on public.profiles
  for update to authenticated using (public.auth_is_admin()) with check (public.auth_is_admin());

drop trigger if exists profiles_audit on public.profiles;
create trigger profiles_audit after update on public.profiles
  for each row execute function public.audit_row_changes();
