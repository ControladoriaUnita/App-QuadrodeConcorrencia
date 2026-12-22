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

  // Excluir (só o dev; na demonstração, o administrador): pede confirmação e não aparece para si mesmo
  await expect(page.getByRole('button', { name: 'Excluir Lucas · Controladoria' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Excluir Helena Duarte' }).click()
  await expect(page.getByRole('button', { name: 'Excluir usuário' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancelar' }).click()
  await expect(page.getByRole('listitem', { name: 'Usuário Helena Duarte' })).toBeVisible()

  await page.getByRole('tab', { name: /Cargos e permissões/ }).click()
  await page.getByRole('button', { name: 'Editar permissões de Engenharia' }).click()
  await expect(page.getByLabel('Editar itens, fornecedores e revisões')).toBeChecked()
  await page.getByRole('button', { name: 'Cancelar' }).click()
  // Cargo novo, com as permissões marcadas na criação
  await page.getByRole('button', { name: 'Novo cargo' }).click()
  await page.getByLabel('Nome do cargo').fill('Qualidade')
  await page.getByLabel('Aprovar ou reprovar etapas').check()
  await page.getByRole('button', { name: 'Criar cargo' }).click()
  await expect(page.getByRole('listitem', { name: 'Cargo Qualidade' })).toContainText('1 de')

  // Quem não é administrador não tem o item no menu nem consulta os dados pelo endereço direto
  await nav(page).getByRole('link', { name: 'Fluxos de aprovação' }).click()
  // Espera sair da tela de usuários: trocar de usuário com ela aberta refaz a consulta e dá 403
  await expect(page.getByRole('heading', { level: 1, name: 'Fluxos de aprovação' })).toBeVisible()
  await entrarComo(page, 'Roberto Lima')
  await expect(nav(page).getByRole('link', { name: 'Usuários e permissões' })).toHaveCount(0)
  await page.goto('/usuarios')
  await expect(page.getByText('Só o administrador vê e altera os usuários.')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Editar/ })).toHaveCount(0)
})

test('sem cargo, a pessoa vê a tela de espera; com cargo em uma obra, o app abre sozinho só com ela', async ({ page, browser }) => {
  test.setTimeout(60_000)
  await abrirAlpha(page)
  await nav(page).getByRole('link', { name: 'Usuários e permissões' }).click()
  const paula = page.getByRole('listitem', { name: 'Usuário Paula Reis' })
  const editar = page.getByRole('button', { name: 'Editar Paula Reis' })
  const salvar = page.getByRole('button', { name: 'Salvar' })
  await editar.click()
  await page.getByRole('button', { name: 'Remover cargo 1' }).click()
  await salvar.click()
  await expect(paula).toContainText('sem cargo')

  const outra = await (await browser.newContext()).newPage()
  await outra.goto('/obras')
  await entrarComo(outra, 'Paula Reis')
  await expect(outra.getByRole('heading', { level: 1, name: 'Aguardando liberação' })).toBeVisible()
  await expect(nav(outra)).toHaveCount(0)

  await editar.click()
  await page.getByRole('button', { name: 'Incluir cargo' }).click()
  await page.getByLabel('Cargo 1', { exact: true }).selectOption({ label: 'Planejamento' })
  await page.getByLabel('Obra do cargo 1').selectOption({ label: '2041 — Residencial Alpha' })
  await salvar.click()
  await expect(paula).toContainText('Planejamento · obra 2041')
  await expect(nav(outra)).toBeVisible({ timeout: 25_000 })
  await outra.goto('/obras')
  await expect(outra.getByRole('link', { name: /Residencial Alpha/ })).toBeVisible()
  await expect(outra.getByText('Condomínio Jardins BH')).toHaveCount(0)
  await outra.context().close()

  await editar.click()
  await page.getByLabel('Obra do cargo 1').selectOption({ label: 'Todas as obras' })
  await salvar.click()
  await expect(paula).toContainText('Planejamento · todas as obras')
})
