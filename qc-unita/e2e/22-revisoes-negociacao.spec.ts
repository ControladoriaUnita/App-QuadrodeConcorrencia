import { abrirQc, expect, test } from './fixtures'

test('cria revisão do mapa antes da aprovação e compara com a anterior', async ({ page }) => {
  await abrirQc(page, 'Pavimentação externa e passeio')
  await page.getByRole('tab', { name: /Mapa de cotação/ }).click()
  await page.getByRole('button', { name: 'Nova revisão' }).click()
  await page.getByLabel('Motivo da revisão').fill('Segunda rodada de negociação')
  await page.getByRole('button', { name: 'Criar revisão' }).click()

  const revisao = page.getByRole('combobox', { name: 'Revisão', exact: true })
  await expect(revisao.locator('option:checked')).toHaveText('rev01 — Rascunho')
  await expect(page.getByRole('button', { name: 'Adicionar insumo' })).toBeVisible()
  await revisao.selectOption({ label: 'rev00 — Substituída' })
  await expect(page.getByRole('button', { name: 'Adicionar insumo' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Nova revisão' })).toHaveCount(0)
})
