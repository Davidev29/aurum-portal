#!/usr/bin/env node
// Diagnóstico do ambiente de desenvolvimento do AurumBit Portal.
// Uso: npm run dev:doctor
// Sem dependências: só módulos nativos do Node. Não altera nada.
import { spawnSync } from 'node:child_process'
import { existsSync, promises as fsPromises, statfsSync } from 'node:fs'
import { connect } from 'node:net'
import os from 'node:os'
import path from 'node:path'

const repoRoot = process.cwd()
const MIN_NODE_MAJOR = 22
const WARN_ARTIFACTS_BYTES = 500 * 1024 ** 2
const WARN_FREE_DISK_BYTES = 20 * 1024 ** 3
const WARN_FREE_RAM_BYTES = 2 * 1024 ** 3
const DEV_PORT = 3002
const ARTIFACT_DIRS = ['.next', 'dist', 'media', 'dist-electron']

const counts = { PASS: 0, WARN: 0, FAIL: 0, INFO: 0 }

function report(level, message, recommendation) {
  counts[level] += 1
  console.log(`[${level}] ${message}`)
  if (recommendation) console.log(`       -> ${recommendation}`)
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

async function directorySize(dir) {
  let total = 0
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    let entries
    try {
      entries = await fsPromises.readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(fullPath)
      else if (entry.isFile()) {
        try {
          total += (await fsPromises.stat(fullPath)).size
        } catch {
          // arquivo removido no meio da varredura (ex.: build rodando): ignora
        }
      }
    }
  }
  return total
}

