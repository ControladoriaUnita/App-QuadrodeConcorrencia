import { abrirAlpha, expect, nav, test } from './fixtures'

// Só mexe na preferência do navegador (localStorage): não altera dados.

test('o menu lateral recolhe, continua recolhido ao recarregar e volta', async ({ page }) => {
  await abrirAlpha(page)
  await expect(nav(page)).toBeVisible()

  await page.getByRole('button', { name: 'Recolher menu lateral' }).click()
  await expect(nav(page)).toBeHidden()

  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Residencial Alpha' })).toBeVisible()
  await expect(nav(page)).toBeHidden()

  await page.getByRole('button', { name: 'Mostrar menu lateral' }).click()
  await expect(nav(page).getByRole('link', { name: 'Quadro de concorrências' })).toBeVisible()
})

test('módulo Consulta: fornecedores, IPs e insumos da UAU; o endereço antigo abre os IPs', async ({ page }) => {
  await page.goto('/consulta-uau')
  await expect(page).toHaveURL(/\/consulta\/ips$/)
  await expect(page.getByRole('heading', { level: 1, name: 'IPs' })).toBeVisible()
  await nav(page).getByRole('link', { name: 'Insumos' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Insumos' })).toBeVisible()
  await nav(page).getByRole('link', { name: 'Fornecedores' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Fornecedores' })).toBeVisible()
})

test('cada módulo agrupa suas abas: fecha, continua fechado ao recarregar e abre de novo', async ({ page }) => {
  await abrirAlpha(page)
  const modulo = nav(page).getByRole('button', { name: 'Consulta' })
  await expect(modulo).toHaveAttribute('aria-expanded', 'true')
  await modulo.click()
  await expect(modulo).toHaveAttribute('aria-expanded', 'false')
  await expect(nav(page).getByRole('link', { name: 'Insumos' })).toBeHidden()
  await expect(nav(page).getByRole('link', { name: 'Quadro de concorrências' })).toBeVisible()

  await page.reload()
  await expect(nav(page).getByRole('link', { name: 'Insumos' })).toBeHidden()
  await nav(page).getByRole('button', { name: 'Consulta' }).click()
  await expect(nav(page).getByRole('link', { name: 'Insumos' })).toBeVisible()
})
