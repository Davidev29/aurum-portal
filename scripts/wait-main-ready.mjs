// Aguarda o bundle do main ficar sintaticamente íntegro antes de abrir o Electron.
// O tsup --watch reescreve dist-electron/main.cjs no lugar; abrir o Electron
// nesse instante lançava "SyntaxError: Invalid or unexpected token".
//
// Antes: um processo `node --check` novo a cada 750 ms (até 180 s).
// Agora: observa tamanho/mtime do arquivo (barato) e só roda `node --check`
// quando o arquivo existe e ficou estável por alguns ciclos consecutivos. Se a
// checagem falhar (arquivo truncado no meio de uma escrita), espera uma nova
// estabilização e checa de novo.
import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const file = process.argv[2] ?? 'dist-electron/main.cjs'
const TIMEOUT_MS = 180_000
const POLL_MS = 500
const STABLE_CYCLES = 2

const deadline = Date.now() + TIMEOUT_MS

function snapshot() {
  try {
    const stats = statSync(file)
    return { size: stats.size, mtimeMs: stats.mtimeMs }
  } catch {
    return null
  }
}

function checkSyntax() {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  return {
    ok: result.status === 0,
    detail: `${result.stderr ?? ''}${result.stdout ?? ''}`.trim(),
  }
}

let previous = null
let stable = 0
let checks = 0
let lastError = ''

while (Date.now() < deadline) {
  const current = snapshot()

  if (!current) {
    previous = null
    stable = 0
    await sleep(POLL_MS)
    continue
  }

  stable =
    previous && current.size === previous.size && current.mtimeMs === previous.mtimeMs
      ? stable + 1
      : 0
  previous = current

  if (stable >= STABLE_CYCLES) {
    checks += 1
    const result = checkSyntax()
    if (result.ok) {
      console.log(
        `[wait-main-ready] ${file} pronto (${current.size} bytes, checagem ${checks} após estabilizar).`,
      )
      process.exit(0)
    }
    lastError = result.detail
    // Pode ter sido truncado entre a estabilização e a checagem: exigir nova
    // estabilização antes de checar outra vez.
    stable = 0
  }

  await sleep(POLL_MS)
}

console.error(
  `[wait-main-ready] ${file} não ficou pronto em 180s. Último erro:\n${lastError || '(arquivo nunca apareceu)'}`,
)
process.exit(1)
