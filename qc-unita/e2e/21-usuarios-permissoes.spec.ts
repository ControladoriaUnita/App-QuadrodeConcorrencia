import { abrirAlpha, entrarComo, expect, nav, test } from './fixtures'

test('o administrador inclui e tira um cargo e vê as permissões; os demais não veem a tela', async ({ page }) => {
  await abrirAlpha(page)
  await nav(page).getByRole('link', { name: 'Usuários e permissões' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Usuários e permissões' })).toBeVisible()
  const paula = page.getByRole('listitem', { name: 'Usuário Paula Reis' })
  await expect(paula).toContainText('Planejamento · todas as obras')

  await page.getByRole('button', { name: 'Editar Paula Reis' }).click()
  await page.getByRole('button', { name: 'Incluir cargo' }).click()
  await page.getByLabel('Obra do cargo 2').selectOption({ label: '2041 — Residencial Alpha' })
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(paula).toContainText('Visualizador · obra 2041')
  await page.getByRole('button', { name: 'Editar Paula Reis' }).click()
  await page.getByRole('button', { name: 'Remover cargo 2' }).click()
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(paula).not.toContainText('Visualizador')

  await page.getByRole('tab', { name: /Cargos e permissões/ }).click()
  await page.getByRole('button', { name: 'Editar permissões de Engenharia' }).click()
  await expect(page.getByLabel('Editar itens, fornecedores e revisões')).toBeChecked()
  await page.getByRole('button', { name: 'Cancelar' }).click()

  // Quem não é administrador não tem o item no menu nem consulta os dados pelo endereço direto
  await nav(page).getByRole('link', { name: 'Fluxos de aprovação' }).click()
  await entrarComo(page, 'Roberto Lima')
  await expect(nav(page).getByRole('link', { name: 'Usuários e permissões' })).toHaveCount(0)
  await page.goto('/usuarios')
  await expect(page.getByText('Só o administrador vê e altera os usuários.')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Editar/ })).toHaveCount(0)
})
