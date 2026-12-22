import { MODULO_MEDICOES } from '../src/lib/modules'
import { abrirAlpha, entrarComo, expect, nav, test } from './fixtures'

// Contratos e estrutura vêm do UAU simulado (contrato 501 com a Torre A; 502 sem estrutura).

test('medição: engenheira lança por pavimento, gerente aprova e a medição vai ao UAU', async ({ page }) => {
  test.skip(!MODULO_MEDICOES, 'Medições fora do menu')
  await abrirAlpha(page)
  await entrarComo(page, 'Marina Costa')
  await nav(page).getByRole('link', { name: 'Medições de contratos' }).click()
  await expect(page.getByRole('combobox', { name: 'Contrato (UAU)' })).toContainText('nº 501')

  // Nome longo do fornecedor não invade o indicador ao lado
  const fornecedor = page.getByText('Construtora Horizonte Serviços Ltda', { exact: true })
  const [valor, coluna] = await Promise.all([fornecedor.boundingBox(), fornecedor.locator('xpath=../..').boundingBox()])
  expect(valor!.x + valor!.width).toBeLessThanOrEqual(coluna!.x + coluna!.width)

  await page.getByRole('button', { name: 'Nova medição' }).click()
  await page.getByRole('radiogroup', { name: 'Visão' }).getByText('Tabela').click()
  await page.getByLabel('IS00101 no pavimento 01.02').fill('10')
  await page.getByRole('button', { name: 'Salvar e enviar para aprovação' }).click()
  const linha = page.getByRole('row').filter({ hasText: 'IS00101' })
  await expect(linha).toContainText('Em aprovação')
  await expect(linha).toContainText('2º pavimento')

  // A pendência chega em Minhas aprovações e abre a medição
  await entrarComo(page, 'Roberto Lima')
  await nav(page).getByRole('link', { name: 'Minhas aprovações' }).click()
  await expect(page.getByText('Nenhum pagamento na sua vez')).toBeVisible()
  await page.getByRole('row').filter({ hasText: 'Contrato 501 · medição' }).click()
  await linha.getByRole('button', { name: 'Aprovar' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Aprovar' }).click()
  await expect(linha).toContainText('Aprovada')

  await entrarComo(page, 'Marina Costa')
  await linha.getByRole('button', { name: 'Enviar ao UAU' }).click()
  await page.getByRole('dialog').getByLabel('Mês PL (planejamento)').fill('2027-01')
  await page.getByRole('dialog').getByRole('button', { name: 'Enviar ao UAU' }).click()
  await expect(linha).toContainText('No UAU · nº')
  await expect(linha.getByRole('button', { name: 'Excluir' })).toHaveCount(0)

  // Só o administrador exclui depois do envio, avisado de que o UAU não muda
  await entrarComo(page, 'Lucas · Controladoria')
  await linha.getByRole('button', { name: 'Excluir' }).click()
  await expect(page.getByRole('dialog')).toContainText('continua lá')
  await page.getByRole('dialog').getByRole('button', { name: 'Excluir' }).click()
  await expect(linha).toHaveCount(0)
})

test('sem o módulo, Medições não aparece no menu', async ({ page }) => {
  test.skip(MODULO_MEDICOES, 'módulo liberado')
  await abrirAlpha(page)
  await entrarComo(page, 'Lucas · Controladoria')
  await expect(nav(page).getByRole('link', { name: 'Medições de contratos' })).toHaveCount(0)
})
