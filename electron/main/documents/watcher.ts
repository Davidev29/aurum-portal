import { promises as fs } from 'node:fs'
import path from 'node:path'
import { watch, type ChokidarOptions } from 'chokidar'
import type { AppSettings, FilesWatcherDetectedEvent } from '../../../shared/types'
import { cancelJob, createJob, getJobByIdempotencyKey } from '../db/repositories/document-jobs'
import type { AppDatabase } from '../db/database'
import { fileAppError } from '../errors'
import type { FileAuditEventInput } from '../files/audit'
import { assertSafeRelativePath, sha256Hex } from '../files/storage'
import { isInternalStoragePath } from '../files/system-folders'

/** Adaptador chokidar: SÓ enfileira — nunca chama extração e nunca apaga a origem. */
export interface DocumentWatcherDeps {
  db: AppDatabase
  getSettings: () => Pick<AppSettings, 'filesModuleEnabled' | 'filesRoot' | 'filesMaxBytes'>
  resource: (relativePath: string) => string
  audit: (event: FileAuditEventInput) => void
  broadcast?: (channel: string, payload?: unknown) => void
  /** Seam para testes — o padrão é o chokidar@5. */
  watch?: DocumentWatchFactory
  hash?: (absolutePath: string, maxBytes: number) => Promise<string>
  dedupeWindowMs?: number
  now?: () => string
}

export interface WatchStatsLike {
  size?: number
  mtimeMs?: number
}

export interface DocumentWatcherLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  close(): Promise<void>
}

export type ChokidarOptionsLike = ChokidarOptions
export type DocumentWatchFactory = (
  rootPath: string,
  options: ChokidarOptions,
) => DocumentWatcherLike

const DEFAULT_DEDUPE_WINDOW_MS = 2000

function toRelative(rootPath: string, absolutePath: string): string | null {
  const relative = path.win32.relative(
    path.win32.resolve(rootPath),
    path.win32.resolve(absolutePath),
  )
  if (!relative || relative.startsWith('..') || path.win32.isAbsolute(relative)) return null
  const normalized = relative.split('/').join('\\')
  if (isInternalStoragePath(normalized)) return null
  try {
    return assertSafeRelativePath(normalized)
  } catch {
    return null
  }
}

function isInternalStorageAbsolute(rootPath: string, absolutePath: string): boolean {
  const relative = path.win32.relative(
    path.win32.resolve(rootPath),
    path.win32.resolve(absolutePath),
  )
  if (!relative || relative.startsWith('..') || path.win32.isAbsolute(relative)) return false
  return isInternalStoragePath(relative)
}

function isWithinWindow(nowMs: number, at: number, windowMs: number): boolean {
  return nowMs - at >= 0 && nowMs - at < windowMs
}

/**
 * Inicia o watcher da raiz validada. Com `filesModuleEnabled:false` não cria
 * nenhum watcher e devolve uma função de limpeza no-op (D18 / F-18).
 */
