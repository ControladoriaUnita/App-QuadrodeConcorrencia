/**
 * A função da Vercel é compilada para CommonJS, e o Node de lá não faz require() de pacote só-ESM.
 * Um pacote assim importado no topo de qualquer arquivo do servidor derruba a API inteira ao
 * iniciar (v70: write-excel-file → is-stream). Cada pacote importado no topo tem de carregar
 * com require() sem o suporte a ESM; os demais vão por import() dinâmico, na hora do uso.
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const ROOT = join(__dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [join(ROOT, dir, e.name)] : [],
  )
}

it('pacotes importados no topo do servidor carregam com require() sem suporte a ESM', () => {
  const packages = new Set<string>()
  for (const file of ['api', 'server', 'shared'].flatMap(sources)) {
    for (const m of readFileSync(file, 'utf8').matchAll(/^import\s+(?!type\b)[^'"]*?from\s+'([^'.][^']*)'/gm)) {
      if (!m[1]!.startsWith('node:') && !m[1]!.startsWith('@/') && !m[1]!.startsWith('@shared/')) packages.add(m[1]!)
    }
  }
  expect(packages.size).toBeGreaterThan(0)
  const script = [...packages].map((p) => `require(${JSON.stringify(p)})`).join(';')
  const run = spawnSync(process.execPath, ['--no-experimental-require-module', '-e', script], { cwd: ROOT, encoding: 'utf8' })
  expect(run.stderr.split('\n').find((l) => /Error/.test(l)) ?? '', `pacotes: ${[...packages].join(', ')}`).toBe('')
})
