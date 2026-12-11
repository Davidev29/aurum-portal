import { promises as fs } from 'node:fs'
import { eq } from 'drizzle-orm'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import {
  getDocumentFile,
  listDocumentFiles,
  updateDocumentFile,
} from '../db/repositories/document-files'
import { documentFiles } from '../db/schema'
import type { FileAuditEventInput } from './audit'
import { planPurge, type PurgeCandidate, type PurgePlan } from './retention'
import { resolveVerified } from './storage'

export interface PurgeDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  /** HMAC do caminho — basename/path nunca entram na auditoria. */
  resource: (relativePath: string) => string
  audit: (event: FileAuditEventInput) => void
  broadcast?: (channel: string, payload?: unknown) => void
  now?: () => string
  /** Seam de I/O; padrão: `fs.unlink` no caminho já verificado. */
  unlink?: (absolutePath: string) => Promise<void>
}

export interface PurgeResult {
  documentsPurged: number
  metadataPurged: number
  skipped: number
  plan: PurgePlan
}

const PAGE_SIZE = 200
const MAX_PAGES = 500

/** Lista todas as linhas com cursor estável (o repositório limita a 200). */
function allCandidates(db: AppDatabase): PurgeCandidate[] {
  const rows: PurgeCandidate[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = listDocumentFiles(db, { limit: PAGE_SIZE, cursor })
    rows.push(
      ...batch.items.map((item) => ({
        id: item.id,
        clientId: item.clientId,
        obligationId: item.obligationId,
        status: item.status,
        protocolStatus: item.protocolStatus,
        archivedAt: item.archivedAt,
        createdAt: item.createdAt,
      })),
    )
    if (!batch.nextCursor || batch.nextCursor === cursor) break
    cursor = batch.nextCursor
  }
  return rows
}

/** Prévia pura: nunca apaga nada (A1/retention.planPurge). */
export function buildPurgePlan(deps: PurgeDeps): PurgePlan {
  const settings = deps.getSettings()
  return planPurge(
    allCandidates(deps.db),
    {
      filesRetentionDays: settings.filesRetentionDays,
      filesMetadataRetentionDays: settings.filesMetadataRetentionDays,
    },
    deps.now ? new Date(deps.now()) : new Date(),
  )
}

/**
 * Variante cooperativa para o agendador: mesma varredura paginada, mas cede
 * o event loop entre páginas (a síncrona pode carregar até 100 mil linhas de
 * uma vez no processo principal). Usada só pelo `startPurgeScheduler`.
 */