export function startDocumentWatcher(deps: DocumentWatcherDeps): () => void {
  const settings = deps.getSettings()
  if (!settings.filesModuleEnabled || !settings.filesRoot) return () => undefined

  const rootPath = settings.filesRoot.path
  const rootId = settings.filesRoot.rootId
  const windowMs = deps.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS
  const seen = new Map<
    string,
    { fingerprint: string; at: number; timer: ReturnType<typeof setTimeout> }
  >()
  const recentKeys = new Map<string, number>()
  const keysByPath = new Map<string, string>()
  const announced = new Set<string>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let closed = false

  const factory: DocumentWatchFactory =
    deps.watch ??
    ((root: string, options: ChokidarOptions) =>
      watch(root, options) as unknown as DocumentWatcherLike)

  const watcher = factory(rootPath, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 200 },
    ignored: (candidatePath: string) => {
      const relative = path.win32.relative(
        path.win32.resolve(rootPath),
        path.win32.resolve(candidatePath),
      )
      if (!relative || relative.startsWith('..') || path.win32.isAbsolute(relative)) return false
      return isInternalStoragePath(relative)
    },
    persistent: true,
  })

  const currentSettings = () => deps.getSettings()
  const hashOf: (absolutePath: string, maxBytes: number) => Promise<string> =
    deps.hash ??
    (async (absolutePath, maxBytes) => {
      const bytes = await fs.readFile(absolutePath)
      try {
        if (bytes.length > maxBytes) {
          throw fileAppError('FILE_TOO_LARGE', 'Arquivo excede o limite permitido')
        }
        return sha256Hex(bytes)
      } finally {
        bytes.fill(0)
      }
    })

  const audit = (
    type: 'file.detected' | 'file.removed',
    entityId: string,
    relativePath: string,
    outcome: 'success' | 'failure' | 'denied',
    errorCode?: 'OUTSIDE_ROOT' | 'FILE_TOO_LARGE',
    sha256?: string,
  ) => {
    deps.audit({
      type,
      entity: 'file',
      entityId,
      clientId: null,
      obligationId: null,
      templateId: null,
      competence: null,
      resource: deps.resource(relativePath),
      sha256: sha256 ?? null,
      outcome,
      errorCode: errorCode ?? null,
      correlationId: sha256Hex(entityId).slice(0, 32),
      actorType: 'system',
    })
  }

  const handleDetected = async (absolutePath: string, stats?: WatchStatsLike) => {
    if (closed || !currentSettings().filesModuleEnabled || !currentSettings().filesRoot) return
    if (isInternalStorageAbsolute(rootPath, absolutePath)) return
    const relativePath = toRelative(rootPath, absolutePath)
    if (!relativePath) {
      audit('file.detected', 'outside-root', 'outside-root', 'denied', 'OUTSIDE_ROOT')
      return
    }
    const maxBytes = currentSettings().filesMaxBytes
    const size = stats?.size ?? null
    if (size !== null && size > maxBytes) {
      audit(
        'file.detected',
        sha256Hex(relativePath).slice(0, 32),
        relativePath,
        'denied',
        'FILE_TOO_LARGE',
      )
      return
    }
    let sha256: string
    try {
      sha256 = await hashOf(absolutePath, maxBytes)
    } catch {
      audit(
        'file.detected',
        sha256Hex(relativePath).slice(0, 32),
        relativePath,
        'denied',
        'FILE_TOO_LARGE',
      )
      return
    }
    const lowerPath = relativePath.toLowerCase()
    const fingerprint = `${lowerPath}|${size ?? 'n'}|${stats?.mtimeMs ?? 'n'}|${sha256}`
    const nowMs = deps.now ? Date.parse(deps.now()) : Date.now()
    const previous = seen.get(lowerPath)
    if (
      previous &&
      isWithinWindow(nowMs, previous.at, windowMs) &&
      previous.fingerprint === fingerprint
    ) {
      return
    }
    if (previous) clearTimeout(previous.timer)
    const timer = setTimeout(() => seen.delete(lowerPath), windowMs)
    timer.unref?.()
    timers.add(timer)
    seen.set(lowerPath, { fingerprint, at: nowMs, timer })

    // `add` e `change` com o mesmo conteúdo convergem para a mesma chave —
    // mesmo que os stats mudem (ex.: add sem stats, change com stats).
    const idempotencyKey = `watcher|${rootId}|${sha256}|${lowerPath}`
    const keyAt = recentKeys.get(idempotencyKey)
    if (keyAt !== undefined && isWithinWindow(nowMs, keyAt, windowMs)) return
    recentKeys.set(idempotencyKey, nowMs)
    const keyTimer = setTimeout(() => recentKeys.delete(idempotencyKey), windowMs)
    keyTimer.unref?.()
    timers.add(keyTimer)
    keysByPath.set(lowerPath, idempotencyKey)
    const job = createJob(deps.db, {
      idempotencyKey,
      kind: 'extract',
      sourcePath: relativePath,
      sha256,
    })
    audit('file.detected', job.id, relativePath, 'success', undefined, sha256)
    if (!announced.has(job.id)) {
      announced.add(job.id)
      const event: FilesWatcherDetectedEvent = {
        relativePath,
        clientId: job.clientId,
        sizeBytes: size,
      }
      deps.broadcast?.('files:watcherDetected', event)
      deps.broadcast?.('files:progress', { jobId: job.id, stage: 'queued' })
    }
  }

  const handleRemoved = (absolutePath: string) => {
    if (closed || !currentSettings().filesModuleEnabled || !currentSettings().filesRoot) return
    const relativePath = toRelative(rootPath, absolutePath)
    if (!relativePath) return
    const lowerPath = relativePath.toLowerCase()
    const key = keysByPath.get(lowerPath)
    keysByPath.delete(lowerPath)
    const job = key ? getJobByIdempotencyKey(deps.db, key) : null
    if (job?.status === 'queued') cancelJob(deps.db, job.id)
    // Nunca `unlink`: a origem permanece intacta (F-09).
    audit('file.removed', job?.id ?? sha256Hex(lowerPath).slice(0, 32), relativePath, 'success')
    deps.broadcast?.('files:changed', undefined)
  }

  watcher.on('add', (raw: unknown) => {
    void handleDetected(String(raw), {}).catch(() => undefined)
  })
  watcher.on('change', (raw: unknown, stats: unknown) => {
    void handleDetected(String(raw), (stats ?? undefined) as WatchStatsLike | undefined).catch(
      () => undefined,
    )
  })
  watcher.on('unlink', (raw: unknown) => {
    try {
      handleRemoved(String(raw))
    } catch {
      // Falha fechada: nenhuma mutação na origem.
    }
  })

  return () => {
    if (closed) return
    closed = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    seen.clear()
    recentKeys.clear()
    keysByPath.clear()
    void watcher.close().catch(() => undefined)
  }
}
