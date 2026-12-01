import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { z, type ZodType } from 'zod'
import {
  IPC,
  anchorSuggestionSchema,
  archivePreviewSchema,
  autoProtocolSetSchema,
  documentAutoProtocolSchema,
  documentMandateSchema,
  clientFoldersInputSchema,
  clientFoldersTreeResultSchema,
  explorerCreateFolderSchema,
  explorerEntrySchema,
  explorerListResultSchema,
  explorerListSchema,
  explorerPasteResultSchema,
  explorerPasteSchema,
  explorerReadResultSchema,
  explorerReadSchema,
  explorerRemoveResultSchema,
  explorerRemoveSchema,
  explorerRenameResultSchema,
  explorerRenameSchema,
  explorerRevealSchema,
  explorerStatResultSchema,
  explorerStatSchema,
  clientFoldersViewSchema,
  fileEntrySchema,
  fileIdSchema,
  filesAttachSchema,
  filesEnsureFoldersResultSchema,
  filesEnsureFoldersSchema,
  filesListResultSchema,
  rootPreviewSchema,
  filesListSchema,
  filesMoveSchema,
  filesRenameSchema,
  filesRootConfigSchema,
  filesSetRootSchema,
  jobIdSchema,
  jobStatusSchema,
  jobsCommitSchema,
  jobsSubmitSchema,
  jobsUploadResultSchema,
  jobsUploadSchema,
  mandateListSchema,
  mandatePairSchema,
  mandateUpsertSchema,
  obligationsDocumentsResultSchema,
  obligationsDocumentsSchema,
  obligationsProtocolBatchResultSchema,
  obligationsProtocolBatchSchema,
  obligationsProtocolResultSchema,
  obligationsProtocolSchema,
  purgePlanSchema,
  purgeResultSchema,
  templatesCreateSchema,
  templatesExtractPreviewResultSchema,
  templatesExtractPreviewSchema,
  templatesGetSchema,
  templatesListSchema,
  templatesPreviewResultSchema,
  templatesPreviewSchema,
  templatesReplicateSchema,
  templatesSuggestAnchorsSchema,
  templatesUpdateSchema,
} from '../../../shared/contracts'
import type { AppSettings, FileEntry, FilesProgressEvent } from '../../../shared/types'
import type { ClientFoldersProgressEvent } from '../../../shared/client-folders'
import type { createExplorerService } from './explorer'
import type { AppDatabase } from '../db/database'
import { getClient } from '../db/repositories/clients'
import {
  getDocumentFile,
  listByClientObligationCompetence,
  listDocumentFiles,
  updateDocumentFile,
} from '../db/repositories/document-files'
import { cancelJob, getJob, retryJob } from '../db/repositories/document-jobs'
import {
  deactivateMandate,
  getAutoProtocol,
  getMandate,
  listMandates,
  setAutoProtocol,
  upsertMandate,
} from '../db/repositories/document-mandates'
import {
  createTemplate,
  getTemplate,
  listTemplates,
  replicateTemplate,
  updateTemplateVersion,
} from '../db/repositories/document-templates'
import { getObligationRow, listMonthOverview } from '../db/repositories/obligations'
import { obligationDeliveries } from '../db/schema'
import { saveSettings } from '../db/seed'
import { commitArchive, prepareArchive } from '../documents/automation'
import { assertNotEncrypted, detectMagic } from '../documents/extract-worker-client'
import { registerProtocol, isOfficialProtocol } from '../documents/protocol'
import { AppError, asAppError, fileAppError } from '../errors'
import {
  assertNoReparsePoints,
  assertSafeRelativePath,
  buildCanonicalRelativePath,
  resolveContainedPath,
  resolveVerified,
  sanitizeFileName,
  sha256Hex,
  validateFilesRoot,
  withCollisionSuffix,
  writeUniqueFile,
} from './storage'
import type { FilesContainer } from './container'
import type { ClientFoldersService } from './client-folders'
import type { FileAuditEventInput } from './audit'
import { buildPurgePlan, executePurgePlan } from './purge'

/** Mesma forma do `handle()` existente — o event real é opaco para este módulo. */
export interface FilesHandle {
  <TInput, TResult>(
    channel: string,
    schema: ZodType<TInput> | null,
    fn: (input: TInput, event: unknown) => TResult | Promise<TResult>,
  ): void
}

export interface FilesHandlerDeps {
  handle: FilesHandle
  db: AppDatabase
  getSettings: () => AppSettings
  container: FilesContainer
  /** Cofre bloqueado ⇒ FORBIDDEN em todos os canais do módulo. */
  isVaultUnlocked: () => boolean
  broadcast: (channel: string, payload?: unknown) => void
  /** Diálogo nativo no Main — nenhum acesso a `fs`/`path` no renderer. */
  pickDirectory: (event: unknown) => Promise<string | null>
  /** `shell.showItemInFolder` — chamado somente após a allowlist. */
  revealPath: (absolutePath: string) => void
  /** Fallback APENAS em dev/e2e; a fonte primária é `document_mandates`. */
  devMandateFallback?: () => string | null
  /** Estrutura padrão de pastas por cliente (opcional em testes legados). */
  clientFolders?: ClientFoldersService
  /** Explorador de disco (opcional em testes legados). */
  explorer?: ReturnType<typeof createExplorerService>
}

