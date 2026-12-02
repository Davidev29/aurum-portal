import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { ArchivePreview, FileJobKind, JobStatus } from '../../../../shared/types'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { documentJobs, type DocumentJobRow } from '../schema'

export function mapDocumentJob(row: DocumentJobRow): JobStatus {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    kind: row.kind,
    clientId: row.clientId,
    obligationId: row.obligationId,
    templateId: row.templateId,
    sourcePath: row.sourcePath,
    sha256: row.sha256,
    status: row.status,
    attempts: row.attempts,
    leaseUntil: row.leaseUntil,
    lastErrorCode: row.lastErrorCode,
    preview: row.preview ?? null,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
  }
}

export interface CreateJobInput {
  idempotencyKey: string
  kind: FileJobKind
  clientId?: string | null
  obligationId?: string | null
  templateId?: string | null
  /** Relativo ao root/staging. */
  sourcePath: string
  sha256?: string | null
  preview?: ArchivePreview | null
  id?: string
}

/**
 * Submissão idempotente: mesma `idempotencyKey` devolve o job existente e
 * não cria segunda linha (F-10). Chave única no banco é a última linha de
 * defesa.
 */
export function createJob(db: AppDatabase, input: CreateJobInput): JobStatus {
  const existing = getJobByIdempotencyKey(db, input.idempotencyKey)
  if (existing) return existing
  const row: DocumentJobRow = {
    id: input.id ?? randomUUID(),
    idempotencyKey: input.idempotencyKey,
    kind: input.kind,
    clientId: input.clientId ?? null,
    obligationId: input.obligationId ?? null,
    templateId: input.templateId ?? null,
    sourcePath: input.sourcePath,
    sha256: input.sha256 ?? null,
    status: 'queued',
    attempts: 0,
    leaseUntil: null,
    lastErrorCode: null,
    preview: input.preview ?? null,
    createdAt: new Date().toISOString(),
    finishedAt: null,
  }
  try {
    db.insert(documentJobs).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      const raced = getJobByIdempotencyKey(db, input.idempotencyKey)
      if (raced) return raced
    }
    throw error
  }
  return mapDocumentJob(row)
}

export function getJob(db: AppDatabase, id: string): JobStatus | null {
  const row = db.select().from(documentJobs).where(eq(documentJobs.id, id)).get()
  return row ? mapDocumentJob(row) : null
}

export function getJobByIdempotencyKey(db: AppDatabase, key: string): JobStatus | null {
  const row = db.select().from(documentJobs).where(eq(documentJobs.idempotencyKey, key)).get()
  return row ? mapDocumentJob(row) : null
}

export function listJobs(
  db: AppDatabase,
  filter: { status?: JobStatus['status']; clientId?: string; limit?: number } = {},
): JobStatus[] {
  const conditions = []
  if (filter.status) conditions.push(eq(documentJobs.status, filter.status))
  if (filter.clientId) conditions.push(eq(documentJobs.clientId, filter.clientId))
  return db
    .select()
    .from(documentJobs)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(documentJobs.createdAt))
    .limit(Math.min(Math.max(filter.limit ?? 100, 1), 500))
    .all()
    .map(mapDocumentJob)
}

export function setJobPreview(db: AppDatabase, id: string, preview: ArchivePreview): JobStatus {
  db.update(documentJobs).set({ preview }).where(eq(documentJobs.id, id)).run()
  return requireJob(db, id)
}

/** lease exclusivo: apenas um worker consegue passar de queued/failed → running. */
export function acquireJob(
  db: AppDatabase,
  id: string,
  options: { leaseMs: number; now?: string } = { leaseMs: 60_000 },
): JobStatus | null {
  const now = options.now ?? new Date().toISOString()
  const leaseUntil = new Date(Date.parse(now) + options.leaseMs).toISOString()
  const rows = db
    .update(documentJobs)
    .set({ status: 'running', leaseUntil, attempts: sql`${documentJobs.attempts} + 1` })
    .where(
      and(
        eq(documentJobs.id, id),
        inArray(documentJobs.status, ['queued', 'failed']),
        or(isNull(documentJobs.leaseUntil), lte(documentJobs.leaseUntil, now)),
      ),
    )
    .returning()
    .all()
  return rows[0] ? mapDocumentJob(rows[0]) : null
}

export function completeJob(db: AppDatabase, id: string): JobStatus {
  db.update(documentJobs)
    .set({ status: 'done', finishedAt: new Date().toISOString(), leaseUntil: null })
    .where(eq(documentJobs.id, id))
    .run()
  return requireJob(db, id)
}

export function failJob(
  db: AppDatabase,
  id: string,
  errorCode: string,
  options: { dead?: boolean } = {},
): JobStatus {
  const current = requireJob(db, id)
  const dead = options.dead ?? current.attempts >= 3
  db.update(documentJobs)
    .set({
      status: dead ? 'dead' : 'failed',
      lastErrorCode: errorCode,
      leaseUntil: null,
      finishedAt: dead ? new Date().toISOString() : null,
    })
    .where(eq(documentJobs.id, id))
    .run()
  return requireJob(db, id)
}

export function retryJob(db: AppDatabase, id: string): JobStatus {
  const current = requireJob(db, id)
  if (current.status === 'running') {
    throw new AppError('CONFLICT', 'Job em execução não pode ser reiniciado')
  }
  db.update(documentJobs)
    .set({ status: 'queued', leaseUntil: null, lastErrorCode: null, finishedAt: null })
    .where(eq(documentJobs.id, id))
    .run()
  return requireJob(db, id)
}

/**
 * Rearma um job cujo arquivo anterior foi excluído/quarentenado ou cujo
 * staging mudou, mantendo a mesma chave de idempotência sem violar UNIQUE.
 */
export function reopenJob(
  db: AppDatabase,
  id: string,
  patch: { sourcePath: string; preview: ArchivePreview },
): JobStatus {
  db.update(documentJobs)
    .set({
      sourcePath: patch.sourcePath,
      preview: patch.preview,
      status: 'queued',
      attempts: 0,
      leaseUntil: null,
      lastErrorCode: null,
      finishedAt: null,
    })
    .where(eq(documentJobs.id, id))
    .run()
  return requireJob(db, id)
}

/** Cancelamento nunca apaga o job — a trilha permanece observável. */
export function cancelJob(db: AppDatabase, id: string): JobStatus {
  const current = requireJob(db, id)
  if (current.status === 'done' || current.status === 'dead') {
    throw new AppError('CONFLICT', 'Job já finalizado')
  }
  db.update(documentJobs)
    .set({
      status: 'dead',
      lastErrorCode: 'CANCELLED',
      leaseUntil: null,
      finishedAt: new Date().toISOString(),
    })
    .where(eq(documentJobs.id, id))
    .run()
  return requireJob(db, id)
}

/** Reconquista de jobs abandonados por worker que morreu sem release. */
export function releaseStaleLeases(db: AppDatabase, now = new Date().toISOString()): number {
  return db
    .update(documentJobs)
    .set({ status: 'queued', leaseUntil: null })
    .where(and(eq(documentJobs.status, 'running'), lte(documentJobs.leaseUntil, now)))
    .returning({ id: documentJobs.id })
    .all().length
}

export function isJobTerminal(status: JobStatus['status']): boolean {
  return status === 'done' || status === 'dead'
}

function requireJob(db: AppDatabase, id: string): JobStatus {
  const job = getJob(db, id)
  if (!job) throw new AppError('NOT_FOUND', 'Job não encontrado')
  return job
}
