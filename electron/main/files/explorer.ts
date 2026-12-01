import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AppSettings } from '../../../shared/types'
import type { ExplorerEntry } from '../../../shared/client-folders'
import { AppError, fileAppError } from '../errors'
import type { AppDatabase } from '../db/database'
import { clientFolders } from '../db/schema'
import {
  createDocumentFile,
  findDocumentFileByPath,
  listDocumentFilesByPathPrefix,
  updateDocumentFile,
} from '../db/repositories/document-files'
import type { FileAuditEventInput } from './audit'
import { rewriteTrackedPaths } from './client-folders'
import {
  assertNoReparsePoints,
  assertSafeRelativePath,
  resolveContainedPath,
  resolveVerified,
  sanitizeFileName,
  sha256Hex,
  withCollisionSuffix,
  writeUniqueFile,
} from './storage'

const MAX_ENTRIES = 1000
const MAX_DEPTH = 32
const MAX_NODES = 2000
const MAX_PASTE_BYTES = 200 * 1024 * 1024
const RESERVED = new Set(['staging', '.quarantine'])

export interface ExplorerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  audit: (event: FileAuditEventInput) => void
  resource: (relativePath: string) => string
  revealPath: (absolutePath: string) => void
}

function sameName(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase()
}

function isReserved(relative: string): boolean {
  const first = relative.split('\\')[0] ?? ''
  return RESERVED.has(first.toLowerCase())
}

function clientIdFor(
  db: AppDatabase,
  relative: string,
): { clientId: string; clientFolder: string } | null {
  const upper = relative.toUpperCase()
  for (const row of db.select().from(clientFolders).all()) {
    const folder = row.relativePath.toUpperCase()
    if (sameName(upper, folder) || upper.startsWith(`${folder}\\`)) {
      return { clientId: row.clientId, clientFolder: row.relativePath }
    }
  }
  return null
}

/** Toda mutação precisa estar dentro da árvore semeada de um cliente. */
function assertInsideClientTree(
  deps: ExplorerDeps,
  relative: string,
): { clientId: string; clientFolder: string } {
  const safe = assertSafeRelativePath(relative)
  if (isReserved(safe)) {
    throw fileAppError('FORBIDDEN', 'Área reservada do sistema — operação não permitida')
  }
  const found = clientIdFor(deps.db, safe)
  if (!found) {
    throw fileAppError('VALIDATION', 'O caminho está fora da árvore de clientes')
  }
  return found
}

function requireSettings(deps: ExplorerDeps): {
  root: NonNullable<AppSettings['filesRoot']>
  maxBytes: number
} {
  const settings = deps.getSettings()
  if (settings.filesModuleEnabled !== true) {
    throw new AppError('UNAVAILABLE', 'Módulo de arquivos desativado')
  }
  if (!settings.filesRoot) {
    throw fileAppError('CONFIG_INVALID', 'Diretório raiz dos arquivos não configurado')
  }
  return { root: settings.filesRoot, maxBytes: settings.filesMaxBytes }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Lista nomes de um diretório já verificado, sem seguir junções/symlinks. */
async function readNames(directory: string): Promise<Set<string>> {
  const entries = await fs.readdir(directory, { withFileTypes: true })
  const names = new Set<string>()
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    names.add(entry.name.toUpperCase())
  }
  return names
}

/** Remove o sufixo de colisão preservando a extensão (`a (2).txt` → `a.txt`). */
function stripCollisionSuffix(name: string): string {
  const extension = path.win32.extname(name)
  const stem = extension ? name.slice(0, -extension.length) : name
  return `${stem.replace(/ \(\d+\)$/, '')}${extension}`
}

async function uniqueDirectoryRelative(rootPath: string, desired: string): Promise<string> {
  const parent = path.win32.dirname(desired)
  const name = path.win32.basename(desired)
  if (parent) {
    await assertNoReparsePoints(rootPath, parent)
    await fs.mkdir(resolveContainedPath(rootPath, parent), { recursive: true })
    await assertNoReparsePoints(rootPath, parent)
  }
  const parentAbs = parent ? await resolveVerified(rootPath, parent) : path.win32.resolve(rootPath)
  const used = await readNames(parentAbs)
  const base = stripCollisionSuffix(name)
  let candidate = name
  for (let occurrence = 2; used.has(candidate.toUpperCase()); occurrence += 1) {
    candidate = withCollisionSuffix(base, occurrence)
  }
  return parent ? `${parent}\\${candidate}` : candidate
}

