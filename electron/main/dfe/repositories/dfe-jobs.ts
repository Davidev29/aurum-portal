import { and, asc, eq, inArray, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeJobs } from '../../db/schema'
import type { DfeJobRow } from '../../db/schema'

export type DfeJobType = 'pdf' | 'ciencia' | 'confirmacao' | 'completude_chave' | 'integridade'

export interface DfeJob {
  id: string
  jobType: string
  companyId: string
  cnpj: string | null
  service: string
  ambiente: string
  chaveAcesso: string | null
  dfeDocumentId: string | null
  dedupeKey: string
  priority: number
  status: string
  attempts: number
  maxAttempts: number
  nextRunAt: string
  leaseExpiresAt: string | null
  claimedBy: string | null
  lastErrorCode: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

function map(row: DfeJobRow): DfeJob {
  return {
    id: row.id,
    jobType: row.jobType,
    companyId: row.companyId,
    cnpj: row.cnpj,
    service: row.service,
    ambiente: row.ambiente,
    chaveAcesso: row.chaveAcesso,
    dfeDocumentId: row.dfeDocumentId,
    dedupeKey: row.dedupeKey,
    priority: row.priority,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    nextRunAt: row.nextRunAt,
    leaseExpiresAt: row.leaseExpiresAt,
    claimedBy: row.claimedBy,
    lastErrorCode: row.lastErrorCode,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
  }
}

export interface EnqueueJobInput {
  jobType: DfeJobType | string
  companyId: string
  dedupeKey: string
  cnpj?: string | null
  service?: string
  ambiente?: string
  chaveAcesso?: string | null
  dfeDocumentId?: string | null
  priority?: number
  maxAttempts?: number
  nextRunAt?: string
  /** Reabre job `done`/`dead` com a mesma chave (ex.: novo layout de PDF). */
  reopenTerminal?: boolean
}

const nowIso = (at?: Date | string) =>
  at === undefined ? new Date().toISOString() : at instanceof Date ? at.toISOString() : at

export function getByDedupeKey(db: AppDatabase, dedupeKey: string): DfeJob | null {
  const row = db.select().from(dfeJobs).where(eq(dfeJobs.dedupeKey, dedupeKey)).get()
  return row ? map(row) : null
}

export function enqueue(db: AppDatabase, input: EnqueueJobInput): DfeJob {
  const now = nowIso()
  const id = randomUUID()
  // Insert-first: o caso comum (chave nova) é 1 única escrita com RETURNING.
  const inserted = db
    .insert(dfeJobs)
    .values({
      id,
      jobType: input.jobType,
      companyId: input.companyId,
      cnpj: input.cnpj ?? null,
      service: input.service ?? 'nfe',
      ambiente: input.ambiente ?? 'producao',
      chaveAcesso: input.chaveAcesso ?? null,
      dfeDocumentId: input.dfeDocumentId ?? null,
      dedupeKey: input.dedupeKey,
      priority: input.priority ?? 100,
      status: 'pending',
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 5,
      nextRunAt: input.nextRunAt ?? now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning()
    .get()
  if (inserted) return map(inserted)

  const existing = getByDedupeKey(db, input.dedupeKey)
  if (!existing) throw new Error('dfe_jobs insert failed')
  const terminal = ['done', 'dead', 'cancelled'].includes(existing.status)
  if (terminal && input.reopenTerminal) {
    db.update(dfeJobs)
      .set({
        status: 'pending',
        attempts: 0,
        nextRunAt: input.nextRunAt ?? now,
        leaseExpiresAt: null,
        claimedBy: null,
        lastErrorCode: null,
        lastError: null,
        completedAt: null,
        updatedAt: now,
      })
      .where(eq(dfeJobs.id, existing.id))
      .run()
    const reopened = getByDedupeKey(db, input.dedupeKey)
    if (reopened) return reopened
  }
  return existing
}

export interface ClaimDueOptions {
  jobTypes: Array<DfeJobType | string>
  limit: number
  companyId?: string | null
  now?: Date | string
  claimedBy?: string
  leaseMs?: number
}

/**
 * Reivindica jobs vencidos (`pending`/`retry`), recuperando leases expirados
 * de execuções mortas. Incrementa `attempts` na reivindicação.
 */
export function claimDue(db: AppDatabase, options: ClaimDueOptions): DfeJob[] {
  const now = nowIso(options.now)
  const limit = Math.min(Math.max(Math.round(options.limit), 1), 5000)
  const conditions = [
    inArray(dfeJobs.jobType, options.jobTypes),
    or(
      and(inArray(dfeJobs.status, ['pending', 'retry']), sql`${dfeJobs.nextRunAt} <= ${now}`),
      and(
        eq(dfeJobs.status, 'running'),
        sql`${dfeJobs.leaseExpiresAt} IS NOT NULL AND ${dfeJobs.leaseExpiresAt} < ${now}`,
      ),
    )!,
  ]
  if (options.companyId) conditions.push(eq(dfeJobs.companyId, options.companyId))

  const rows = db
    .select()
    .from(dfeJobs)
    .where(and(...conditions))
    .orderBy(asc(dfeJobs.priority), asc(dfeJobs.createdAt))
    .limit(limit)
    .all()

  const leaseExpiresAt = new Date(
    new Date(now).getTime() + (options.leaseMs ?? 10 * 60_000),
  ).toISOString()
  const claimed: DfeJob[] = []
  for (const row of rows) {
    db.update(dfeJobs)
      .set({
        status: 'running',
        attempts: row.attempts + 1,
        leaseExpiresAt,
        claimedBy: options.claimedBy ?? 'dfe-worker',
        updatedAt: now,
      })
      .where(eq(dfeJobs.id, row.id))
      .run()
    const updated = db.select().from(dfeJobs).where(eq(dfeJobs.id, row.id)).get()
    if (updated) claimed.push(map(updated))
  }
  return claimed
}

export function complete(db: AppDatabase, jobId: string): void {
  const now = nowIso()
  db.update(dfeJobs)
    .set({
      status: 'done',
      completedAt: now,
      leaseExpiresAt: null,
      claimedBy: null,
      lastErrorCode: null,
      lastError: null,
      updatedAt: now,
    })
    .where(eq(dfeJobs.id, jobId))
    .run()
}

export function completeByDedupeKey(db: AppDatabase, dedupeKey: string): boolean {
  const job = getByDedupeKey(db, dedupeKey)
  if (!job || job.status === 'done') return false
  complete(db, job.id)
  return true
}

export interface FailJobOptions {
  code: string
  message: string
  retryDelayMs?: number
  now?: Date | string
}

/** Marca retry com backoff ou `dead` ao atingir `maxAttempts`. */
export function fail(db: AppDatabase, jobId: string, options: FailJobOptions): DfeJob | null {
  const row = db.select().from(dfeJobs).where(eq(dfeJobs.id, jobId)).get()
  if (!row) return null
  const nowDate = options.now instanceof Date ? options.now : new Date(nowIso(options.now))
  const dead = row.attempts >= row.maxAttempts
  const nextRunAt = new Date(nowDate.getTime() + (options.retryDelayMs ?? 60_000)).toISOString()
  db.update(dfeJobs)
    .set({
      status: dead ? 'dead' : 'retry',
      nextRunAt,
      leaseExpiresAt: null,
      claimedBy: null,
      lastErrorCode: options.code.slice(0, 100),
      lastError: options.message.slice(0, 1000),
      completedAt: dead ? nowDate.toISOString() : row.completedAt,
      updatedAt: nowDate.toISOString(),
    })
    .where(eq(dfeJobs.id, jobId))
    .run()
  const updated = db.select().from(dfeJobs).where(eq(dfeJobs.id, jobId)).get()
  return updated ? map(updated) : null
}

/**
 * Registra uma falha observada por um caminho que **não** reivindica o job
 * (ex.: varredura de ciência): incrementa tentativas e mata após o teto,
 * mantendo o erro visível em vez de repetir em silêncio para sempre.
 */
export function recordFailureByDedupeKey(
  db: AppDatabase,
  dedupeKey: string,
  options: { code: string; message: string; deadAfter?: number },
): void {
  const job = getByDedupeKey(db, dedupeKey)
  if (!job || job.status === 'done' || job.status === 'dead') return
  const attempts = job.attempts + 1
  const dead = attempts >= (options.deadAfter ?? job.maxAttempts)
  const now = nowIso()
  db.update(dfeJobs)
    .set({
      status: dead ? 'dead' : 'retry',
      attempts,
      lastErrorCode: options.code.slice(0, 100),
      lastError: options.message.slice(0, 1000),
      leaseExpiresAt: null,
      claimedBy: null,
      completedAt: dead ? now : job.completedAt,
      updatedAt: now,
    })
    .where(eq(dfeJobs.id, job.id))
    .run()
}

export interface DfeJobCounts {
  pending: number
  running: number
  retry: number
  done: number
  dead: number
  pdfPending: number
}

export function counts(db: AppDatabase, companyId?: string | null): DfeJobCounts {
  const where = companyId ? eq(dfeJobs.companyId, companyId) : sql`1 = 1`
  const rows = db
    .select({ status: dfeJobs.status, n: sql<number>`count(*)` })
    .from(dfeJobs)
    .where(where)
    .groupBy(dfeJobs.status)
    .all()
  const byStatus = new Map(rows.map((r) => [r.status, Number(r.n)]))
  const pdfRows = db
    .select({ status: dfeJobs.status, n: sql<number>`count(*)` })
    .from(dfeJobs)
    .where(
      and(
        eq(dfeJobs.jobType, 'pdf'),
        inArray(dfeJobs.status, ['pending', 'retry', 'running']),
        ...(companyId ? [eq(dfeJobs.companyId, companyId)] : []),
      ),
    )
    .groupBy(dfeJobs.status)
    .all()
  return {
    pending: byStatus.get('pending') ?? 0,
    running: byStatus.get('running') ?? 0,
    retry: byStatus.get('retry') ?? 0,
    done: byStatus.get('done') ?? 0,
    dead: byStatus.get('dead') ?? 0,
    pdfPending: pdfRows.reduce((sum, r) => sum + Number(r.n), 0),
  }
}

/** Chaves de dedupe canônicas dos jobs derivados de documento. */
export const pdfJobDedupeKey = (companyId: string, chaveAcesso: string, layout: string) =>
  `pdf:${companyId}:${chaveAcesso}:${layout}`

export const cienciaJobDedupeKey = (companyId: string, chaveAcesso: string, tpEvento: string) =>
  `ciencia:${companyId}:${chaveAcesso}:${tpEvento}`

export const completudeJobDedupeKey = (companyId: string, chaveAcesso: string) =>
  `completude:${companyId}:${chaveAcesso}`
