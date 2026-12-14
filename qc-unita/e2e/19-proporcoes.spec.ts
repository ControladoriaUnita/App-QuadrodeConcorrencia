import { expect, nav, test } from './fixtures'

// Tela de 1024 px com o menu lateral aberto: nenhuma tela pode rolar na horizontal (tabelas rolam dentro do quadro)
test.use({ viewport: { width: 1024, height: 768 } })

const semRolagemLateral = async (page: import('@playwright/test').Page) => {
  await page.waitForLoadState('networkidle')
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('em 1024 px, obra, orçamento e QC cabem na largura da tela', async ({ page }) => {
  await page.goto('/obras')
  await page.getByRole('link', { name: /Residencial Alpha/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Residencial Alpha' })).toBeVisible()
  await semRolagemLateral(page)

  await nav(page).getByRole('link', { name: 'Orçamento' }).click()
  await expect(page.getByText('Saldo não comprometido')).toBeVisible()
  await semRolagemLateral(page)

  await nav(page).getByRole('link', { name: 'Quadro de concorrências' }).click()
  await page.getByRole('link', { name: /QC-0003/ }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: /QC-0003/ })).toBeVisible()
  await semRolagemLateral(page)
})

test('a escala do app acompanha a tela: notebook abre menor, monitor grande no tamanho normal', async ({ page }) => {
  const fontBase = () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto('/obras')
  expect(await fontBase()).toBe('14px')
  // O menu lateral não encolhe a ponto de quebrar os rótulos
  expect((await page.getByRole('complementary').boundingBox())!.width).toBeGreaterThanOrEqual(232)
  await page.setViewportSize({ width: 1920, height: 1080 })
  expect(await fontBase()).toBe('16px')
})
