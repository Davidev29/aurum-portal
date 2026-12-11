import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs, realpathSync } from 'node:fs'
import path from 'node:path'
import { FILES_MAX_BYTES } from '../../../shared/constants'
import { CLIENT_FOLDER_NAMES } from '../../../shared/client-folders'
import type { FilesRootConfig } from '../../../shared/types'
import { AppError, fileAppError } from '../errors'

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const FORBIDDEN_PUNCTUATION = /[<>:"|?*]/

/** Códigos de controle são checados por charCode (sem regex de controle). */
function hasControlChar(value: string): boolean {
  for (const char of value) if (char.charCodeAt(0) < 32) return true
  return false
}

/**
 * Fronteira de confiança: todo caminho vindo do Renderer/watchers é um
 * identificador relativo NÃO confiável. Validação sintática antes de qualquer
 * I/O; `resolveContainedPath`/`assertNoReparsePoints`/`resolveVerified`
 * completam a checagem (D14 / ADR 0009 §2).
 */
export function assertSafeRelativePath(rel: string): string {
  if (typeof rel !== 'string' || !rel || rel.length > 4096) {
    throw fileAppError('VALIDATION', 'Caminho relativo inválido')
  }
  const normalized = rel.replace(/\//g, '\\')
  // Absoluto/UNC primeiro: "C:\..." também contém ":", mas é OUTSIDE_ROOT
  // (F-02). Depois, ":" cobre Alternate Data Streams do NTFS (arquivo:stream).
  if (path.win32.isAbsolute(normalized) || normalized.startsWith('\\\\')) {
    throw fileAppError(
      'VALIDATION',
      'Caminho deve ser relativo',
      'Caminho fora do diretório raiz',
      {
        code: 'OUTSIDE_ROOT',
      },
    )
  }
  if (hasControlChar(normalized) || FORBIDDEN_PUNCTUATION.test(normalized)) {
    throw fileAppError('VALIDATION', 'Caminho contém caracteres proibidos no Windows')
  }
  const parts = normalized.split('\\')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw fileAppError(
      'VALIDATION',
      'Segmento de caminho inválido',
      'Caminho fora do diretório raiz',
      {
        code: 'OUTSIDE_ROOT',
      },
    )
  }
  if (parts.some((part) => WINDOWS_RESERVED.test(part))) {
    throw fileAppError('VALIDATION', 'Nome reservado do Windows no caminho')
  }
  if (parts.some((part) => /^\s|\s$/.test(part) || /\.$/.test(part))) {
    throw fileAppError('VALIDATION', 'Segmento começa ou termina com espaço/ponto')
  }
  return parts.join('\\')
}

/** Nome de arquivo seguro: substitui o que é proibido, nunca apaga extensão. */
export function sanitizeFileName(name: string): string {
  if (typeof name !== 'string' || !name.trim()) {
    throw fileAppError('VALIDATION', 'Nome de arquivo vazio')
  }
  const trimmed = name
    .trim()
    .split('')
    .map((char) => (/[\\/:*?"<>]/.test(char) || char.charCodeAt(0) < 32 ? '_' : char))
    .join('')
    .replace(/[.\s]+$/g, '')
  if (!trimmed) throw fileAppError('VALIDATION', 'Nome de arquivo inválido')
  const safe = WINDOWS_RESERVED.test(trimmed) ? `_${trimmed}` : trimmed
  return safe.slice(0, 200)
}

/**
 * Aceita somente disco local: UNC (`\\srv\share`), device path (`\\?\`, `\\.\`)
 * e caminhos absolutos relativos a unidade são recusados.
 *
 * Limitação documentada: detectar unidades MAPEADAS remotas exigiria
 * `Get-PSDrive`/`net use` no Main; a heurística de prefixo cobre UNC/device.
 * A verificação de escrita em `assertWritableRoot` complementa a rejeição.
 */
export function assertLocalRoot(root: string): string {
  if (typeof root !== 'string' || !root.trim() || root.length > 4096) {
    throw fileAppError('VALIDATION', 'Diretório raiz inválido', undefined, {
      code: 'CONFIG_INVALID',
    })
  }
  const trimmed = root.trim()
  if (trimmed.startsWith('\\\\') || /^\\\\[?.]\\/.test(trimmed)) {
    throw fileAppError(
      'VALIDATION',
      'Diretórios de rede (UNC/device path) não são permitidos',
      undefined,
      { code: 'CONFIG_INVALID' },
    )
  }
  if (!path.win32.isAbsolute(trimmed)) {
    throw fileAppError('VALIDATION', 'Informe um caminho absoluto local', undefined, {
      code: 'CONFIG_INVALID',
    })
  }
  return path.win32.resolve(trimmed)
}

/** Containment sintático — SEM `startsWith`: usa `path.win32.relative`. */
export function resolveContainedPath(root: string, rel: string): string {
  const base = path.win32.resolve(root)
  const candidate = path.win32.resolve(base, assertSafeRelativePath(rel))
  const inside = path.win32.relative(base, candidate)
  if (!inside || inside.startsWith('..') || path.win32.isAbsolute(inside)) {
    throw fileAppError(
      'VALIDATION',
      'Caminho fora do diretório raiz',
      'Caminho fora do diretório raiz',
      { code: 'OUTSIDE_ROOT' },
    )
  }
  return candidate
}

/** Containment após `realpath` (protege contra junções e symlinks). */
export function assertRealContained(realRoot: string, realCandidate: string): string {
  const inside = path.win32.relative(
    path.win32.resolve(realRoot),
    path.win32.resolve(realCandidate),
  )
  if (!inside || inside.startsWith('..') || path.win32.isAbsolute(inside)) {
    throw fileAppError(
      'VALIDATION',
      'Caminho resolvido fora do diretório raiz',
      'Caminho fora do diretório raiz',
      { code: 'OUTSIDE_ROOT' },
    )
  }
  return realCandidate
}

/**
 * `lstat` de CADA componente: symbolic links (inclui junções no Windows)
 * são rejeitados. Componentes ainda inexistentes encerram a varredura —
 * é o caso do arquivo destinatário antes da primeira escrita.
 */
export async function assertNoReparsePoints(root: string, rel: string): Promise<void> {
  const safe = assertSafeRelativePath(rel)
  const base = path.win32.resolve(root)
  let current = base
  const rootStat = await fs.lstat(base)
  if (rootStat.isSymbolicLink()) {
    throw fileAppError('VALIDATION', 'Raiz é um link/reparse point', undefined, {
      code: 'REPARSE_POINT',
    })
  }
  for (const part of safe.split('\\')) {
    current = path.win32.join(current, part)
    let stat
    try {
      stat = await fs.lstat(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (stat.isSymbolicLink()) {
      throw fileAppError('VALIDATION', 'Reparse point detectado no caminho', undefined, {
        code: 'REPARSE_POINT',
      })
    }
  }
}

/** Realpath do root e do candidato + containment final (TOCTOU). */
export async function resolveVerified(root: string, rel: string): Promise<string> {
  const candidate = resolveContainedPath(root, rel)
  await assertNoReparsePoints(root, rel)
  const [realRoot, realCandidate] = await Promise.all([fs.realpath(root), fs.realpath(candidate)])
  return assertRealContained(realRoot, realCandidate)
}

/** Teste de escrita real com `wx`: falha fecha a configuração (fail-closed). */
export async function assertWritableRoot(root: string): Promise<void> {
  const localRoot = assertLocalRoot(root)
  const stat = await fs.lstat(localRoot)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw fileAppError('VALIDATION', 'A raiz deve ser um diretório local', undefined, {
      code: 'CONFIG_INVALID',
    })
  }
  const probe = path.win32.join(localRoot, `aurumbit-write-test-${randomUUID()}.tmp`)
  const handle = await fs.open(probe, 'wx')
  try {
    await handle.writeFile('ok')
    await handle.sync()
  } finally {
    await handle.close()
    await fs.unlink(probe).catch(() => undefined)
  }
}

/** Valida e descreve a raiz escolhida no diálogo nativo (`files:setRoot`). */
export async function validateFilesRoot(root: string): Promise<FilesRootConfig> {
  const localRoot = assertLocalRoot(root)
  await assertWritableRoot(localRoot) // lstat do root já rejeita symlink/junção
  return {
    path: localRoot,
    canonicalPath: await fs.realpath(localRoot),
    rootId: randomUUID(),
    validatedAt: new Date().toISOString(),
  }
}

function canonicalKey(value: string): string {
  const resolved = path.win32.resolve(value)
  let canonical = resolved.length > 3 ? resolved.replace(/\\+$/, '') : resolved
  try {
    // Expande nomes curtos 8.3 (ex.: RUNNER~1 → runneradmin) e resolve links:
    // a mesma pasta pode chegar em formas diferentes dependendo da origem.
    canonical = realpathSync.native(canonical)
    if (canonical.length > 3) canonical = canonical.replace(/\\+$/, '')
  } catch {
    // Caminho pode ainda não existir (candidato): mantém a forma resolvida.
  }
  return canonical.toUpperCase()
}

export type RootRelation = 'same' | 'inside' | 'contains' | 'independent'

/**
 * Relação entre a raiz atual e a candidata (Windows: case-insensitive e por
 * segmento). `inside` = candidata DENTRO da atual; `contains` = candidata é
 * ancestral da atual. Trocar para qualquer um dos dois deixaria arquivos
 * indexados fora da nova raiz (ou a nova raiz dentro da árvore vigiada).
 */
export function classifyRootRelation(
  currentCanonicalPath: string | null | undefined,
  candidateCanonicalPath: string,
): RootRelation {
  if (!currentCanonicalPath) return 'independent'
  const current = canonicalKey(currentCanonicalPath)
  const candidate = canonicalKey(candidateCanonicalPath)
  if (current === candidate) return 'same'
  const fromCurrent = path.win32.relative(current, candidate)
  if (fromCurrent && !fromCurrent.startsWith('..') && !path.win32.isAbsolute(fromCurrent)) {
    return 'inside'
  }
  const fromCandidate = path.win32.relative(candidate, current)
  if (fromCandidate && !fromCandidate.startsWith('..') && !path.win32.isAbsolute(fromCandidate)) {
    return 'contains'
  }
  return 'independent'
}

/**
 * Problema de localização da raiz (unidade de disco ou diretório pessoal), ou
 * null quando é uma pasta de trabalho aceitável. Usado para REJEITAR na troca
 * de raiz e apenas AUDITAR quando uma raiz legada já vigente cai nesses casos.
 */
export function filesRootLocationIssue(
  canonicalPath: string,
  protectedRoots: string[] = [],
): string | null {
  const candidate = canonicalKey(canonicalPath)
  const drive = canonicalKey(path.win32.parse(path.win32.resolve(canonicalPath)).root)
  if (candidate === drive) return 'A raiz não pode ser a raiz de uma unidade de disco'
  for (const protectedRoot of protectedRoots) {
    if (!protectedRoot) continue
    if (candidate === canonicalKey(protectedRoot)) {
      return 'Escolha uma pasta de trabalho, não um diretório pessoal (home/Documents)'
    }
  }
  return null
}

/**
 * Raízes perigosas por serem amplas demais: raiz de unidade e diretórios
 * pessoais do usuário (home/Documents). Não bloqueia subpastas (ex.: a pasta
 * de trabalho dentro de Documents continua válida).
 */
export function assertSafeFilesRootLocation(
  canonicalPath: string,
  protectedRoots: string[] = [],
): void {
  const issue = filesRootLocationIssue(canonicalPath, protectedRoots)
  if (issue) throw fileAppError('CONFIG_INVALID', issue)
}

/** SHA-256 em streaming (memória constante) para conferir identidade na troca de raiz. */
export async function sha256File(absolutePath: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(absolutePath)
    stream.on('data', (chunk: Buffer | string) => {
      hash.update(chunk)
    })
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  return hash.digest('hex')
}

/** `nome (2).pdf`, `nome (3).pdf`… — nunca sobrescreve (ADR 0008). */
export function withCollisionSuffix(fileName: string, occurrence: number): string {
  if (occurrence <= 1) return fileName
  const extension = path.win32.extname(fileName)
  const stem = extension ? fileName.slice(0, -extension.length) : fileName
  return `${stem} (${occurrence})${extension}`
}

/** MM.AAAA a partir de AAAA-MM canônico; null quando inválido. */
export function formatCompetenceFolder(competence: string | null | undefined): string | null {
  if (!competence) return null
  const match = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.exec(competence.trim())
  if (!match) return null
  return `${competence.slice(5)}.${competence.slice(0, 4)}`
}

/** Nome do arquivo canônico: `<Nome da Obrigação>.pdf|txt`, sanitizado. */
export function buildCanonicalFileName(obligationName: string, extension: string): string {
  const ext = extension.startsWith('.') ? extension : `.${extension || 'pdf'}`
  const base = obligationName.trim() || 'documento'
  return sanitizeFileName(`${base}${ext.toLowerCase()}`)
}

function canonicalDepartmentFolder(departmentName: string): string {
  const normalized = departmentName
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
  if (normalized === 'FISCAL') return CLIENT_FOLDER_NAMES.fiscal
  if (normalized === 'CONTABIL') return CLIENT_FOLDER_NAMES.contabil
  if (normalized === 'PESSOAL') return CLIENT_FOLDER_NAMES.pessoal
  return sanitizeFileName(departmentName)
}

/**
 * Caminho canônico pós-protocolo:
 * `<Cliente>\DEPARTAMENTOS\<Departamento>\<Obrigação>\<AAAA>\<MM.AAAA>\<Nome da Obrigação>.pdf`
 * Nunca absoluto, sempre relativo e sanitizado. Colisão resolvida com (2).
 */
export function buildCanonicalRelativePath(input: {
  clientFolder: string
  departmentName: string
  obligationName: string
  competence: string | null
  extension: string
}): string {
  const client = sanitizeFileName(input.clientFolder)
  const department = canonicalDepartmentFolder(input.departmentName)
  const obligation = sanitizeFileName(input.obligationName)
  const year =
    input.competence && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(input.competence)
      ? input.competence.slice(0, 4)
      : 'ano-pendente'
  const competence = formatCompetenceFolder(input.competence) ?? 'competencia-pendente'
  const file = buildCanonicalFileName(input.obligationName, input.extension)
  return assertSafeRelativePath(
    `${client}\\${CLIENT_FOLDER_NAMES.departamentos}\\${department}\\${obligation}\\${year}\\${competence}\\${file}`,
  )
}

/** MIME mínimo por extensão para prévia interna (sem sniff pesado). */
export function mimeForExtension(extension: string | null | undefined): string {
  const ext = (extension ?? '').toLowerCase().replace(/^\./, '')
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'txt' || ext === 'csv' || ext === 'log') return 'text/plain'
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'webp') return 'image/webp'
  return 'application/octet-stream'
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export interface UniqueWriteResult {
  /** Caminho absoluto já verificado — nunca cruza o IPC. */
  absolutePath: string
  /** Nome final gravado (com sufixo de colisão, se houver). */
  storedName: string
  /** Caminho relativo ao root — é o único que volta ao Renderer. */
  relativePath: string
}

/**
 * Escrita atômica no destino já verificado: `open(..., 'wx')` + revalidação
 * realpath imediatamente antes de cada tentativa (TOCTOU). Nunca sobrescreve.
 */
export async function writeUniqueFile(
  root: string,
  relativeDir: string,
  fileName: string,
  data: Buffer,
  options: { maxBytes?: number } = {},
): Promise<UniqueWriteResult> {
  const maxBytes = options.maxBytes ?? FILES_MAX_BYTES
  if (data.length > maxBytes) {
    throw fileAppError('VALIDATION', 'Arquivo excede o limite permitido', 'Arquivo muito grande', {
      code: 'FILE_TOO_LARGE',
    })
  }
  const safeDir = assertSafeRelativePath(relativeDir)
  const baseName = sanitizeFileName(fileName)
  const directory = resolveContainedPath(root, safeDir)
  await fs.mkdir(directory, { recursive: true })
  await assertNoReparsePoints(root, safeDir)
  const realRoot = await fs.realpath(root)
  const realDirectory = await fs.realpath(directory)
  assertRealContained(realRoot, realDirectory)

  for (let occurrence = 1; occurrence <= 1000; occurrence += 1) {
    const storedName = withCollisionSuffix(baseName, occurrence)
    const candidateRelative = safeDir ? `${safeDir}\\${storedName}` : storedName
    // Revalidação imediata antes de abrir: uma junção inserida entre a
    // verificação e a escrita é detectada aqui.
    await assertNoReparsePoints(root, candidateRelative)
    const target = path.win32.join(realDirectory, storedName)
    let handle
    try {
      handle = await fs.open(target, 'wx')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    return { absolutePath: target, storedName, relativePath: candidateRelative }
  }
  throw new AppError('CONFLICT', 'Não foi possível alocar nome único para o arquivo')
}

/** Renomeio/movimento sem `unlink`: `rename` atômico, nunca sobrescreve. */
export async function moveWithinRoot(
  root: string,
  fromRelative: string,
  toRelative: string,
): Promise<{ relativePath: string; storedName: string }> {
  const source = await resolveVerified(root, fromRelative)
  const safeTarget = assertSafeRelativePath(toRelative)
  const target = resolveContainedPath(root, safeTarget)
  const parentRelative = path.win32.dirname(safeTarget)
  if (parentRelative && parentRelative !== '.') {
    await fs.mkdir(resolveContainedPath(root, parentRelative), { recursive: true })
    await assertNoReparsePoints(root, parentRelative)
    const realRoot = await fs.realpath(root)
    const realParent = await fs.realpath(resolveContainedPath(root, parentRelative))
    assertRealContained(realRoot, realParent)
  }
  const baseName = path.win32.basename(safeTarget)
  let finalName = baseName
  let finalTarget = target
  for (let occurrence = 2; occurrence <= 1000; occurrence += 1) {
    try {
      await fs.access(finalTarget)
    } catch {
      break
    }
    finalName = withCollisionSuffix(baseName, occurrence)
    finalTarget = resolveContainedPath(root, `${parentRelative}\\${finalName}`)
  }
  try {
    await fs.access(finalTarget)
    throw fileAppError('CONFLICT', 'Não foi possível alocar nome único para o arquivo')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT' && error instanceof AppError)
      throw error
  }
  try {
    await fs.rename(source, finalTarget)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw fileAppError('CONFLICT', 'O destino já existe')
    }
    throw error
  }
  return {
    relativePath:
      parentRelative && parentRelative !== '.' ? `${parentRelative}\\${finalName}` : finalName,
    storedName: finalName,
  }
}