function requireExplorer(deps: FilesHandlerDeps): ReturnType<typeof createExplorerService> {
  if (!deps.explorer) {
    throw new AppError('UNAVAILABLE', 'Explorador de arquivos indisponível')
  }
  return deps.explorer
}

function requireClientFolders(deps: FilesHandlerDeps): ClientFoldersService {
  if (!deps.clientFolders) {
    throw new AppError('UNAVAILABLE', 'Sincronização de pastas indisponível')
  }
  return deps.clientFolders
}

/** Semeadura após trocar a raiz: falha é auditada, nunca desfaz a raiz salva. */
async function seedClientFolders(deps: FilesHandlerDeps, rootId: string): Promise<void> {
  if (!deps.clientFolders) return
  try {
    await deps.clientFolders.ensureAll((event) => foldersProgress(deps, event))
  } catch {
    auditFile(deps, {
      type: 'files.folders_seed_failed',
      entity: 'settings',
      entityId: rootId,
      resource: deps.container.resource(rootId),
      outcome: 'failure',
      correlationId: rootId,
      actorType: 'system',
    })
  }
}

function progress(deps: FilesHandlerDeps, event: FilesProgressEvent): void {
  deps.broadcast(IPC.events.filesProgress, event)
}

/** Progresso da semeadura enviado ao renderer para a animação da árvore. */
function foldersProgress(deps: FilesHandlerDeps, event: ClientFoldersProgressEvent): void {
  deps.broadcast(IPC.events.filesFoldersProgress, event)
}

