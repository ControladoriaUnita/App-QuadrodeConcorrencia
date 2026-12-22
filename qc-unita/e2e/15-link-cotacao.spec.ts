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

  // No celular a página não rola para o lado (tabela larga rola dentro dela mesma)
  const tela = page.viewportSize()!
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: 'test-results/cotacao-celular.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.setViewportSize(tela)

  await page.getByLabel('Não possuo Areia média - (NBR 7211)').check()
  await expect(page.getByLabel('Preço unitário de Areia média - (NBR 7211)')).toBeDisabled()
  // Prazo em dias úteis: só números
  const prazo = page.getByLabel('Prazo de execução (dias úteis)')
  await prazo.clear()
  await prazo.pressSequentially('2a0 dias')
  await expect(prazo).toHaveValue('20')
  // Validade da proposta: a partir de hoje
  await expect(page.getByLabel('Validade da proposta')).toHaveAttribute('min', /^\d{4}-\d{2}-\d{2}$/)
  // Sem o arquivo e as condições comerciais não envia, e diz o que falta
  for (const campo of ['Condição de pagamento', 'Forma de reajuste', 'Nº da proposta', 'Validade da proposta']) await page.getByLabel(campo).fill('')
  const enviar = page.getByRole('button', { name: /Enviar cotação|Reenviar cotação/ })
  await enviar.click()
  await expect(page.getByText(/Preencha as condições comerciais: Condição de pagamento, .*Anexe o arquivo da proposta\./)).toBeVisible()
  await page.screenshot({ path: 'test-results/cotacao-obrigatorios.png', fullPage: true })
  await page.getByLabel('Condição de pagamento').fill('28 ddl')
  await page.getByLabel('Forma de reajuste').fill('Fixo')
  await page.getByLabel('Nº da proposta').fill('S/N')
  await page.getByLabel('Validade da proposta').fill('2099-12-31')
  // Qualquer formato de arquivo; anexar não apaga o que já foi digitado
  await page.getByLabel('Arquivo da proposta').setInputFiles({ name: 'Proposta.dwg', mimeType: '', buffer: Buffer.from('dwg') })
  await expect(page.getByText('Proposta.dwg')).toBeVisible()
  await expect(page.getByLabel('Condição de pagamento')).toHaveValue('28 ddl')
  await enviar.click()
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
