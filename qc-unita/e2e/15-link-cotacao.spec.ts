/**
 * Link de cotação: o comprador envia o link a um fornecedor do mapa; o fornecedor entra com o código
 * que chega por e-mail (caixa de saída do modo demonstração), marca "Não possuo" num item e envia;
 * o mapa mostra "não possui" na célula dele.
 */
import { abrirQc, entrarComo, expect, test } from './fixtures'

test('fornecedor responde a cotação pelo link e o mapa recebe os preços', async ({ page }) => {
  await page.goto('/obras')
  await entrarComo(page, 'Adriano Carvalho')
  await abrirQc(page, 'Materiais básicos')
  await page.getByRole('tab', { name: /Fornecedores e condições/ }).click()

  const email = page.getByLabel('E-mail de cotação de Horizonte')
  await email.fill('orcamentos@horizonte.example')
  await page.getByRole('row', { name: /Horizonte/ }).getByRole('button', { name: 'Enviar link' }).click()
  const linkBox = page.getByLabel('Link de cotação de Horizonte')
  await expect(linkBox).toHaveValue(/\/cotacao\/[\w-]{40,}$/)
  const url = await linkBox.inputValue()
  await expect(page.getByRole('row', { name: /Horizonte/ }).getByText('Link enviado')).toBeVisible()

  // --- o fornecedor, sem login
  await page.goto(url)
  await expect(page.getByRole('heading', { name: /Materiais básicos/ })).toBeVisible()
  await page.getByRole('button', { name: 'Enviar código por e-mail' }).click()
  await expect(page.getByText(/Código enviado para or•+@horizonte\.example/)).toBeVisible()
  const outbox = (await (await page.request.get('/api/dev-outbox')).json()) as { subject: string }[]
  const code = /(\d{6})/.exec(outbox[0]!.subject)![1]!
  await page.getByLabel('Código de acesso').fill(code)
  await page.getByRole('button', { name: 'Abrir a cotação' }).click()

  await expect(page.getByRole('heading', { name: 'Itens da cotação' })).toBeVisible()
  // Nada do orçamento da Unità nem dos concorrentes
  await expect(page.getByText(/orçad/i)).toHaveCount(0)
  await expect(page.getByText('Mineira')).toHaveCount(0)

  await page.getByLabel('Não possuo Areia média - (NBR 7211)').check()
  await expect(page.getByLabel('Preço unitário de Areia média - (NBR 7211)')).toBeDisabled()
  // Prazo em dias úteis: só números
  const prazo = page.getByLabel('Prazo de execução (dias úteis)')
  await prazo.clear()
  await prazo.pressSequentially('2a0 dias')
  await expect(prazo).toHaveValue('20')
  // Validade da proposta: a partir de hoje
  await expect(page.getByLabel('Validade da proposta')).toHaveAttribute('min', /^\d{4}-\d{2}-\d{2}$/)
  await page.getByRole('button', { name: /Enviar cotação|Reenviar cotação/ }).click()
  await expect(page.getByText('Cotação enviada')).toBeVisible()

  // --- de volta à Unità: o mapa mostra "não possui" e a aba Fornecedores, "Respondeu"
  await abrirQc(page, 'Materiais básicos')
  await page.getByRole('tab', { name: /Mapa de cotação/ }).click()
  await expect(page.getByLabel('Preço unitário de Horizonte para IM00013')).toHaveAttribute('placeholder', 'não possui')
  await page.getByRole('tab', { name: /Fornecedores e condições/ }).click()
  await expect(page.getByRole('row', { name: /Horizonte/ }).getByText('Respondeu')).toBeVisible()
})

test('link inválido mostra aviso, sem erro na página', async ({ page, problems }) => {
  await page.goto('/cotacao/link-que-nao-existe-1234567890')
  await expect(page.getByText('Não foi possível abrir a cotação')).toBeVisible()
  await expect(page.getByText(/Link inválido ou cancelado/)).toBeVisible()
  // O navegador registra o 404 da API no console: é a resposta esperada para link inválido
  const rest = problems.filter((p) => !/status of 404/.test(p))
  problems.splice(0, problems.length, ...rest)
})
