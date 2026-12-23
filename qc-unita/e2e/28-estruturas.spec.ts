import { abrirAlpha, entrarComo, expect, nav, test } from './fixtures'

test('gera a torre no padrão do UAU, salva, envia e trava', async ({ page }) => {
  await abrirAlpha(page)
  await entrarComo(page, 'Lucas · Controladoria')
  await nav(page).getByRole('link', { name: 'Estruturas de contrato' }).click()
  await page.getByRole('button', { name: 'Nova estrutura' }).click()
  await page.getByLabel(/^Descrição/).first().fill('Torre única')
  await page.getByLabel('Pavimentos', { exact: true }).fill('16')
  await page.getByLabel('Halls').fill('16')
  await page.getByLabel('Áreas comuns').fill('10')
  await page.getByRole('button', { name: 'Gerar linhas' }).click()
  // 1 torre + 16 pavimentos + 16 halls + 10 áreas comuns
  await expect(page.getByText('43 linha(s).')).toBeVisible()
  await expect(page.getByLabel('Código do item').last()).toHaveValue('AC-10')
  await page.getByRole('button', { name: 'Salvar' }).click()

  const linha = page.getByRole('listitem').filter({ hasText: 'Torre única' })
  await expect(linha).toContainText('Rascunho')
  await expect(linha).toContainText('42 unidade(s) de medição')
  await linha.getByRole('button', { name: 'Enviar ao UAU' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Enviar ao UAU' }).click()
  await expect(linha).toContainText('UAU nº')
  await expect(linha.getByRole('button', { name: 'Excluir' })).toHaveCount(0)
  await linha.getByRole('button', { name: 'Ver linhas' }).click()
  await expect(page.getByLabel('Sequência').first()).toBeDisabled()
})
