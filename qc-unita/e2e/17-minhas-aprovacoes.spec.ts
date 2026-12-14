import { abrirAlpha, entrarComo, expect, nav, test } from './fixtures'

// Só lê. Depende do 06: a Engenharia já aprovou o Contrapiso (QC-0002), que agora está na vez da Gerência.

test('minhas aprovações lista só os QCs na vez do usuário e abre o QC na aba Aprovações', async ({ page }) => {
  await abrirAlpha(page)
  await entrarComo(page, 'Marina Costa')
  await nav(page).getByRole('link', { name: 'Minhas aprovações' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Minhas aprovações' })).toBeVisible()
  await expect(page.getByText('Nenhuma concorrência na sua vez')).toBeVisible()

  await entrarComo(page, 'Roberto Lima')
  const linha = page.getByRole('row').filter({ hasText: 'Contrapiso' })
  await expect(linha).toContainText('Gerente / Coordenador de Obra')
  await linha.click()
  await expect(page).toHaveURL(/\/qc\/[^/?]+\?aba=aprovacoes/)
  await expect(page.getByText('Etapa atual:')).toContainText('Gerente')
})
