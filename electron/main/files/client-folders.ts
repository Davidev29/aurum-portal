import { promises as fs } from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { IPC } from '../../../shared/contracts'
import {
  CLIENT_FOLDER_NAMES,
  clientFolderSegments,
  EMPTY_FOLDER_SEED_REPORT,
  type ClientFoldersProgressEvent,
  type ClientFoldersSeedReport,
  type ClientFoldersTreeItem,
  type ClientFoldersView,
  type ClientFolderInfo,
  type RootPreview,
  type RootPreviewClient,
} from '../../../shared/client-folders'
import type { AppSettings, FileEntry } from '../../../shared/types'
import { AppError, asAppError, fileAppError } from '../errors'
import { getClient, listClients } from '../db/repositories/clients'
import { listPartnerClientIds, listPartners } from '../db/repositories/client-partners'
import { createDocumentFile, updateDocumentFile } from '../db/repositories/document-files'
import { clientFolders, documentFiles } from '../db/schema'
import type { AppDatabase } from '../db/database'
import { assertNotEncrypted } from '../documents/extract-worker-client'
import type { FileAuditEventInput } from './audit'
import {
  assertLocalRoot,
  assertNoReparsePoints,
  assertSafeRelativePath,
  resolveContainedPath,
  resolveVerified,
  sanitizeFileName,
  sha256Hex,
  writeUniqueFile,
} from './storage'

/** Dependências injetadas — o mesmo padrão dos demais serviços do módulo. */
export interface ClientFoldersDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  audit: (event: FileAuditEventInput) => void
  resource: (relativePath: string) => string
  broadcast?: (channel: string, payload?: unknown) => void
}

export interface AttachDocumentInput {
  clientId: string
  /** Pasta semeada, relativa à raiz (uma das opções de `files:clientFolders`). */
  relativeDir: string
  fileName: string
  bytesBase64: string
}

export type ClientFoldersProgress = (event: ClientFoldersProgressEvent) => void

export interface ClientFoldersService {
  ensureAll(onProgress?: ClientFoldersProgress): Promise<ClientFoldersSeedReport>
  ensureClient(clientId: string): Promise<ClientFoldersSeedReport>
  view(clientId: string): Promise<ClientFoldersView>
  /** Árvore já semeada de todos os clientes — somente leitura, sem I/O de escrita. */
  tree(): Promise<ClientFoldersTreeItem[]>
  /** Conferência somente leitura de um diretório candidato a nova raiz. */
  preview(candidatePath: string): Promise<RootPreview>
  /** Reaproveita pastas já presentes na nova raiz antes de semear o que falta. */
  adoptFromRoot(rootPath: string): Promise<number>
  attach(input: AttachDocumentInput): Promise<FileEntry>
}

function nowIso(): string {
  return new Date().toISOString()
}

function joinSegments(segments: string[]): string {
  return segments.filter(Boolean).join('\\')
}

/** Windows é case-insensitive: toda comparação de nome usa uppercase. */
function sameName(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase()
}

const RESERVED_ROOT_DIRS = new Set(['staging', '.quarantine'])

function isReservedRootDir(name: string): boolean {
  return RESERVED_ROOT_DIRS.has(name.toLowerCase())
}

/** Contagem limitada para a prévia — nunca percorre uma árvore inteira sem teto. */
async function countEntries(directory: string): Promise<{ files: number; folders: number }> {
  let files = 0
  let folders = 0
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 8 || files + folders > 300) return
    const entries = await fs.readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        folders += 1
        await walk(path.win32.join(current, entry.name), depth + 1)
      } else if (entry.isFile()) {
        files += 1
      }
    }
  }
  await walk(directory, 0)
  return { files, folders }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.stat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function assertReady(deps: ClientFoldersDeps): {
  settings: AppSettings
  root: NonNullable<AppSettings['filesRoot']>
} {
  const settings = deps.getSettings()
  if (settings.filesModuleEnabled !== true) {
    throw new AppError('UNAVAILABLE', 'Módulo de arquivos desativado')
  }
  if (!settings.filesRoot) {
    throw fileAppError('CONFIG_INVALID', 'Diretório raiz dos arquivos não configurado')
  }
  return { settings, root: settings.filesRoot }
}

/**
 * Nome da pasta do cliente: a razão social é o `name` do cadastro. Nomes
 * repetidos recebem sufixo `(2)`, `(3)`… e o resultado é persistido em
 * `client_folders` para que a sincronização não troque de pasta entre chamadas.
 */
