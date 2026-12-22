import { abrirAlpha, entrarComo, expect, nav, test } from './fixtures'

test('novo AP: tipo padrão, e estoque e entrega se excluem', async ({ page }) => {
  await abrirAlpha(page)
  await entrarComo(page, 'Lucas · Controladoria')
  await nav(page).getByRole('link', { name: 'Assistente de pagamentos' }).click()
  await page.getByRole('button', { name: 'Novo processo' }).click()
  const dialogo = page.getByRole('dialog')
  await expect(dialogo.getByLabel('Tipo do processo')).toHaveValue('general')

  const estoque = dialogo.getByLabel('Controlar estoque')
  const entrega = dialogo.getByLabel('Acompanha entrega')
  await estoque.check()
  await expect(entrega).toBeDisabled()
  await estoque.uncheck()
  await entrega.check()
  await expect(estoque).toBeDisabled()
  await entrega.uncheck()
  await expect(estoque).toBeEnabled()
})
