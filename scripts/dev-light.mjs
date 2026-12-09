// Launcher de desenvolvimento com perfil isolado: userData fora do OneDrive e
// sem os dados reais do usuário (certificados, documentos, filesRoot, workers).
// Uso: npm run dev:light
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

console.log(`[dev-light] Perfil de desenvolvimento isolado: ${profileDir}`)
console.log(
  '[dev-light] Aviso: perfil de dev isolado, sem certificados/documentos reais (banco novo e vazio).',
)
console.log('[dev-light] Para o perfil real do usuário, use: npm run dev')

// No Windows, .cmd não é executável direto pelo CreateProcess (EINVAL no
// Node >= 20): roda via cmd.exe. Sem `shell: true` para não perder o grupo de
// processos no Ctrl+C.
const child =
  process.platform === 'win32'
    ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'npm run dev'], {
        stdio: 'inherit',
        env: { ...process.env, AURUMBIT_USER_DATA: profileDir },
      })
    : spawn('npm', ['run', 'dev'], {
        stdio: 'inherit',
        env: { ...process.env, AURUMBIT_USER_DATA: profileDir },
      })

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal)
  })
}

child.on('error', (error) => {
  console.error(`[dev-light] Falha ao iniciar npm run dev: ${error.message}`)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (code !== null) {
    process.exit(code)
  }
  process.exit(signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)
})
