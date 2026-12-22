/**
 * Bateria por perfil: cada cargo abre todas as telas do seu menu e todas as abas do QC, e as telas que não
 * são dele pelo endereço. Nenhuma pode ficar em branco, mostrar valor quebrado ou dar erro.
 * Só lê (o cargo da Paula volta no fim), por isso roda primeiro, com os QCs do seed em todas as situações.
 */
import type { Page } from '@playwright/test'
import { abrirAlpha, entrarComo, expect, nav, test } from './fixtures'

const ADMIN = '00000000-0000-4000-8000-000000000001'
const PAULA = '00000000-0000-4000-8000-000000000006'

async function telaSadia(page: Page, onde: string) {
  await page.waitForLoadState('networkidle')
  const main = page.getByRole('main').first()
  await expect(main, `${onde}: tela em branco`).toContainText(/\S.{19}/)
  expect.soft(await main.innerText(), `${onde}: valor quebrado`).not.toMatch(/\bundefined\b|\bNaN\b|\[object |Invalid Date|\bnull\b/)
}

/** Troca o cargo da Paula Reis (os cargos sem usuário de demonstração são testados com ela) */
async function cargoDaPaula(page: Page, key: string) {
  const headers = { 'x-demo-user': ADMIN }
  const config = await (await page.request.get('/api/access', { headers })).json()
  const role = config.roles.find((r: { key: string }) => r.key === key)
  const res = await page.request.put(`/api/access/users/${PAULA}`, { headers, data: { fullName: 'Paula Reis', active: true, grants: [{ roleId: role.id, workId: null }] } })
  expect(res.ok(), await res.text()).toBe(true)
}

const PERFIS = [
  ['Administrador', 'Lucas · Controladoria'], ['Suprimentos', 'Adriano Carvalho'], ['Engenharia', 'Marina Costa'], ['Gerente', 'Roberto Lima'], ['Diretoria', 'Helena Duarte'],
  ['Planejamento', 'Paula Reis', 'planning'], ['Visualizador', 'Paula Reis', 'viewer'], ['Orçamentos', 'Paula Reis', 'budget'],
] as const

for (const [cargo, pessoa, chave] of PERFIS) {
  test(`${cargo}: todas as telas e abas abrem sem erro`, async ({ page, problems }) => {
    test.setTimeout(90_000)
    if (chave) await cargoDaPaula(page, chave)
    await abrirAlpha(page)
    await entrarComo(page, pessoa)
    await expect(nav(page)).toBeVisible()
    await page.waitForLoadState('networkidle')
    const menu = (await nav(page).getByRole('link').all()).map((l) => l.getAttribute('href'))
    const telas = (await Promise.all(menu)).filter((h): h is string => !!h)
    expect(telas.length).toBeGreaterThan(5)
    for (const t of telas) {
      await page.goto(t)
      await telaSadia(page, `${cargo} em ${t}`)
    }
    const quadro = telas.find((t) => t.endsWith('/concorrencias'))!
    for (const qc of [/Pavimentação externa/, /Contrapiso/, /Terraplenagem/]) {
      await page.goto(quadro)
      await page.getByRole('link', { name: qc }).first().click()
      await expect(page.getByRole('tab').first()).toBeVisible()
      for (const aba of await page.getByRole('tab').all()) {
        await aba.click()
        await telaSadia(page, `${cargo}, ${qc.source}, aba ${await aba.innerText()}`)
      }
    }
    expect(problems, 'nas telas do próprio menu').toEqual([])
    // Pelo endereço, a tela que não é do cargo avisa; o 403 da API é a resposta esperada
    for (const t of ['/de-para', '/integracao', '/usuarios', '/backup', '/minhas-aprovacoes', '/fornecedores', ...['contratos', 'assistente-de-pagamentos', 'medicoes'].map((x) => quadro.replace('concorrencias', x))]) {
      if (telas.includes(t)) continue
      await page.goto(t)
      await telaSadia(page, `${cargo} (sem acesso) em ${t}`)
    }
    const resto = problems.filter((p) => !/status of 403/.test(p))
    problems.splice(0, problems.length, ...resto)
    if (chave) await cargoDaPaula(page, 'planning')
  })
}
