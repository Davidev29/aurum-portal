import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DOMParser } from '@xmldom/xmldom'

export interface StoredXml {
  relativePath: string
  hash: string
}

/**
 * Detecta um XML sintético fabricado pela versão legada de `reconstructDfeXml`
 * (que criava um `<nfeProc>` sem `<Signature>` e com `<xProd>ITEM FISCAL RECONSTRUIDO`
 * ou sem `<cUF>`/`<cNF>` reais). Nota: `<nProt>135...` em São Paulo (cUF 35,
 * tpAutor 1) é um protocolo real da SEFAZ-SP e NÃO indica XML sintético!
 */
export function isSyntheticDfeXml(xml: string | null | undefined): boolean {
  if (!xml || typeof xml !== 'string') return false
  if (/ITEM FISCAL RECONSTRUIDO|DOCUMENTO FISCAL ELETRONICO RECONSTRUIDO/i.test(xml)) return true
  const isNfeProc = /<(?:\w+:)?(?:nfeProc|procNFe)\b/i.test(xml)
  if (
    isNfeProc &&
    !/<(?:\w+:)?Signature\b/i.test(xml) &&
    /<nProt>\s*135\d{12}\s*<\/nProt>/.test(xml) &&
    !/<(?:\w+:)?cMunFG\b/i.test(xml)
  ) {
    return true
  }
  return false
}

export function isCompleteDfeXml(xml: string): boolean {
  if (!xml || typeof xml !== 'string' || xml.trim().length === 0) return false
  if (isSyntheticDfeXml(xml)) return false
  try {
    const dom = new DOMParser().parseFromString(xml, 'text/xml')
    if (!dom || !dom.documentElement) return false
    const root = (dom.documentElement.localName || dom.documentElement.nodeName || '').toLowerCase()
    const completeRoots = new Set([
      'nfeproc',
      'procnfe',
      'nfe',
      'cteproc',
      'proccte',
      'cte',
      'cteosproc',
      'proccteos',
      'cteos',
      'mdfeproc',
      'procmdfe',
      'mdfe',
      'gtvproc',
      'procgtve',
      'gtve',
    ])
    if (completeRoots.has(root)) return true
    // fallback defensivo: raiz com prefixo (ex.: nfe:nfeProc) — xmldom preenche localName
    return false
  } catch {
    return false
  }
}

/** Chave de acesso (44 dígitos) embutida no XML (Id da infNFe/CTe ou chNFe/chCTe). */
export function extractXmlChave(content: string | null | undefined): string | null {
  if (!content) return null
  const patterns = [
    /Id\s*=\s*"(?:NFe|CTeOS|CTe|MDFe)(\d{44})"/i,
    /<(?:chNFe|chCTe|chCTeOS|chMDFe|chaveAcesso)>\s*(\d{44})\s*</i,
  ]
  for (const pattern of patterns) {
    const match = content.match(pattern)
    if (match?.[1]) return match[1]
  }
  return null
}

/**
 * O conteúdo pertence à chave informada? Sem chave extraível (resumos/excertos)
 * não bloqueia; com chave divergente, o arquivo é de OUTRA nota (colisão de
 * nome estruturado `NF N°<numero>.xml`) e nunca deve ser servido como esta.
 */
export function xmlContentMatchesChave(
  content: string | null | undefined,
  chaveAcesso: string,
): boolean {
  const extracted = extractXmlChave(content)
  if (!extracted) return true
  return extracted === (chaveAcesso ?? '').replace(/\D/g, '')
}

/** Busca limitada por nome de arquivo sob a raiz (estrutura por cliente). */
async function findFileByName(
  rootPath: string,
  fileName: string,
  maxDepth = 8,
  maxEntries = 8000,
): Promise<string | null> {
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }]
  let visited = 0
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!
    let entries: Array<{ name: string; isDirectory(): boolean }>
    try {
      entries = (await fs.readdir(dir, { withFileTypes: true })) as Array<{
        name: string
        isDirectory(): boolean
      }>
    } catch {
      continue
    }
    for (const entry of entries) {
      visited++
      if (visited > maxEntries) return null
      if (entry.isDirectory()) {
        if (depth < maxDepth && entry.name !== 'node_modules') {
          queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 })
        }
      } else if (entry.name === fileName) {
        return path.join(dir, entry.name)
      }
    }
  }
  return null
}