async function allocateClientFolderName(
  deps: ClientFoldersDeps,
  rootPath: string,
  clientName: string,
  excludeClientId?: string,
): Promise<string> {
  const taken = new Set(
    deps.db
      .select()
      .from(clientFolders)
      .all()
      .filter((row) => row.clientId !== excludeClientId)
      .map((row) => row.relativePath.toUpperCase()),
  )
  const base = sanitizeFileName(clientName)
  for (let occurrence = 1; occurrence <= 1000; occurrence += 1) {
    const suffix = occurrence === 1 ? '' : ` (${occurrence})`
    const candidate =
      base.length + suffix.length > 200
        ? `${base.slice(0, 200 - suffix.length)}${suffix}`
        : `${base}${suffix}`
    if (taken.has(candidate.toUpperCase())) continue
    if (await exists(path.win32.join(rootPath, candidate))) continue
    return candidate
  }
  throw new AppError('CONFLICT', 'Não foi possível alocar pasta única para o cliente')
}

/** Nomes dos sócios desambiguados dentro da mesma empresa. */
function partnerFolderNames(
  partnerNames: Array<{ id: string; name: string }>,
): Map<string, string> {
  const used = new Set<string>()
  const result = new Map<string, string>()
  for (const partner of partnerNames) {
    const base = sanitizeFileName(partner.name)
    let candidate = base
    for (let occurrence = 2; used.has(candidate.toUpperCase()); occurrence += 1) {
      const suffix = ` (${occurrence})`
      candidate =
        base.length + suffix.length > 200
          ? `${base.slice(0, 200 - suffix.length)}${suffix}`
          : `${base}${suffix}`
    }
    used.add(candidate.toUpperCase())
    result.set(partner.id, candidate)
  }
  return result
}

/** Cria somente o que falta; `recursive` nunca apaga nem sobrescreve conteúdo. */
async function ensureDirectories(
  rootPath: string,
  segmentPaths: string[][],
): Promise<{ created: number; alreadyPresent: number }> {
  let created = 0
  let alreadyPresent = 0
  for (const segments of segmentPaths) {
    const relative = joinSegments(segments)
    const absolute = resolveContainedPath(rootPath, relative)
    if (await exists(absolute)) {
      alreadyPresent += 1
      continue
    }
    const parent = path.win32.dirname(relative)
    if (parent && parent !== '.') await assertNoReparsePoints(rootPath, parent)
    await fs.mkdir(absolute, { recursive: true })
    created += 1
  }
  return { created, alreadyPresent }
}

/** Renomeio de diretório sem `unlink` e sem cruzar a raiz. */
async function renameDirectory(rootPath: string, from: string, to: string): Promise<void> {
  const source = await resolveVerified(rootPath, from)
  const targetRelative = assertSafeRelativePath(to)
  const target = resolveContainedPath(rootPath, targetRelative)
  const parent = path.win32.dirname(targetRelative)
  if (parent && parent !== '.') {
    await fs.mkdir(resolveContainedPath(rootPath, parent), { recursive: true })
    await assertNoReparsePoints(rootPath, parent)
  }
  if (await exists(target)) {
    throw fileAppError('CONFLICT', 'A pasta com o novo nome já existe')
  }
  try {
    await fs.rename(source, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw fileAppError('CONFLICT', 'A pasta com o novo nome já existe')
    }
    throw error
  }
}

/** Mantém os `relativePath` indexados apontando para a pasta renomeada. */
export function rewriteTrackedPaths(
  db: AppDatabase,
  clientId: string,
  oldFolder: string,
  newFolder: string,
): void {
  const rows = db.select().from(documentFiles).where(eq(documentFiles.clientId, clientId)).all()
  for (const row of rows) {
    if (row.relativePath !== oldFolder && !row.relativePath.startsWith(`${oldFolder}\\`)) continue
    updateDocumentFile(db, row.id, {
      relativePath: `${newFolder}${row.relativePath.slice(oldFolder.length)}`,
    })
  }
}

