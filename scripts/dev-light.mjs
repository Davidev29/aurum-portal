// Launcher de desenvolvimento com perfil isolado: userData fora do OneDrive e
// sem os dados reais do usuário (certificados, documentos, filesRoot, workers).
// Default de `npm run dev` (alias: `npm run dev:light`).
// Sem dependências: só módulos nativos do Node.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const profileDir =
  process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'aurumbit-portal-dev')
    : path.join(
        process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'),
        'aurumbit-portal-dev',
      )

mkdirSync(profileDir, { recursive: true })

const devEnv = {
  ...process.env,
  AURUMBIT_USER_DATA: profileDir,
  // Nunca 0: o pipeline fiscal continua ativo, só com menos paralelismo para
  // não disputar CPU com Next/tsup/GPU na máquina de desenvolvimento.
  AURUMBIT_DFE_WORKERS: '2',
}

console.log(`[dev-light] Perfil de desenvolvimento isolado por padrão: ${profileDir}`)
console.log(
  '[dev-light] Banco novo e vazio, sem certificados/documentos reais; workers fiscais com 2 threads.',
)
console.log('[dev-light] Para usar os dados reais do usuário, rode: npm run dev:full')

// No Windows, .cmd não é executável direto pelo CreateProcess (EINVAL no
// Node >= 20): roda via cmd.exe. Sem `shell: true` para não perder o grupo de
// processos no Ctrl+C.
const child =
  process.platform === 'win32'
    ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'npm run dev:full'], {
        stdio: 'inherit',
        env: devEnv,
      })
    : spawn('npm', ['run', 'dev:full'], {
        stdio: 'inherit',
        env: devEnv,
      })

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal)
  })
}

child.on('error', (error) => {
  console.error(`[dev-light] Falha ao iniciar npm run dev:full: ${error.message}`)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (code !== null) {
    process.exit(code)
  }
  process.exit(signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)
})