/** `rename` atômico com destino único — nunca sobrescreve. */
async function moveUnique(
  rootPath: string,
  sourceRelative: string,
  desiredRelative: string,
  kind: 'dir' | 'file',
): Promise<string> {
  const source = await resolveVerified(rootPath, sourceRelative)
  const targetRelative =
    kind === 'dir'
      ? await uniqueDirectoryRelative(rootPath, desiredRelative)
      : await uniqueFileRelative(rootPath, desiredRelative)
  const target = resolveContainedPath(rootPath, targetRelative)
  const parent = path.win32.dirname(targetRelative)
  if (parent) await assertNoReparsePoints(rootPath, parent)
  if (await pathExists(target)) {
    throw fileAppError('CONFLICT', 'O destino já existe')
  }
  try {
    await fs.rename(source, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw fileAppError('CONFLICT', 'O destino já existe')
    }
    throw error
  }
  return targetRelative
}

async function uniqueFileRelative(rootPath: string, desired: string): Promise<string> {
  const parent = path.win32.dirname(desired)
  const name = path.win32.basename(desired)
  if (parent) {
    await assertNoReparsePoints(rootPath, parent)
    await fs.mkdir(resolveContainedPath(rootPath, parent), { recursive: true })
    await assertNoReparsePoints(rootPath, parent)
  }
  const parentAbs = parent ? await resolveVerified(rootPath, parent) : path.win32.resolve(rootPath)
  const used = await readNames(parentAbs)
  const base = stripCollisionSuffix(name)
  let candidate = name
  for (let occurrence = 2; used.has(candidate.toUpperCase()); occurrence += 1) {
    candidate = withCollisionSuffix(base, occurrence)
  }
  return parent ? `${parent}\\${candidate}` : candidate
}

/** Allowlist de revelação com expiração curta e consumo único. */
const revealed = new Map<string, number>()
const REVEAL_TTL_MS = 30_000

export function assertExplorerPathRevealed(absolutePath: string): void {
  const key = path.resolve(absolutePath)
  const expires = revealed.get(key)
  if (!expires || expires < Date.now()) {
    revealed.delete(key)
    throw new AppError('NOT_FOUND', 'Caminho não liberado para revelação')
  }
  revealed.delete(key)
}