export async function saveRawXml(
  rootPath: string,
  companyId: string,
  chaveAcesso: string,
  xml: string,
  options?: {
    overwriteIfComplete?: boolean
    /** Subpasta relativa à raiz (ex.: "CLIENTE\\DEPARTAMENTOS\\FISCAL\\NF 55\\2026\\2026-12\\XML"). */
    subDir?: string
    /** Nome do arquivo (com extensão). Se informado, substitui o padrão `<chave>.xml`. */
    fileName?: string
  },
): Promise<StoredXml> {
  if (!/^[A-Za-z0-9_-]+$/.test(chaveAcesso))
    throw new Error('chave de acesso invalida para armazenamento')
  if (typeof companyId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(companyId))
    throw new Error('companyId invalido para armazenamento')

  const safeSubDir = options?.subDir ? options.subDir.replace(/\.\./g, '') : null
  const safeFileName = options?.fileName
    ? options.fileName.replace(/[<>:"/\\|?*]/g, '_')
    : `${chaveAcesso}.xml`

  const dir = safeSubDir ? path.join(rootPath, safeSubDir) : path.join(rootPath, 'dfe', companyId)
  await fs.mkdir(dir, { recursive: true })
  let fullPath = path.join(dir, safeFileName)
  let relativePath = safeSubDir
    ? path.join(safeSubDir, safeFileName)
    : path.join('dfe', companyId, safeFileName)

  let existing: string | null = null
  try {
    existing = await fs.readFile(fullPath, 'utf8')
  } catch {
    existing = null
  }

  // Colisão de nome estruturado (`NF N°<numero>.xml`): mesmo número/competência
  // para outra chave (série/emitente distinto). Nunca reutilizar/apontar para
  // o arquivo alheio — grava ao lado com o nome canônico pela chave.
  if (existing && !xmlContentMatchesChave(existing, chaveAcesso)) {
    const fallbackName = `${chaveAcesso}.xml`
    fullPath = path.join(dir, fallbackName)
    relativePath = safeSubDir
      ? path.join(safeSubDir, fallbackName)
      : path.join('dfe', companyId, fallbackName)
    try {
      existing = await fs.readFile(fullPath, 'utf8')
    } catch {
      existing = null
    }
  }

  const allowUpgrade = options?.overwriteIfComplete !== false
  // XML sintético gerado pela versão legada de reconstructDfeXml mascarava como
  // completo e bloqueava a substituição pelo XML real da SEFAZ.
  const existingIsSynthetic = isSyntheticDfeXml(existing)
  const shouldWrite =
    existing === null ||
    (allowUpgrade &&
      (existingIsSynthetic || !isCompleteDfeXml(existing ?? '')) &&
      isCompleteDfeXml(xml))

  if (shouldWrite) {
    await fs.writeFile(fullPath, xml, 'utf8')
    existing = xml
  }

  const hash = createHash('sha256')
    .update(existing ?? xml)
    .digest('hex')
  return { relativePath, hash }
}

export async function readStoredXml(
  rootPath: string,
  companyId: string,
  chaveAcesso: string,
  xmlPath?: string | null,
): Promise<string | null> {
  const candidates: string[] = []
  if (xmlPath) {
    candidates.push(path.isAbsolute(xmlPath) ? xmlPath : path.join(rootPath, xmlPath))
    // Raiz trocada/relativo com separadores alternativos: normaliza segmentos.
    const normalized = xmlPath.replace(/[\\/]+/g, path.sep)
    if (!path.isAbsolute(xmlPath)) candidates.push(path.join(rootPath, normalized))
  }
  if (/^[A-Za-z0-9_-]+$/.test(chaveAcesso) && /^[A-Za-z0-9_-]+$/.test(companyId)) {
    candidates.push(path.join(rootPath, 'dfe', companyId, `${chaveAcesso}.xml`))
  }
  const tried = new Set<string>()
  for (const candidate of candidates) {
    if (tried.has(candidate)) continue
    tried.add(candidate)
    try {
      const content = await fs.readFile(candidate, 'utf8')
      // Arquivo de outra chave (colisão de nome) nunca é servido como esta nota.
      if (content && content.trim().length > 0 && xmlContentMatchesChave(content, chaveAcesso)) {
        return content
      }
    } catch {
      // tenta próximo candidato
    }
  }

  // Caminho gravado ausente/stale (migração, troca de raiz): localizada pelo
  // nome do arquivo na estrutura por cliente, conferindo a chave do conteúdo.
  const searchNames = [`${chaveAcesso}.xml`]
  if (xmlPath) {
    const base = path.basename(xmlPath.replace(/[\\/]+/g, path.sep))
    if (base && !searchNames.includes(base)) searchNames.push(base)
  }
  for (const fileName of searchNames) {
    const found = await findFileByName(rootPath, fileName).catch(() => null)
    if (!found || tried.has(found)) continue
    try {
      const content = await fs.readFile(found, 'utf8')
      if (content && content.trim().length > 0 && xmlContentMatchesChave(content, chaveAcesso)) {
        return content
      }
    } catch {
      // próximo nome
    }
  }

  // Último recurso (legado sem xmlPath e nome estruturado NF N°<numero>.xml):
  // varredura limitada conferindo a chave embutida no conteúdo de cada XML.
  const xmlFiles = await findXmlFiles(rootPath).catch(() => [] as string[])
  for (const candidate of xmlFiles) {
    if (tried.has(candidate)) continue
    try {
      const content = await fs.readFile(candidate, 'utf8')
      if (content && content.trim().length > 0 && xmlContentMatchesChave(content, chaveAcesso)) {
        return content
      }
    } catch {
      // próximo arquivo
    }
  }
  return null
}

/** Lista XMLs sob a raiz (busca limitada) para localizar legado por conteúdo. */
async function findXmlFiles(
  rootPath: string,
  maxDepth = 8,
  maxEntries = 8000,
  maxFiles = 500,
): Promise<string[]> {
  const found: string[] = []
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }]
  let visited = 0
  while (queue.length > 0 && found.length < maxFiles) {
    const { dir, depth } = queue.shift()!
    let entries: Array<{ name: string; isDirectory(): boolean }>
    try {
      entries = (await fs.readdir(dir, { withFileTypes: true })) as Array<{
        name: string
        isDirectory(): boolean
      }>
    } catch {
      continue
    }
    for (const entry of entries) {
      visited++
      if (visited > maxEntries) return found
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < maxDepth && entry.name !== 'node_modules') {
          queue.push({ dir: full, depth: depth + 1 })
        }
      } else if (entry.name.toLowerCase().endsWith('.xml')) {
        found.push(full)
        if (found.length >= maxFiles) return found
      }
    }
  }
  return found
}
