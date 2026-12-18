import { MODULO_MEDICOES } from '../src/lib/modules'
import { abrirAlpha, entrarComo, expect, nav, test } from './fixtures'

// Grava uma estrutura no UAU simulado; a Alpha não tem contrato no UAU, então Medições fica vazia.

test('estrutura: criada no app, enviada ao UAU e travada; medições pede contrato no UAU', async ({ page }) => {
  test.skip(!MODULO_MEDICOES, 'Estruturas e Medições fora da versão 1')
  await abrirAlpha(page)
  await entrarComo(page, 'Lucas · Controladoria')
  await nav(page).getByRole('link', { name: 'Estruturas' }).click()
  await page.getByRole('button', { name: 'Nova estrutura' }).click()
  await page.getByRole('textbox', { name: 'Descrição' }).first().fill('Torre B')
  await page.getByLabel('Código do item').fill('TB')
  await page.getByLabel('Descrição do item').fill('Torre B')
  await page.getByRole('button', { name: 'Salvar' }).click()

  const linha = page.getByRole('listitem').filter({ hasText: 'Torre B' })
  await expect(linha).toContainText('Rascunho')
  await linha.getByRole('button', { name: 'Enviar ao UAU' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Enviar ao UAU' }).click()
  await expect(linha).toContainText('UAU nº')
  await expect(linha.getByRole('button')).toHaveCount(0)

  await nav(page).getByRole('link', { name: 'Medições de contratos' }).click()
  await expect(page.getByText('Nenhum contrato no UAU')).toBeVisible()
})

test('versão 1: Estruturas e Medições não aparecem no menu', async ({ page }) => {
  test.skip(MODULO_MEDICOES, 'módulo liberado')
  await abrirAlpha(page)
  await entrarComo(page, 'Lucas · Controladoria')
  await expect(nav(page).getByRole('link', { name: 'Contratos e aditivos' })).toBeVisible()
  await expect(nav(page).getByRole('link', { name: 'Estruturas' })).toHaveCount(0)
  await expect(nav(page).getByRole('link', { name: 'Medições de contratos' })).toHaveCount(0)
})