function isPortOpen(port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' })
    const finish = (open) => {
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

console.log(`[dev-doctor] ${repoRoot}`)
console.log('')

// 1. Sincronização de nuvem ativa (o nome da pasta sozinho não prova nada:
// uma pasta "OneDrive" órfã, sem cliente rodando e sem SyncRootManager, é
// disco local comum).
function oneDriveSyncActive() {
  if (process.platform !== 'win32') return false
  const tasklist = spawnSync('tasklist', ['/FI', 'IMAGENAME eq OneDrive.exe', '/NH'], {
    encoding: 'utf8',
  })
  if ((tasklist.stdout ?? '').toLowerCase().includes('onedrive.exe')) return true
  const syncRoots = spawnSync(
    'reg',
    ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\SyncRootManager'],
    { encoding: 'utf8' },
  )
  return syncRoots.status === 0 && (syncRoots.stdout ?? '').trim().length > 0
}

if (repoRoot.toLowerCase().includes('onedrive')) {
  if (oneDriveSyncActive()) {
    report(
      'WARN',
      `Repositório em pasta do OneDrive com sincronização ativa: ${repoRoot}`,
      'Mova o checkout para fora da pasta sincronizada ou pause a sincronização de .next/, dist/, media/ e dist-electron/ (a sincronização disputa I/O com builds e watchers).',
    )
  } else {
    report(
      'INFO',
      `Pasta com nome OneDrive, mas sem sincronização ativa: ${repoRoot}`,
      'Nenhum cliente OneDrive rodando e nenhum SyncRootManager registrado: é disco local comum, sem disputa de I/O.',
    )
  }
} else {
  report('PASS', `Repositório fora de pasta sincronizada: ${repoRoot}`)
}

// 2. Tamanho dos artefatos de build/mídia
const sizes = []
for (const dir of ARTIFACT_DIRS) {
  const fullPath = path.join(repoRoot, dir)
  sizes.push({ dir, bytes: existsSync(fullPath) ? await directorySize(fullPath) : 0 })
}
const totalArtifacts = sizes.reduce((sum, item) => sum + item.bytes, 0)
const sizeDetails = sizes.map((item) => `${item.dir} ${formatBytes(item.bytes)}`).join(', ')
if (totalArtifacts > WARN_ARTIFACTS_BYTES) {
  report(
    'WARN',
    `Artefatos somam ${formatBytes(totalArtifacts)} (${sizeDetails})`,
    'Acima de 500 MB: rode npm run dev:clean e apague builds antigos (dist/) e mídia não usada (media/).',
  )
} else {
  report('PASS', `Artefatos: ${formatBytes(totalArtifacts)} (${sizeDetails})`)
}

// 3. Espaço livre em disco
try {
  const stats = statfsSync(repoRoot)
  const freeDisk = stats.bavail * stats.bsize
  if (freeDisk < WARN_FREE_DISK_BYTES) {
    report(
      'WARN',
      `Espaço livre em disco: ${formatBytes(freeDisk)}`,
      'Menos de 20 GB livres: limpe .next/dist antigos, cache do Electron e mídia não usada.',
    )
  } else {
    report('PASS', `Espaço livre em disco: ${formatBytes(freeDisk)}`)
  }
} catch {
  report('WARN', 'Não foi possível medir o espaço livre em disco')
}

// 4. RAM
const totalRam = os.totalmem()
const freeRam = os.freemem()
if (freeRam < WARN_FREE_RAM_BYTES) {
  report(
    'WARN',
    `RAM: ${formatBytes(freeRam)} livres de ${formatBytes(totalRam)}`,
    'Menos de 2 GB livres: feche apps pesados antes de rodar Next + Electron + tsup.',
  )
} else {
  report('PASS', `RAM: ${formatBytes(freeRam)} livres de ${formatBytes(totalRam)}`)
}

// 5. Porta do dev renderer
if (await isPortOpen(DEV_PORT)) {
  report('INFO', `Porta ${DEV_PORT} ocupada (dev do renderer já rodando)`)
} else {
  report('PASS', `Porta ${DEV_PORT} livre`)
}

// 6. Node
const nodeMajor = Number(process.versions.node.split('.')[0])
if (nodeMajor >= MIN_NODE_MAJOR) {
  report('PASS', `Node v${process.versions.node} (>= ${MIN_NODE_MAJOR})`)
} else {
  report(
    'FAIL',
    `Node v${process.versions.node} < ${MIN_NODE_MAJOR}`,
    'Instale Node 22 ou superior (engines do projeto exige >= 22).',
  )
}

// 7. node_modules
if (existsSync(path.join(repoRoot, 'node_modules'))) {
  report('PASS', 'node_modules presente')
} else {
  report('FAIL', 'node_modules ausente', 'Rode npm install antes de iniciar o dev.')
}

// 8. Banco real do usuário (só o dev:full o abre; o dev padrão é isolado)
const appData = process.env.APPDATA
if (appData) {
  const dbPath = path.join(appData, 'aurumbit-portal', 'aurumbit-portal.db')
  if (existsSync(dbPath)) {
    report(
      'WARN',
      `Banco real do usuário existe: ${dbPath}`,
      'O `npm run dev` padrão é isolado (perfil vazio em %LOCALAPPDATA%\\aurumbit-portal-dev); este banco real só é aberto com `npm run dev:full`.',
    )
  } else {
    report('PASS', 'Banco real do usuário ausente (o dev criará um novo)')
  }
}

// 9. Conflitos de Server HMR do Turbopack no log da sessão de dev atual
// Bug upstream conhecido: vercel/next.js#102210 (correção no PR #102217, aberto).
// O Turbopack grava o mesmo caminho de chunk com conteúdos diferentes vindos de
// contextos distintos (ex.: módulo importado por next/dynamic na página E por
// import() no prefetch de rota) e passa a reavaliar todos os módulos do server a
// cada request -> "[Server HMR] Update failed ... conflicting effects" e chunks
// inválidos no navegador ("Invalid or unexpected token").
const devLogPath = path.join(repoRoot, '.next', 'dev', 'logs', 'next-development.log')
if (existsSync(devLogPath)) {
  const tailBytes = 256 * 1024
  let logTail = ''
  try {
    const handle = await fsPromises.open(devLogPath, 'r')
    try {
      const { size } = await handle.stat()
      const length = Math.min(size, tailBytes)
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, size - length)
      logTail = buffer.toString('utf8')
    } finally {
      await handle.close()
    }
  } catch {
    logTail = ''
  }
  const conflictCount = logTail
    .split('\n')
    .filter((line) => line.includes('conflicting effects for the same key')).length
  if (conflictCount > 0) {
    report(
      'WARN',
      `Server HMR do Turbopack falhou ${conflictCount}x no log recente do dev (chunk gravado com conteúdos diferentes)`,
      'Reinicie o dev; se repetir, pare o dev e rode npm run dev:clean antes de reiniciar. Causa raiz do upstream: vercel/next.js#102210.',
    )
  } else {
    report('PASS', 'Sem conflitos de Server HMR no log recente do dev')
  }
}

console.log('')
console.log(
  `Resumo: ${counts.PASS} PASS, ${counts.WARN} WARN, ${counts.FAIL} FAIL, ${counts.INFO} INFO`,
)
if (counts.FAIL > 0) {
  console.error('[dev-doctor] ambiente com FAIL: corrija os itens acima antes de rodar o dev.')
  process.exitCode = 1
} else {
  console.log('[dev-doctor] ambiente OK (sem FAIL).')
  process.exitCode = 0
}