export async function buildPurgePlanCooperative(deps: PurgeDeps): Promise<PurgePlan> {
  const settings = deps.getSettings()
  const rows: PurgeCandidate[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = listDocumentFiles(deps.db, { limit: PAGE_SIZE, cursor })
    rows.push(
      ...batch.items.map((item) => ({
        id: item.id,
        clientId: item.clientId,
        obligationId: item.obligationId,
        status: item.status,
        protocolStatus: item.protocolStatus,
        archivedAt: item.archivedAt,
        createdAt: item.createdAt,
      })),
    )
    if (!batch.nextCursor || batch.nextCursor === cursor) break
    cursor = batch.nextCursor
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return planPurge(
    rows,
    {
      filesRetentionDays: settings.filesRetentionDays,
      filesMetadataRetentionDays: settings.filesMetadataRetentionDays,
    },
    deps.now ? new Date(deps.now()) : new Date(),
  )
}

function auditPurged(deps: PurgeDeps, fileId: string, relativePath: string): void {
  const file = getDocumentFile(deps.db, fileId)
  deps.audit({
    type: 'file.purged',
    entity: 'file',
    entityId: fileId,
    clientId: file?.clientId ?? null,
    obligationId: file?.obligationId ?? null,
    competence: file?.competence ?? null,
    resource: deps.resource(relativePath),
    sha256: null,
    outcome: 'success',
    errorCode: null,
    correlationId: fileId,
    actorType: 'system',
  })
}

/**
 * Executa SOMENTE os candidatos do plano:
 * - `documents`: valida containment/reparse e faz `unlink` do original;
 * - `metadata`: remove a linha de metadados (nunca toca o disco);
 * - `keep`: intocável.
 * Chamadas repetidas são no-op porque o plano exclui `status:'deleted'`.
 */
export async function executePurgePlan(deps: PurgeDeps, plan: PurgePlan): Promise<PurgeResult> {
  const settings = deps.getSettings()
  const root = settings.filesRoot
  const unlink = deps.unlink ?? fs.unlink
  let documentsPurged = 0
  let metadataPurged = 0
  let skipped = 0

  let docIndex = 0
  for (const entry of plan.documents) {
    // Cede o loop a cada 25 documentos: planos grandes não prendem o IPC.
    if ((docIndex += 1) % 25 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
    const file = getDocumentFile(deps.db, entry.fileId)
    if (!file || !root || file.status === 'deleted') {
      skipped += 1
      continue
    }
    try {
      const absolute = await resolveVerified(root.path, file.relativePath)
      await unlink(absolute)
      updateDocumentFile(deps.db, entry.fileId, { status: 'deleted' })
      auditPurged(deps, entry.fileId, file.relativePath)
      documentsPurged += 1
    } catch {
      // Falha fechada: jamais apaga fora do root, jamais remove o metadata.
      skipped += 1
    }
  }

  let metaIndex = 0
  for (const entry of plan.metadata) {
    if ((metaIndex += 1) % 25 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
    const file = getDocumentFile(deps.db, entry.fileId)
    if (!file) {
      skipped += 1
      continue
    }
    auditPurged(deps, entry.fileId, file.relativePath)
    deps.db.delete(documentFiles).where(eq(documentFiles.id, entry.fileId)).run()
    metadataPurged += 1
  }

  if (documentsPurged > 0 || metadataPurged > 0) {
    deps.broadcast?.('files:changed', undefined)
  }
  return { documentsPurged, metadataPurged, skipped, plan }
}

export interface PurgeSchedulerDeps extends PurgeDeps {
  onError?: (error: unknown) => void
}

export interface PurgeSchedulerOptions {
  /** Primeira varredura (padrão: 1 min). */
  firstDelayMs?: number
  /** Intervalo diário (padrão: 24 h). */
  intervalMs?: number
  /** Seams de timer para testes determinísticos. */
  schedule?: (fn: () => void, delayMs: number) => () => void
  scheduleRecurring?: (fn: () => void, intervalMs: number) => () => void
}

const DAY_MS = 86_400_000

/**
 * Varredura diária de retenção. `unref()` nos timers para não prender o
 * processo; `stop()` é idempotente. Flag desligada ⇒ nenhuma execução.
 */
export function startPurgeScheduler(
  deps: PurgeSchedulerDeps,
  options: PurgeSchedulerOptions = {},
): () => void {
  let stopped = false
  const run = async (): Promise<void> => {
    if (stopped || deps.getSettings().filesModuleEnabled !== true) return
    try {
      const plan = await buildPurgePlanCooperative(deps)
      if (plan.documents.length === 0 && plan.metadata.length === 0) return
      await executePurgePlan(deps, plan)
    } catch (error) {
      deps.onError?.(error)
    }
  }
  const schedule =
    options.schedule ??
    ((fn: () => void, delayMs: number) => {
      const timer = setTimeout(fn, delayMs)
      timer.unref?.()
      return () => clearTimeout(timer)
    })
  const scheduleRecurring =
    options.scheduleRecurring ??
    ((fn: () => void, intervalMs: number) => {
      const timer = setInterval(fn, intervalMs)
      timer.unref?.()
      return () => clearInterval(timer)
    })
  const cancelFirst = schedule(() => void run(), options.firstDelayMs ?? 60_000)
  const cancelDaily = scheduleRecurring(() => void run(), options.intervalMs ?? DAY_MS)
  return () => {
    if (stopped) return
    stopped = true
    cancelFirst()
    cancelDaily()
  }
}
