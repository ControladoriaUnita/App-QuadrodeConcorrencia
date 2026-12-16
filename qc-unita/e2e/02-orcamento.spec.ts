import { abrirAlpha, expect, test } from './fixtures'
import type { Page } from '@playwright/test'

const tabela = (page: Page) => page.getByRole('table', { name: 'Orçamento da obra' })
/** Linhas de insumo: são as que têm o botão do Vínculo PL (IPxxxxx). */
const insumos = (page: Page) => tabela(page).getByRole('row').filter({ has: page.getByRole('button', { name: /^IP\d+$/ }) })

test('o orçamento mostra os totais da obra e a árvore Item → composição → insumo', async ({ page }) => {
  await abrirAlpha(page)
  await expect(page.getByText('165 linhas')).toBeVisible()
  await expect(page.getByText('Saldo não comprometido')).toBeVisible()
  await expect(page.getByText('R$ 5.558.812,91Disponível')).toBeVisible()

  await expect(tabela(page).getByRole('row', { name: /02 Item INFRAESTRUTURA R\$ 345\.603,42/ })).toBeVisible()
  await expect(tabela(page).getByRole('row', { name: /02\.02 Item TERRAPLENAGEM R\$ 294\.614,68/ })).toBeVisible()
  await expect(insumos(page).first()).toBeVisible()
  // Orçamento 100% com IP e nomes: concorrência liberada
  await expect(page.getByText(/Orçamento incompleto/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Nova concorrência' })).toBeEnabled()
})

test('busca e filtro de Vínculo PL mostram só as linhas que batem', async ({ page }) => {
  await abrirAlpha(page)
  await page.getByRole('textbox', { name: 'Buscar no orçamento' }).fill('Cimento CP II')
  await expect(insumos(page).first()).toBeVisible()
  for (const row of await insumos(page).all()) await expect(row).toContainText(/Cimento CP II/i)

  await page.getByRole('textbox', { name: 'Buscar no orçamento' }).fill('')
  await page.getByRole('combobox', { name: 'Vínculo PL' }).selectOption({ label: 'IP00104 — Terraplenagem' })
  await expect(insumos(page).first()).toBeVisible()
  for (const row of await insumos(page).all()) await expect(row.getByRole('button', { name: /^IP\d+$/ })).toHaveText('IP00104')
})

test('filtro por coluna estilo Excel vale para toda a árvore', async ({ page }) => {
  await abrirAlpha(page)
  await page.getByRole('button', { name: 'Filtrar Vínculo PL' }).click()
  const filtro = page.getByRole('dialog', { name: 'Filtro de Vínculo PL' })
  await filtro.getByRole('textbox', { name: 'Pesquisar valores' }).fill('IP00141')
  await filtro.getByRole('button', { name: 'Aplicar' }).click()

  await expect(page.getByRole('button', { name: 'Filtrar Vínculo PL' })).toHaveAttribute('aria-pressed', 'true')
  await expect(insumos(page).first()).toBeVisible()
  for (const row of await insumos(page).all()) await expect(row.getByRole('button', { name: /^IP\d+$/ })).toHaveText('IP00141')
  await expect(tabela(page).getByRole('row', { name: /TERRAPLENAGEM/ })).toHaveCount(0)
})

test('nível de detalhe "Itens" esconde composições e insumos', async ({ page }) => {
  await abrirAlpha(page)
  await page.getByRole('group', { name: 'Nível de detalhe' }).getByRole('button', { name: 'Itens' }).click()
  await expect(tabela(page).getByRole('row', { name: /02 Item INFRAESTRUTURA/ })).toBeVisible()
  await expect(insumos(page)).toHaveCount(0)
})

test('"Selecionar" abre as caixas e vincula várias linhas ao mesmo IP de uma vez', async ({ page }) => {
  await abrirAlpha(page)
  await expect(tabela(page).getByRole('checkbox')).toHaveCount(0)
  await page.getByRole('button', { name: 'Selecionar', exact: true }).click()
  await page.getByRole('textbox', { name: 'Buscar no orçamento' }).fill('Cimento CP II')
  const linhas = await insumos(page).count()
  expect(linhas).toBeGreaterThan(1)

  // Com filtro, marca só o que está em tela
  await tabela(page).getByRole('checkbox', { name: 'Selecionar todas as linhas' }).check()
  await expect(page.getByText(new RegExp(`^${linhas} insumo\\(s\\) selecionado`))).toBeVisible()
  await page.getByRole('button', { name: 'Vincular ao IP' }).click()
  const dialog = page.getByRole('dialog').filter({ hasText: 'Vínculo de planejamento em massa' })
  await dialog.getByRole('combobox', { name: 'IP da linha' }).click()
  await dialog.getByRole('combobox', { name: 'IP da linha' }).fill('IP00104')
  await dialog.getByRole('option', { name: /IP00104/ }).click()
  await dialog.getByRole('button', { name: 'Salvar' }).click()
  await expect(dialog).toBeHidden()
  // "M" = IP escolhido à mão
  await expect(tabela(page).getByRole('button', { name: /^IP00104 ?M$/ })).toHaveCount(linhas)

  // Volta todas ao IP do orçamento, também de uma vez
  await tabela(page).getByRole('checkbox', { name: 'Selecionar todas as linhas' }).check()
  await page.getByRole('button', { name: 'Vincular ao IP' }).click()
  await dialog.getByRole('button', { name: 'Voltar ao IP do orçamento' }).click()
  await expect(dialog).toBeHidden()
  await expect(insumos(page)).toHaveCount(linhas)
})
