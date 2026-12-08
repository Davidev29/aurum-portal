#!/usr/bin/env node
/**
 * Mede o JS inicial único por rota a partir do build estático (Next export)
 * em `out/` e detecta a presença de framer-motion nos chunks referenciados.
 *
 * Uso:
 *   node scripts/measure-initial-js.mjs [raizOut]
 *
 *   raizOut  Raiz do export estático. Padrão: ./out relativo à raiz do repo
 *            (resolvido a partir da localização deste script, não do cwd).
 *            Caminhos absolutos e relativos ao cwd são aceitos.
 *
 * Exemplos:
 *   node scripts/measure-initial-js.mjs
 *   node scripts/measure-initial-js.mjs ./out
 *   node scripts/measure-initial-js.mjs C:\caminho\para\out
 *
 * Como mede:
 *   Para cada rota, lê o HTML, extrai as referências a
 *   `static/chunks/*.js`, DEDUPLICA por caminho canônico (o HTML repete
 *   scripts nos payloads RSC, às vezes sem o prefixo `_next/` — as duas
 *   formas contam uma vez só), soma o tamanho real dos arquivos encontrados
 *   e marca "framer? sim" se algum chunk referenciado contiver, no
 *   CONTEÚDO, `framer-motion`, `motion-dom` ou `motion-utils`. Como a
 *   minificação de produção remove essas strings de nome de pacote (num
 *   build Turbopack real elas têm zero ocorrências mesmo com o motion lá),
 *   o padrão inclui ainda marcadores internos do framer-motion/motion-dom
 *   que sobrevivem à minificação: `whileInView`, `presenceContext` e
 *   `scrapeMotionValuesFromProps`. A leitura do conteúdo é do arquivo
 *   inteiro quando o chunk tem < 2 MB; acima disso, só os primeiros
 *   ~200 KB (suficiente para esses marcadores). KB aqui é bytes/1024,
 *   formatado em pt-BR.
 *
 * Saída: tabela rota | KB únicos | nº de scripts únicos | framer? |
 * maior chunk, seguida da linha "TOTAL da home". Código de saída 0
 * sempre que `out/` for legível; 1 (com erro claro no stderr) se a raiz
 * do build não existir.
 *
 * Sem dependências novas — só node:fs/node:path/node:url.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const USAGE = `Uso: node scripts/measure-initial-js.mjs [raizOut]

  raizOut  Raiz do export estático do Next (padrão: ./out da raiz do repo;
           caminhos absolutos também são aceitos).

Mede, por rota, o JS inicial único (chunks deduplicados por caminho, tamanho
real em KB) e aponta se framer-motion aparece no conteúdo dos chunks.`

const ROUTES = [
  '/',
  '/central-notas-fiscais',
  '/certificates',
  '/clients',
  '/obrigacoes',
  '/audit',
  '/sessions',
  '/assinaturas',
  '/nfse/emitir',
]

// Os três primeiros são os padrões de nome de pacote; os três últimos são
// identificadores internos do motion que a minificação de produção preserva
// (nomes de propriedade/feature) — sem eles o detector dá falso-negativo
// num bundle minificado, onde `framer-motion`/`motion-dom` não aparecem.
const FRAMER_PATTERN =
  /framer-motion|motion-dom|motion-utils|whileInView|presenceContext|scrapeMotionValuesFromProps/
const FULL_READ_LIMIT_BYTES = 2 * 1024 * 1024
const LARGE_CHUNK_READ_BYTES = 200 * 1024

function formatKB(bytes) {
  return (bytes / 1024).toLocaleString('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
}

function htmlPathForRoute(outRoot, route) {
  if (route === '/') return path.join(outRoot, 'index.html')
  const segments = route.split('/').filter(Boolean)
  return path.join(outRoot, ...segments, 'index.html')
}

/**
 * Extrai referências normalizadas `static/chunks/*.js` do HTML.
 * Aceita a forma servida (`_next/static/chunks/...`), a forma escapada dos
 * payloads RSC (`static\/chunks\/...`) e termina a referência em `.js`
 * (query string, se houver, fica de fora). O prefixo `_next/` é removido
 * para virar a chave canônica de dedupe: o mesmo chunk aparece nas duas
 * formas no HTML e deve contar uma única vez.
 */
