-- =============================================================================
-- 035_suppliers_read_all.sql
-- Consulta de fornecedores para todos os usuários com cargo. A regra anterior pedia
-- supplier.read num cargo global: quem tem cargo só numa obra não via nenhum fornecedor
-- (nem o nome dele nos contratos). Os insumos já eram abertos a todos (006). Gravar
-- continua igual.
-- =============================================================================

drop policy if exists suppliers_select on public.suppliers;
create policy suppliers_select on public.suppliers for select to authenticated
  using ((
    select exists (
      select 1
        from public.user_roles ur
        join public.profiles pr on pr.id = ur.user_id and pr.active
       where ur.user_id = auth.uid()
    )
  ));
