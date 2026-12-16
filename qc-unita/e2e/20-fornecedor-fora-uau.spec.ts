import { expect, test } from './fixtures'

test('fornecedor fora do UAU entra no QC só com CNPJ e e-mail, com o link para pedir o cadastro', async ({ page }) => {
  await page.goto('/obras')
  await page.getByRole('link', { name: /Residencial Alpha/ }).click()
  await page.getByRole('link', { name: /QC-0003/ }).first().click()
  await page.getByRole('tab', { name: /Fornecedores e condições/ }).click()

  await page.getByRole('button', { name: /Convidar por CNPJ e e-mail/ }).click()
  await page.getByLabel('CNPJ').fill('11.222.333/0001-82')
  await page.getByPlaceholder('contato@fornecedor.com.br').fill('cotacao@fora-uau.example')
  await page.getByRole('button', { name: 'Convidar', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('CNPJ inválido')

  await page.getByLabel('CNPJ').fill('11.222.333/0001-81')
  await page.getByRole('button', { name: 'Convidar', exact: true }).click()
  const card = page.getByRole('heading', { name: /11\.222\.333\/0001-81/ })
  await expect(card).toContainText('Fora do UAU')
  await expect(page.getByRole('link', { name: 'Solicitar cadastro' })).toHaveAttribute('href', 'https://cadastro.exemplo/solicitar')
  // O link de cotação já sai para o e-mail informado
  await expect(page.getByLabel('E-mail de cotação de 11.222.333/0001-81')).toHaveValue('cotacao@fora-uau.example')
})