function extractScriptRefs(html) {
  const pattern =
    /((?:_next\\?\/)?static\\?\/chunks\\?\/[A-Za-z0-9._~%-]+(?:\\?\/[A-Za-z0-9._~%-]+)*\.js)/g
  const refs = new Set()
  for (const match of html.matchAll(pattern)) {
    const normalized = match[1].split('\\/').join('/')
    refs.add(normalized.replace(/^_next\//, ''))
  }
  return [...refs]
}

// A referência canônica é `static/chunks/...`; no disco o export do Next a
// guarda sob `_next/static/chunks/...` (tenta a raiz direta primeiro).
function resolveChunkPath(outRoot, ref) {
  const direct = path.join(outRoot, ...ref.split('/'))
  if (existsSync(direct)) return direct
  if (!ref.startsWith('_next/')) {
    const withNextPrefix = path.join(outRoot, '_next', ...ref.split('/'))
    if (existsSync(withNextPrefix)) return withNextPrefix
  }
  return direct
}

function contentHasFramerMotion(absolutePath, sizeBytes) {
  if (sizeBytes === 0) return false
  const limit = sizeBytes < FULL_READ_LIMIT_BYTES ? sizeBytes : LARGE_CHUNK_READ_BYTES
  const fd = openSync(absolutePath, 'r')
  try {
    const buffer = Buffer.alloc(limit)
    const bytesRead = readSync(fd, buffer, 0, limit, 0)
    return FRAMER_PATTERN.test(buffer.subarray(0, bytesRead).toString('utf8'))
  } finally {
    closeSync(fd)
  }
}

// Cache por caminho absoluto: chunks compartilhados entre rotas são lidos
// uma única vez (tamanho + detecção), não uma vez por rota.
const chunkInfoCache = new Map()

function getChunkInfo(outRoot, ref) {
  const absolutePath = resolveChunkPath(outRoot, ref)
  const cached = chunkInfoCache.get(absolutePath)
  if (cached) return cached

  let info
  if (!existsSync(absolutePath)) {
    info = { ref, absolutePath, bytes: 0, hasFramerMotion: false, missing: true }
  } else {
    const bytes = statSync(absolutePath).size
    info = {
      ref,
      absolutePath,
      bytes,
      hasFramerMotion: contentHasFramerMotion(absolutePath, bytes),
      missing: false,
    }
  }
  chunkInfoCache.set(absolutePath, info)
  return info
}

function measureRoute(outRoot, route, missingRefs) {
  const htmlPath = htmlPathForRoute(outRoot, route)
  if (!existsSync(htmlPath)) return null

  const refs = extractScriptRefs(readFileSync(htmlPath, 'utf8'))
  let totalBytes = 0
  let hasFramerMotion = false
  let largest = null
  for (const ref of refs) {
    const info = getChunkInfo(outRoot, ref)
    if (info.missing) {
      missingRefs.add(ref)
      continue
    }
    totalBytes += info.bytes
    if (info.hasFramerMotion) hasFramerMotion = true
    if (!largest || info.bytes > largest.bytes) largest = info
  }

  return { route, totalBytes, scriptCount: refs.length, hasFramerMotion, largest }
}

function largestChunkLabel(result) {
  if (!result?.largest) return '-'
  const fileName = result.largest.ref.split('/').pop()
  return `${fileName} (${formatKB(result.largest.bytes)} KB)`
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(USAGE)
    process.exit(0)
  }
  const unknownOption = argv.find((arg) => arg.startsWith('-'))
  if (unknownOption) {
    console.error(`[measure-initial-js] ERRO: opção desconhecida: ${unknownOption}`)
    console.error(USAGE)
    process.exit(1)
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const positional = argv.find((arg) => !arg.startsWith('-'))
  const outRoot = positional ? path.resolve(process.cwd(), positional) : path.join(repoRoot, 'out')

  let outIsDirectory = false
  try {
    outIsDirectory = existsSync(outRoot) && statSync(outRoot).isDirectory()
  } catch {
    outIsDirectory = false
  }
  if (!outIsDirectory) {
    console.error(`[measure-initial-js] ERRO: diretório de build não encontrado: ${outRoot}`)
    console.error(
      'Rode o build de produção antes (npm run build) ou passe a raiz do export ' +
        'estático: node scripts/measure-initial-js.mjs [raizOut]',
    )
    process.exit(1)
  }

  const missingRefs = new Set()
  const results = []
  for (const route of ROUTES) {
    const measured = measureRoute(outRoot, route, missingRefs)
    if (measured) results.push(measured)
  }

  console.log(`Raiz do build: ${outRoot}`)
  console.log('KB únicos = soma dos chunks referenciados, deduplicados por caminho (bytes/1024).')
  console.log('')

  const headers = ['Rota', 'KB únicos', 'Scripts', 'Framer?', 'Maior chunk']
  const rows = results.map((result) => [
    result.route,
    formatKB(result.totalBytes),
    String(result.scriptCount),
    result.hasFramerMotion ? 'sim' : 'não',
    largestChunkLabel(result),
  ])
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => row[column].length)),
  )
  const renderRow = (cells) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column]))
      .join(' | ')
      .trimEnd()

  console.log(renderRow(headers))
  console.log(widths.map((width) => '-'.repeat(width)).join('-+-'))
  for (const row of rows) console.log(renderRow(row))

  const home = results.find((result) => result.route === '/')
  console.log('')
  if (home) {
    console.log(
      `TOTAL da home (/): ${formatKB(home.totalBytes)} KB únicos · ` +
        `${home.scriptCount} scripts únicos · ` +
        `framer-motion: ${home.hasFramerMotion ? 'sim' : 'não'} · ` +
        `maior chunk: ${largestChunkLabel(home)}`,
    )
  } else {
    console.log('TOTAL da home (/): rota não encontrada neste build (out/index.html ausente).')
  }

  for (const ref of missingRefs) {
    console.error(
      `[measure-initial-js] AVISO: chunk referenciado não encontrado (fora da soma): ${ref}`,
    )
  }
  process.exit(0)
}

main()
