import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DOMParser } from '@xmldom/xmldom'
import { assertSafeXml } from './dfe-xml-security'

export interface StoredXml {
  relativePath: string
  hash: string
}

/** Deriva o caminho do PDF a partir do caminho estruturado do XML. */
export function derivePdfRelativePath(xmlRelativePath: string): string {
  const segments = xmlRelativePath.split(/[\\/]+/).filter(Boolean)
  const file = (segments.pop() ?? 'documento.xml').replace(/\.xml$/i, '.pdf')
  const xmlIdx = segments.lastIndexOf('XML')
  if (xmlIdx >= 0) segments[xmlIdx] = 'PDF'
  return path.join(...segments, file)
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
  // DOCTYPE/ENTITY nunca chegam ao parser (billion laughs).
  if (!assertSafeXml(xml).ok) return false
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
  // Cliente→DEPARTAMENTOS→FISCAL→modelo→AAAA→competência→direção→XML =
  // profundidade 8 no layout atual; folga para subpastas futuras.
  maxDepth = 12,
  maxEntries = 20000,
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
    /** Subpasta relativa à raiz (ex.: "CLIENTE\\DEPARTAMENTOS\\FISCAL\\NF 55\\2026\\2026-12\\ENTRADA\\XML"). */
    subDir?: string
    /** Nome do arquivo (com extensão). Se informado, substitui o padrão `<chave>.xml`. */
    fileName?: string
  },
): Promise<StoredXml> {
  if (typeof xml !== 'string' || xml.trim().length === 0)
    throw new Error('xml vazio para armazenamento')
  if (xml.length > 50 * 1024 * 1024) throw new Error('xml excede limite de armazenamento')
  if (!/^[A-Za-z0-9_-]+$/.test(chaveAcesso))
    throw new Error('chave de acesso invalida para armazenamento')
  if (typeof companyId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(companyId))
    throw new Error('companyId invalido para armazenamento')

  const safeSubDir = options?.subDir
    ? options.subDir.replace(/\.\./g, '').replace(/^([/\\\\])+/, '')
    : null
  const safeFileName = options?.fileName
    ? options.fileName.replace(/[<>:"/\\\\|?*]/g, '_').slice(0, 180)
    : `${chaveAcesso}.xml`

  const dir = safeSubDir ? path.join(rootPath, safeSubDir) : path.join(rootPath, 'dfe', companyId)
  const resolvedDir = path.resolve(dir)
  const resolvedRoot = path.resolve(rootPath)
  if (!resolvedDir.startsWith(resolvedRoot)) throw new Error('caminho de armazenamento invalido')
  await fs.mkdir(resolvedDir, { recursive: true })
  let fullPath = path.join(resolvedDir, safeFileName)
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
    // Escrita atômica (tmp + rename no mesmo diretório): um crash no meio da
    // gravação nunca deixa um XML truncado servido como íntegro.
    const tmpPath = `${fullPath}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(tmpPath, xml, 'utf8')
      await fs.rename(tmpPath, fullPath)
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => undefined)
      // Windows pode recusar rename sobre destino existente em algumas
      // configurações: cai para a escrita direta apenas se o rename falhar.
      await fs.writeFile(fullPath, xml, 'utf8')
      void err
    }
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
  maxDepth = 12,
  maxEntries = 20000,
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

export interface SaveInboxRawXmlInput {
  companyId: string
  service: string
  ambiente: string
  cnpjConsulta: string
  nsu: string | null
  xml: string
}

/** Teto do XML cru do inbox (mesmo limite do acervo: 50 MB em bytes UTF-8). */
export const MAX_INBOX_XML_BYTES = 50 * 1024 * 1024

/**
 * Grava o XML cru de um item do inbox de forma atômica (tmp + rename) num
 * caminho determinístico derivado do NSU e do hash do conteúdo. Reentregas
 * do mesmo NSU/conteúdo são idempotentes; conteúdo divergente para o mesmo
 * caminho é erro explícito (o receptor decide se é infra ou quarentena).
 */
export async function saveInboxRawXml(
  rootPath: string,
  input: SaveInboxRawXmlInput,
): Promise<StoredXml> {
  if (typeof input.xml !== 'string' || input.xml.trim().length === 0) {
    throw new Error('xml vazio para inbox')
  }
  if (Buffer.byteLength(input.xml, 'utf8') > MAX_INBOX_XML_BYTES) {
    throw new Error('xml do inbox excede limite de armazenamento')
  }
  if (!/^[A-Za-z0-9_-]+$/.test(input.companyId)) throw new Error('companyId invalido para inbox')
  if (!['nfe', 'cte', 'mdfe'].includes(input.service))
    throw new Error('service invalido para inbox')
  if (!['producao', 'homologacao'].includes(input.ambiente))
    throw new Error('ambiente invalido para inbox')
  const cnpj = (input.cnpjConsulta ?? '').replace(/\D/g, '')
  if (!cnpj) throw new Error('cnpj de consulta invalido para inbox')
  const nsu = (input.nsu ?? '').replace(/\D/g, '') || 'sem-nsu'
  const hash = createHash('sha256').update(input.xml).digest('hex')
  const relDir = path.join('dfe-inbox', input.companyId, input.service, input.ambiente, cnpj)
  const fileName = `${nsu}-${hash.slice(0, 16)}.xml`
  const dir = path.join(rootPath, relDir)
  await fs.mkdir(dir, { recursive: true })
  const target = path.join(dir, fileName)
  const tmp = `${target}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(tmp, input.xml, 'utf8')
    await fs.rename(tmp, target)
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined)
    // Destino já existe (reentrega): aceita apenas se o conteúdo for o mesmo.
    try {
      const existing = await fs.readFile(target, 'utf8')
      const existingHash = createHash('sha256').update(existing).digest('hex')
      if (existingHash === hash) return { relativePath: path.join(relDir, fileName), hash }
    } catch {
      /* destino ausente: propaga o erro original */
    }
    throw err
  }
  return { relativePath: path.join(relDir, fileName), hash }
}
