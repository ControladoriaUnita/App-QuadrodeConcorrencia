import { abrirQc, expect, test } from './fixtures'

const usuario = (n: number) => ({ 'x-demo-user': `00000000-0000-4000-8000-00000000000${n}` })

test('QC de material: aprovado, gera AP do saldo no lugar do contrato', async ({ page }) => {
  await abrirQc(page, 'Pavimentação externa e passeio')
  const id = page.url().match(/\/qc\/([^/?]+)/)![1]
  const qc = async () => (await page.request.get(`/api/competitions/${id}`, { headers: usuario(2) })).json()
  // O 11 deixa uma cotação escolhida pela metade neste QC; aqui vale a vencedora única
  const inicio = await qc()
  for (const i of inicio.items.filter((x: { chosenSupplierId: string | null }) => x.chosenSupplierId)) {
    expect((await page.request.patch(`/api/revisions/${inicio.revision.id}/items/${i.id}`, { headers: usuario(2), data: { chosenSupplierId: null } })).ok()).toBe(true)
  }
  await page.reload()
  await page.getByRole('tab', { name: /Dados do QC/ }).click()
  await page.getByLabel('Tipo do pedido').selectOption({ label: 'Material' })
  await page.getByLabel('Início do serviço').fill('2027-01-04')
  await page.getByLabel('Término do serviço').fill('2027-03-31')
  await page.getByLabel('Engenheiro responsável').fill('Eng. Teste E2E')
  await page.getByLabel('Suprimentos responsável').fill('Supr. Teste E2E')
  await page.getByLabel('Empresa vencedora').selectOption({ index: 1 })
  await page.getByLabel('Justificativa da escolha').fill('Melhor proposta completa.')
  await page.getByRole('button', { name: 'Salvar' }).click()

  // A aba do contrato dá lugar à dos pagamentos, com o envio do QC
  await page.getByRole('tab', { name: /Pagamentos \(AP\)/ }).click()
  await expect(page.getByRole('tab', { name: /Solicitação de contrato/ })).toHaveCount(0)
  await expect(page.getByText('Saldo disponível depois da aprovação')).toBeVisible()

  // Envio e aprovação pela API (as telas de aprovação têm teste próprio)
  const { id: rid, number } = (await qc()).revision
  // Na suíte completa o 22 já deixou este QC em revisão, e a revisão é enviada pelo mapa
  if (number > 0) await page.getByRole('tab', { name: /Mapa de cotação/ }).click()
  await expect(page.getByRole('button', { name: number > 0 ? 'Enviar revisão para aprovação' : 'Enviar QC para aprovação' })).toBeVisible()
  await page.getByRole('tab', { name: /Pagamentos \(AP\)/ }).click()
  const envio = await page.request.post(`/api/revisions/${rid}/submit`, { headers: usuario(2), data: {} })
  expect(envio.status(), await envio.text()).toBe(200)
  for (const a of (await qc()).approvals) {
    for (const n of [2, 3, 4, 5]) {
      const r = await page.request.post(`/api/revisions/${rid}/approvals`, { headers: usuario(n), data: { stepOrder: a.stepOrder, decision: 'approved', comment: 'De acordo.' } })
      if (r.ok()) break
    }
  }
  expect((await qc()).revision.status).toBe('approved')

  await page.reload()
  await page.getByRole('button', { name: 'Gerar AP do saldo' }).click()
  await expect(page).toHaveURL(/assistente-de-pagamentos\?p=/)
  await page.getByRole('button', { name: 'Editar' }).click()
  const dialogo = page.getByRole('dialog')
  await expect(dialogo.getByText(/Aprovado a R\$/).first()).toBeVisible()
  const quantidade = dialogo.getByLabel(/^Quantidade de /).first()
  await quantidade.fill('1')
  await quantidade.press('Tab')
  const soma = await dialogo.getByText(/^Total/).locator('strong').innerText()
  await dialogo.getByLabel('Valor da parcela').fill(soma.replace(/[^\d,]/g, ''))
  await dialogo.getByLabel('Valor da parcela').press('Tab')
  await dialogo.getByLabel('Previsão de entrega').fill('2027-01-20')
  await dialogo.getByRole('button', { name: 'Salvar rascunho' }).click()
  await expect(dialogo).toHaveCount(0)
  await page.getByRole('button', { name: 'Concluir AP' }).click()
  await expect(page.getByText('Vale a aprovação do QC.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enviar ao UAU' })).toBeVisible()

  // De volta ao QC, o AP aparece e o saldo diminuiu
  await page.getByRole('link', { name: /^QC-/ }).click()
  await expect(page.getByRole('link', { name: /^AP-/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Gerar AP do saldo' })).toBeEnabled()
  await page.screenshot({ path: 'test-results/qc-material.png', fullPage: true })
})
