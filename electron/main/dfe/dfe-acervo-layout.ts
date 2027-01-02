import fs from 'node:fs/promises'
import { constants as fsConstants, type Dirent } from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import { dfeDocuments, dfeEvents } from '../db/schema'
import { logger } from '../logger'
import { derivePdfRelativePath, extractXmlChave } from './dfe-storage'
import { assertSafeDfeWritePath } from './dfe-worker-protocol'

/**
 * Reconciliação do layout do acervo DF-e no disco.
 *
 * Layout canônico (fonte: buildDfeSubDir):
 *   <CLIENTE>\DEPARTAMENTOS\DEPARTAMENTO FISCAL\NOTAS FISCAIS\<modelo>\<ENTRADA|SAIDA>\<XML|PDF>\<arquivo>
 *
 * Versões antigas gravavam:
 *   - <CLIENTE>\DEPARTAMENTOS\FISCAL\<modelo>\<AAAA>\<AAAA-MM>\<ENTRADA|SAIDA>\<XML|PDF>\<arquivo>
 *   - <CLIENTE>\...\<modelo>\<AAAA>\<AAAA-MM>\<XML|PDF>\<arquivo>   (sem direção)
 *   - dfe\<companyId>\<chave>.xml                                   (raiz legada)
 *
 * O acervo legado fica visualmente "fora do ENTRADA", parecendo saída. Este
 * passo organiza o disco SEM apagar nada:
 *   - se a cópia canônica existe → o arquivo legado vai para
 *     .quarantine\dfe-legado\<caminho original>;
 *   - se a cópia canônica sumiu → o XML legado (não-evento) é restaurado no
 *     caminho canônico do banco;
 *   - sem cadastro/atribuição → quarentena (preservado, fora do acervo).
 *
 * Nunca toca em arquivos já canônicos (ENTRADA/SAIDA), na NFS-e ou em outros
 * departamentos. Tudo é limitado por ronda (maxFiles) e por contenção de raiz.
 */

export const DFE_QUARANTINE_DIR = path.join('.quarantine', 'dfe-legado')

/** Pastas de modelo do acervo DF-e (as mesmas labels de buildDfeSubDir). */
const MODELOS_DFE = new Set(['NF 55', 'NF 65', 'CT-e 57', 'CT-e OS 67', 'MDF-e 58', 'GTV-e 64'])

const MAX_XML_BYTES = 10 * 1024 * 1024

export type DfeAcervoPathKind = 'canonical' | 'legacy-fiscal' | 'legacy-root' | 'other'

/**
 * Classifica um caminho RELATIVO à raiz de arquivos. Puro: usado pelo passo de
 * reconciliação e pelos testes de layout.
 */
export function classifyDfeAcervoPath(relativePath: string): DfeAcervoPathKind {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean)
  const first = parts[0]
  if (!first) return 'other'
  if (first === 'dfe') {
    // dfe/<companyId>/<arquivo...> — raiz legada (a nova grava sob o cliente).
    return parts.length >= 3 ? 'legacy-root' : 'other'
  }
  if (first.startsWith('.')) return 'other'
  const fiscalIdx = parts.findIndex(
    (p, i) =>
      p === 'DEPARTAMENTOS' &&
      (parts[i + 1] === 'FISCAL' ||
        (parts[i + 1] === 'DEPARTAMENTO FISCAL' && parts[i + 2] === 'NOTAS FISCAIS')),
  )
  if (fiscalIdx < 0) return 'other'
  const modeloOffset = parts[fiscalIdx + 1] === 'DEPARTAMENTO FISCAL' ? 3 : 2
  const rest = parts.slice(fiscalIdx + modeloOffset)
  if (rest.length === 0 || !MODELOS_DFE.has(rest[0]!)) return 'other'
  return rest.some((p) => p === 'ENTRADA' || p === 'SAIDA') ? 'canonical' : 'legacy-fiscal'
}

export interface DfeAcervoLayoutResult {
  scanned: number
  quarantined: number
  restored: number
  skipped: number
  errors: number
}

export interface DfeAcervoLayoutInput {
  db: AppDatabase
  rootPath: string
  isStopped?: () => boolean
  /** Teto de arquivos legados examinados nesta ronda (default 4000). */
  maxFiles?: number
}

function emptyResult(): DfeAcervoLayoutResult {
  return { scanned: 0, quarantined: 0, restored: 0, skipped: 0, errors: 0 }
}

function absolutePath(rootPath: string, candidate: string): string {
  return path.isAbsolute(candidate) ? candidate : path.join(rootPath, candidate)
}

