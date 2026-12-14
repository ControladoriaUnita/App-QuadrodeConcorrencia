/**
 * Roda o verificar no código já commitado e marca essa versão do app como aprovada:
 * o pre-push (.githooks/pre-push) não repete a verificação ao enviar ao main.
 */
import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const git = (args) => execSync(`git ${args}`, { encoding: 'utf8' }).trim()
if (git('status --porcelain -- .')) {
  console.error('verificar:commit: há mudanças não commitadas em qc-unita. Commite antes.')
  process.exit(1)
}
const arvore = git('rev-parse HEAD:qc-unita')
execSync('npm run verificar', { stdio: 'inherit' })
writeFileSync(`${git('rev-parse --git-common-dir')}/qc-verificado`, `${arvore}\n`)
console.log('verificar:commit: versão marcada como verificada.')