export function createClientFoldersService(deps: ClientFoldersDeps): ClientFoldersService {
  const db = deps.db

  /** Monta a árvore a partir do mapeamento persistido — sem tocar no disco. */
  const buildView = (clientId: string, clientFolder: string): ClientFoldersView => {
    const folders: ClientFolderInfo[] = clientFolderSegments().map((segments) => ({
      relativePath: joinSegments([clientFolder, ...segments]),
      relativeToClient: joinSegments(segments),
      label: segments.join(' › '),
      kind: 'default',
      partnerId: null,
    }))

    const partners = listPartners(db, clientId)
    const names = partnerFolderNames(
      partners.map((partner) => ({ id: partner.id, name: partner.partnerName })),
    )
    for (const partner of partners) {
      const segments = [
        CLIENT_FOLDER_NAMES.documentacaoSocial,
        CLIENT_FOLDER_NAMES.socios,
        names.get(partner.id) ?? sanitizeFileName(partner.partnerName),
      ]
      folders.push({
        relativePath: joinSegments([clientFolder, ...segments]),
        relativeToClient: joinSegments(segments),
        label: segments.join(' › '),
        kind: 'partner',
        partnerId: partner.id,
      })
    }

    return { clientId, clientFolder, folders }
  }

  const view = async (clientId: string): Promise<ClientFoldersView> => {
    assertReady(deps)
    const client = getClient(db, clientId)
    if (!client) throw new AppError('NOT_FOUND', 'Cliente não encontrado')

    let row = db.select().from(clientFolders).where(eq(clientFolders.clientId, clientId)).get()
    if (!row) {
      await service.ensureClient(clientId)
      row = db.select().from(clientFolders).where(eq(clientFolders.clientId, clientId)).get()
    }
    if (!row) throw new AppError('CONFLICT', 'Não foi possível localizar a pasta do cliente')

    return buildView(clientId, row.relativePath)
  }

  /** Árvore completa para o explorador — clients já semeados, sem escrita. */
  const tree = async (): Promise<ClientFoldersTreeItem[]> => {
    assertReady(deps)
    const partnerIds = new Set(listPartnerClientIds(db))
    const result: ClientFoldersTreeItem[] = []
    for (const client of listClients(db, { status: 'all' })) {
      if (partnerIds.has(client.id)) continue
      const row = db.select().from(clientFolders).where(eq(clientFolders.clientId, client.id)).get()
      if (!row) continue
      result.push({
        ...buildView(client.id, row.relativePath),
        clientName: client.name,
        status: client.status,
      })
    }
    return result
  }

  const ensureClient = async (clientId: string): Promise<ClientFoldersSeedReport> => {
    const { root } = assertReady(deps)
    const client = getClient(db, clientId)
    if (!client) return { ...EMPTY_FOLDER_SEED_REPORT, skipped: 1 }
    // Sócios vivem dentro da pasta da empresa; não ganham outra pasta na raiz.
    if (listPartnerClientIds(db).includes(clientId)) {
      return { ...EMPTY_FOLDER_SEED_REPORT, skipped: 1 }
    }

    let row = db.select().from(clientFolders).where(eq(clientFolders.clientId, clientId)).get()
    let renamed = 0
    if (row) {
      if (row.sourceName !== client.name) {
        const next = await allocateClientFolderName(deps, root.path, client.name, clientId)
        if (next.toUpperCase() !== row.relativePath.toUpperCase()) {
          await renameDirectory(root.path, row.relativePath, next)
          rewriteTrackedPaths(deps.db, clientId, row.relativePath, next)
          renamed = 1
          row = { ...row, relativePath: next }
        }
        db.update(clientFolders)
          .set({ relativePath: row.relativePath, sourceName: client.name, updatedAt: nowIso() })
          .where(eq(clientFolders.clientId, clientId))
          .run()
      }
    } else {
      const folder = await allocateClientFolderName(deps, root.path, client.name)
      db.insert(clientFolders)
        .values({ clientId, relativePath: folder, sourceName: client.name, updatedAt: nowIso() })
        .run()
      row = { clientId, relativePath: folder, sourceName: client.name, updatedAt: nowIso() }
    }

    const clientFolder = row!.relativePath
    const defaults = clientFolderSegments().map((segments) => [clientFolder, ...segments])
    const result = await ensureDirectories(root.path, defaults)

    const partners = listPartners(db, clientId)
    const names = partnerFolderNames(
      partners.map((partner) => ({ id: partner.id, name: partner.partnerName })),
    )
    const partnerPaths = partners.map((partner) => [
      clientFolder,
      CLIENT_FOLDER_NAMES.documentacaoSocial,
      CLIENT_FOLDER_NAMES.socios,
      names.get(partner.id) ?? sanitizeFileName(partner.partnerName),
    ])
    const partnerResult = await ensureDirectories(root.path, partnerPaths)

    return {
      clients: 1,
      created: result.created + partnerResult.created,
      alreadyPresent: result.alreadyPresent + partnerResult.alreadyPresent,
      renamed,
      skipped: 0,
    }
  }

  const ensureAll = async (
    onProgress?: ClientFoldersProgress,
  ): Promise<ClientFoldersSeedReport> => {
    const { root } = assertReady(deps)
    const report: ClientFoldersSeedReport = { ...EMPTY_FOLDER_SEED_REPORT }
    const partnerIds = new Set(listPartnerClientIds(db))
    const clients = listClients(db, { status: 'all' }).filter(
      (client) => !partnerIds.has(client.id),
    )
    const total = clients.length
    onProgress?.({
      phase: 'start',
      clientId: null,
      clientName: null,
      clientFolder: null,
      current: 0,
      total,
      foldersCreated: 0,
      created: 0,
    })

    try {
      for (const [index, client] of clients.entries()) {
        const one = await ensureClient(client.id)
        report.clients += one.clients
        report.created += one.created
        report.alreadyPresent += one.alreadyPresent
        report.renamed += one.renamed
        report.skipped += one.skipped
        const mapping = db
          .select()
          .from(clientFolders)
          .where(eq(clientFolders.clientId, client.id))
          .get()
        onProgress?.({
          phase: 'client',
          clientId: client.id,
          clientName: client.name,
          clientFolder: mapping?.relativePath ?? null,
          current: index + 1,
          total,
          foldersCreated: one.created,
          created: report.created,
        })
      }
    } catch (error) {
      onProgress?.({
        phase: 'error',
        clientId: null,
        clientName: null,
        clientFolder: null,
        current: report.clients,
        total,
        foldersCreated: 0,
        created: report.created,
        message: error instanceof Error ? error.message.slice(0, 300) : undefined,
      })
      throw error
    }

    deps.audit({
      type: 'files.folders_seeded',
      entity: 'settings',
      entityId: root.rootId,
      resource: deps.resource(root.rootId),
      outcome: 'success',
      correlationId: root.rootId,
      actorType: 'system',
    })
    onProgress?.({
      phase: 'done',
      clientId: null,
      clientName: null,
      clientFolder: null,
      current: total,
      total,
      foldersCreated: 0,
      created: report.created,
    })
    deps.broadcast?.(IPC.events.filesChanged, undefined)
    return report
  }

  const attach = async (input: AttachDocumentInput): Promise<FileEntry> => {
    const { settings, root } = assertReady(deps)
    const tree = await view(input.clientId)
    const relativeDir = assertSafeRelativePath(input.relativeDir)
    if (!tree.folders.some((folder) => folder.relativePath === relativeDir)) {
      throw fileAppError('VALIDATION', 'Pasta de destino não existe na estrutura do cliente')
    }

    const bytes = Buffer.from(input.bytesBase64, 'base64')
    if (bytes.length === 0 || bytes.length > settings.filesMaxBytes) {
      bytes.fill(0)
      throw fileAppError('FILE_TOO_LARGE', 'Arquivo excede o limite permitido')
    }
    // PDF criptografado é recusado; demais formatos (Office, imagem, texto) são
    // aceitos — o anexo manual não passa pelo extrator de âncoras.
    if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
      try {
        assertNotEncrypted(bytes)
      } catch (error) {
        bytes.fill(0)
        throw error
      }
    }

    const sha256 = sha256Hex(bytes)
    try {
      const written = await writeUniqueFile(root.path, relativeDir, input.fileName, bytes, {
        maxBytes: settings.filesMaxBytes,
      })
      const entry = createDocumentFile(db, {
        clientId: input.clientId,
        relativePath: written.relativePath,
        storedName: written.storedName,
        sha256,
        sizeBytes: bytes.length,
        status: 'archived',
        archivedAt: nowIso(),
        documentType: 'manual',
        autoProtocolEligible: false,
      })
      deps.audit({
        type: 'file.attached',
        entity: 'file',
        entityId: entry.id,
        clientId: input.clientId,
        resource: deps.resource(written.relativePath),
        sha256,
        outcome: 'success',
        correlationId: entry.id,
        actorType: 'operator',
      })
      deps.broadcast?.(IPC.events.filesChanged, undefined)
      return entry
    } finally {
      bytes.fill(0)
    }
  }

  const preview = async (candidatePath: string): Promise<RootPreview> => {
    let local: string
    try {
      local = assertLocalRoot(candidatePath)
      const stat = await fs.lstat(local)
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw fileAppError('CONFIG_INVALID', 'O destino deve ser um diretório local')
      }
    } catch (error) {
      const appError = asAppError(error)
      return {
        path: candidatePath,
        canonicalPath: null,
        valid: false,
        reason: appError.userMessage,
        clients: [],
        collisions: [],
        untracked: [],
        totalFiles: 0,
      }
    }

    const canonicalPath = await fs.realpath(local)
    const dirs = (await fs.readdir(local, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => !isReservedRootDir(name))
    const used = new Set<string>()
    const clients: RootPreviewClient[] = []
    const partnerIds = new Set(listPartnerClientIds(db))
    let totalFiles = 0

    for (const client of listClients(db, { status: 'all' })) {
      if (partnerIds.has(client.id)) continue
      const mapping = db
        .select()
        .from(clientFolders)
        .where(eq(clientFolders.clientId, client.id))
        .get()
      const names = new Set<string>()
      if (mapping) names.add(mapping.relativePath)
      names.add(sanitizeFileName(client.name))
      const found = dirs.find((name) => [...names].some((wanted) => sameName(name, wanted))) ?? null
      let status: RootPreviewClient['status'] = 'missing'
      if (found && used.has(found.toUpperCase())) status = 'collision'
      else if (found) {
        status = mapping && sameName(mapping.relativePath, found) ? 'match' : 'adopt'
        used.add(found.toUpperCase())
      }
      const counts = found
        ? await countEntries(path.win32.join(local, found))
        : { files: 0, folders: 0 }
      totalFiles += counts.files
      clients.push({
        clientId: client.id,
        clientName: client.name,
        mappedFolder: mapping?.relativePath ?? sanitizeFileName(client.name),
        foundFolder: found,
        status,
        fileCount: counts.files,
        folderCount: counts.folders,
      })
    }

    const collisions = clients
      .filter((client) => client.status === 'collision')
      .map((client) => ({
        name: client.foundFolder ?? client.mappedFolder,
        clientIds: [client.clientId],
      }))
    const untracked = dirs.filter((name) => !used.has(name.toUpperCase()))

    return {
      path: local,
      canonicalPath,
      valid: true,
      clients,
      collisions,
      untracked,
      totalFiles,
    }
  }

  /**
   * Adota pastas já existentes: atualiza o mapeamento para o nome real encontrado
   * no disco. Nunca cria, renomeia ou apaga nada — `ensureAll` completa depois.
   */
  const adoptFromRoot = async (rootPath: string): Promise<number> => {
    const dirs = (await fs.readdir(rootPath, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => !isReservedRootDir(name))
    const used = new Set<string>()
    let adopted = 0
    const partnerIds = new Set(listPartnerClientIds(db))
    for (const client of listClients(db, { status: 'all' })) {
      if (partnerIds.has(client.id)) continue
      const mapping = db
        .select()
        .from(clientFolders)
        .where(eq(clientFolders.clientId, client.id))
        .get()
      if (mapping && (await exists(path.win32.join(rootPath, mapping.relativePath)))) {
        used.add(mapping.relativePath.toUpperCase())
        continue
      }
      const candidate = dirs.find(
        (name) =>
          !used.has(name.toUpperCase()) &&
          (sameName(name, client.name) || (mapping && sameName(name, mapping.sourceName))),
      )
      if (!candidate) continue
      used.add(candidate.toUpperCase())
      const timestamp = nowIso()
      if (mapping) {
        db.update(clientFolders)
          .set({ relativePath: candidate, sourceName: client.name, updatedAt: timestamp })
          .where(eq(clientFolders.clientId, client.id))
          .run()
      } else {
        db.insert(clientFolders)
          .values({
            clientId: client.id,
            relativePath: candidate,
            sourceName: client.name,
            updatedAt: timestamp,
          })
          .run()
      }
      adopted += 1
    }
    return adopted
  }

  const service: ClientFoldersService = {
    ensureAll,
    ensureClient,
    view,
    tree,
    preview,
    adoptFromRoot,
    attach,
  }
  return service
}
