// Aguarda o bundle do main ficar sintaticamente íntegro antes de abrir o Electron.
// O tsup --watch reescreve dist-electron/main.cjs no lugar; abrir o Electron
// nesse instante lançava "SyntaxError: Invalid or unexpected token".
import { spawnSync } from 'node:child_process'

const file = process.argv[2] ?? 'dist-electron/main.cjs'
const deadline = Date.now() + 180_000
let attempt = 0
let lastError = ''

while (Date.now() < deadline) {
  attempt += 1
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status === 0) {
    console.log(`[wait-main-ready] ${file} íntegro (tentativa ${attempt}).`)
    process.exit(0)
  }
  lastError = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim()
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750)
}

console.error(`[wait-main-ready] ${file} continuou inválido após 180s. Último erro:\n${lastError}`)
process.exit(1)