async function exists(abs: string): Promise<boolean> {
  try {
    await fs.access(abs)
    return true
  } catch {
    return false
  }
}

async function readXmlLimited(abs: string): Promise<string | null> {
  try {
    const stat = await fs.stat(abs)
    if (stat.size > MAX_XML_BYTES) return null
    return await fs.readFile(abs, 'utf8')
  } catch {
    return null
  }
}

/** Nome do elemento raiz (sem prefixo de namespace), em minúsculas. */
export function rootElementName(xml: string | null | undefined): string {
  if (!xml) return ''
  const semDecl = xml
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/i, '')
    .trimStart()
  const match = semDecl.match(/^<([A-Za-z_][\w.:-]*)/)
  if (!match?.[1]) return ''
  const local = match[1].split(':').pop() ?? match[1]
  return local.toLowerCase()
}

/** Evento (cancelamento, ciência, MDF-e evento…) não é o XML do documento. */
export function isDfeEventoXml(xml: string | null | undefined): boolean {
  return rootElementName(xml).includes('evento')
}

async function listModelDirs(rootPath: string): Promise<string[]> {
  const out: string[] = []
  let tops: Dirent[]
  try {
    tops = await fs.readdir(rootPath, { withFileTypes: true })
  } catch {
    return out
  }
  for (const top of tops) {
    if (!top.isDirectory() || top.name.startsWith('.')) continue
    if (top.name === 'dfe' || top.name === 'dfe-inbox') continue
    for (const fiscal of [
      path.join(rootPath, top.name, 'DEPARTAMENTOS', 'FISCAL'),
      path.join(rootPath, top.name, 'DEPARTAMENTOS', 'DEPARTAMENTO FISCAL', 'NOTAS FISCAIS'),
    ]) {
      let modelos: Dirent[]
      try {
        modelos = await fs.readdir(fiscal, { withFileTypes: true })
      } catch {
        continue
      }
      for (const modelo of modelos) {
        if (!modelo.isDirectory() || !MODELOS_DFE.has(modelo.name)) continue
        out.push(path.join(fiscal, modelo.name))
      }
    }
  }
  return out
}

async function collectFiles(
  dir: string,
  rootPath: string,
  acc: string[],
  maxFiles: number,
): Promise<void> {
  if (acc.length >= maxFiles) return
  let entries: Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (acc.length >= maxFiles) return
    // Junctions/symlinks nunca são seguidos (contenção).
    if (entry.isSymbolicLink()) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await collectFiles(full, rootPath, acc, maxFiles)
    else if (entry.isFile() && /\.(xml|pdf)$/i.test(entry.name)) {
      // O teto vale só para o LEGADO: num acervo grande os canônicos não
      // podem consumir a cota antes de chegar aos arquivos a organizar.
      const kind = classifyDfeAcervoPath(path.relative(rootPath, full))
      if (kind === 'legacy-fiscal' || kind === 'legacy-root') acc.push(full)
    }
  }
}

/** Sufixo único para nunca sobrescrever no destino. */
async function uniqueDestination(dest: string): Promise<string> {
  if (!(await exists(dest))) return dest
  const dir = path.dirname(dest)
  const ext = path.extname(dest)
  const base = path.basename(dest, ext)
  for (let i = 2; i < 1000; i += 1) {
    const candidate = path.join(dir, `${base} (${i})${ext}`)
    if (!(await exists(candidate))) return candidate
  }
  throw new Error('destino de movimentação sem nome livre')
}

/** Move sem sobrescrever (rename; EXDEV cai para copiar+apagar). */
async function moveNoOverwrite(src: string, dest: string): Promise<string> {
  await fs.mkdir(path.dirname(dest), { recursive: true })
  const target = await uniqueDestination(dest)
  try {
    await fs.rename(src, target)
    return target
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EXDEV') throw err
    await fs.copyFile(src, target, fsConstants.COPYFILE_EXCL)
    await fs.unlink(src)
    return target
  }
}

/** Remove diretórios vazios de baixo para cima, parando em `stopAt`. */
async function pruneEmptyDirs(dir: string, stopAt: string): Promise<void> {
  let entries: Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      await pruneEmptyDirs(path.join(dir, entry.name), stopAt)
    }
  }
  if (path.resolve(dir) === path.resolve(stopAt)) return
  try {
    const rest = await fs.readdir(dir)
    if (rest.length === 0) await fs.rmdir(dir)
  } catch {
    /* não vazio ou em uso */
  }
}

