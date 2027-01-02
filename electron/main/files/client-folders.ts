import { promises as fs } from 'node:fs'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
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
import type {
  AppSettings,
  FileEntry,
  PartnerFolderConflict,
  PartnerFolderConflictResolution,
} from '../../../shared/types'
import { AppError, asAppError, fileAppError } from '../errors'
import { getClient, listClients } from '../db/repositories/clients'
import { listPartnerClientIds, listPartners } from '../db/repositories/client-partners'
import { createDocumentFile } from '../db/repositories/document-files'
import {
  clientFolders,
  documentFiles,
  documentJobs,
  documentTemplates,
  generatedArtifacts,
  partnerFolderConflicts,
  protocolRecords,
} from '../db/schema'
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
  sha256File,
  sha256Hex,
  writeUniqueFile,
} from './storage'
import { isSystemRootPath } from './system-folders'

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

export interface PartnerFolderMigrationReport {
  movedFiles: number
  /** Conflitos pendentes deste par empresa+sócio após a migração. */
  conflicts: number
  from: string | null
  to: string
}

export interface PartnerMirrorReport {
  copied: number
  /** Sócios com mais de uma empresa ativa avaliados. */
  partners: number
}

export interface ClientFoldersService {
  ensureAll(onProgress?: ClientFoldersProgress): Promise<ClientFoldersSeedReport>
  ensureClient(clientId: string): Promise<ClientFoldersSeedReport>
  /** Move a pasta pré-existente do sócio para dentro da empresa, sem perder arquivo. */
  migratePartnerFolder(companyId: string, partnerId: string): Promise<PartnerFolderMigrationReport>
  listPartnerFolderConflicts(companyId?: string): Promise<PartnerFolderConflict[]>
  resolvePartnerFolderConflict(
    id: string,
    resolution: PartnerFolderConflictResolution,
  ): Promise<PartnerFolderConflict>
  /** Worker: espelha documentos do sócio entre todas as empresas dele. Idempotente. */
  mirrorPartnerFolders(): Promise<PartnerMirrorReport>
  view(clientId: string): Promise<ClientFoldersView>
  /** Árvore já semeada de todos os clientes — somente leitura, sem I/O de escrita. */
  tree(): Promise<ClientFoldersTreeItem[]>
  /** Conferência somente leitura de um diretório candidato a nova raiz. */
  preview(candidatePath: string): Promise<RootPreview>
  /** Reaproveita pastas já presentes na nova raiz antes de semear o que falta. */
  adoptFromRoot(rootPath: string): Promise<number>
  /** Planeja a adoção sem gravar nada (usado antes da verificação da troca de raiz). */
  planAdoption(rootPath: string): Promise<RootAdoptionPlan>
  /** Aplica o plano no executor recebido (transação do chamador). */
  applyAdoption(target: AppDatabase, plan: RootAdoptionPlan): number
  /** Confere que os caminhos persistidos resolvem na nova raiz; aborta com AppError. */
  verifyRootMigration(rootPath: string, plan: RootAdoptionPlan): Promise<void>
  /** Serializa mutações da raiz entre TODAS as instâncias do serviço. */
  withRootMutation<T>(rootPath: string, task: () => Promise<T>): Promise<T>
  attach(input: AttachDocumentInput): Promise<FileEntry>
}

function nowIso(): string {
  return new Date().toISOString()
}

function joinSegments(segments: string[]): string {
  return segments.filter(Boolean).join('\\')
}

/**
 * Normalização ÚNICA de nome de pasta de cliente (sanitize + uppercase),
 * compartilhada por prévia, adoção e alocação. Antes a prévia comparava o
 * nome sanitizado, a adoção comparava o nome bruto e a alocação podia criar
 * "(2)" para o mesmo cliente.
 */
export function normalizeClientFolderName(name: string): string {
  return sanitizeFileName(name).toUpperCase()
}

/**
 * Mensagem de erro enviada ao renderer no evento de progresso: sem caminho
 * absoluto (mesmo princípio da verificação de troca de raiz) e limitada.
 */
export function sanitizeProgressMessage(message: string): string {
  // Caminho do Windows pode conter espaço ("C:\Program Files\..."). O match
  // segue consumindo tokens após o espaço SOMENTE enquanto o próximo trecho
  // ainda parecer caminho (tiver separador) — assim a prosa seguinte
  // ("... não existe") não é engolida junto com o caminho.
  const tail = String.raw`[^\s<>:"|?*\r\n'"]*`
  const continuation = String.raw`(?:\s+(?=${tail}[\\/])${tail})*`
  return message
    .replace(new RegExp(String.raw`\\\\${tail}${continuation}`, 'g'), '<caminho>')
    .replace(new RegExp(String.raw`[A-Za-z]:[\\/]${tail}${continuation}`, 'g'), '<caminho>')
    .slice(0, 300)
}

