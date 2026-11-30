import { promises as fs } from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { IPC } from '../../../shared/contracts'
import {
  CLIENT_FOLDER_NAMES,
  clientFolderSegments,
  EMPTY_FOLDER_SEED_REPORT,
  type ClientFoldersSeedReport,
  type ClientFoldersView,
  type ClientFolderInfo,
} from '../../../shared/client-folders'
import type { AppSettings, FileEntry } from '../../../shared/types'
import { AppError, fileAppError } from '../errors'
import { getClient, listClients } from '../db/repositories/clients'
import { listPartnerClientIds, listPartners } from '../db/repositories/client-partners'
import { createDocumentFile, updateDocumentFile } from '../db/repositories/document-files'
import { clientFolders, documentFiles } from '../db/schema'
import type { AppDatabase } from '../db/database'
import { assertNotEncrypted } from '../documents/extract-worker-client'
import type { FileAuditEventInput } from './audit'
import {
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

export interface ClientFoldersService {
  ensureAll(): Promise<ClientFoldersSeedReport>
  ensureClient(clientId: string): Promise<ClientFoldersSeedReport>
  view(clientId: string): Promise<ClientFoldersView>
  attach(input: AttachDocumentInput): Promise<FileEntry>
}

function nowIso(): string {
  return new Date().toISOString()
}

function joinSegments(segments: string[]): string {
  return segments.filter(Boolean).join('\\')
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
function rewriteTrackedPaths(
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

  const view = async (clientId: string): Promise<ClientFoldersView> => {
    const { root } = assertReady(deps)
    const client = getClient(db, clientId)
    if (!client) throw new AppError('NOT_FOUND', 'Cliente não encontrado')

    let row = db.select().from(clientFolders).where(eq(clientFolders.clientId, clientId)).get()
    if (!row) {
      await service.ensureClient(clientId)
      row = db.select().from(clientFolders).where(eq(clientFolders.clientId, clientId)).get()
    }
    if (!row) throw new AppError('CONFLICT', 'Não foi possível localizar a pasta do cliente')

    const folders: ClientFolderInfo[] = clientFolderSegments().map((segments) => ({
      relativePath: joinSegments([row!.relativePath, ...segments]),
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
        relativePath: joinSegments([row!.relativePath, ...segments]),
        relativeToClient: joinSegments(segments),
        label: `${segments.join(' › ')}`,
        kind: 'partner',
        partnerId: partner.id,
      })
    }

    // A raiz é usada apenas para validar a configuração antes de devolver a árvore.
    void root
    return { clientId, clientFolder: row.relativePath, folders }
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

  const ensureAll = async (): Promise<ClientFoldersSeedReport> => {
    const { root } = assertReady(deps)
    const report: ClientFoldersSeedReport = { ...EMPTY_FOLDER_SEED_REPORT }
    const partnerIds = new Set(listPartnerClientIds(db))
    for (const client of listClients(db, { status: 'all' })) {
      if (partnerIds.has(client.id)) continue
      const one = await ensureClient(client.id)
      report.clients += one.clients
      report.created += one.created
      report.alreadyPresent += one.alreadyPresent
      report.renamed += one.renamed
      report.skipped += one.skipped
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

  const service: ClientFoldersService = { ensureAll, ensureClient, view, attach }
  return service
}
