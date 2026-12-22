/**
 * Tela de entrar (Kit - Tela de Login Unità + Kit - Login Microsoft). No modo demonstração não há
 * Supabase: a tela aparece com o botão da Microsoft desligado e um atalho para a demonstração.
 */
import { APP_VERSION } from '../src/lib/version'
import { expect, test } from './fixtures'

test('tela de entrar no visual Unità, só com a conta Microsoft', async ({ page }) => {
  await page.goto('/entrar')
  await expect(page.getByRole('heading', { level: 2, name: 'Quadro de concorrência' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: 'Bem-vindo' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Entrar com Microsoft 365/ })).toBeDisabled()
  // Sem e-mail e senha, nem "esqueci minha senha"
  await expect(page.getByLabel('Senha')).toHaveCount(0)
  await expect(page.getByText('Esqueci minha senha')).toHaveCount(0)
  // O CSS isolado do kit carregou (botão de 48 px do kit)
  await expect(page.locator('.ul-botao').first()).toHaveCSS('height', '48px')
  await expect(page.getByRole('img', { name: 'Unità Engenharia' })).toBeVisible()

  await expect(page.getByText(`uso interno · ${APP_VERSION}`)).toBeVisible()

  await page.getByRole('link', { name: 'Entrar na demonstração' }).click()
  await expect(page).not.toHaveURL(/\/entrar/)
})

test('link antigo de redefinir senha leva para a tela de entrar', async ({ page }) => {
  await page.goto('/redefinir-senha')
  await expect(page).toHaveURL(/\/entrar$/)
  await expect(page.getByRole('button', { name: /Entrar com Microsoft 365/ })).toBeVisible()
})