export function createExplorerService(deps: ExplorerDeps) {
  const db = deps.db

  const audit = (event: FileAuditEventInput): void => deps.audit(event)

  const list = async (
    dir: string,
  ): Promise<{
    rootId: string
    dir: string
    entries: ExplorerEntry[]
  }> => {
    const { root } = requireSettings(deps)
    let target: string
    if (!dir) {
      target = path.win32.resolve(root.path)
      const stat = await fs.lstat(target)
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw fileAppError('CONFIG_INVALID', 'A raiz deve ser um diretório local')
      }
    } else {
      assertSafeRelativePath(dir)
      target = await resolveVerified(root.path, dir)
    }

    const raw = await fs.readdir(target, { withFileTypes: true })
    const entries: ExplorerEntry[] = []
    for (const dirent of raw.slice(0, MAX_ENTRIES)) {
      if (dirent.isSymbolicLink()) continue
      const relative = dir ? `${dir}\\${dirent.name}` : dirent.name
      const kind = dirent.isDirectory() ? 'dir' : 'file'
      const inTree = kind === 'dir' ? clientIdFor(db, relative) : clientIdFor(db, dir)
      const indexed = kind === 'file' ? findDocumentFileByPath(db, relative) : undefined
      let sizeBytes: number | null = null
      if (kind === 'file') {
        try {
          sizeBytes = (await fs.stat(path.win32.join(target, dirent.name))).size
        } catch {
          sizeBytes = null
        }
      }
      entries.push({
        name: dirent.name,
        relativePath: relative,
        kind,
        sizeBytes,
        fileId: indexed?.id ?? null,
        clientId: indexed?.clientId ?? inTree?.clientId ?? null,
        status: indexed?.status ?? null,
        canCreateFolder: kind === 'dir' && Boolean(inTree),
        canPaste: kind === 'dir' && Boolean(inTree),
        canRename: Boolean(inTree) && !isReserved(relative),
        canDelete: Boolean(inTree) && !isReserved(relative),
      })
    }
    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
      return a.name.localeCompare(b.name, 'pt-BR')
    })
    return { rootId: root.rootId, dir, entries }
  }

  const createFolder = async (dir: string, name: string): Promise<ExplorerEntry> => {
    const { root } = requireSettings(deps)
    const owner = assertInsideClientTree(deps, dir)
    const safeName = sanitizeFileName(name)
    const parent = await resolveVerified(root.path, dir)
    const used = await readNames(parent)
    if (used.has(safeName.toUpperCase())) {
      throw fileAppError('CONFLICT', 'Já existe uma pasta com este nome')
    }
    const relative = `${dir}\\${safeName}`
    await assertNoReparsePoints(root.path, dir)
    await fs.mkdir(path.win32.join(parent, safeName))
    await assertNoReparsePoints(root.path, relative)
    audit({
      type: 'file.folder_created',
      entity: 'file',
      entityId: safeName.slice(0, 120),
      clientId: owner.clientId,
      resource: deps.resource(relative),
      outcome: 'success',
      correlationId: randomUUID(),
      actorType: 'operator',
    })
    return {
      name: safeName,
      relativePath: relative,
      kind: 'dir',
      sizeBytes: null,
      fileId: null,
      clientId: owner.clientId,
      status: null,
      canCreateFolder: true,
      canPaste: true,
      canRename: true,
      canDelete: true,
    }
  }

  const paste = async (
    sources: string[],
    targetDir: string,
  ): Promise<{ done: string[]; failed: Array<{ relativePath: string; errorCode: string }> }> => {
    const { root, maxBytes } = requireSettings(deps)
    const owner = assertInsideClientTree(deps, targetDir)
    const done: string[] = []
    const failed: Array<{ relativePath: string; errorCode: string }> = []
    let nodes = 0
    let bytes = 0
    const correlationId = randomUUID()

    const copyNode = async (
      sourceRelative: string,
      desiredRelative: string,
      depth: number,
    ): Promise<void> => {
      if (depth > MAX_DEPTH) throw fileAppError('VALIDATION', 'Profundidade máxima excedida')
      nodes += 1
      if (nodes > MAX_NODES) throw fileAppError('VALIDATION', 'Limite de itens excedido')
      const sourceAbs = await resolveVerified(root.path, sourceRelative)
      const stat = await fs.lstat(sourceAbs)
      if (stat.isSymbolicLink()) {
        throw fileAppError('REPARSE_POINT', 'Links não podem ser copiados')
      }
      if (stat.isDirectory()) {
        const relative = await uniqueDirectoryRelative(root.path, desiredRelative)
        const target = resolveContainedPath(root.path, relative)
        const parentRelative = path.win32.dirname(desiredRelative)
        if (parentRelative) await assertNoReparsePoints(root.path, parentRelative)
        await fs.mkdir(target)
        await assertNoReparsePoints(root.path, relative)
        const children = await fs.readdir(sourceAbs, { withFileTypes: true })
        for (const child of children) {
          if (child.isSymbolicLink()) continue
          await copyNode(
            `${sourceRelative}\\${child.name}`,
            `${relative}\\${child.name}`,
            depth + 1,
          )
        }
        done.push(relative)
        return
      }
      const data = await fs.readFile(sourceAbs)
      try {
        bytes += data.length
        if (bytes > maxBytes * 4 || bytes > MAX_PASTE_BYTES) {
          throw fileAppError('FILE_TOO_LARGE', 'Limite total de cópia excedido')
        }
        const parentRelative = path.win32.dirname(desiredRelative)
        const name = path.win32.basename(desiredRelative)
        const written = await writeUniqueFile(root.path, parentRelative, name, data, { maxBytes })
        createDocumentFile(db, {
          clientId: owner.clientId,
          relativePath: written.relativePath,
          storedName: written.storedName,
          sha256: written.relativePath ? sha256Hex(data) : null,
          sizeBytes: data.length,
          status: 'archived',
          archivedAt: new Date().toISOString(),
          documentType: 'manual',
          autoProtocolEligible: false,
        })
        done.push(written.relativePath)
      } finally {
        data.fill(0)
      }
    }

    for (const source of sources) {
      const safe = assertSafeRelativePath(source)
      assertInsideClientTree(deps, safe)
      if (
        sameName(safe, targetDir) ||
        targetDir.toUpperCase().startsWith(`${safe.toUpperCase()}\\`)
      ) {
        failed.push({ relativePath: safe, errorCode: 'CYCLE' })
        continue
      }
      try {
        await resolveVerified(root.path, targetDir)
        await copyNode(safe, `${targetDir}\\${path.win32.basename(safe)}`, 0)
      } catch (error) {
        const appError = error as Error & { details?: { code?: string }; name?: string }
        failed.push({
          relativePath: safe,
          errorCode: String(appError.details?.code ?? appError.name ?? 'COPY_FAILED').slice(0, 80),
        })
      }
    }

    audit({
      type: 'file.pasted',
      entity: 'file',
      entityId: correlationId,
      clientId: owner.clientId,
      resource: deps.resource(targetDir),
      outcome: failed.length ? 'failure' : 'success',
      errorCode: failed.length ? 'COPY_FAILED' : null,
      correlationId,
      actorType: 'operator',
    })
    return { done, failed }
  }

  const rename = async (
    relative: string,
    newName: string,
  ): Promise<{ relativePath: string; name: string }> => {
    const { root } = requireSettings(deps)
    const owner = assertInsideClientTree(deps, relative)
    const safeName = sanitizeFileName(newName)
    const parent = path.win32.dirname(relative)
    const desired = parent ? `${parent}\\${safeName}` : safeName
    if (sameName(relative, desired)) throw fileAppError('VALIDATION', 'O nome não mudou')
    const sourceAbs = await resolveVerified(root.path, relative)
    const isDir = (await fs.lstat(sourceAbs)).isDirectory()
    const finalRelative = await moveUnique(root.path, relative, desired, isDir ? 'dir' : 'file')
    const finalName = path.win32.basename(finalRelative)

    if (isDir) {
      rewriteTrackedPaths(db, owner.clientId, relative, finalRelative)
    } else {
      const indexed = findDocumentFileByPath(db, relative)
      if (indexed)
        updateDocumentFile(db, indexed.id, { relativePath: finalRelative, storedName: finalName })
    }

    audit({
      type: 'file.explorer_renamed',
      entity: 'file',
      entityId: finalName.slice(0, 120),
      clientId: owner.clientId,
      resource: deps.resource(finalRelative),
      outcome: 'success',
      correlationId: randomUUID(),
      actorType: 'operator',
    })
    return { relativePath: finalRelative, name: finalName }
  }

  const remove = async (
    relativePaths: string[],
  ): Promise<{ moved: string[]; failed: Array<{ relativePath: string; errorCode: string }> }> => {
    const { root } = requireSettings(deps)
    const moved: string[] = []
    const failed: Array<{ relativePath: string; errorCode: string }> = []
    for (const raw of relativePaths) {
      const relative = assertSafeRelativePath(raw)
      const owner = assertInsideClientTree(deps, relative)
      if (relative.toUpperCase().startsWith('.QUARANTINE\\')) {
        failed.push({ relativePath: relative, errorCode: 'ALREADY_QUARANTINED' })
        continue
      }
      try {
        const target = await moveUnique(root.path, relative, `.quarantine\\${relative}`, 'file')
        for (const row of listDocumentFilesByPathPrefix(db, relative)) {
          updateDocumentFile(db, row.id, {
            relativePath: `${target}${row.relativePath.slice(relative.length)}`,
            status: 'quarantined',
          })
        }
        moved.push(target)
        audit({
          type: 'file.explorer_quarantined',
          entity: 'file',
          entityId: randomUUID(),
          clientId: owner.clientId,
          resource: deps.resource(target),
          outcome: 'success',
          correlationId: randomUUID(),
          actorType: 'operator',
        })
      } catch (error) {
        const appError = error as Error & { name?: string }
        failed.push({ relativePath: relative, errorCode: appError.name ?? 'MOVE_FAILED' })
      }
    }
    return { moved, failed }
  }

  const reveal = async (relative: string): Promise<{ revealed: true }> => {
    const { root } = requireSettings(deps)
    assertInsideClientTree(deps, relative)
    const absolute = await resolveVerified(root.path, relative)
    revealed.set(path.resolve(absolute), Date.now() + REVEAL_TTL_MS)
    try {
      deps.revealPath(absolute)
    } catch (error) {
      revealed.delete(path.resolve(absolute))
      throw error
    }
    audit({
      type: 'file.revealed',
      entity: 'file',
      entityId: randomUUID(),
      resource: deps.resource(relative),
      outcome: 'success',
      correlationId: randomUUID(),
      actorType: 'operator',
    })
    return { revealed: true as const }
  }

  return { list, createFolder, paste, rename, remove, reveal }
}