interface DocPaths {
  /** Todos os xml_path conhecidos para a chave (uma linha por empresa). */
  xmlPaths: string[]
}

export async function reconcileDfeAcervoLayout(
  input: DfeAcervoLayoutInput,
): Promise<DfeAcervoLayoutResult> {
  const { db, rootPath } = input
  const maxFiles = Math.max(1, input.maxFiles ?? 4000)
  const stopped = () => input.isStopped?.() === true
  const result = emptyResult()

  const rows = db
    .select({ chave: dfeDocuments.chaveAcesso, xmlPath: dfeDocuments.xmlPath })
    .from(dfeDocuments)
    .all()
  const docsByChave = new Map<string, DocPaths>()
  for (const row of rows) {
    const chave = (row.chave ?? '').replace(/\D/g, '')
    if (chave.length !== 44) continue
    const current = docsByChave.get(chave) ?? { xmlPaths: [] }
    if (row.xmlPath) current.xmlPaths.push(row.xmlPath)
    docsByChave.set(chave, current)
  }

  // Todas as cópias canônicas existentes: a presença libera a quarentena do
  // legado (a cópia boa já está no lugar).
  const canonicalExists = new Map<string, string | null>()
  const resolveCanonical = async (chave: string): Promise<string | null> => {
    if (canonicalExists.has(chave)) return canonicalExists.get(chave) ?? null
    const doc = docsByChave.get(chave)
    let found: string | null = null
    for (const rel of doc?.xmlPaths ?? []) {
      const abs = absolutePath(rootPath, rel)
      if (await exists(abs)) {
        found = abs
        break
      }
    }
    canonicalExists.set(chave, found)
    return found
  }
  const firstCanonicalPath = (chave: string): string | null => {
    const doc = docsByChave.get(chave)
    const rel = doc?.xmlPaths.find(Boolean)
    return rel ? absolutePath(rootPath, rel) : null
  }

  const files: string[] = []
  for (const dir of await listModelDirs(rootPath)) {
    await collectFiles(dir, rootPath, files, maxFiles)
  }
  const dfeRoot = path.join(rootPath, 'dfe')
  if (await exists(dfeRoot)) await collectFiles(dfeRoot, rootPath, files, maxFiles)
  // XML antes do PDF: a decisão do XML move o PDF irmão junto; o PDF
  // remanescente é então avaliado sem depender da ordem do readdir.
  files.sort((a, b) => {
    const rank = (f: string) => (/\.xml$/i.test(f) ? 0 : 1)
    return rank(a) - rank(b)
  })

  const quarantineRoot = path.join(rootPath, DFE_QUARANTINE_DIR)
  const fiscalRoots = new Set<string>()

  // Eventos arquivados referenciam o XML no banco: ao mover o arquivo, o
  // caminho persistido acompanha (nunca fica apontando para o layout antigo).
  const normalizeAbs = (p: string): string => {
    const abs = path.resolve(p)
    return process.platform === 'win32' ? abs.toLowerCase() : abs
  }
  const eventosPorCaminho = new Map<string, string[]>()
  for (const ev of db
    .select({ id: dfeEvents.id, xmlPath: dfeEvents.xmlPath })
    .from(dfeEvents)
    .all()) {
    if (!ev.xmlPath) continue
    const key = normalizeAbs(absolutePath(rootPath, ev.xmlPath))
    eventosPorCaminho.set(key, [...(eventosPorCaminho.get(key) ?? []), ev.id])
  }
  const seguirEventos = (origem: string, destino: string): void => {
    const ids = eventosPorCaminho.get(normalizeAbs(origem))
    if (!ids?.length) return
    eventosPorCaminho.delete(normalizeAbs(origem))
    const rel = path.relative(rootPath, destino)
    for (const id of ids) {
      db.update(dfeEvents).set({ xmlPath: rel }).where(eq(dfeEvents.id, id)).run()
    }
  }

  for (const abs of files) {
    if (stopped()) break
    const rel = path.relative(rootPath, abs)
    const kind = classifyDfeAcervoPath(rel)
    if (kind !== 'legacy-fiscal' && kind !== 'legacy-root') continue
    result.scanned += 1
    if (kind === 'legacy-fiscal') {
      // Marca a raiz do modelo para podar pastas vazias ao final.
      const modelIdx = rel.split(path.sep).findIndex((p) => MODELOS_DFE.has(p))
      if (modelIdx >= 0) {
        fiscalRoots.add(path.join(rootPath, ...rel.split(path.sep).slice(0, modelIdx + 1)))
      }
    }

    try {
      const ext = path.extname(abs).toLowerCase()
      if (ext === '.xml') {
        const xml = await readXmlLimited(abs)
        const chave = extractXmlChave(xml)?.replace(/\D/g, '') ?? ''
        const canonical = chave.length === 44 ? await resolveCanonical(chave) : null
        if (canonical && path.resolve(canonical) !== path.resolve(abs)) {
          // Cópia boa já existe: tira o legado da vista (sem apagar).
          await assertSafeDfeWritePath(rootPath, abs)
          const destinoQuarentena = await moveNoOverwrite(abs, path.join(quarantineRoot, rel))
          seguirEventos(abs, destinoQuarentena)
          result.quarantined += 1
          // PDF irmão do mesmo XML legado acompanha.
          const siblingPdf = abs.replace(/\.xml$/i, '.pdf')
          if (await exists(siblingPdf)) {
            await moveNoOverwrite(
              siblingPdf,
              path.join(quarantineRoot, rel.replace(/\.xml$/i, '.pdf')),
            )
            result.quarantined += 1
          }
        } else if (chave.length === 44 && xml && !isDfeEventoXml(xml)) {
          const destino = firstCanonicalPath(chave)
          if (destino && !(await exists(destino))) {
            await assertSafeDfeWritePath(rootPath, destino)
            const restaurado = await moveNoOverwrite(abs, destino)
            seguirEventos(abs, restaurado)
            canonicalExists.set(chave, destino)
            result.restored += 1
            // PDF irmão vai para o PDF canônico derivado do XML do banco.
            const siblingPdf = abs.replace(/\.xml$/i, '.pdf')
            const pdfDestino = derivePdfRelativePath(path.relative(rootPath, destino))
            if (await exists(siblingPdf)) {
              await moveNoOverwrite(siblingPdf, absolutePath(rootPath, pdfDestino))
              result.restored += 1
            }
          } else {
            result.skipped += 1
          }
        } else {
          // Sem cadastro/atribuição: preserva em quarentena, fora do acervo.
          await assertSafeDfeWritePath(rootPath, abs)
          const destinoQuarentena = await moveNoOverwrite(abs, path.join(quarantineRoot, rel))
          seguirEventos(abs, destinoQuarentena)
          result.quarantined += 1
          const siblingPdf = abs.replace(/\.xml$/i, '.pdf')
          if (await exists(siblingPdf)) {
            await moveNoOverwrite(
              siblingPdf,
              path.join(quarantineRoot, rel.replace(/\.xml$/i, '.pdf')),
            )
            result.quarantined += 1
          }
        }
      } else if (ext === '.pdf') {
        // PDF sem XML irmão: só sai da vista se um PDF canônico correspondente
        // já existir; senão permanece (pode ser o único DANFE do documento).
        const xmlSibling = abs.replace(/\.pdf$/i, '.xml')
        const xml = (await exists(xmlSibling)) ? await readXmlLimited(xmlSibling) : null
        // Sem XML irmão, a chave ainda pode estar no nome (`<chave>.pdf` legado).
        const chave =
          extractXmlChave(xml)?.replace(/\D/g, '') ??
          path.basename(abs).match(/(\d{44})/)?.[1] ??
          ''
        const canonicalXml = chave.length === 44 ? await resolveCanonical(chave) : null
        const canonicalPdf = canonicalXml ? derivePdfRelativePath(canonicalXml) : null
        if (canonicalPdf && (await exists(absolutePath(rootPath, canonicalPdf)))) {
          await assertSafeDfeWritePath(rootPath, abs)
          await moveNoOverwrite(abs, path.join(quarantineRoot, rel))
          result.quarantined += 1
        } else {
          result.skipped += 1
        }
      } else {
        result.skipped += 1
      }
    } catch {
      result.errors += 1
    }
  }

  // Pastas que ficaram vazias não devem continuar sugerindo um layout antigo.
  for (const fiscalRoot of fiscalRoots) {
    await pruneEmptyDirs(fiscalRoot, fiscalRoot)
  }
  if (await exists(dfeRoot)) {
    await pruneEmptyDirs(dfeRoot, dfeRoot)
    try {
      const rest = await fs.readdir(dfeRoot)
      if (rest.length === 0) await fs.rmdir(dfeRoot)
    } catch {
      /* raiz legada em uso: mantém */
    }
  }

  if (result.quarantined > 0 || result.restored > 0 || result.errors > 0) {
    logger.info('dfe.acervo_layout.reconciled', { ...result })
  }
  return result
}
