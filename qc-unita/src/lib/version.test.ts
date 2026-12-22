import { existsSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { APP_VERSION } from './version'

// O CHANGELOG fica fora de qc-unita: pula se o build receber só esta pasta
it.skipIf(!existsSync('../CHANGELOG.md'))('a versão da tela de entrar é a mais nova do CHANGELOG', () => {
  expect(APP_VERSION).toBe(readFileSync('../CHANGELOG.md', 'utf8').match(/^## (v\d+)/m)?.[1])
})
