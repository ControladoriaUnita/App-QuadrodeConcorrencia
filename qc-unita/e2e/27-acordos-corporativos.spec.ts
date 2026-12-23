import { abrirAlpha, entrarComo, expect, nav, test } from './fixtures'

test('amarra a verba do acordo, vê a reserva no orçamento e gera o processo', async ({ page }) => {
  await abrirAlpha(page)
  await entrarComo(page, 'Lucas · Controladoria')
  await nav(page).getByRole('link', { name: 'Acordos corporativos' }).click()
  const acordo = page.getByRole('region', { name: 'Acordo 35' })
  await expect(acordo.getByText('Vigente')).toBeVisible()
  await expect(page.getByText('AREIA - VENCIDO')).toHaveCount(0)
  await expect(acordo.getByRole('button', { name: 'Gerar processo' })).toBeDisabled()

  await acordo.getByRole('button', { name: 'Amarrar verba' }).click()
  const dialogo = page.getByRole('dialog')
  const verba = dialogo.getByLabel(/^Verba de IM00012/).first()
  await verba.fill('70')
  await verba.press('Tab')
  await dialogo.getByRole('button', { name: 'Salvar verbas' }).click()
  await expect(dialogo).toHaveCount(0)
  await expect(acordo.getByRole('table')).toContainText('R$ 70,00')

  await acordo.getByRole('button', { name: 'Gerar processo' }).click()
  await expect(page.getByText('Gerado pelo acordo corporativo nº 35')).toBeVisible()
  await page.getByRole('button', { name: 'Editar' }).click()
  const quantidade = dialogo.getByLabel('Quantidade', { exact: true })
  await quantidade.fill('200')
  await quantidade.press('Tab')
  // 200 × R$ 0,70 passa dos R$ 70,00 amarrados
  await expect(dialogo.getByLabel('Valor', { exact: true })).toHaveValue('140,00')
  await expect(dialogo.getByText('Passa da verba amarrada ao acordo.')).toBeVisible()
  await dialogo.getByRole('button', { name: 'Cancelar' }).click()

  await nav(page).getByRole('link', { name: 'Acordos corporativos' }).click()
  await expect(acordo.getByRole('list', { name: 'Processos do acordo 35' })).toContainText('Rascunho')
})
