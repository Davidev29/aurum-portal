import { promises as fs } from 'node:fs'
import os from 'node:os'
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
  filesPreviewDocumentSchema,
  rootPreviewSchema,
  filesListSchema,
  filesMoveSchema,
  filesRenameSchema,
  filesRootConfigSchema,
  filesSetRootSchema,
  jobIdSchema,
  jobStatusSchema,
  jobsCommitSchema,
  jobsDiscardResultSchema,
  jobsDiscardSchema,
  jobsPreviewSchema,
  jobsSubmitSchema,
  jobsUploadResultSchema,
  jobsUploadSchema,
  mandateListSchema,
  mandatePairSchema,
  mandateUpsertSchema,
  obligationsDocumentsResultSchema,
  obligationsDocumentsSchema,
  revenueCollectProtocoledResultSchema,
  revenueProtocoledInputSchema,
  revenueProtocoledResultSchema,
  revenueSummaryInputSchema,
  revenueSummaryResultSchema,
  obligationsProtocolBatchResultSchema,
  obligationsProtocolBatchSchema,
  obligationsProtocolResultSchema,
  obligationsProtocolSchema,
  deliveryReconcileReportSchema,
  deliveryReconcileSchema,
  purgePlanSchema,
  purgeResultSchema,
  recognitionRankTemplatesSchema,
  recognitionRankTemplatesResultSchema,
  recognitionSimilarCasesSchema,
  recognitionSimilarCasesResultSchema,
  templatesCreateSchema,
  templatesDeleteSchema,
  templatesExtractPreviewResultSchema,
  templatesExtractPreviewSchema,
  templatesGetSchema,
  templatesListSchema,
  templatesPreviewResultSchema,
  templatesPreviewSchema,
  templatesReplicateSchema,
  templatesSuggestAnchorsSchema,
  templatesSourcePreviewSchema,
  templatesUpdateSchema,
} from '../../../shared/contracts'
import type {
  AppSettings,
  DeliveryReconcileReport,
  FileEntry,
  FilesProgressEvent,
  StagedDocumentPreview,
} from '../../../shared/types'
import type { ClientFoldersProgressEvent } from '../../../shared/client-folders'
import type { createExplorerService } from './explorer'
import type { AppDatabase } from '../db/database'
import { getClient } from '../db/repositories/clients'
import {
  findPreviouslyProtocolledIdentical,
  getDocumentFile,
  getDocumentFileByJobId,
  listByClientObligationCompetence,
  listDocumentFiles,
  listProtocoledFiles,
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
  archiveTemplate,
  clearTemplateVisualSource,
  getTemplate,
  getTemplateVisualSource,
  listTemplates,
  replicateTemplate,
  updateTemplateVersion,
} from '../db/repositories/document-templates'
import { getDepartmentRow, getObligationRow, listHolidays } from '../db/repositories/obligations'
import { resolveDeliveryDueDate } from '../../../shared/obligation-delivery'
import { clientFolders, obligationDeliveries } from '../db/schema'
import { saveSettings } from '../db/seed'
import { commitArchive, prepareArchive } from '../documents/automation'
import { reconcileDeliveries } from '../documents/delivery-reconciliation'
import { assertNotEncrypted, detectMagic } from '../documents/extract-worker-client'
import { cachePdfFilePath } from '../pdf/pick'
import { registerProtocol, isOfficialProtocol } from '../documents/protocol'
import { buildRecognitionEvidence, withAutoStatus } from '../../../shared/recognition-evidence'
import { AppError, asAppError, fileAppError } from '../errors'
import {
  assertSafeRelativePath,
  buildCanonicalRelativePath,
  classifyRootRelation,
  assertSafeFilesRootLocation,
  filesRootLocationIssue,
  moveWithinRoot,
  resolveVerified,
  sanitizeFileName,
  sha256Hex,
  validateFilesRoot,
  writeUniqueFile,
} from './storage'
import {
  mimeForTemplateSource,
  persistTemplateSource,
  removeTemplateSource,
  resolveTemplateSource,
} from './template-source'
import type { FilesContainer } from './container'
import { TemplateIndex } from '../lexical/template-index'
import { CaseIndex } from '../lexical/case-index'
import {
  createClientFoldersService,
  EMPTY_ROOT_ADOPTION_PLAN,
  type ClientFoldersService,
} from './client-folders'
import { listPartners } from '../db/repositories/client-partners'
import type { FileAuditEventInput } from './audit'
import { buildPurgePlan, executePurgePlan } from './purge'
import {
  countPendingCanonicalFiles,
  isCanonicalRelativePath,
  recoverBytesBySha256,
  runCanonicalSweep,
} from './canonical-worker'
import { listRecentProtocols, recordProtocol } from '../db/repositories/protocol-records'
import { listClientRevenue } from '../db/repositories/client-revenue'
import { summarizeRevenueMonths } from '../../../shared/revenue-collection'
import { collectRevenueFromDeclaration } from '../documents/revenue-collector'
import { recordRecognitionRun } from '../db/repositories/recognition-runs'
import {
  listRecentRecognitionLabels,
  recordRecognitionLabel,
} from '../db/repositories/recognition-labels'
import {
  lexicalModeComputes,
  lexicalModeRecords,
  lexicalModeVisible,
  parseRecognitionLexicalMode,
} from '../../../shared/recognition-modes'

/** Mesma forma do `handle()` existente â€” o event real Ã© opaco para este mÃ³dulo. */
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
  /** Cofre bloqueado â‡’ FORBIDDEN em todos os canais do mÃ³dulo. */
  isVaultUnlocked: () => boolean
  broadcast: (channel: string, payload?: unknown) => void
  /** DiÃ¡logo nativo no Main â€” nenhum acesso a `fs`/`path` no renderer. */
  pickDirectory: (event: unknown) => Promise<string | null>
  /** `shell.showItemInFolder` â€” chamado somente apÃ³s a allowlist. */
  revealPath: (absolutePath: string) => void
  /** Fallback APENAS em dev/e2e; a fonte primÃ¡ria Ã© `document_mandates`. */
  devMandateFallback?: () => string | null
  /** Estrutura padrÃ£o de pastas por cliente (opcional em testes legados). */
  clientFolders?: ClientFoldersService
  /** Explorador de disco (opcional em testes legados). */
  explorer?: ReturnType<typeof createExplorerService>
  /** Raízes que não podem ser adotadas (home/Documents vindos do Electron). */
  protectedRoots?: () => string[]
  /** Para/reinicia o watcher de documentos após mudança de raiz. */
  reconcileWatcher?: () => void
}

function requireExplorer(deps: FilesHandlerDeps): ReturnType<typeof createExplorerService> {
  if (!deps.explorer) {
    throw new AppError('UNAVAILABLE', 'Explorador de arquivos indisponÃ­vel')
  }
  return deps.explorer
}

function requireClientFolders(deps: FilesHandlerDeps): ClientFoldersService {
  if (!deps.clientFolders) {
    throw new AppError('UNAVAILABLE', 'SincronizaÃ§Ã£o de pastas indisponÃ­vel')
  }
  return deps.clientFolders
}

/** Semeadura apÃ³s trocar a raiz: falha Ã© auditada, nunca desfaz a raiz salva. */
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
    throw new AppError(
      'UNAVAILABLE',
      'A raiz foi salva, mas a semeadura das pastas dos clientes falhou',
      'A raiz foi salva, mas não foi possível criar as pastas dos clientes. Use "Sincronizar pastas" para tentar novamente.',
    )
  }
}

function progress(deps: FilesHandlerDeps, event: FilesProgressEvent): void {
  deps.broadcast(IPC.events.filesProgress, event)
}

