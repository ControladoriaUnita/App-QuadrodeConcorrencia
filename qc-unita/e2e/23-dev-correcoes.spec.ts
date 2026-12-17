import { abrirQc, entrarComo, expect, test } from './fixtures'

// Na demonstração, o administrador é o dev
test('o dev reabre e apaga uma concorrência já enviada; os demais não veem os botões', async ({ page }) => {
  await abrirQc(page, 'Contrapiso')
  await page.getByRole('tab', { name: /Mapa de cotação/ }).click()
  await expect(page.getByRole('button', { name: 'Adicionar insumo' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Reabrir (dev)' }).click()
  await expect(page.getByRole('button', { name: 'Reabrir', exact: true })).toBeDisabled()
  await page.getByLabel(/Motivo \(fica no histórico\)/).fill('Quantidade lançada errada')
  await page.getByRole('button', { name: 'Reabrir', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Adicionar insumo' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reabrir (dev)' })).toHaveCount(0)

  await entrarComo(page, 'Adriano Carvalho')
  await expect(page.getByRole('button', { name: 'Apagar (dev)' })).toHaveCount(0)
  await entrarComo(page, 'Lucas · Controladoria')

  await page.getByRole('button', { name: 'Apagar (dev)' }).click()
  await page.getByLabel(/Motivo \(fica no histórico\)/).fill('Concorrência duplicada')
  await page.screenshot({ path: 'test-results/dev-apagar.png' })
  await page.getByRole('button', { name: 'Apagar de vez' }).click()
  await expect(page).toHaveURL(/\/concorrencias$/)
  await expect(page.getByRole('link', { name: /Pavimentação/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Contrapiso/ })).toHaveCount(0)
})
