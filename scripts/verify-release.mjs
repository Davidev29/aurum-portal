#!/usr/bin/env node
/**
 * Gate de release: o que sai para distribuição precisa passar aqui.
 *
 * 1. O bundle de produção NÃO pode conter "autopilot": varre `dist-electron/`
 *    e `out/` (arquivos .js/.cjs/.mjs/.html/.css, case-insensitive).
 * 2. `build/icon.ico` precisa existir — é o ícone referenciado pelo
 *    electron-builder; sem ele o instalador sai com a identidade errada.
 * 3. Se `dist/win-unpacked/` existir (pacote --dir já gerado), o executável e
 *    o `resources/app.asar` precisam estar lá, e nenhum arquivo de segredo
 *    (.pfx/.p12/.pem/.key/.env*) pode ter entrado no pacote.
 *
 * Fail-closed: qualquer ausência obrigatória ou ocorrência reprova (exit 1).
 * Sem dependências — só node:fs/node:path/node:url.
 *
 * Uso: node scripts/verify-release.mjs   (após `npm run build` em produção)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOTS = ['dist-electron', 'out']
const EXTENSIONS = new Set(['.js', '.cjs', '.mjs', '.html', '.css'])
const NEEDLE = 'autopilot'

function walk(dir) {
  const entries = readdirSync(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...walk(full))
      continue
    }
    if (!entry.isFile()) continue
    if (!EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue
    files.push(full)
  }
  return files
}

function countOccurrences(haystack) {
  const lower = haystack.toLowerCase()
  let count = 0
  let index = lower.indexOf(NEEDLE)
  while (index !== -1) {
    count += 1
    index = lower.indexOf(NEEDLE, index + NEEDLE.length)
  }
  return count
}

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const hits = []
let total = 0
for (const root of ROOTS) {
  const absolute = path.join(rootDir, root)
  if (!existsSync(absolute)) {
    // Fail-closed: um gate de release que "aprova vazio" porque a build não
    // rodou não é gate — reprova explicitamente.
    console.error(
      `[verify-release] ERRO: ${root} não existe — a build de produção rodou antes deste passo?`,
    )
    process.exit(1)
  }
  for (const file of walk(absolute)) {
    const count = countOccurrences(readFileSync(file, 'utf8'))
    if (count > 0) {
      hits.push({ file: path.relative(rootDir, file), count })
      total += count
    }
  }
}

if (total > 0) {
  console.error(`[verify-release] FALHOU: ${total} ocorrência(s) de "${NEEDLE}" encontradas:`)
  for (const hit of hits.sort((a, b) => b.count - a.count)) {
    console.error(`  - ${hit.file}: ${hit.count}`)
  }
  process.exit(1)
}

console.log(`[verify-release] OK: 0 ocorrências de "${NEEDLE}" em ${ROOTS.join(' e ')}.`)

// 2. Ícone do instalador/executável (electron-builder.yml: icon build/icon.ico).
const iconPath = path.join(rootDir, 'build', 'icon.ico')
if (!existsSync(iconPath)) {
  console.error(
    '[verify-release] ERRO: build/icon.ico não existe — rode `node scripts/build-icon.mjs` e versione o arquivo.',
  )
  process.exit(1)
}
console.log('[verify-release] OK: build/icon.ico presente.')

// 3. Pacote --dir, quando já gerado: executável + asar + zero segredos.
const SECRET_FILE = /\.(pfx|p12|pem|key)$/i
const unpackedDir = path.join(rootDir, 'dist', 'win-unpacked')
if (existsSync(unpackedDir)) {
  const required = ['AurumBit Portal.exe', path.join('resources', 'app.asar')]
  for (const rel of required) {
    if (!existsSync(path.join(unpackedDir, rel))) {
      console.error(`[verify-release] ERRO: dist/win-unpacked sem "${rel}" — pacote incompleto.`)
      process.exit(1)
    }
  }
  const secretHits = []
  const walkNames = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walkNames(full)
      else if (entry.isFile() && (SECRET_FILE.test(entry.name) || entry.name.startsWith('.env')))
        secretHits.push(path.relative(rootDir, full))
    }
  }
  walkNames(unpackedDir)
  if (secretHits.length > 0) {
    console.error('[verify-release] FALHOU: arquivo(s) de segredo dentro do pacote:')
    for (const hit of secretHits) console.error(`  - ${hit}`)
    process.exit(1)
  }
  console.log('[verify-release] OK: pacote --dir completo e sem arquivos de segredo.')
} else {
  console.log('[verify-release] dist/win-unpacked ausente — checagens de pacote puladas.')
}

process.exit(0)