/** Progresso da semeadura enviado ao renderer para a animaÃ§Ã£o da Ã¡rvore. */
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
  // RobÃ´ reativo: qualquer mudanÃ§a documental re-checa pendentes de arquivamento.
  scheduleCanonicalSweep(deps, 3000)
  // E confere se a baixa/registro da entrega ficou consistente.
  scheduleDeliveryReconcile(deps, 3000)
}

async function unlinkContainedIfPresent(rootPath: string, relativePath: string): Promise<void> {
  let absolutePath: string
  try {
    absolutePath = await resolveVerified(rootPath, relativePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  await fs.unlink(absolutePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}

/** Nomes de pasta do cliente/obrigaÃ§Ã£o para logs. */
function fileFolderNames(
  deps: FilesHandlerDeps,
  clientId: string,
  obligationId: string,
): { clientFolder: string; obligationFolder: string; obligationLabel: string } {
  const client = getClient(deps.db, clientId)
  if (!client) throw new AppError('NOT_FOUND', 'Cliente nÃ£o encontrado')
  const obligation = getObligationRow(deps.db, obligationId)
  if (!obligation) throw new AppError('NOT_FOUND', 'ObrigaÃ§Ã£o nÃ£o encontrada')
  const obligationLabel = obligation.sigla || obligation.name
  return {
    clientFolder: sanitizeFileName(client.name),
    obligationFolder: sanitizeFileName(obligationLabel),
    obligationLabel,
  }
}

/**
 * Salvamento canÃ´nico pÃ³s-protocolo:
 * `<Cliente>\<ObrigaÃ§Ã£o>\<MM.AAAA>\<Nome da ObrigaÃ§Ã£o>.ext`
 * AtÃ´mico (rename), nunca sobrescreve, idempotente (jÃ¡-canÃ´nico = noop).
 */
async function moveToCanonical(deps: FilesHandlerDeps, file: FileEntry): Promise<FileEntry | null> {
  const failEarly = (reason: string): null => {
    // Falha estrutural (sem raiz/cliente/obrigaÃ§Ã£o/departamento): audita e devolve
    // null para o worker retomar â€” nunca derruba o protocolo jÃ¡ registrado.
    console.error('[canonical] prÃ©-condiÃ§Ã£o falhou', { fileId: file.id, reason })
    auditFile(deps, {
      type: 'file.canonical_failed',
      entity: 'file',
      entityId: file.id,
      clientId: file.clientId,
      obligationId: file.obligationId,
      competence: file.competence,
      resource: deps.container.resource(file.relativePath),
      sha256: file.sha256,
      outcome: 'failure',
      errorCode: 'MOVE_FAILED',
      correlationId: file.id,
      actorType: 'system',
    })
    return null
  }
  if (!file.obligationId || !file.competence) {
    return failEarly('sem obrigaÃ§Ã£o/competÃªncia')
  }
  const settings = deps.getSettings()
  const root = settings.filesRoot
  if (!root) return failEarly('raiz nÃ£o configurada')
  const client = getClient(deps.db, file.clientId)
  if (!client) return failEarly('cliente nÃ£o encontrado')
  // ValidaÃ§Ã£o de salvamento: 1) CNPJ/documento do cliente; 2) razÃ£o social.
  const digits = (client.document ?? '').replace(/\D/g, '')
  if (digits.length !== 14 && digits.length !== 11) {
    return failEarly('CNPJ/CPF do cliente invÃ¡lido')
  }
  const legalName = (client.name ?? '').trim()
  if (!legalName) {
    return failEarly('razÃ£o social do cliente ausente')
  }
  const obligation = file.obligationId ? getObligationRow(deps.db, file.obligationId) : null
  if (!obligation) return failEarly('obrigaÃ§Ã£o nÃ£o encontrada')
  const department = getDepartmentRow(deps.db, obligation.departmentId)
  if (!department) return failEarly('departamento nÃ£o encontrado')
  if (deps.clientFolders) {
    try {
      await deps.clientFolders.ensureClient(client.id)
    } catch {
      // Semeadura Ã© melhor-esforÃ§o; segue com o mapeamento atual.
    }
  }
  const seeded = deps.db
    .select({ relativePath: clientFolders.relativePath, sourceName: clientFolders.sourceName })
    .from(clientFolders)
    .where(eq(clientFolders.clientId, client.id))
    .get()
  const folderForClient =
    seeded?.relativePath &&
    (!seeded.sourceName || seeded.sourceName.trim().toUpperCase() === legalName.toUpperCase())
      ? seeded.relativePath
      : legalName
  const ext = path.win32.extname(file.storedName) || '.pdf'
  const canonical = buildCanonicalRelativePath({
    clientFolder: folderForClient,
    departmentName: department.name,
    obligationName: obligation.name,
    competence: file.competence,
    extension: ext,
  })
  if (file.status === 'archived' && canonical.toUpperCase() === file.relativePath.toUpperCase()) {
    return null
  }
  try {
    let moved: { relativePath: string; storedName: string }
    try {
      moved = await moveWithinRoot(root.path, file.relativePath, canonical)
    } catch (moveError) {
      const recovered = await recoverBytesBySha256(root.path, file.sha256)
      if (!recovered) throw moveError
      try {
        const written = await writeUniqueFile(
          root.path,
          path.win32.dirname(canonical),
          path.win32.basename(canonical),
          recovered,
          { maxBytes: settings.filesMaxBytes },
        )
        moved = { relativePath: written.relativePath, storedName: written.storedName }
      } finally {
        recovered.fill(0)
      }
    }
    const updated = updateDocumentFile(deps.db, file.id, {
      relativePath: moved.relativePath,
      storedName: moved.storedName,
      status: 'archived',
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
    // Antes era silencioso: protocolava e sumia da fila sem ir para Arquivos.
    // Agora audita e devolve null para o worker de varredura retomar.
    auditFile(deps, {
      type: 'file.canonical_failed',
      entity: 'file',
      entityId: file.id,
      clientId: file.clientId,
      obligationId: file.obligationId,
      competence: file.competence,
      resource: deps.container.resource(file.relativePath),
      sha256: file.sha256,
      outcome: 'failure',
      errorCode: 'MOVE_FAILED',
      correlationId: file.id,
      actorType: 'system',
    })
    return null
  }
}

/**
 * Prévia interna de um documento em disco: PDF vira token (nunca bytes no IPC),
 * imagem/texto vão por conteúdo. Caminho absoluto nunca retorna ao renderer.
 */
async function buildDocumentPreview(
  absolutePath: string,
  fileName: string,
  maxBytes: number,
): Promise<StagedDocumentPreview> {
  const info = await fs.stat(absolutePath)
  if (!info.isFile() || info.size === 0 || info.size > maxBytes) {
    throw fileAppError('FILE_TOO_LARGE', 'Documento invÃ¡lido ou acima do limite configurado')
  }
  const extension = path.win32.extname(fileName).toLowerCase()
  if (extension === '.pdf') {
    const bytes = await fs.readFile(absolutePath)
    try {
      if (detectMagic(bytes) !== 'pdf') {
        throw fileAppError('INVALID_PDF', 'O conteÃºdo do arquivo nÃ£o corresponde a um PDF')
      }
    } finally {
      bytes.fill(0)
    }
    return { kind: 'pdf' as const, picked: await cachePdfFilePath(absolutePath, fileName) }
  }
  if (extension === '.txt') {
    const bytes = await fs.readFile(absolutePath)
    try {
      return { kind: 'text' as const, fileName, text: bytes.toString('utf8') }
    } finally {
      bytes.fill(0)
    }
  }
  if (extension === '.png' || extension === '.jpg' || extension === '.jpeg') {
    const bytes = await fs.readFile(absolutePath)
    try {
      const magic = detectMagic(bytes)
      const mimeType = magic === 'png' ? 'image/png' : magic === 'jpeg' ? 'image/jpeg' : null
      if (!mimeType || (extension === '.png') !== (magic === 'png')) {
        throw fileAppError('VALIDATION', 'O conteÃºdo da imagem nÃ£o corresponde Ã  extensÃ£o')
      }
      const copy = Buffer.from(bytes)
      const data = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength)
      copy.fill(0)
      return { kind: 'image' as const, fileName, mimeType, data }
    } finally {
      bytes.fill(0)
    }
  }
  throw fileAppError('VALIDATION', 'Formato sem prÃ©via disponÃ­vel')
}

/** Agenda varredura do worker sem travar o protocolo (debounce + single-flight). */
let canonicalSweepTimer: ReturnType<typeof setTimeout> | undefined
let canonicalSweepStarted = false
function scheduleCanonicalSweep(deps: FilesHandlerDeps, delayMs = 5000): void {
  if (canonicalSweepTimer) clearTimeout(canonicalSweepTimer)
  canonicalSweepTimer = setTimeout(() => {
    canonicalSweepTimer = undefined
    void runCanonicalSweep({
      db: deps.db,
      getSettings: () => {
        const settings = deps.getSettings()
        return { filesRoot: settings.filesRoot ?? null }
      },
      resource: (relativePath) => deps.container.resource(relativePath),
      audit: (event) => auditFile(deps, event),
      protocol: deps.container.protocol,
      broadcast: (channel, payload) => deps.broadcast(channel, payload),
    }).catch(() => {
      // Varredura Ã© melhor-esforÃ§o; falha isolada nÃ£o derruba o app.
    })
  }, delayMs)
  // Evita manter o processo vivo sÃ³ por causa do timer em testes.
  if (typeof canonicalSweepTimer === 'object' && 'unref' in canonicalSweepTimer) {
    ;(canonicalSweepTimer as unknown as { unref: () => void }).unref?.()
  }
}

/** Worker de arquivamento canÃ´nico: boot + intervalo + canais manuais. */
/**
 * Intervalo da varredura canônica periódica: `AURUMBIT_CANONICAL_SWEEP_MS`
 * quando válido (mínimo 5 s); em dev 120 s (disputava I/O com Next/tsup);
 * em produção 30 s como antes. O agendamento por evento (debounce após
 * mudança documental) não muda.
 */
function canonicalSweepIntervalMs(): number {
  const raw = process.env.AURUMBIT_CANONICAL_SWEEP_MS
  if (raw) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 5000) return Math.round(parsed)
  }
  return process.env.AURUMBIT_DEV_URL ? 120_000 : 30_000
}

export function startCanonicalWorker(deps: FilesHandlerDeps): void {
  if (canonicalSweepStarted) return
  canonicalSweepStarted = true
  // Boot: reconcilia tudo que protocolou mas nÃ£o canonicalizou (ex: move falhou).
  scheduleCanonicalSweep(deps, 5000)
  const interval = setInterval(() => scheduleCanonicalSweep(deps, 0), canonicalSweepIntervalMs())
  if (typeof interval === 'object' && 'unref' in interval) {
    ;(interval as unknown as { unref: () => void }).unref?.()
  }
}

/* -------------------------------------------------------------------------
 * Reconciliação automática da baixa (ADR 0022)
 * Confere arquivo → baixa → vínculo → registro e autorremedia o que é seguro.
 * ----------------------------------------------------------------------- */

let deliveryReconcileTimer: ReturnType<typeof setTimeout> | undefined
let deliveryReconcileRunning = false
let deliveryReconcileStarted = false
let lastDeliveryReconcile: DeliveryReconcileReport | null = null

function runDeliveryReconcile(
  deps: FilesHandlerDeps,
  options: { dryRun?: boolean; clientId?: string; obligationId?: string; limit?: number } = {},
): DeliveryReconcileReport {
  const report = reconcileDeliveries(
    {
      db: deps.db,
      resource: (relativePath) => deps.container.resource(relativePath),
      audit: (event) => auditFile(deps, event),
    },
    options,
  )
  lastDeliveryReconcile = report
  return report
}

/** Debounce + single-flight; nunca roda com o cofre fechado (sem chave p/ HMAC). */
function scheduleDeliveryReconcile(deps: FilesHandlerDeps, delayMs = 3000): void {
  if (deliveryReconcileTimer) clearTimeout(deliveryReconcileTimer)
  deliveryReconcileTimer = setTimeout(() => {
    deliveryReconcileTimer = undefined
    if (deliveryReconcileRunning || !deps.isVaultUnlocked()) return
    deliveryReconcileRunning = true
    try {
      runDeliveryReconcile(deps)
    } catch {
      // Melhor-esforço: uma falha isolada não derruba o app nem o protocolo.
    } finally {
      deliveryReconcileRunning = false
    }
  }, delayMs)
  if (typeof deliveryReconcileTimer === 'object' && 'unref' in deliveryReconcileTimer) {
    ;(deliveryReconcileTimer as unknown as { unref: () => void }).unref?.()
  }
}

/**
 * Worker do sócio: retoma migrações de pasta pendentes e espelha documentos
 * entre as empresas do mesmo sócio. Boot + intervalo curto; idempotente e
 * single-flight — convergido, não copia nem move nada.
 */
let partnerMirrorStarted = false
let partnerMirrorRunning = false

export function startPartnerMirrorWorker(deps: FilesHandlerDeps): void {
  if (partnerMirrorStarted) return
  partnerMirrorStarted = true
  const run = async (): Promise<void> => {
    // Tudo dentro do try: este worker roda por timer e NUNCA pode vazar uma
    // rejeição assíncrona (nem com deps de teste/incompletos).
    try {
      if (partnerMirrorRunning || !deps.isVaultUnlocked()) return
      const settings = deps.getSettings()
      if (settings.filesModuleEnabled !== true || !settings.filesRoot) return
      partnerMirrorRunning = true
      const service = createClientFoldersService({
        db: deps.db,
        getSettings: () => deps.getSettings(),
        audit: (event) => auditFile(deps, event),
        resource: (relativePath) => deps.container.resource(relativePath),
        broadcast: deps.broadcast,
      })
      // Retoma migrações interrompidas (ex.: app fechado no meio do vínculo).
      for (const partner of listPartners(deps.db)) {
        try {
          await service.migratePartnerFolder(partner.companyId, partner.partnerId)
        } catch {
          // Um par com problema não trava os demais.
        }
      }
      await service.mirrorPartnerFolders()
    } catch {
      // Melhor-esforço: falha isolada não derruba o app.
    } finally {
      partnerMirrorRunning = false
    }
  }
  const boot = setTimeout(() => void run().catch(() => undefined), 8_000)
  if (typeof boot === 'object' && 'unref' in boot) {
    ;(boot as unknown as { unref: () => void }).unref?.()
  }
  const interval = setInterval(() => void run().catch(() => undefined), 60_000)
  if (typeof interval === 'object' && 'unref' in interval) {
    ;(interval as unknown as { unref: () => void }).unref?.()
  }
}

/** Boot + intervalo + gatilho pós-protocolo. Idempotente. */
function startDeliveryReconciler(deps: FilesHandlerDeps): void {
  if (deliveryReconcileStarted) return
  deliveryReconcileStarted = true
  scheduleDeliveryReconcile(deps, 10_000)
  const interval = setInterval(() => scheduleDeliveryReconcile(deps, 0), 5 * 60_000)
  if (typeof interval === 'object' && 'unref' in interval) {
    ;(interval as unknown as { unref: () => void }).unref?.()
  }
}

/** Todos os canais novos: flag desligada â‡’ UNAVAILABLE; cofre fechado â‡’ FORBIDDEN. */
function assertEnabled(deps: FilesHandlerDeps): AppSettings {
  const settings = deps.getSettings()
  if (settings.filesModuleEnabled !== true) {
    throw new AppError('UNAVAILABLE', 'MÃ³dulo de arquivos desativado')
  }
  if (!deps.isVaultUnlocked()) {
    throw new AppError('FORBIDDEN', 'Cofre bloqueado â€” desbloqueie para acessar arquivos')
  }
  return settings
}

function requireRoot(settings: AppSettings): NonNullable<AppSettings['filesRoot']> {
  if (!settings.filesRoot) {
    throw fileAppError('CONFIG_INVALID', 'DiretÃ³rio raiz dos arquivos nÃ£o configurado')
  }
  return settings.filesRoot
}

function requireFile(deps: FilesHandlerDeps, id: string): FileEntry {
  const file = getDocumentFile(deps.db, id)
  if (!file) throw new AppError('NOT_FOUND', 'Arquivo nÃ£o encontrado')
  return file
}

function auditFile(deps: FilesHandlerDeps, event: FileAuditEventInput): void {
  deps.container.audit(event)
}

/** Tabela Ã© a fonte primÃ¡ria; env var sÃ³ existe como fallback dev/e2e. */
function mandateFor(deps: FilesHandlerDeps, clientId: string, obligationId: string): string | null {
  return deps.container.mandateIdFor(clientId, obligationId) ?? deps.devMandateFallback?.() ?? null
}

/** Mandato ativo e configuraÃ§Ã£o de auto-protocol RESOLVIDOS PELO PAR. */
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

/** Allowlist de revelaÃ§Ã£o, no mesmo padrÃ£o de `signedOutputPaths` do PDF. */
const revealedPaths = new Set<string>()

/** Chamado no Main antes de `shell.showItemInFolder`. */
export function assertFilesPathRevealed(absolutePath: string): void {
  if (!revealedPaths.has(path.resolve(absolutePath))) {
    throw new AppError('NOT_FOUND', 'Arquivo nÃ£o liberado para revelaÃ§Ã£o')
  }
}

/** Registra os handlers novos usando o `handle()` existente (Zod + envelope). */
export function registerFilesHandlers(deps: FilesHandlerDeps): void {
  const { db, container, handle } = deps
  const templateIndex = new TemplateIndex(db)
  const caseIndex = new CaseIndex()

  // Reidrata o índice de casos com o ground truth já registrado (só metadados:
  // assinatura do layout, IDs, competência e desfecho; nunca o documento).
  for (const label of listRecentRecognitionLabels(db, 500)) {
    if (!label.layoutSignature || !label.templateId || !label.clientId) continue
    caseIndex.addCase({
      id: `label-${label.id}`,
      layoutSignature: label.layoutSignature,
      clientId: label.clientId,
      obligationId: label.obligationId,
      competence: label.competence,
      templateId: label.templateId,
      outcome:
        label.decision === 'accepted'
          ? 'accepted'
          : label.decision === 'rejected'
            ? 'rejected'
            : 'corrected',
      anchorNames: label.anchorNamesJson ?? [],
    })
  }

  /**
   * Ground truth de cada protocolo concluído: grava o rótulo e alimenta o
   * CaseIndex. Melhor-esforço — nunca derruba o protocolo em si.
   */
  const captureRecognitionOutcome = (
    file: FileEntry,
    decision: 'accepted' | 'corrected' | 'rejected',
    actorId?: string | null,
  ): void => {
    try {
      const template = file.templateId ? getTemplate(db, file.templateId) : null
      const evidence = file.evidence ?? null
      const competence = file.competence ? Number(file.competence.replace('-', '')) : null
      const anchorNames =
        template?.anchors.map((anchor) => anchor.anchorText ?? anchor.fieldName) ?? []
      recordRecognitionLabel(db, {
        fileId: file.id,
        layoutSignature: template?.layoutSignature ?? null,
        clientId: file.clientId,
        obligationId: file.obligationId,
        competence,
        templateId: file.templateId,
        predicted: evidence
          ? { nivel: evidence.nivel, status: evidence.status, provas: evidence.provas }
          : null,
        decision,
        acceptedFields:
          evidence?.applicable.filter((proofId) => evidence.provas[proofId] === 'pass') ?? [],
        reasons: evidence?.reasons ?? [],
        anchorNames,
        actorId: actorId ?? null,
        evidenceSnapshot: evidence,
      })
      if (template && evidence) {
        caseIndex.addCase({
          layoutSignature: template.layoutSignature,
          clientId: file.clientId,
          obligationId: file.obligationId,
          competence,
          templateId: file.templateId,
          outcome:
            decision === 'accepted'
              ? 'accepted'
              : decision === 'rejected'
                ? 'rejected'
                : 'corrected',
          anchorNames,
        })
      }
    } catch {
      // Ground truth é melhor-esforço.
    }
  }

  // -------------------------------------------------------------------------
  // files:*
  // -------------------------------------------------------------------------
  // ConferÃªncia ANTES de qualquer gravaÃ§Ã£o: nada Ã© salvo, nada Ã© semeado.
  handle(IPC.files.rootPreview, filesSetRootSchema, async ({ path: candidate }) => {
    assertEnabled(deps)
    return rootPreviewSchema.parse(await requireClientFolders(deps).preview(candidate))
  })

  handle(IPC.files.pickRoot, null, async (_input, event) => {
    assertEnabled(deps)
    const picked = await deps.pickDirectory(event)
    if (!picked) return null
    // Somente inspeÃ§Ã£o â€” a decisÃ£o de adotar/semear vem do diÃ¡logo de prÃ©via.
    return rootPreviewSchema.parse(await requireClientFolders(deps).preview(picked))
  })

  handle(IPC.files.setRoot, filesSetRootSchema, async ({ path: value, adopt }) => {
    assertEnabled(deps)
    const protectedRoots = (deps.protectedRoots ?? (() => [os.homedir()]))()
    let rootSaved = false
    try {
      const config = await validateFilesRoot(value)
      const current = deps.getSettings().filesRoot ?? null
      const relation = classifyRootRelation(
        current?.canonicalPath ?? current?.path ?? null,
        config.canonicalPath,
      )
      if (relation === 'same' && current) {
        // P2-10: mesma raiz mantém rootId/validatedAt. A semeadura roda de
        // novo (idempotente) para que um retry após falha funcione — antes o
        // early-return reportava sucesso sem re-semear.
        rootSaved = true
        const issue = filesRootLocationIssue(current.canonicalPath ?? current.path, protectedRoots)
        if (issue) {
          // Raiz legada em home/Documents: nunca bloqueia o que já vigora,
          // apenas registra o aviso na trilha.
          auditFile(deps, {
            type: 'files.root_reviewed',
            entity: 'settings',
            entityId: current.rootId,
            resource: container.resource(current.rootId),
            outcome: 'failure',
            errorCode: 'CONFIG_INVALID',
            correlationId: current.rootId,
            actorType: 'system',
          })
        }
        await seedClientFolders(deps, current.rootId)
        return filesRootConfigSchema.parse(current)
      }
      if (relation === 'inside') {
        throw fileAppError(
          'CONFIG_INVALID',
          'O novo diretório está dentro da raiz atual; escolha um diretório independente',
        )
      }
      if (relation === 'contains') {
        throw fileAppError(
          'CONFIG_INVALID',
          'O novo diretório contém a raiz atual; escolha um diretório independente',
        )
      }
      assertSafeFilesRootLocation(config.canonicalPath, protectedRoots)

      const folders = requireClientFolders(deps)
      // Uma seção crítica por raiz: plano, verificação e gravação não se
      // intercalam com outra mutação de pastas (ensureClient/ensureAll).
      await folders.withRootMutation(config.path, async () => {
        // Planeja a adoção ANTES de gravar e confere que todo caminho indexado
        // resolve na nova raiz (sha256 dos documentos). Órfão/divergência aborta.
        const plan = adopt ? await folders.planAdoption(config.path) : EMPTY_ROOT_ADOPTION_PLAN
        await folders.verifyRootMigration(config.path, plan)

        // Mapeamento + raiz mudam no MESMO commit (rollback completo em erro).
        db.transaction((tx) => {
          const executor = tx as unknown as AppDatabase
          folders.applyAdoption(executor, plan)
          saveSettings(executor, { filesRoot: config })
        })
      })
      rootSaved = true
      auditFile(deps, {
        type: 'files.root_validated',
        entity: 'settings',
        entityId: config.rootId,
        resource: container.resource(config.rootId),
        outcome: 'success',
        correlationId: config.rootId,
        actorType: 'operator',
      })
      // A raiz mudou na sessão: o watcher precisa parar/reiniciar na nova.
      deps.reconcileWatcher?.()
      await seedClientFolders(deps, config.rootId)
      return filesRootConfigSchema.parse(config)
    } catch (error) {
      const appError = asAppError(error)
      // Falha de semeadura pós-commit não invalida a raiz já salva.
      if (!rootSaved) {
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
      }
      throw appError
    }
  })

  handle(IPC.files.list, filesListSchema, (input) => {
    assertEnabled(deps)
    return filesListResultSchema.parse(listDocumentFiles(db, input ?? {}))
  })

  handle(IPC.files.canonicalSweep, null, async () => {
    assertEnabled(deps)
    return runCanonicalSweep({
      db: deps.db,
      getSettings: () => {
        const settings = deps.getSettings()
        return { filesRoot: settings.filesRoot ?? null }
      },
      resource: (relativePath) => deps.container.resource(relativePath),
      audit: (event) => auditFile(deps, event),
      protocol: deps.container.protocol,
      broadcast: (channel, payload) => deps.broadcast(channel, payload),
    })
  })

  handle(IPC.files.canonicalPending, null, () => {
    assertEnabled(deps)
    return countPendingCanonicalFiles(db)
  })

  handle(IPC.files.protocolRecords, null, (input: { limit?: number } | null | undefined) => {
    assertEnabled(deps)
    const limit = Math.min(Math.max(input?.limit ?? 50, 1), 200)
    return listRecentProtocols(db, limit)
  })

  // Estrutura padrÃ£o de pastas â€” leitura sempre sincroniza (cria o que falta).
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
    if (!info?.isFile()) throw new AppError('NOT_FOUND', 'Arquivo nÃ£o encontrado no disco')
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
    // Nunca `unlink`: a origem Ã© MOVIDA para `.quarantine/` e pode ser restaurada.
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
      throw fileAppError('VALIDATION', 'Arquivo nÃ£o estÃ¡ em quarentena')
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
  handle(IPC.templates.create, templatesCreateSchema, async (input) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const id = randomUUID()
    const source = input.sourceStagingPath
      ? await persistTemplateSource(root.path, id, input.sourceStagingPath, settings.filesMaxBytes)
      : null
    let template
    try {
      template = createTemplate(
        db,
        {
          ...input,
          createdBy: input.createdBy ?? 'operator',
        },
        {
          id,
          visualSourcePath: source?.relativePath ?? null,
          visualSourceName: source?.fileName ?? null,
        },
      )
    } catch (error) {
      if (source) {
        await removeTemplateSource(root.path, id, source.relativePath).catch(() => undefined)
      }
      throw error
    }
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
    templateIndex.invalidate()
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
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const current = getTemplate(db, input.id)
    if (!current) throw new AppError('NOT_FOUND', 'Template nÃ£o encontrado')
    if (!current.active) throw new AppError('CONFLICT', 'Este molde estÃ¡ arquivado')
    return updateTemplateInPlace(input, current, root.path, settings.filesMaxBytes)
  })

  handle(IPC.templates.delete, templatesDeleteSchema, async ({ id }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const archived = archiveTemplate(db, id)
    let sourceRemoved = true
    if (archived.visualSourcePath) {
      try {
        await removeTemplateSource(root.path, id, archived.visualSourcePath)
        clearTemplateVisualSource(db, id)
      } catch {
        // O molde jÃ¡ foi arquivado. MantÃ©m o caminho no DB para permitir
        // repetir a limpeza sem reativar a parametrizaÃ§Ã£o.
        sourceRemoved = false
      }
    }
    auditFile(deps, {
      type: 'template.deleted',
      entity: 'template',
      entityId: id,
      templateId: id,
      resource: container.resource(id),
      outcome: 'success',
      correlationId: id,
      actorType: 'operator',
    })
    templateIndex.invalidate()
    deps.broadcast(IPC.events.templatesChanged, undefined)
    return { deleted: true as const, sourceRemoved }
  })

  handle(IPC.templates.sourcePreview, templatesSourcePreviewSchema, async ({ id }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const template = getTemplate(db, id)
    if (!template || !template.active)
      throw new AppError('NOT_FOUND', 'Molde ativo nÃ£o encontrado')
    const visualSource = getTemplateVisualSource(db, id)
    if (!visualSource) {
      throw new AppError('NOT_FOUND', 'Este molde ainda nÃ£o tem documento visual salvo')
    }
    const sourcePath = await resolveTemplateSource(root.path, id, visualSource.path)
    const mimeType = mimeForTemplateSource(visualSource.path)
    if (mimeType === 'application/pdf') {
      const picked = await cachePdfFilePath(
        sourcePath,
        visualSource.fileName ?? path.win32.basename(visualSource.path),
      )
      return { kind: 'pdf' as const, stagingPath: visualSource.path, picked }
    }
    const bytes = await fs.readFile(sourcePath)
    if (bytes.length > settings.filesMaxBytes) {
      bytes.fill(0)
      throw fileAppError('FILE_TOO_LARGE', 'Documento-modelo excede o limite configurado')
    }
    const copied = Buffer.from(bytes)
    const sourceHash = sha256Hex(copied)
    bytes.fill(0)
    const data = copied.buffer.slice(copied.byteOffset, copied.byteOffset + copied.byteLength)
    copied.fill(0)
    return {
      kind: 'image' as const,
      stagingPath: visualSource.path,
      fileName: visualSource.fileName ?? path.win32.basename(visualSource.path),
      sourceHash,
      mimeType,
      data,
    }
  })

  const updateTemplateInPlace = async (
    input: z.input<typeof templatesUpdateSchema>,
    current: NonNullable<ReturnType<typeof getTemplate>>,
    rootPath: string,
    maxBytes: number,
  ) => {
    const previousSource = getTemplateVisualSource(db, current.id)
    const newSource = input.sourceStagingPath
      ? await persistTemplateSource(rootPath, current.id, input.sourceStagingPath, maxBytes)
      : null
    let template
    try {
      template = updateTemplateVersion(
        db,
        input,
        newSource
          ? {
              visualSourcePath: newSource.relativePath,
              visualSourceName: newSource.fileName,
            }
          : undefined,
      )
    } catch (error) {
      if (newSource) {
        await removeTemplateSource(rootPath, current.id, newSource.relativePath).catch(
          () => undefined,
        )
      }
      throw error
    }
    if (newSource && previousSource?.path && previousSource.path !== newSource.relativePath) {
      await removeTemplateSource(rootPath, current.id, previousSource.path).catch(() => undefined)
    }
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
    templateIndex.invalidate()
    deps.broadcast(IPC.events.templatesChanged, undefined)
    return template
  }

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
    templateIndex.invalidate()
    deps.broadcast(IPC.events.templatesChanged, undefined)
    return result
  })

  handle(IPC.templates.preview, templatesPreviewSchema, ({ id }) => {
    assertEnabled(deps)
    const template = getTemplate(db, id)
    if (!template) throw new AppError('NOT_FOUND', 'Template nÃ£o encontrado')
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
  // recognition:* (motor lexical — conselho, nunca decide)
  // -------------------------------------------------------------------------
  handle(IPC.recognition.rankTemplates, recognitionRankTemplatesSchema, async ({ stagingPath }) => {
    assertEnabled(deps)
    const safePath = assertSafeRelativePath(stagingPath)
    const mode = parseRecognitionLexicalMode(process.env.AURUMBIT_RECOGNITION_LEXICAL)
    const start = Date.now()
    if (!lexicalModeComputes(mode)) {
      return recognitionRankTemplatesResultSchema.parse({
        enabled: false,
        templates: [],
        tookMs: Date.now() - start,
      })
    }
    // Obtém páginas via cache de passada única (sem cruzar IPC).
    let pages: import('../documents/anchor-suggestions').PageText[] = []
    try {
      pages = await container.adapter.extractPages!({ stagingPath: safePath })
    } catch {
      pages = []
    }
    const ranked = pages.length > 0 ? templateIndex.rank(pages, 50) : []
    const tookMs = Date.now() - start
    if (lexicalModeRecords(mode)) {
      try {
        recordRecognitionRun(db, {
          mode: mode === 'shadow' ? 'shadow' : 'advisory',
          stagingPath: safePath,
          suggested: ranked,
          tookMs,
        })
      } catch {
        // Telemetria é melhor-esforço; nunca derruba a sugestão.
      }
    }
    if (process.env.AURUMBIT_DEV_URL) {
      // Log opcional: só contagens e tempo, nunca texto.
      console.debug('recognition.rank', { mode, count: ranked.length, tookMs })
    }
    const visible = lexicalModeVisible(mode)
    return recognitionRankTemplatesResultSchema.parse({
      enabled: visible,
      templates: visible ? ranked : [],
      tookMs,
    })
  })

  handle(IPC.recognition.similarCases, recognitionSimilarCasesSchema, async ({ signature }) => {
    assertEnabled(deps)
    const mode = parseRecognitionLexicalMode(process.env.AURUMBIT_RECOGNITION_LEXICAL)
    const start = Date.now()
    if (!lexicalModeVisible(mode)) {
      return recognitionSimilarCasesResultSchema.parse({
        enabled: false,
        cases: [],
        tookMs: Date.now() - start,
      })
    }
    const ranked = caseIndex.similar(signature, 3)
    return recognitionSimilarCasesResultSchema.parse({
      enabled: true,
      cases: ranked.map((entry) => ({
        caseId: entry.caseId,
        score: entry.score,
        matched: entry.matched,
      })),
      tookMs: Date.now() - start,
    })
  })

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

  handle(
    IPC.jobs.commit,
    jobsCommitSchema,
    async ({ jobId, mode, competence, documentType, manualData }) => {
      const settings = assertEnabled(deps)
      requireRoot(settings)
      const job = getJob(db, jobId)
      if (!job) throw new AppError('NOT_FOUND', 'Job nÃ£o encontrado')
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
          manualData,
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
        const canonical = await moveToCanonical(deps, result.file)
        const finalDirect = canonical ?? result.file
        try {
          recordProtocol(db, {
            fileId: result.file.id,
            clientId: result.file.clientId,
            obligationId: result.file.obligationId,
            competence: result.file.competence,
            dueDate: result.deliveryDueDate,
            deliveryId: result.deliveryId ?? null,
            relativePath: finalDirect.relativePath,
            storedName: finalDirect.storedName,
            sha256: result.file.sha256,
            origin: 'conference',
            canonicalized: Boolean(canonical),
            engineVersion: finalDirect.evidence?.engineVersion ?? null,
          })
        } catch {
          // Registro Ã© melhor-esforÃ§o.
        }
        captureRecognitionOutcome(finalDirect, 'accepted')
        if (!canonical && result.file.obligationId) {
          auditFile(deps, {
            type: 'file.canonical_pending',
            entity: 'file',
            entityId: result.file.id,
            clientId: result.file.clientId,
            obligationId: result.file.obligationId,
            competence: result.file.competence,
            resource: container.resource(result.file.relativePath),
            sha256: result.file.sha256,
            outcome: 'failure',
            errorCode: 'CANONICAL_PENDING',
            correlationId: jobId,
            actorType: 'system',
          })
          scheduleCanonicalSweep(deps)
        }
        documentsChanged(deps, finalDirect)
        progress(deps, { jobId, stage: 'done', pct: 100 })
        return fileEntrySchema.parse(finalDirect)
      }
      progress(deps, { jobId, stage: 'done', pct: 100 })
      return entry
    },
  )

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

  handle(IPC.jobs.preview, jobsPreviewSchema, async ({ stagingPath }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const safePath = assertSafeRelativePath(stagingPath)
    if (safePath.split('\\')[0]?.toLowerCase() !== 'staging') {
      throw fileAppError(
        'FORBIDDEN',
        'A prÃ©via sÃ³ pode abrir documentos temporÃ¡rios da conferÃªncia',
      )
    }
    const absolutePath = await resolveVerified(root.path, safePath)
    return buildDocumentPreview(absolutePath, path.win32.basename(safePath), settings.filesMaxBytes)
  })

  // Prévia de documento JÁ ARQUIVADO (olhinho da conferência): o id resolve o
  // caminho no Main; nenhum caminho vem do renderer.
  handle(IPC.files.previewDocument, filesPreviewDocumentSchema, async ({ fileId }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    const file = getDocumentFile(db, fileId)
    if (!file || file.status === 'deleted') {
      throw new AppError('NOT_FOUND', 'Arquivo nÃ£o encontrado')
    }
    const absolutePath = await resolveVerified(root.path, file.relativePath)
    return buildDocumentPreview(absolutePath, file.storedName, settings.filesMaxBytes)
  })

  handle(IPC.jobs.discard, jobsDiscardSchema, async ({ stagingPath, jobId, fileId }) => {
    const settings = assertEnabled(deps)
    const root = requireRoot(settings)
    let job = jobId ? getJob(db, jobId) : null
    if (jobId && !job) throw new AppError('NOT_FOUND', 'Job nÃ£o encontrado')
    let file = fileId ? getDocumentFile(db, fileId) : null
    if (fileId && !file) throw new AppError('NOT_FOUND', 'Arquivo nÃ£o encontrado')
    let safeSource = stagingPath ? assertSafeRelativePath(stagingPath) : null
    if (file?.jobId) {
      const fileJob = getJob(db, file.jobId)
      if (!fileJob) {
        throw fileAppError('FORBIDDEN', 'O arquivo arquivado nÃ£o pertence a esta fila')
      }
      if (job && job.id !== fileJob.id) {
        throw fileAppError('FORBIDDEN', 'O job selecionado nÃ£o corresponde ao arquivo')
      }
      if (safeSource && fileJob.sourcePath.toLowerCase() !== safeSource.toLowerCase()) {
        throw fileAppError('FORBIDDEN', 'O arquivo arquivado nÃ£o pertence a esta fila')
      }
      job = fileJob
    } else if (file) {
      throw fileAppError('FORBIDDEN', 'SÃ³ Ã© possÃ­vel descartar arquivos criados nesta fila')
    }
    if (!safeSource && job) safeSource = assertSafeRelativePath(job.sourcePath)
    if (!safeSource)
      throw fileAppError('VALIDATION', 'Informe o arquivo temporÃ¡rio da conferÃªncia')
    if (job && job.sourcePath.toLowerCase() !== safeSource.toLowerCase()) {
      throw fileAppError('FORBIDDEN', 'O job nÃ£o pertence ao arquivo selecionado')
    }
    if (safeSource.split('\\')[0]?.toLowerCase() !== 'staging') {
      throw fileAppError(
        'FORBIDDEN',
        'SÃ³ Ã© possÃ­vel excluir arquivos temporÃ¡rios da conferÃªncia',
      )
    }

    if (job?.status === 'running') {
      throw fileAppError('CONFLICT', 'Aguarde o processamento terminar antes de excluir')
    }
    if (!file && job?.status === 'done') {
      file = getDocumentFileByJobId(db, job.id)
    }

    let archivedFileDeleted = false
    if (file) {
      if (file.status === 'archived' || file.status === 'quarantined') {
        await unlinkContainedIfPresent(root.path, file.relativePath)
        const deleted = updateDocumentFile(db, file.id, { status: 'deleted' })
        archivedFileDeleted = true
        auditFile(deps, {
          type: 'file.purged',
          entity: 'file',
          entityId: deleted.id,
          clientId: deleted.clientId,
          obligationId: deleted.obligationId,
          competence: deleted.competence,
          resource: container.resource(file.relativePath),
          sha256: deleted.sha256,
          outcome: 'success',
          correlationId: job?.id ?? deleted.id,
          actorType: 'operator',
        })
        documentsChanged(deps, deleted)
      } else if (file.status !== 'deleted') {
        throw fileAppError('CONFLICT', 'O arquivo nÃ£o estÃ¡ em um estado descartÃ¡vel')
      }
    }

    if (job && job.status !== 'done' && job.status !== 'dead') {
      cancelJob(db, job.id)
    }
    await unlinkContainedIfPresent(root.path, safeSource)
    auditFile(deps, {
      type: 'file.purged',
      entity: 'file',
      entityId: file?.id ?? job?.id ?? sha256Hex(safeSource).slice(0, 32),
      clientId: file?.clientId ?? job?.clientId ?? null,
      obligationId: file?.obligationId ?? job?.obligationId ?? null,
      resource: container.resource(safeSource),
      sha256: file?.sha256 ?? job?.sha256 ?? null,
      outcome: 'success',
      correlationId: job?.id ?? file?.id ?? sha256Hex(safeSource).slice(0, 32),
      actorType: 'operator',
    })
    if (job && job.status !== 'done' && job.status !== 'dead') {
      progress(deps, { jobId: job.id, stage: 'failed' })
    }
    container.adapter.invalidate?.(safeSource ?? undefined)
    deps.broadcast(IPC.events.filesChanged, undefined)
    return jobsDiscardResultSchema.parse({ discarded: true, archivedFileDeleted })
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
    try {
      if (path.win32.extname(fileName).toLowerCase() === '.txt') {
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        } catch {
          throw fileAppError('VALIDATION', 'O arquivo TXT nÃ£o contÃ©m texto UTF-8 vÃ¡lido')
        }
      } else {
        detectMagic(bytes)
        assertNotEncrypted(bytes)
      }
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
    const activeItems = items.filter(
      (item) => item.status !== 'quarantined' && item.status !== 'deleted',
    )
    const resolved = new Set(['registered', 'complemented'])
    const ready = activeItems.filter(
      (item) =>
        item.autoProtocolEligible &&
        !item.attentionReason &&
        item.status === 'archived' &&
        item.protocolStatus === 'none',
    )
    const attention = activeItems.filter(
      (item) => !ready.includes(item) && !resolved.has(item.protocolStatus),
    )
    const protocoled = activeItems.filter((item) => resolved.has(item.protocolStatus))
    const obligation = getObligationRow(db, input.obligationId)
    const resolution = obligation
      ? resolveDeliveryDueDate(
          {
            recurrence: obligation.recurrence,
            dueRule: obligation.dueRule,
            diaFixo: obligation.diaFixo,
            diaUtil: obligation.diaUtil,
            mesReferencia: obligation.mesReferencia,
            antecedenciaNotificacaoDias: obligation.antecedenciaNotificacaoDias,
          },
          input.competence,
          listHolidays(db).map((holiday) => holiday.date),
        )
      : null
    const deliveryDueDate = resolution?.ok ? resolution.dueDate : null
    let delivery: { id: string; completedAt: string; dueDate?: string } | undefined
    if (deliveryDueDate) {
      const row = db
        .select({ id: obligationDeliveries.id, completedAt: obligationDeliveries.completedAt })
        .from(obligationDeliveries)
        .where(
          and(
            eq(obligationDeliveries.clientId, input.clientId),
            eq(obligationDeliveries.obligationId, input.obligationId),
            eq(obligationDeliveries.dueDate, deliveryDueDate),
          ),
        )
        .get()
      if (row?.completedAt)
        delivery = { id: row.id, completedAt: row.completedAt, dueDate: deliveryDueDate }
    }
    // Abrir o painel é um bom momento para conferir a baixa em segundo plano.
    scheduleDeliveryReconcile(deps, 1500)
    return obligationsDocumentsResultSchema.parse({
      ready,
      attention,
      protocoled,
      duplicateExists: input.sha256
        ? Boolean(
            findPreviouslyProtocolledIdentical(db, {
              clientId: input.clientId,
              obligationId: input.obligationId,
              competence: input.competence,
              sha256: input.sha256,
            }),
          )
        : false,
      delivery,
    })
  })

  handle(IPC.revenue.summary, revenueSummaryInputSchema, ({ clientId, from, to }) => {
    assertEnabled(deps)
    const rows = listClientRevenue(db, clientId).filter(
      (month) => month.competence >= from && month.competence <= to,
    )
    return revenueSummaryResultSchema.parse(summarizeRevenueMonths(clientId, rows))
  })

  /**
   * Documentos já protocolados do cliente cujo molde coleta faturamento e tem
   * âncora de receita: é o que impede o botão da declaração de existir sem
   * documento atrelado.
   */
  const revenueCandidates = (clientId: string) => {
    const templatesById = new Map(listTemplates(db).map((template) => [template.id, template]))
    return listProtocoledFiles(db, { clientId }).flatMap((file) => {
      const template = file.templateId ? templatesById.get(file.templateId) : undefined
      if (!template?.revenueCollectionEnabled) return []
      if (!template.anchors.some((anchor) => anchor.type === 'revenue')) return []
      return [
        {
          fileId: file.id,
          fileName: file.storedName,
          competence: file.competence,
          templateName: template.name,
          template,
          relativePath: file.relativePath,
          obligationId: file.obligationId,
          sha256: file.sha256,
          archivedAt: file.archivedAt ?? file.createdAt,
        },
      ]
    })
  }

  handle(IPC.revenue.protocoledCandidates, revenueProtocoledInputSchema, ({ clientId }) => {
    assertEnabled(deps)
    return revenueProtocoledResultSchema.parse({
      candidates: revenueCandidates(clientId).map((candidate) => ({
        fileId: candidate.fileId,
        fileName: candidate.fileName,
        competence: candidate.competence,
        templateName: candidate.templateName,
      })),
    })
  })

  handle(IPC.revenue.collectProtocoled, revenueProtocoledInputSchema, async ({ clientId }) => {
    assertEnabled(deps)
    const candidates = revenueCandidates(clientId)
    let collected = 0
    let skipped = 0
    let months = 0
    for (const candidate of candidates) {
      try {
        const result = await collectRevenueFromDeclaration(
          { db, adapter: container.adapter },
          {
            // Arquivado: o adaptador resolve qualquer caminho relativo sob a raiz.
            stagingPath: candidate.relativePath,
            clientId,
            obligationId: candidate.obligationId,
            anchors: candidate.template.anchors.filter((anchor) => anchor.type === 'revenue'),
            sourceLabel: candidate.template.revenueSourceLabel,
            fallbackSourceLabel: candidate.template.name,
            declarationCompetence: candidate.competence,
            documentFileId: candidate.fileId,
            documentSha256: candidate.sha256 ?? `file:${candidate.fileId}`,
            declaredAt: candidate.archivedAt,
          },
        )
        if (result.collected) {
          collected += 1
          months += result.parsed?.months.length ?? 0
        } else {
          skipped += 1
        }
      } catch {
        skipped += 1
      }
    }
    return revenueCollectProtocoledResultSchema.parse({
      examined: candidates.length,
      collected,
      skipped,
      months,
    })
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
        // Correção humana do protocolo reavalia a prova correspondente e o
        // motivo de atenção, para não contaminar a calibração com `fail` obsoleto.
        const patch: Parameters<typeof updateDocumentFile>[2] = { protocolo: typed }
        if (file.evidence) {
          const provas = {
            ...file.evidence.provas,
            'protocol-official': 'pass' as const,
          }
          const applicable = file.evidence.applicable.includes('protocol-official')
            ? file.evidence.applicable
            : [...file.evidence.applicable, 'protocol-official' as const]
          const updated = buildRecognitionEvidence({
            templateId: file.evidence.templateId,
            provas,
            applicable,
            reasons: file.evidence.reasons.filter((reason) => !/protocolo oficial/i.test(reason)),
            engineVersion: file.evidence.engineVersion,
          })
          patch.evidenceJson = withAutoStatus(updated, Boolean(file.autoProtocolEligible))
          patch.evidenceStatus = 'present'
        }
        if (file.attentionReason === 'protocol-missing') patch.attentionReason = null
        file = fileEntrySchema.parse(updateDocumentFile(deps.db, file.id, patch))
      }
    }
    const { mandateId, autoProtocolEnabled } = pairGuardrails(deps, file)
    // Com opt-in ativo, o par exige mandato (MANDATE_REQUIRED); sem opt-in, o
    // protocolo segue como conferência humana. O ator da auditoria acompanha
    // o caminho efetivo, não apenas a elegibilidade da prévia.
    const enforceGuardrails =
      input.decision === 'register' &&
      file.autoProtocolEligible &&
      !file.attentionReason &&
      autoProtocolEnabled
    const result = registerProtocol(container.protocol, {
      fileId: input.fileId,
      decision: input.decision,
      competence: input.competence,
      targetFileId: input.targetFileId,
      enforceGuardrails,
      guardrails: {
        hasConflictingProtocol: false,
        mandateId,
        autoProtocolEnabled,
      },
      mandateId,
      actorType: enforceGuardrails ? 'system' : 'operator',
    })
    const shouldCanonicalize =
      input.decision === 'register' ||
      input.decision === 'replace' ||
      input.decision === 'complement'
    if (input.decision === 'replace' && result.replacedFileId) {
      // Substituir: retira SÓ o documento escolhido (superseded) da pasta
      // canônica para o novo ocupar o nome principal. Os demais protocolos da
      // competência (inclusive complementares) permanecem intactos.
      const settings = deps.getSettings()
      const prev = getDocumentFile(db, result.replacedFileId)
      if (settings.filesRoot && prev && isCanonicalRelativePath(prev.relativePath)) {
        try {
          const movedOld = await moveWithinRoot(
            settings.filesRoot.path,
            prev.relativePath,
            `.quarantine\\${prev.relativePath}`,
          )
          updateDocumentFile(db, prev.id, {
            relativePath: movedOld.relativePath,
            storedName: movedOld.storedName,
            status: 'quarantined',
          })
        } catch {
          // Melhor-esforço: se não conseguir mover o antigo, moveToCanonical usa sufixo (2).
        }
      }
    }
    const canonical = shouldCanonicalize ? await moveToCanonical(deps, result.file) : null
    const finalFile = canonical ?? result.file
    if (shouldCanonicalize) {
      // Tabela especÃ­fica de protocolos: guarda o local final (canÃ´nico ou pendente).
      try {
        recordProtocol(db, {
          fileId: result.file.id,
          clientId: result.file.clientId,
          obligationId: result.file.obligationId,
          competence: result.file.competence,
          dueDate: result.deliveryDueDate,
          deliveryId: result.deliveryId ?? null,
          relativePath: finalFile.relativePath,
          storedName: finalFile.storedName,
          sha256: result.file.sha256,
          origin: 'conference',
          canonicalized: Boolean(canonical),
          engineVersion: finalFile.evidence?.engineVersion ?? null,
        })
      } catch {
        // Registro Ã© melhor-esforÃ§o; o protocolo jÃ¡ foi confirmado.
      }
    }
    captureRecognitionOutcome(finalFile, 'accepted')
    if (shouldCanonicalize && !canonical && result.file.obligationId) {
      // Protocolou mas nÃ£o canonicalizou (lock/OneDrive/root): worker retoma sozinho.
      auditFile(deps, {
        type: 'file.canonical_pending',
        entity: 'file',
        entityId: result.file.id,
        clientId: result.file.clientId,
        obligationId: result.file.obligationId,
        competence: result.file.competence,
        resource: deps.container.resource(result.file.relativePath),
        sha256: result.file.sha256,
        outcome: 'failure',
        errorCode: 'CANONICAL_PENDING',
        correlationId: result.file.id,
        actorType: 'system',
      })
      scheduleCanonicalSweep(deps)
    }
    documentsChanged(deps, finalFile)
    deps.broadcast(IPC.events.filesChanged, undefined)
    if (result.deliveryId) deps.broadcast(IPC.events.notificationsChanged, undefined)
    return obligationsProtocolResultSchema.parse({
      file: finalFile,
      deliveryId: result.deliveryId ?? undefined,
      replacedFileId: result.replacedFileId ?? undefined,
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
          throw fileAppError('VALIDATION', 'Documento nÃ£o elegÃ­vel para protocolo')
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
          actorType: autoProtocolEnabled ? 'system' : 'operator',
        })
        const canonical = await moveToCanonical(deps, result.file)
        const finalBatch = canonical ?? result.file
        try {
          recordProtocol(db, {
            fileId: result.file.id,
            clientId: result.file.clientId,
            obligationId: result.file.obligationId,
            competence: result.file.competence,
            dueDate: result.deliveryDueDate,
            deliveryId: result.deliveryId ?? null,
            relativePath: finalBatch.relativePath,
            storedName: finalBatch.storedName,
            sha256: result.file.sha256,
            origin: 'batch',
            canonicalized: Boolean(canonical),
            engineVersion: finalBatch.evidence?.engineVersion ?? null,
          })
        } catch {
          // Registro Ã© melhor-esforÃ§o.
        }
        captureRecognitionOutcome(finalBatch, 'accepted')
        documentsChanged(deps, finalBatch)
        if (!canonical) scheduleCanonicalSweep(deps)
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
    if (done > 0) deps.broadcast(IPC.events.notificationsChanged, undefined)
    return obligationsProtocolBatchResultSchema.parse({ done, failed })
  })

  // Reconciliação da baixa: diagnóstico e auto-remediação sob demanda.
  handle(IPC.obligations.reconcile, deliveryReconcileSchema, (input) => {
    assertEnabled(deps)
    return deliveryReconcileReportSchema.parse(runDeliveryReconcile(deps, input ?? {}))
  })
  handle(IPC.obligations.reconcileStatus, null, () => {
    assertEnabled(deps)
    return lastDeliveryReconcile
  })

  // -------------------------------------------------------------------------
  // mandates:* â€” mandato e auto-protocol por par cliente/obligaÃ§Ã£o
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
  // files:purgePreview / files:purge â€” retenÃ§Ã£o auditÃ¡vel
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

  // Worker de arquivamento canÃ´nico: reconcilia protocolados fora de DEPARTAMENTOS.
  startCanonicalWorker(deps)
  // Reconciliação da baixa: confere e autorremedia inconsistências de entrega.
  startDeliveryReconciler(deps)
  // Sócio: migração de pasta retomável + espelhamento entre empresas.
  startPartnerMirrorWorker(deps)
}