function documentsChanged(
  deps: FilesHandlerDeps,
  payload: { clientId: string; obligationId: string | null; competence: string | null },
): void {
  if (!payload.obligationId || !payload.competence) return
  deps.broadcast(IPC.events.obligationsDocumentsChanged, {
    clientId: payload.clientId,
    obligationId: payload.obligationId,
    competence: payload.competence,
  })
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

/** Renomeio/movimento sem `unlink`: `rename` atômico, nunca sobrescreve. */
async function moveWithinRoot(
  root: string,
  fromRelative: string,
  toRelative: string,
): Promise<{ relativePath: string; storedName: string }> {
  const source = await resolveVerified(root, fromRelative)
  const safeTarget = assertSafeRelativePath(toRelative)
  const target = resolveContainedPath(root, safeTarget)
  const parentRelative = path.win32.dirname(safeTarget)
  if (parentRelative) {
    await fs.mkdir(resolveContainedPath(root, parentRelative), { recursive: true })
    await assertNoReparsePoints(root, parentRelative)
    const realRoot = await fs.realpath(root)
    const realParent = await fs.realpath(resolveContainedPath(root, parentRelative))
    const inside = path.win32.relative(realRoot, realParent)
    if (!inside || inside.startsWith('..') || path.win32.isAbsolute(inside)) {
      throw fileAppError('VALIDATION', 'Destino fora do diretório raiz', undefined, {
        code: 'OUTSIDE_ROOT',
      })
    }
  }
  const baseName = path.win32.basename(safeTarget)
  let finalName = baseName
  let finalTarget = target
  for (let occurrence = 2; occurrence <= 1000; occurrence += 1) {
    if (!(await pathExists(finalTarget))) break
    finalName = withCollisionSuffix(baseName, occurrence)
    finalTarget = resolveContainedPath(root, `${parentRelative}\\${finalName}`)
  }
  if (await pathExists(finalTarget)) {
    throw fileAppError('CONFLICT', 'Não foi possível alocar nome único para o arquivo')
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
    relativePath: parentRelative ? `${parentRelative}\\${finalName}` : finalName,
    storedName: finalName,
  }
}

function fileFolderNames(
  deps: FilesHandlerDeps,
  clientId: string,
  obligationId: string,
): { clientFolder: string; obligationFolder: string; obligationLabel: string } {
  const client = getClient(deps.db, clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente não encontrado')
  const obligation = getObligationRow(deps.db, obligationId)
  if (!obligation) throw new AppError('NOT_FOUND', 'Obrigação não encontrada')
  const obligationLabel = obligation.sigla || obligation.name
  return {
    clientFolder: sanitizeFileName(client.name),
    obligationFolder: sanitizeFileName(obligationLabel),
    obligationLabel,
  }
}

/**
 * Salvamento canônico pós-protocolo:
 * `<Cliente>\<Obrigação>\<MM.AAAA>\<Nome da Obrigação>.ext`
 * Atômico (rename), nunca sobrescreve, idempotente (já-canônico = noop).
 */
async function moveToCanonical(deps: FilesHandlerDeps, file: FileEntry): Promise<FileEntry | null> {
  if (!file.obligationId || !file.competence) return null
  const settings = deps.getSettings()
  const root = settings.filesRoot
  if (!root) return null
  const client = getClient(deps.db, file.clientId)
  const obligation = getObligationRow(deps.db, file.obligationId)
  if (!client || !obligation) return null
  const ext = path.win32.extname(file.storedName) || '.pdf'
  const canonical = buildCanonicalRelativePath({
    clientFolder: client.name,
    obligationName: obligation.sigla || obligation.name,
    competence: file.competence,
    extension: ext,
  })
  if (canonical.toUpperCase() === file.relativePath.toUpperCase()) return null
  try {
    const moved = await moveWithinRoot(root.path, file.relativePath, canonical)
    const updated = updateDocumentFile(deps.db, file.id, {
      relativePath: moved.relativePath,
      storedName: moved.storedName,
    })
    auditFile(deps, {
      type: 'file.canonical_saved',
      entity: 'file',
      entityId: updated.id,
      clientId: updated.clientId,
      obligationId: updated.obligationId,
      competence: updated.competence,
      resource: deps.container.resource(updated.relativePath),
      sha256: updated.sha256,
      outcome: 'success',
      correlationId: file.id,
      actorType: 'system',
    })
    return fileEntrySchema.parse(updated)
  } catch {
    // Canônico é melhor-esforço: nunca falha o protocolo por causa do move.
    return null
  }
}

/** Todos os canais novos: flag desligada ⇒ UNAVAILABLE; cofre fechado ⇒ FORBIDDEN. */
function assertEnabled(deps: FilesHandlerDeps): AppSettings {
  const settings = deps.getSettings()
  if (settings.filesModuleEnabled !== true) {
    throw new AppError('UNAVAILABLE', 'Módulo de arquivos desativado')
  }
  if (!deps.isVaultUnlocked()) {
    throw new AppError('FORBIDDEN', 'Cofre bloqueado — desbloqueie para acessar arquivos')
  }
  return settings
}

function requireRoot(settings: AppSettings): NonNullable<AppSettings['filesRoot']> {
  if (!settings.filesRoot) {
    throw fileAppError('CONFIG_INVALID', 'Diretório raiz dos arquivos não configurado')
  }
  return settings.filesRoot
}

function requireFile(deps: FilesHandlerDeps, id: string): FileEntry {
  const file = getDocumentFile(deps.db, id)
  if (!file) throw new AppError('NOT_FOUND', 'Arquivo não encontrado')
  return file
}

function auditFile(deps: FilesHandlerDeps, event: FileAuditEventInput): void {
  deps.container.audit(event)
}

/** Tabela é a fonte primária; env var só existe como fallback dev/e2e. */
function mandateFor(deps: FilesHandlerDeps, clientId: string, obligationId: string): string | null {
  return deps.container.mandateIdFor(clientId, obligationId) ?? deps.devMandateFallback?.() ?? null
}

/** Mandato ativo e configuração de auto-protocol RESOLVIDOS PELO PAR. */
function pairGuardrails(
  deps: FilesHandlerDeps,
  file: FileEntry,
): { mandateId: string | null; autoProtocolEnabled: boolean } {
  if (!file.obligationId) {
    return {
      mandateId: deps.devMandateFallback?.() ?? null,
      autoProtocolEnabled: deps.getSettings().autoProtocolEnabledDefault,
    }
  }
  return {
    mandateId: mandateFor(deps, file.clientId, file.obligationId),
    autoProtocolEnabled: deps.container.autoProtocolEnabledFor(file.clientId, file.obligationId),
  }
}

/** Allowlist de revelação, no mesmo padrão de `signedOutputPaths` do PDF. */
const revealedPaths = new Set<string>()

/** Chamado no Main antes de `shell.showItemInFolder`. */
export function assertFilesPathRevealed(absolutePath: string): void {
  if (!revealedPaths.has(path.resolve(absolutePath))) {
    throw new AppError('NOT_FOUND', 'Arquivo não liberado para revelação')
  }
}

/** Registra os handlers novos usando o `handle()` existente (Zod + envelope). */
export function registerFilesHandlers(deps: FilesHandlerDeps): void {
  const { db, container, handle } = deps

  // -------------------------------------------------------------------------
  // files:*
  // -------------------------------------------------------------------------
  // Conferência ANTES de qualquer gravação: nada é salvo, nada é semeado.
  handle(IPC.files.rootPreview, filesSetRootSchema, async ({ path: candidate }) => {
    assertEnabled(deps)
    return rootPreviewSchema.parse(await requireClientFolders(deps).preview(candidate))
  })

  handle(IPC.files.pickRoot, null, async (_input, event) => {
    assertEnabled(deps)
    const picked = await deps.pickDirectory(event)
    if (!picked) return null
    // Somente inspeção — a decisão de adotar/semear vem do diálogo de prévia.
    return rootPreviewSchema.parse(await requireClientFolders(deps).preview(picked))
  })

  handle(IPC.files.setRoot, filesSetRootSchema, async ({ path: value, adopt }) => {
    assertEnabled(deps)
    try {
      const config = await validateFilesRoot(value)
      if (adopt) await requireClientFolders(deps).adoptFromRoot(config.path)
      saveSettings(db, { filesRoot: config })
      auditFile(deps, {
        type: 'files.root_validated',
        entity: 'settings',
        entityId: config.rootId,
        resource: container.resource(config.rootId),
        outcome: 'success',
        correlationId: config.rootId,
        actorType: 'operator',
      })
      await seedClientFolders(deps, config.rootId)
      return filesRootConfigSchema.parse(config)
    } catch (error) {
      const appError = asAppError(error)
      const settings = deps.getSettings()
      auditFile(deps, {
        type: 'files.root_invalid',
        entity: 'settings',
        entityId: settings.filesRoot?.rootId ?? 'unconfigured',
        resource: container.resource('root'),
        outcome: 'denied',
        errorCode: 'CONFIG_INVALID',
        correlationId: randomUUID(),
        actorType: 'operator',
      })
      throw appError
    }
  })

  handle(IPC.files.list, filesListSchema, (input) => {
    assertEnabled(deps)
    return filesListResultSchema.parse(listDocumentFiles(db, input ?? {}))
  })

  // Estrutura padrão de pastas — leitura sempre sincroniza (cria o que falta).
  handle(IPC.files.clientFolders, clientFoldersInputSchema, async ({ clientId }) => {
    assertEnabled(deps)
    const folders = requireClientFolders(deps)
    await folders.ensureClient(clientId)
    return clientFoldersViewSchema.parse(await folders.view(clientId))
  })

  handle(IPC.files.ensureClientFolders, filesEnsureFoldersSchema, async (input) => {
    assertEnabled(deps)
    const folders = requireClientFolders(deps)
    const report = input?.clientId
      ? await folders.ensureClient(input.clientId)
      : await folders.ensureAll((event) => foldersProgress(deps, event))
    return filesEnsureFoldersResultSchema.parse(report)
  })

  handle(IPC.files.attach, filesAttachSchema, async (input) => {
    assertEnabled(deps)
    return fileEntrySchema.parse(await requireClientFolders(deps).attach(input))
  })

  handle(IPC.files.foldersTree, null, async () => {
    assertEnabled(deps)
    return clientFoldersTreeResultSchema.parse(await requireClientFolders(deps).tree())
  })

  handle(IPC.files.explorer.list, explorerListSchema, async (input) => {
    assertEnabled(deps)
    const parsed = explorerListSchema.parse(input ?? { dir: '' })
    return explorerListResultSchema.parse(
      await requireExplorer(deps).list({
        dir: parsed.dir ?? '',
        query: parsed.query,
        kind: parsed.kind,
        sortBy: parsed.sortBy,
        sortOrder: parsed.sortOrder,
      }),
    )
  })
  handle(IPC.files.explorer.createFolder, explorerCreateFolderSchema, async (input) => {
    assertEnabled(deps)
    return explorerEntrySchema.parse(
      await requireExplorer(deps).createFolder(input.dir, input.name),
    )
  })
  handle(IPC.files.explorer.paste, explorerPasteSchema, async (input) => {
    assertEnabled(deps)
    const result = await requireExplorer(deps).paste(
      input.sources,
      input.targetDir,
      input.mode ?? 'copy',
    )
    deps.broadcast(IPC.events.filesChanged, undefined)
    return explorerPasteResultSchema.parse(result)
  })
  handle(IPC.files.explorer.rename, explorerRenameSchema, async (input) => {
    assertEnabled(deps)
    const result = await requireExplorer(deps).rename(input.relativePath, input.newName)
    deps.broadcast(IPC.events.filesChanged, undefined)
    return explorerRenameResultSchema.parse(result)
  })
  handle(IPC.files.explorer.remove, explorerRemoveSchema, async (input) => {
    assertEnabled(deps)
    const result = await requireExplorer(deps).remove(input.relativePaths)
    deps.broadcast(IPC.events.filesChanged, undefined)
    return explorerRemoveResultSchema.parse(result)
  })
  handle(IPC.files.explorer.reveal, explorerRevealSchema, async (input) => {
    assertEnabled(deps)
    return requireExplorer(deps).reveal(input.relativePath)
  })
  handle(IPC.files.explorer.read, explorerReadSchema, async (input) => {
    assertEnabled(deps)
    return explorerReadResultSchema.parse(await requireExplorer(deps).read(input.relativePath))
  })
  handle(IPC.files.explorer.stat, explorerStatSchema, async (input) => {
    assertEnabled(deps)
    const result = await requireExplorer(deps).stat(input.relativePath)
    // Enriquece com nomes (sem vazar caminho absoluto).
    try {
      const client = result.clientId ? getClient(deps.db, result.clientId) : null
      const obligation = result.obligationId ? getObligationRow(deps.db, result.obligationId) : null
      return explorerStatResultSchema.parse({
        ...result,
        clientName: client?.name ?? null,
        obligationLabel: obligation ? obligation.sigla || obligation.name : null,
      })
    } catch {
      return explorerStatResultSchema.parse({
        ...result,
        clientName: null,
        obligationLabel: null,
      })
    }
  })
  handle(IPC.files.explorer.download, explorerReadSchema, async (input) => {
    assertEnabled(deps)
    const result = await requireExplorer(deps).read(input.relativePath)
    auditFile(deps, {
      type: 'file.exported',
      entity: 'file',
      entityId: randomUUID(),
      resource: deps.container.resource(input.relativePath),
      outcome: 'success',
      correlationId: randomUUID(),
      actorType: 'operator',
    })
    return explorerReadResultSchema.parse(result)
  })

  handle(IPC.files.reveal, fileIdSchema, async ({ id }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const file = requireFile(deps, id)
    const absolute = await resolveVerified(root.path, file.relativePath)
    const info = await fs.stat(absolute).catch(() => null)
    if (!info?.isFile()) throw new AppError('NOT_FOUND', 'Arquivo não encontrado no disco')
    const normalized = path.resolve(absolute)
    revealedPaths.add(normalized)
    try {
      deps.revealPath(normalized)
    } catch (error) {
      revealedPaths.delete(normalized)
      throw error
    }
    auditFile(deps, {
      type: 'file.revealed',
      entity: 'file',
      entityId: file.id,
      clientId: file.clientId,
      obligationId: file.obligationId,
      templateId: file.templateId,
      competence: file.competence,
      resource: container.resource(file.relativePath),
      sha256: file.sha256,
      outcome: 'success',
      correlationId: id,
      actorType: 'operator',
    })
    return { revealed: true as const }
  })

  handle(IPC.files.rename, filesRenameSchema, async ({ id, storedName }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const file = requireFile(deps, id)
    const directory = path.win32.dirname(file.relativePath)
    const targetRelative = `${directory ? `${directory}\\` : ''}${sanitizeFileName(storedName)}`
    const moved = await moveWithinRoot(root.path, file.relativePath, targetRelative)
    const updated = fileEntrySchema.parse(
      updateDocumentFile(db, id, {
        relativePath: moved.relativePath,
        storedName: moved.storedName,
      }),
    )
    auditFile(deps, {
      type: 'file.archived',
      entity: 'file',
      entityId: updated.id,
      clientId: updated.clientId,
      obligationId: updated.obligationId,
      competence: updated.competence,
      resource: container.resource(updated.relativePath),
      sha256: updated.sha256,
      outcome: 'success',
      correlationId: id,
      actorType: 'operator',
    })
    deps.broadcast(IPC.events.filesChanged, undefined)
    return updated
  })

  handle(IPC.files.move, filesMoveSchema, async ({ id, clientId, obligationId }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const file = requireFile(deps, id)
    const names = fileFolderNames(deps, clientId, obligationId)
    const targetRelative = `${names.clientFolder}\\${names.obligationFolder}\\${sanitizeFileName(file.storedName)}`
    const moved = await moveWithinRoot(root.path, file.relativePath, targetRelative)
    const updated = fileEntrySchema.parse(
      updateDocumentFile(db, id, {
        clientId,
        obligationId,
        relativePath: moved.relativePath,
        storedName: moved.storedName,
      }),
    )
    auditFile(deps, {
      type: 'file.archived',
      entity: 'file',
      entityId: updated.id,
      clientId: updated.clientId,
      obligationId: updated.obligationId,
      competence: updated.competence,
      resource: container.resource(updated.relativePath),
      sha256: updated.sha256,
      outcome: 'success',
      correlationId: id,
      actorType: 'operator',
    })
    documentsChanged(deps, updated)
    deps.broadcast(IPC.events.filesChanged, undefined)
    return updated
  })

  handle(IPC.files.delete, fileIdSchema, async ({ id }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const file = requireFile(deps, id)
    // Nunca `unlink`: a origem é MOVIDA para `.quarantine/` e pode ser restaurada.
    const moved = await moveWithinRoot(
      root.path,
      file.relativePath,
      `.quarantine\\${file.relativePath}`,
    )
    const updated = updateDocumentFile(db, id, {
      relativePath: moved.relativePath,
      storedName: moved.storedName,
      status: 'quarantined',
    })
    auditFile(deps, {
      type: 'file.quarantined',
      entity: 'file',
      entityId: updated.id,
      clientId: updated.clientId,
      obligationId: updated.obligationId,
      competence: updated.competence,
      resource: container.resource(updated.relativePath),
      sha256: updated.sha256,
      outcome: 'success',
      correlationId: id,
      actorType: 'operator',
    })
    deps.broadcast(IPC.events.filesChanged, undefined)
    return { queuedForPurge: true as const }
  })

  handle(IPC.files.restore, fileIdSchema, async ({ id }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const file = requireFile(deps, id)
    const prefix = '.quarantine\\'
    if (!file.relativePath.startsWith(prefix)) {
      throw fileAppError('VALIDATION', 'Arquivo não está em quarentena')
    }
    const moved = await moveWithinRoot(
      root.path,
      file.relativePath,
      file.relativePath.slice(prefix.length),
    )
    const updated = fileEntrySchema.parse(
      updateDocumentFile(db, id, {
        relativePath: moved.relativePath,
        storedName: moved.storedName,
        status: 'archived',
        archivedAt: deps.container.automation.now?.() ?? new Date().toISOString(),
      }),
    )
    auditFile(deps, {
      type: 'file.archived',
      entity: 'file',
      entityId: updated.id,
      clientId: updated.clientId,
      obligationId: updated.obligationId,
      competence: updated.competence,
      resource: container.resource(updated.relativePath),
      sha256: updated.sha256,
      outcome: 'success',
      correlationId: id,
      actorType: 'operator',
    })
    deps.broadcast(IPC.events.filesChanged, undefined)
    return updated
  })

  // -------------------------------------------------------------------------
  // templates:*
  // -------------------------------------------------------------------------
  handle(IPC.templates.create, templatesCreateSchema, (input) => {
    assertEnabled(deps)
    const template = createTemplate(db, {
      ...input,
      createdBy: input.createdBy ?? 'operator',
    })
    auditFile(deps, {
      type: 'template.created',
      entity: 'template',
      entityId: template.id,
      templateId: template.id,
      resource: container.resource(template.id),
      sha256: input.sourceHash,
      outcome: 'success',
      correlationId: template.id,
      actorType: 'operator',
    })
    deps.broadcast(IPC.events.templatesChanged, undefined)
    return template
  })

  handle(IPC.templates.list, templatesListSchema, (input) => {
    assertEnabled(deps)
    return listTemplates(db, input?.clientId)
  })

  handle(IPC.templates.get, templatesGetSchema, ({ id }) => {
    assertEnabled(deps)
    return getTemplate(db, id)
  })

  handle(IPC.templates.update, templatesUpdateSchema, (input) => {
    assertEnabled(deps)
    const template = updateTemplateVersion(db, input)
    auditFile(deps, {
      type: 'template.updated',
      entity: 'template',
      entityId: template.id,
      templateId: template.id,
      resource: container.resource(template.id),
      outcome: 'success',
      correlationId: template.id,
      actorType: 'operator',
    })
    deps.broadcast(IPC.events.templatesChanged, undefined)
    return template
  })

  handle(IPC.templates.replicate, templatesReplicateSchema, ({ templateId, clientIds }) => {
    assertEnabled(deps)
    const result = replicateTemplate(db, templateId, clientIds)
    auditFile(deps, {
      type: 'template.replicated',
      entity: 'template',
      entityId: templateId,
      templateId,
      resource: container.resource(templateId),
      outcome: 'success',
      correlationId: templateId,
      actorType: 'operator',
    })
    deps.broadcast(IPC.events.templatesChanged, undefined)
    return result
  })

  handle(IPC.templates.preview, templatesPreviewSchema, ({ id }) => {
    assertEnabled(deps)
    const template = getTemplate(db, id)
    if (!template) throw new AppError('NOT_FOUND', 'Template não encontrado')
    // Somente metadados: bytes nunca cruzam o IPC.
    return templatesPreviewResultSchema.parse({ pages: 1, anchors: template.anchors })
  })

  handle(IPC.templates.suggestAnchors, templatesSuggestAnchorsSchema, async (input) => {
    assertEnabled(deps)
    const suggestions = (await container.adapter.suggest?.(input)) ?? []
    return z.array(anchorSuggestionSchema).parse(suggestions)
  })

  handle(
    IPC.templates.extractPreview,
    templatesExtractPreviewSchema,
    async ({ stagingPath, anchors }) => {
      assertEnabled(deps)
      const hits = await container.adapter.extract({ stagingPath, anchors })
      const confidence = hits.length
        ? Math.round(hits.reduce((sum, hit) => sum + hit.confidence, 0) / hits.length)
        : 0
      return templatesExtractPreviewResultSchema.parse({ values: hits, confidence })
    },
  )

  // -------------------------------------------------------------------------
  // jobs:*
  // -------------------------------------------------------------------------
  handle(IPC.jobs.submit, jobsSubmitSchema, async (input) => {
    const settings = assertEnabled(deps)
    requireRoot(settings)
    const names = fileFolderNames(deps, input.clientId, input.obligationId)
    const prepared = await prepareArchive(container.automation, {
      clientId: input.clientId,
      obligationId: input.obligationId,
      sourcePath: input.sourcePath,
      templateId: input.templateId,
      clientFolder: names.clientFolder,
      obligationFolder: names.obligationFolder,
      obligationLabel: names.obligationLabel,
      mandateId: mandateFor(deps, input.clientId, input.obligationId),
      autoProtocolEnabled: container.autoProtocolEnabledFor(input.clientId, input.obligationId),
    })
    progress(deps, { jobId: prepared.jobId, stage: 'extracting', pct: 60 })
    return archivePreviewSchema.parse(prepared)
  })

  handle(IPC.jobs.commit, jobsCommitSchema, async ({ jobId, mode, competence, documentType }) => {
    const settings = assertEnabled(deps)
    requireRoot(settings)
    const job = getJob(db, jobId)
    if (!job) throw new AppError('NOT_FOUND', 'Job não encontrado')
    const pair =
      job.clientId && job.obligationId
        ? { clientId: job.clientId, obligationId: job.obligationId }
        : null
    const mandateId = pair
      ? mandateFor(deps, pair.clientId, pair.obligationId)
      : (deps.devMandateFallback?.() ?? null)
    const autoProtocol = pair
      ? container.autoProtocolEnabledFor(pair.clientId, pair.obligationId)
      : settings.autoProtocolEnabledDefault
    const entry = fileEntrySchema.parse(
      await commitArchive(container.automation, {
        jobId,
        mode,
        competence,
        documentType,
        actorId: null,
        mandateId,
        autoProtocolEnabled: autoProtocol,
      }),
    )
    if (mode === 'direct' && autoProtocol && mandateId) {
      const result = registerProtocol(container.protocol, {
        fileId: entry.id,
        decision: 'register',
        enforceGuardrails: true,
        guardrails: {
          hasConflictingProtocol: false,
          mandateId,
          autoProtocolEnabled: true,
        },
        mandateId,
        actorType: 'system',
        correlationId: jobId,
      })
      documentsChanged(deps, result.file)
      progress(deps, { jobId, stage: 'done', pct: 100 })
      return fileEntrySchema.parse(result.file)
    }
    progress(deps, { jobId, stage: 'done', pct: 100 })
    return entry
  })

  handle(IPC.jobs.status, jobIdSchema, ({ jobId }) => {
    assertEnabled(deps)
    const job = getJob(db, jobId)
    return job ? jobStatusSchema.parse(job) : null
  })

  handle(IPC.jobs.cancel, jobIdSchema, ({ jobId }) => {
    assertEnabled(deps)
    const job = jobStatusSchema.parse(cancelJob(db, jobId))
    progress(deps, { jobId, stage: 'failed' })
    return job
  })

  handle(IPC.jobs.retry, jobIdSchema, ({ jobId }) => {
    assertEnabled(deps)
    const job = jobStatusSchema.parse(retryJob(db, jobId))
    progress(deps, { jobId, stage: 'queued' })
    return job
  })

  handle(IPC.jobs.upload, jobsUploadSchema, async ({ fileName, bytesBase64 }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const bytes = Buffer.from(bytesBase64, 'base64')
    if (bytes.length === 0 || bytes.length > settings.filesMaxBytes) {
      bytes.fill(0)
      throw fileAppError('FILE_TOO_LARGE', 'Arquivo excede o limite permitido')
    }
    const sha256 = sha256Hex(bytes)
    detectMagic(bytes)
    assertNotEncrypted(bytes)
    try {
      const written = await writeUniqueFile(root.path, 'staging', fileName, bytes, {
        maxBytes: settings.filesMaxBytes,
      })
      auditFile(deps, {
        type: 'file.downloaded',
        entity: 'file',
        entityId: sha256.slice(0, 32),
        resource: container.resource(written.relativePath),
        sha256,
        outcome: 'success',
        correlationId: sha256.slice(0, 32),
        actorType: 'operator',
      })
      progress(deps, { jobId: sha256.slice(0, 32), stage: 'queued' })
      return jobsUploadResultSchema.parse({ stagingPath: written.relativePath })
    } finally {
      bytes.fill(0)
    }
  })

  // -------------------------------------------------------------------------
  // obligations:documents / protocol / protocolBatch
  // -------------------------------------------------------------------------
  handle(IPC.obligations.documents, obligationsDocumentsSchema, (input) => {
    assertEnabled(deps)
    const items = listByClientObligationCompetence(db, input)
    const resolved = new Set(['registered', 'complemented'])
    const ready = items.filter(
      (item) =>
        item.autoProtocolEligible &&
        !item.attentionReason &&
        item.status === 'archived' &&
        item.protocolStatus === 'none',
    )
    const attention = items.filter(
      (item) => !ready.includes(item) && !resolved.has(item.protocolStatus),
    )
    const monthItem = listMonthOverview(db, input.competence).find(
      (item) => item.clientId === input.clientId && item.obligationId === input.obligationId,
    )
    let delivery: { id: string; completedAt: string } | undefined
    if (monthItem?.dueDate) {
      const row = db
        .select({ id: obligationDeliveries.id, completedAt: obligationDeliveries.completedAt })
        .from(obligationDeliveries)
        .where(
          and(
            eq(obligationDeliveries.clientId, input.clientId),
            eq(obligationDeliveries.obligationId, input.obligationId),
            eq(obligationDeliveries.dueDate, monthItem.dueDate),
          ),
        )
        .get()
      if (row?.completedAt) delivery = { id: row.id, completedAt: row.completedAt }
    }
    return obligationsDocumentsResultSchema.parse({ ready, attention, delivery })
  })

  handle(IPC.obligations.protocol, obligationsProtocolSchema, async (input) => {
    assertEnabled(deps)
    let file = requireFile(deps, input.fileId)
    // Protocolo digitado: valida como oficial e persiste antes de registrar.
    if (input.protocolo !== undefined) {
      const typed = input.protocolo.trim()
      if (typed && !isOfficialProtocol(typed)) {
        throw fileAppError('VALIDATION', 'Protocolo inválido — use o número oficial com dígitos')
      }
      if (typed && typed !== (file.protocolo ?? '')) {
        file = fileEntrySchema.parse(updateDocumentFile(deps.db, file.id, { protocolo: typed }))
      }
    }
    const { mandateId, autoProtocolEnabled } = pairGuardrails(deps, file)
    const eligible = file.autoProtocolEligible && !file.attentionReason
    const result = registerProtocol(container.protocol, {
      fileId: input.fileId,
      decision: input.decision,
      competence: input.competence,
      enforceGuardrails: input.decision === 'register' && eligible && autoProtocolEnabled,
      guardrails: {
        hasConflictingProtocol: false,
        mandateId,
        autoProtocolEnabled,
      },
      mandateId,
      actorType: eligible ? 'system' : 'operator',
    })
    // Salvamento canônico pós-protocolo (melhor-esforço, idempotente).
    const canonical = await moveToCanonical(deps, result.file)
    const finalFile = canonical ?? result.file
    documentsChanged(deps, finalFile)
    deps.broadcast(IPC.events.filesChanged, undefined)
    return obligationsProtocolResultSchema.parse({
      file: finalFile,
      deliveryId: result.deliveryId ?? undefined,
    })
  })

  handle(IPC.obligations.protocolBatch, obligationsProtocolBatchSchema, async (input) => {
    assertEnabled(deps)
    let done = 0
    const failed: Array<{ fileId: string; errorCode: string }> = []
    for (const fileId of input.fileIds.slice(0, 200)) {
      try {
        const file = requireFile(deps, fileId)
        if (!file.autoProtocolEligible || file.attentionReason || file.status !== 'archived') {
          throw fileAppError('VALIDATION', 'Documento não elegível para protocolo')
        }
        const { mandateId, autoProtocolEnabled } = pairGuardrails(deps, file)
        const result = registerProtocol(container.protocol, {
          fileId,
          decision: 'register',
          enforceGuardrails: autoProtocolEnabled,
          guardrails: {
            hasConflictingProtocol: false,
            mandateId,
            autoProtocolEnabled,
          },
          mandateId,
          actorType: 'system',
        })
        const canonical = await moveToCanonical(deps, result.file)
        documentsChanged(deps, canonical ?? result.file)
        done += 1
      } catch (error) {
        const appError = asAppError(error)
        failed.push({
          fileId,
          errorCode: String(appError.details?.code ?? appError.code).slice(0, 80),
        })
      }
    }
    deps.broadcast(IPC.events.filesChanged, undefined)
    return obligationsProtocolBatchResultSchema.parse({ done, failed })
  })

  // -------------------------------------------------------------------------
  // mandates:* — mandato e auto-protocol por par cliente/obligação
  // -------------------------------------------------------------------------
  const mandateAudit = (
    type: 'mandate.created' | 'mandate.updated' | 'autoProtocol.updated',
    entityId: string,
    clientId: string,
    obligationId: string,
  ): void => {
    auditFile(deps, {
      type,
      entity: 'settings',
      entityId,
      clientId,
      obligationId,
      resource: container.resource(`${clientId}\\${obligationId}`),
      outcome: 'success',
      correlationId: entityId,
      actorType: 'operator',
    })
  }

  handle(IPC.mandates.get, mandatePairSchema, ({ clientId, obligationId }) => {
    assertEnabled(deps)
    const mandate = getMandate(db, clientId, obligationId)
    return mandate ? documentMandateSchema.parse(mandate) : null
  })

  handle(IPC.mandates.upsert, mandateUpsertSchema, (input) => {
    assertEnabled(deps)
    const existing = getMandate(db, input.clientId, input.obligationId)
    const mandate = upsertMandate(db, input)
    mandateAudit(
      existing ? 'mandate.updated' : 'mandate.created',
      mandate.id,
      mandate.clientId,
      mandate.obligationId,
    )
    deps.broadcast(IPC.events.mandatesChanged, undefined)
    return documentMandateSchema.parse(mandate)
  })

  handle(IPC.mandates.list, mandateListSchema, (input) => {
    assertEnabled(deps)
    return z.array(documentMandateSchema).parse(listMandates(db, input?.clientId))
  })

  handle(IPC.mandates.deactivate, mandatePairSchema, ({ clientId, obligationId }) => {
    assertEnabled(deps)
    const mandate = deactivateMandate(db, clientId, obligationId)
    if (mandate) {
      mandateAudit('mandate.updated', mandate.id, clientId, obligationId)
      deps.broadcast(IPC.events.mandatesChanged, undefined)
    }
    return mandate ? documentMandateSchema.parse(mandate) : null
  })

  handle(IPC.mandates.getAutoProtocol, mandatePairSchema, ({ clientId, obligationId }) => {
    assertEnabled(deps)
    const setting = getAutoProtocol(db, clientId, obligationId)
    return setting ? documentAutoProtocolSchema.parse(setting) : null
  })

  handle(
    IPC.mandates.setAutoProtocol,
    autoProtocolSetSchema,
    ({ clientId, obligationId, enabled }) => {
      assertEnabled(deps)
      const setting = setAutoProtocol(db, clientId, obligationId, enabled)
      mandateAudit(
        'autoProtocol.updated',
        sha256Hex(`${clientId}|${obligationId}`).slice(0, 32),
        clientId,
        obligationId,
      )
      deps.broadcast(IPC.events.mandatesChanged, undefined)
      return documentAutoProtocolSchema.parse(setting)
    },
  )

  // -------------------------------------------------------------------------
  // files:purgePreview / files:purge — retenção auditável
  // -------------------------------------------------------------------------
  const purgeDeps = {
    db,
    getSettings: deps.getSettings,
    resource: container.resource,
    audit: container.audit,
    broadcast: deps.broadcast,
    now: container.automation.now,
  }
  handle(IPC.files.purgePreview, null, () => {
    assertEnabled(deps)
    return purgePlanSchema.parse(buildPurgePlan(purgeDeps))
  })
  handle(IPC.files.purge, null, async () => {
    assertEnabled(deps)
    const plan = buildPurgePlan(purgeDeps)
    return purgeResultSchema.parse(await executePurgePlan(purgeDeps, plan))
  })
}