/** Chave de comparação de caminho relativo (Windows é case-insensitive). */
export function relativePathKey(value: string): string {
  const normalized = value.replace(/\//g, '\\')
  return (normalized.length > 1 ? normalized.replace(/\\+$/, '') : normalized).toUpperCase()
}

/** `relative` é `prefix` ou está dentro dele, respeitando a fronteira de segmento. */
export function isWithinRelativePath(relative: string, prefix: string): boolean {
  const rel = relativePathKey(relative)
  const pre = relativePathKey(prefix)
  if (!pre) return false
  return rel === pre || rel.startsWith(`${pre}\\`)
}

/** Troca o prefixo preservando o restante do caminho; null quando não pertence a ele. */
export function replaceRelativePathPrefix(
  relative: string,
  from: string,
  to: string,
): string | null {
  if (!isWithinRelativePath(relative, from)) return null
  const normalized = relative.replace(/\//g, '\\')
  const fromNormalized = from.replace(/\//g, '\\').replace(/\\+$/, '')
  return `${to}${normalized.slice(fromNormalized.length)}`
}

function isReservedRootDir(name: string): boolean {
  return isSystemRootPath(name)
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

/** `exists` de um caminho relativo contido na raiz; caminho inválido = ausente. */
async function containedExists(rootPath: string, relative: string): Promise<boolean> {
  try {
    return await exists(resolveContainedPath(rootPath, relative))
  } catch {
    return false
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
  extraUsed?: ReadonlySet<string>,
): Promise<string> {
  const taken = new Set(
    deps.db
      .select()
      .from(clientFolders)
      .all()
      .filter((row) => row.clientId !== excludeClientId)
      .map((row) => relativePathKey(row.relativePath)),
  )
  for (const key of extraUsed ?? []) taken.add(key)
  const base = sanitizeFileName(clientName)
  for (let occurrence = 1; occurrence <= 1000; occurrence += 1) {
    const suffix = occurrence === 1 ? '' : ` (${occurrence})`
    const candidate =
      base.length + suffix.length > 200
        ? `${base.slice(0, 200 - suffix.length)}${suffix}`
        : `${base}${suffix}`
    if (taken.has(relativePathKey(candidate))) continue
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

/**
 * Renomeia no disco e só então efetiva o banco. Se o commit falhar, o disco é
 * compensado (rename de volta); se a compensação também falhar, o erro é
 * durável e explícito (pasta nova no disco, mapeamento antigo no banco).
 */
export async function renameWithCompensation(input: {
  rename: () => Promise<void>
  renameBack: () => Promise<void>
  commit: () => void
}): Promise<void> {
  await input.rename()
  try {
    input.commit()
  } catch (error) {
    try {
      await input.renameBack()
    } catch {
      throw new AppError(
        'CONFLICT',
        'A pasta foi renomeada no disco, mas o mapeamento não foi atualizado e o renomeio não pôde ser desfeito',
        'Falha ao atualizar a pasta do cliente. Use "Sincronizar pastas" para reconciliar.',
      )
    }
    throw error
  }
}

export interface TrackedPathChange {
  clientId: string
  from: string
  to: string
}

/** Mudança de mapeamento de pasta de UM cliente (prévia → adoção). */
export interface ClientFolderMappingChange {
  clientId: string
  clientName: string
  /** Mapeamento anterior; null quando o cliente ainda não tinha pasta registrada. */
  from: string | null
  /** Nome persistido da pasta após a adoção. */
  to: string
  sourceName: string
}

export interface RootAdoptionPlan {
  mappings: ClientFolderMappingChange[]
}

export const EMPTY_ROOT_ADOPTION_PLAN: RootAdoptionPlan = { mappings: [] }

/**
 * Projeta um caminho persistido sobre as mudanças de pasta: escolhe a mudança
 * mais específica (maior prefixo) que casa por segmento, case-insensitive.
 */
export function projectTrackedPath(
  relative: string,
  changes: readonly TrackedPathChange[],
  clientId?: string | null,
): string {
  let best: TrackedPathChange | null = null
  for (const change of changes) {
    if (clientId !== undefined && clientId !== null && change.clientId !== clientId) continue
    if (!isWithinRelativePath(relative, change.from)) continue
    if (!best || change.from.length > best.from.length) best = change
  }
  if (!best) return relative
  return replaceRelativePathPrefix(relative, best.from, best.to) ?? relative
}

/**
 * Mantém os caminhos persistidos apontando para as pastas renomeadas.
 *
 * Cobre as tabelas cujo caminho é relativo à raiz E fica sob a pasta do
 * cliente: `document_files`, `protocol_records` e `document_jobs`.
 * `document_templates.visual_source_path` (.robot-templates) e
 * `generated_artifacts.relative_path` (_gerados) não vivem sob a pasta do
 * cliente, então não são reescritos por renomeio de cliente.
 *
 * Rode DENTRO de uma transação (`db.transaction`): o chamador é quem garante
 * atomicidade entre reescrita e atualização de `client_folders`.
 */
export function rewriteTrackedPathsForChanges(
  db: AppDatabase,
  changes: readonly TrackedPathChange[],
): number {
  if (changes.length === 0) return 0
  const now = nowIso()
  let rewrites = 0
  for (const row of db.select().from(documentFiles).all()) {
    const next = projectTrackedPath(row.relativePath, changes, row.clientId)
    if (next === row.relativePath) continue
    db.update(documentFiles)
      .set({ relativePath: next, updatedAt: now })
      .where(eq(documentFiles.id, row.id))
      .run()
    rewrites += 1
  }
  for (const row of db.select().from(protocolRecords).all()) {
    const next = projectTrackedPath(row.relativePath, changes, row.clientId)
    if (next === row.relativePath) continue
    db.update(protocolRecords)
      .set({ relativePath: next, updatedAt: now })
      .where(eq(protocolRecords.id, row.id))
      .run()
    rewrites += 1
  }
  for (const row of db.select().from(documentJobs).all()) {
    const next = projectTrackedPath(row.sourcePath, changes, row.clientId)
    if (next === row.sourcePath) continue
    db.update(documentJobs).set({ sourcePath: next }).where(eq(documentJobs.id, row.id)).run()
    rewrites += 1
  }
  return rewrites
}

/** Compat: renomeio de um único cliente. */
export function rewriteTrackedPaths(
  db: AppDatabase,
  clientId: string,
  oldFolder: string,
  newFolder: string,
): number {
  return rewriteTrackedPathsForChanges(db, [{ clientId, from: oldFolder, to: newFolder }])
}

/**
 * Fila de mutações POR RAIZ.
 *
 * O serviço é instanciado em vários lugares (handlers IPC, semeadura silenciosa
 * do cadastro de cliente, testes) e todos compartilham o mesmo processo/banco.
 * Um mutex por instância não impediria a corrida entre instâncias diferentes,
 * então a fila vive no módulo, chaveada pelo caminho resolvido da raiz. A
 * reentrância via AsyncLocalStorage evita deadlock em chamadas aninhadas
 * (ensureAll → ensureClient, setRoot → planAdoption/verifyRootMigration).
 */
const rootMutationQueues = new Map<string, Promise<void>>()
const heldRootLocks = new AsyncLocalStorage<ReadonlySet<string>>()

function rootLockKey(rootPath: string): string {
  return path.win32.resolve(rootPath).toUpperCase()
}

export async function withRootMutationLock<T>(
  rootPath: string,
  task: () => Promise<T>,
): Promise<T> {
  const key = rootLockKey(rootPath)
  const held = heldRootLocks.getStore()
  if (held?.has(key)) return task()
  const previous = rootMutationQueues.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => gate)
  rootMutationQueues.set(key, tail)
  await previous
  const nextHeld = new Set(held ?? [])
  nextHeld.add(key)
  try {
    return await heldRootLocks.run(nextHeld, task)
  } finally {
    release()
    if (rootMutationQueues.get(key) === tail) rootMutationQueues.delete(key)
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

  const ensureClientUnlocked = async (clientId: string): Promise<ClientFoldersSeedReport> => {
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
        const previousPath = row.relativePath
        if (relativePathKey(next) === relativePathKey(previousPath)) {
          // Mesma pasta: só o nome de origem muda; nenhum documento se move.
          db.update(clientFolders)
            .set({ sourceName: client.name, updatedAt: nowIso() })
            .where(eq(clientFolders.clientId, clientId))
            .run()
          row = { ...row, sourceName: client.name }
        } else {
          const sourceExists = await exists(resolveContainedPath(root.path, previousPath))
          const targetExists = await exists(resolveContainedPath(root.path, next))
          /** Reescrita + mapeamento no MESMO commit. */
          const commit = (): void => {
            db.transaction((tx) => {
              rewriteTrackedPathsForChanges(tx as unknown as AppDatabase, [
                { clientId, from: previousPath, to: next },
              ])
              tx.update(clientFolders)
                .set({ relativePath: next, sourceName: client.name, updatedAt: nowIso() })
                .where(eq(clientFolders.clientId, clientId))
                .run()
            })
          }
          if (sourceExists) {
            await renameWithCompensation({
              rename: () => renameDirectory(root.path, previousPath, next),
              renameBack: () => renameDirectory(root.path, next, previousPath),
              commit,
            })
            renamed = 1
            row = { ...row, relativePath: next, sourceName: client.name }
          } else if (targetExists) {
            // Renomeio já feito fora do app: conclui mapeamento e migração.
            commit()
            renamed = 1
            row = { ...row, relativePath: next, sourceName: client.name }
          }
          // Origem e destino ausentes: não aborta a semeadura; mantém o
          // mapeamento atual (sourceName antigo) e tenta de novo depois.
        }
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

  const ensureAllUnlocked = async (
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
        message: error instanceof Error ? sanitizeProgressMessage(error.message) : undefined,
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
      if (mapping) {
        names.add(normalizeClientFolderName(mapping.relativePath))
        if (mapping.sourceName.trim()) names.add(normalizeClientFolderName(mapping.sourceName))
      }
      names.add(normalizeClientFolderName(client.name))
      const found = dirs.find((name) => names.has(normalizeClientFolderName(name))) ?? null
      let status: RootPreviewClient['status'] = 'missing'
      if (found && used.has(relativePathKey(found))) status = 'collision'
      else if (found) {
        status =
          mapping && relativePathKey(mapping.relativePath) === relativePathKey(found)
            ? 'match'
            : 'adopt'
        used.add(relativePathKey(found))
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
    const untracked = dirs.filter((name) => !used.has(relativePathKey(name)))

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
   * Planeja a adoção de pastas já existentes na nova raiz (somente leitura).
   *
   * Invariante de aplicação: nenhuma pasta é atribuída a dois clientes. Não há
   * índice UNIQUE case-insensitive em `client_folders.relative_path` porque
   * bancos já instalados podem conter duplicatas e a migração falharia no boot
   * do aplicativo; a invariante é garantida aqui, em `ensureClient` e em
   * `allocateClientFolderName` (todos comparam com `relativePathKey`).
   */
  const planAdoptionUnlocked = async (rootPath: string): Promise<RootAdoptionPlan> => {
    const dirs = (await fs.readdir(rootPath, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => !isReservedRootDir(name))
    const used = new Set<string>()
    const mappings: ClientFolderMappingChange[] = []
    const partnerIds = new Set(listPartnerClientIds(db))
    const rows = new Map(
      db
        .select()
        .from(clientFolders)
        .all()
        .map((row) => [row.clientId, row]),
    )
    const allClients = listClients(db, { status: 'all' })
    const clients = allClients.filter((client) => !partnerIds.has(client.id))
    const kept = new Set<string>()

    // 1ª passada: mapeamentos cuja pasta existe na nova raiz têm prioridade
    // (nunca são "roubados" pelo nome de outro cliente). Vale também para
    // sócios, que têm cadastro próprio mesmo sem pasta-semente na raiz.
    // Duplicatas antigas do mesmo caminho: a primeira mantém, as demais são
    // realocadas depois.
    for (const client of allClients) {
      const mapping = rows.get(client.id)
      if (!mapping) continue
      if (!(await containedExists(rootPath, mapping.relativePath))) continue
      const key = relativePathKey(mapping.relativePath)
      if (used.has(key)) continue
      used.add(key)
      kept.add(client.id)
    }

    // 2ª passada: casa por nome normalizado (cliente/sourceName/mapeamento
    // antigo), mantém o mapeamento antigo quando livre ou realoca.
    for (const client of clients) {
      if (kept.has(client.id)) continue
      const mapping = rows.get(client.id)
      const wanted = new Set<string>([normalizeClientFolderName(client.name)])
      if (mapping) {
        wanted.add(normalizeClientFolderName(mapping.relativePath))
        if (mapping.sourceName.trim()) wanted.add(normalizeClientFolderName(mapping.sourceName))
      }
      const candidate = dirs.find(
        (name) => !used.has(relativePathKey(name)) && wanted.has(normalizeClientFolderName(name)),
      )
      let next: string
      if (candidate) next = candidate
      else if (mapping && !used.has(relativePathKey(mapping.relativePath))) {
        next = mapping.relativePath
      } else {
        next = await allocateClientFolderName(deps, rootPath, client.name, client.id, used)
      }
      used.add(relativePathKey(next))
      if (
        mapping &&
        relativePathKey(mapping.relativePath) === relativePathKey(next) &&
        mapping.sourceName === client.name
      ) {
        continue
      }
      mappings.push({
        clientId: client.id,
        clientName: client.name,
        from: mapping?.relativePath ?? null,
        to: next,
        sourceName: client.name,
      })
    }
    return { mappings }
  }

  /**
   * Aplica o plano no executor recebido. Deve rodar na MESMA transação da
   * gravação da nova raiz: mapeamento e caminhos indexados mudam juntos.
   */
  const applyAdoption = (target: AppDatabase, plan: RootAdoptionPlan): number => {
    if (plan.mappings.length === 0) return 0
    const timestamp = nowIso()
    const rewrites: TrackedPathChange[] = []
    for (const change of plan.mappings) {
      if (change.from === null) {
        target
          .insert(clientFolders)
          .values({
            clientId: change.clientId,
            relativePath: change.to,
            sourceName: change.sourceName,
            updatedAt: timestamp,
          })
          .run()
        continue
      }
      target
        .update(clientFolders)
        .set({ relativePath: change.to, sourceName: change.sourceName, updatedAt: timestamp })
        .where(eq(clientFolders.clientId, change.clientId))
        .run()
      // sourceName NUNCA muda sozinho: quando o prefixo muda, a reescrita
      // dos documentos acontece no mesmo commit.
      if (relativePathKey(change.from) !== relativePathKey(change.to)) {
        rewrites.push({ clientId: change.clientId, from: change.from, to: change.to })
      }
    }
    rewriteTrackedPathsForChanges(target, rewrites)
    return plan.mappings.length
  }

  /**
   * Verificação fail-closed ANTES de efetivar a troca: cada caminho persistido
   * (já projetado sobre a adoção planejada) precisa existir na nova raiz e,
   * para `document_files`, o sha256 precisa bater. Caminhos absolutos nunca
   * aparecem na mensagem.
   */
  const verifyRootMigrationUnlocked = async (
    rootPath: string,
    plan: RootAdoptionPlan,
  ): Promise<void> => {
    const changes: TrackedPathChange[] = plan.mappings
      .filter(
        (change) =>
          change.from !== null && relativePathKey(change.from) !== relativePathKey(change.to),
      )
      .map((change) => ({
        clientId: change.clientId,
        from: change.from as string,
        to: change.to,
      }))
    const changesFor = (clientId: string | null): TrackedPathChange[] =>
      clientId ? changes.filter((change) => change.clientId === clientId) : changes
    let missing = 0
    let divergent = 0
    const verifyOne = async (
      relative: string,
      applicable: readonly TrackedPathChange[],
      expectedSha?: string | null,
    ): Promise<void> => {
      const projected = applicable.length ? projectTrackedPath(relative, applicable) : relative
      let absolute: string
      try {
        absolute = resolveContainedPath(rootPath, projected)
      } catch {
        missing += 1
        return
      }
      try {
        const stat = await fs.stat(absolute)
        if (!stat.isFile()) {
          missing += 1
          return
        }
        if (expectedSha) {
          const actual = await sha256File(absolute)
          if (actual.toLowerCase() !== expectedSha.toLowerCase()) divergent += 1
        }
      } catch {
        missing += 1
      }
    }

    for (const row of db.select().from(documentFiles).all()) {
      if (row.status === 'deleted') continue
      await verifyOne(row.relativePath, changesFor(row.clientId), row.sha256)
    }
    const statusByFileId = new Map(
      db
        .select({ id: documentFiles.id, status: documentFiles.status })
        .from(documentFiles)
        .all()
        .map((row) => [row.id, row.status]),
    )
    for (const row of db.select().from(protocolRecords).all()) {
      if (statusByFileId.get(row.fileId) === 'deleted') continue
      await verifyOne(row.relativePath, changesFor(row.clientId), null)
    }
    for (const row of db.select().from(documentJobs).all()) {
      // Jobs terminais são histórico: o arquivo de origem pode ter sido
      // consumido/movido legitimamente. Só o que ainda pode ser operado conta.
      if (row.status === 'done' || row.status === 'dead') continue
      await verifyOne(row.sourcePath, changesFor(row.clientId), null)
    }
    // Templates (.robot-templates) e artefatos (_gerados) vivem fora da pasta
    // do cliente: nenhuma mudança de mapeamento se aplica a eles.
    for (const row of db.select().from(documentTemplates).all()) {
      if (!row.visualSourcePath) continue
      await verifyOne(row.visualSourcePath, [], null)
    }
    for (const row of db.select().from(generatedArtifacts).all()) {
      if (row.storage !== 'files') continue
      await verifyOne(row.relativePath, [], null)
    }

    if (missing > 0 || divergent > 0) {
      const parts: string[] = []
      if (missing > 0)
        parts.push(`${missing} arquivo(s) indexado(s) não encontrado(s) na nova raiz`)
      if (divergent > 0) parts.push(`${divergent} arquivo(s) com conteúdo diferente do indexado`)
      throw fileAppError(
        'CONFIG_INVALID',
        `Troca de raiz bloqueada: ${parts.join(' e ')}. Mantenha a raiz atual ou migre os arquivos para o novo diretório antes de alterá-la.`,
      )
    }
  }

  /**
   * Adota pastas já existentes: atualiza o mapeamento para o nome real encontrado
   * no disco. Nunca cria, renomeia ou apaga nada — `ensureAll` completa depois.
   */
  const adoptFromRoot = async (rootPath: string): Promise<number> =>
    withRootMutationLock(rootPath, async () => {
      const plan = await planAdoptionUnlocked(rootPath)
      if (plan.mappings.length === 0) return 0
      return db.transaction((tx) => applyAdoption(tx as unknown as AppDatabase, plan))
    })

  /* ---------------------------------------------------------------------
   * Pasta do sócio: migração ao vincular, conflitos e espelhamento.
   * Destino canônico: <empresa>\DOCUMENTAÇÃO SOCIAL\sócios\<Nome do sócio>.
   * ------------------------------------------------------------------- */

  const partnerDestRelative = (companyId: string, partnerId: string): string => {
    const companyRow = db
      .select()
      .from(clientFolders)
      .where(eq(clientFolders.clientId, companyId))
      .get()
    if (!companyRow) throw new AppError('CONFLICT', 'Pasta da empresa não localizada')
    const partners = listPartners(db, companyId)
    const names = partnerFolderNames(
      partners.map((partner) => ({ id: partner.id, name: partner.partnerName })),
    )
    const partner = partners.find((item) => item.partnerId === partnerId)
    if (!partner) throw new AppError('NOT_FOUND', 'Sócio não vinculado a esta empresa')
    return joinSegments([
      companyRow.relativePath,
      CLIENT_FOLDER_NAMES.documentacaoSocial,
      CLIENT_FOLDER_NAMES.socios,
      names.get(partner.id) ?? sanitizeFileName(partner.partnerName),
    ])
  }

  interface InventoriedFile {
    /** Relativo à pasta inventariada, com separador do Windows. */
    rel: string
    size: number
    sha256: string
  }

  const inventoryFiles = async (absDir: string): Promise<InventoriedFile[]> => {
    const files: InventoriedFile[] = []
    const walk = async (dir: string, prefix: string): Promise<void> => {
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const rel = prefix ? `${prefix}\\${entry.name}` : entry.name
        const full = path.win32.join(dir, entry.name)
        if (entry.isDirectory()) await walk(full, rel)
        else if (entry.isFile()) {
          const stat = await fs.stat(full)
          files.push({ rel, size: stat.size, sha256: await sha256File(full) })
        }
      }
    }
    await walk(absDir, '')
    return files.sort((a, b) => a.rel.localeCompare(b.rel))
  }

  const suffixedFileName = (fileName: string, occurrence: number): string => {
    const ext = path.win32.extname(fileName)
    const stem = ext ? fileName.slice(0, -ext.length) : fileName
    return `${stem} (${occurrence})${ext}`
  }

  const pendingConflicts = (companyId: string, partnerId: string) =>
    db
      .select()
      .from(partnerFolderConflicts)
      .where(
        and(
          eq(partnerFolderConflicts.companyId, companyId),
          eq(partnerFolderConflicts.partnerId, partnerId),
          eq(partnerFolderConflicts.status, 'pending'),
        ),
      )
      .all()

  /** Sem pendências e sem arquivos na origem: remove a pasta solta e o mapeamento. */
  const finalizePartnerSource = async (
    rootPath: string,
    companyId: string,
    partnerId: string,
  ): Promise<void> => {
    if (pendingConflicts(companyId, partnerId).length > 0) return
    const sourceRow = db
      .select()
      .from(clientFolders)
      .where(eq(clientFolders.clientId, partnerId))
      .get()
    if (!sourceRow) return
    const sourceAbs = resolveContainedPath(rootPath, sourceRow.relativePath)
    const remaining = await inventoryFiles(sourceAbs)
    if (remaining.length > 0) return
    await fs.rm(sourceAbs, { recursive: true, force: true })
    db.delete(clientFolders).where(eq(clientFolders.clientId, partnerId)).run()
  }

  const migratePartnerFolderUnlocked = async (
    companyId: string,
    partnerId: string,
  ): Promise<PartnerFolderMigrationReport> => {
    const { root } = assertReady(deps)
    await ensureClientUnlocked(companyId)
    const destRel = partnerDestRelative(companyId, partnerId)
    const sourceRow = db
      .select()
      .from(clientFolders)
      .where(eq(clientFolders.clientId, partnerId))
      .get()
    if (!sourceRow) {
      return {
        movedFiles: 0,
        conflicts: pendingConflicts(companyId, partnerId).length,
        from: null,
        to: destRel,
      }
    }
    const sourceRel = sourceRow.relativePath
    if (relativePathKey(sourceRel) === relativePathKey(destRel)) {
      return { movedFiles: 0, conflicts: 0, from: sourceRel, to: destRel }
    }
    const sourceAbs = resolveContainedPath(root.path, sourceRel)
    const inventory = (await exists(sourceAbs)) ? await inventoryFiles(sourceAbs) : []
    const movedChanges: TrackedPathChange[] = []
    let movedFiles = 0

    for (const file of inventory) {
      const fromRel = joinSegments([sourceRel, file.rel])
      const toRel = joinSegments([destRel, file.rel])
      const targetAbs = resolveContainedPath(root.path, toRel)
      if (!(await exists(targetAbs))) {
        await fs.mkdir(path.win32.dirname(targetAbs), { recursive: true })
        await fs.rename(resolveContainedPath(root.path, fromRel), targetAbs)
        // Validação pós-movimento: o arquivo chegou íntegro ao destino.
        if ((await sha256File(targetAbs)) !== file.sha256) {
          throw new AppError('CONFLICT', 'Arquivo do sócio não conferiu após a migração')
        }
        movedFiles += 1
        movedChanges.push({ clientId: partnerId, from: fromRel, to: toRel })
        continue
      }
      const targetSha = await sha256File(targetAbs)
      if (targetSha === file.sha256) {
        await fs.rm(resolveContainedPath(root.path, fromRel), { force: true })
        movedFiles += 1
        movedChanges.push({ clientId: partnerId, from: fromRel, to: toRel })
        continue
      }
      // Mesmo caminho, conteúdos diferentes: nada se move até o operador decidir.
      const already = pendingConflicts(companyId, partnerId).some(
        (row) => relativePathKey(row.relativePath) === relativePathKey(file.rel),
      )
      if (!already) {
        const now = nowIso()
        db.insert(partnerFolderConflicts)
          .values({
            id: randomUUID(),
            companyId,
            partnerId,
            relativePath: file.rel,
            fileName: path.win32.basename(file.rel),
            sourceSizeBytes: file.size,
            targetSizeBytes: (await fs.stat(targetAbs)).size,
            sourceSha256: file.sha256,
            targetSha256: targetSha,
            status: 'pending',
            resolution: null,
            resolvedAt: null,
            createdAt: now,
            updatedAt: now,
          })
          .run()
        deps.audit({
          type: 'files.partner_folder_conflict_created',
          entity: 'settings',
          entityId: companyId,
          clientId: partnerId,
          resource: deps.resource(toRel),
          sha256: file.sha256,
          outcome: 'success',
          correlationId: companyId,
          actorType: 'system',
        })
      }
    }

    if (movedChanges.length > 0) {
      db.transaction((tx) => {
        rewriteTrackedPathsForChanges(tx as unknown as AppDatabase, movedChanges)
      })
    }
    await finalizePartnerSource(root.path, companyId, partnerId)
    const conflicts = pendingConflicts(companyId, partnerId).length
    if (movedFiles > 0) {
      deps.audit({
        type: 'files.partner_folder_migrated',
        entity: 'settings',
        entityId: companyId,
        clientId: partnerId,
        resource: deps.resource(destRel),
        outcome: 'success',
        correlationId: companyId,
        actorType: 'system',
      })
      deps.broadcast?.(IPC.events.filesChanged, undefined)
    }
    return { movedFiles, conflicts, from: sourceRel, to: destRel }
  }

  const mapConflict = (row: typeof partnerFolderConflicts.$inferSelect): PartnerFolderConflict => {
    const partner = getClient(db, row.partnerId)
    return {
      id: row.id,
      companyId: row.companyId,
      partnerId: row.partnerId,
      partnerName: partner?.name ?? '',
      relativePath: row.relativePath,
      fileName: row.fileName,
      sourceSizeBytes: row.sourceSizeBytes,
      targetSizeBytes: row.targetSizeBytes,
      status: row.status,
      resolution: row.resolution ?? null,
      resolvedAt: row.resolvedAt ?? null,
      createdAt: row.createdAt,
    }
  }

  const listPartnerFolderConflictsUnlocked = async (
    companyId?: string,
  ): Promise<PartnerFolderConflict[]> => {
    assertReady(deps)
    const rows = companyId
      ? db
          .select()
          .from(partnerFolderConflicts)
          .where(eq(partnerFolderConflicts.companyId, companyId))
          .all()
      : db.select().from(partnerFolderConflicts).all()
    return rows
      .filter((row) => row.status === 'pending')
      .map(mapConflict)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  const resolvePartnerFolderConflictUnlocked = async (
    id: string,
    resolution: PartnerFolderConflictResolution,
  ): Promise<PartnerFolderConflict> => {
    const { root } = assertReady(deps)
    const row = db
      .select()
      .from(partnerFolderConflicts)
      .where(eq(partnerFolderConflicts.id, id))
      .get()
    if (!row) throw new AppError('NOT_FOUND', 'Conflito de arquivo não encontrado')
    if (row.status === 'resolved') return mapConflict(row)

    const sourceRow = db
      .select()
      .from(clientFolders)
      .where(eq(clientFolders.clientId, row.partnerId))
      .get()
    if (!sourceRow) throw new AppError('CONFLICT', 'Pasta de origem do sócio não localizada')
    const destRel = partnerDestRelative(row.companyId, row.partnerId)
    const sourceRel = joinSegments([sourceRow.relativePath, row.relativePath])
    const targetRel = joinSegments([destRel, row.relativePath])
    const sourceAbs = resolveContainedPath(root.path, sourceRel)
    const targetAbs = resolveContainedPath(root.path, targetRel)
    if (!(await exists(sourceAbs))) {
      throw new AppError('NOT_FOUND', 'Arquivo de origem do conflito não está mais no disco')
    }

    // O arquivo preterido nunca é apagado: vai para a quarentena reservada,
    // fora da arquitetura de pastas, com a decisão registrada na auditoria.
    const quarantineRel = joinSegments(['.quarantine', 'partner-conflicts', row.id, row.fileName])
    const quarantineAbs = resolveContainedPath(root.path, quarantineRel)
    let finalTargetRel = targetRel

    if (resolution === 'keep-both') {
      const dirRel = path.win32.dirname(row.relativePath)
      for (let occurrence = 2; ; occurrence += 1) {
        const candidateName = suffixedFileName(row.fileName, occurrence)
        const candidateRel = joinSegments([
          destRel,
          ...(dirRel === '.' ? [] : [dirRel]),
          candidateName,
        ])
        if (!(await exists(resolveContainedPath(root.path, candidateRel)))) {
          finalTargetRel = candidateRel
          break
        }
      }
      const finalAbs = resolveContainedPath(root.path, finalTargetRel)
      await fs.mkdir(path.win32.dirname(finalAbs), { recursive: true })
      await fs.rename(sourceAbs, finalAbs)
    } else if (resolution === 'keep-source') {
      await fs.mkdir(path.win32.dirname(quarantineAbs), { recursive: true })
      if (await exists(targetAbs)) await fs.rename(targetAbs, quarantineAbs)
      await fs.mkdir(path.win32.dirname(targetAbs), { recursive: true })
      await fs.rename(sourceAbs, targetAbs)
    } else {
      // keep-target: o arquivo do sócio sai da arquitetura para a quarentena.
      await fs.mkdir(path.win32.dirname(quarantineAbs), { recursive: true })
      await fs.rename(sourceAbs, quarantineAbs)
    }

    const now = nowIso()
    db.transaction((tx) => {
      rewriteTrackedPathsForChanges(tx as unknown as AppDatabase, [
        { clientId: row.partnerId, from: sourceRel, to: finalTargetRel },
      ])
      tx.update(partnerFolderConflicts)
        .set({ status: 'resolved', resolution, resolvedAt: now, updatedAt: now })
        .where(eq(partnerFolderConflicts.id, row.id))
        .run()
    })
    deps.audit({
      type: 'files.partner_folder_conflict_resolved',
      entity: 'settings',
      entityId: row.companyId,
      clientId: row.partnerId,
      resource: deps.resource(finalTargetRel),
      sha256: row.sourceSha256,
      outcome: 'success',
      correlationId: row.id,
      actorType: 'operator',
    })
    await finalizePartnerSource(root.path, row.companyId, row.partnerId)
    deps.broadcast?.(IPC.events.filesChanged, undefined)
    const updated = db
      .select()
      .from(partnerFolderConflicts)
      .where(eq(partnerFolderConflicts.id, row.id))
      .get()
    return mapConflict(updated!)
  }

  /**
   * Worker de espelhamento: para cada sócio ativo em 2+ empresas, copia o que
   * falta entre as pastas dele (por hash — nunca sobrescreve; nome ocupado por
   * conteúdo diferente ganha sufixo). Idempotente: convergido, copia 0.
   */
  const mirrorPartnerFoldersUnlocked = async (): Promise<PartnerMirrorReport> => {
    const { root } = assertReady(deps)
    const active = listPartners(db)
    const byPartner = new Map<string, string[]>()
    for (const partner of active) {
      const list = byPartner.get(partner.partnerId) ?? []
      list.push(partner.companyId)
      byPartner.set(partner.partnerId, list)
    }
    let copied = 0
    let partners = 0
    for (const [partnerId, companyIds] of byPartner) {
      if (companyIds.length < 2) continue
      partners += 1
      const folders: string[] = []
      for (const companyId of companyIds) {
        await ensureClientUnlocked(companyId)
        folders.push(partnerDestRelative(companyId, partnerId))
      }
      const inventories = new Map<string, InventoriedFile[]>()
      for (const folder of folders) {
        inventories.set(folder, await inventoryFiles(resolveContainedPath(root.path, folder)))
      }
      for (const fromFolder of folders) {
        for (const toFolder of folders) {
          if (fromFolder === toFolder) continue
          const target = inventories.get(toFolder)!
          const targetHashes = new Set(target.map((file) => file.sha256))
          const targetByRel = new Map(
            target.map((file) => [relativePathKey(file.rel), file] as const),
          )
          for (const file of inventories.get(fromFolder)!) {
            if (targetHashes.has(file.sha256)) continue
            let candidateRel = file.rel
            if (targetByRel.has(relativePathKey(candidateRel))) {
              const dir = path.win32.dirname(file.rel)
              for (let occurrence = 2; ; occurrence += 1) {
                const name = suffixedFileName(path.win32.basename(file.rel), occurrence)
                candidateRel = dir === '.' ? name : `${dir}\\${name}`
                const existing = targetByRel.get(relativePathKey(candidateRel))
                if (!existing || existing.sha256 === file.sha256) break
              }
            }
            const finalRel = joinSegments([toFolder, candidateRel])
            const finalAbs = resolveContainedPath(root.path, finalRel)
            if (await exists(finalAbs)) continue
            await fs.mkdir(path.win32.dirname(finalAbs), { recursive: true })
            await fs.copyFile(
              resolveContainedPath(root.path, joinSegments([fromFolder, file.rel])),
              finalAbs,
            )
            if ((await sha256File(finalAbs)) !== file.sha256) {
              await fs.rm(finalAbs, { force: true })
              continue
            }
            copied += 1
            targetHashes.add(file.sha256)
            const placed: InventoriedFile = {
              rel: candidateRel,
              size: file.size,
              sha256: file.sha256,
            }
            target.push(placed)
            targetByRel.set(relativePathKey(candidateRel), placed)
            deps.audit({
              type: 'files.partner_folder_mirrored',
              entity: 'settings',
              entityId: partnerId,
              clientId: partnerId,
              resource: deps.resource(finalRel),
              sha256: file.sha256,
              outcome: 'success',
              correlationId: partnerId,
              actorType: 'system',
            })
          }
        }
      }
    }
    if (copied > 0) deps.broadcast?.(IPC.events.filesChanged, undefined)
    return { copied, partners }
  }

  /**
   * Portas públicas: toda mutação da raiz entra na fila do módulo. Dentro da
   * seção crítica os dados são relidos (recheck), então uma chamada que esperou
   * na fila nunca decide com base em estado obsoleto.
   */
  const ensureClient = (clientId: string): Promise<ClientFoldersSeedReport> => {
    const { root } = assertReady(deps)
    return withRootMutationLock(root.path, () => ensureClientUnlocked(clientId))
  }
  const ensureAll = (onProgress?: ClientFoldersProgress): Promise<ClientFoldersSeedReport> => {
    const { root } = assertReady(deps)
    return withRootMutationLock(root.path, () => ensureAllUnlocked(onProgress))
  }
  const migratePartnerFolder = (
    companyId: string,
    partnerId: string,
  ): Promise<PartnerFolderMigrationReport> => {
    const { root } = assertReady(deps)
    return withRootMutationLock(root.path, () => migratePartnerFolderUnlocked(companyId, partnerId))
  }
  const listPartnerFolderConflicts = (companyId?: string): Promise<PartnerFolderConflict[]> =>
    listPartnerFolderConflictsUnlocked(companyId)
  const resolvePartnerFolderConflict = (
    id: string,
    resolution: PartnerFolderConflictResolution,
  ): Promise<PartnerFolderConflict> => {
    const { root } = assertReady(deps)
    return withRootMutationLock(root.path, () =>
      resolvePartnerFolderConflictUnlocked(id, resolution),
    )
  }
  const mirrorPartnerFolders = (): Promise<PartnerMirrorReport> => {
    const { root } = assertReady(deps)
    return withRootMutationLock(root.path, () => mirrorPartnerFoldersUnlocked())
  }
  const planAdoption = (rootPath: string): Promise<RootAdoptionPlan> =>
    withRootMutationLock(rootPath, () => planAdoptionUnlocked(rootPath))
  const verifyRootMigration = (rootPath: string, plan: RootAdoptionPlan): Promise<void> =>
    withRootMutationLock(rootPath, () => verifyRootMigrationUnlocked(rootPath, plan))

  const service: ClientFoldersService = {
    ensureAll,
    ensureClient,
    migratePartnerFolder,
    listPartnerFolderConflicts,
    resolvePartnerFolderConflict,
    mirrorPartnerFolders,
    view,
    tree,
    preview,
    adoptFromRoot,
    planAdoption,
    applyAdoption,
    verifyRootMigration,
    withRootMutation: withRootMutationLock,
    attach,
  }
  return service
}
