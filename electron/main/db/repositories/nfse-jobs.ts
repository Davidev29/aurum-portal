import { randomUUID } from 'node:crypto'
import { eq, and, inArray, isNull, lte, desc, sql, or } from 'drizzle-orm'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { nfseJobs, type NfseJobRow } from '../schema'

export interface NfseJob {
  id: string
  idempotencyKey: string
  clientId: string
  kind: string
  status: string
  attempts: number
  leaseUntil: string | null
  payloadHash: string | null
  leiauteVersion: string | null
  payloadJson: Record<string, unknown> | null
  resultJson: Record<string, unknown> | null
  error: string | null
  createdAt: string
  updatedAt: string
}

export interface CreateNfseJobInput {
  idempotencyKey: string
  clientId: string
  kind: string
  payloadHash?: string | null
  leiauteVersion?: string | null
  payloadJson?: Record<string, unknown> | null
}

function mapJob(row: NfseJobRow): NfseJob {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    clientId: row.clientId,
    kind: row.kind,
    status: row.status,
    attempts: row.attempts,
    leaseUntil: row.leaseUntil ?? null,
    payloadHash: row.payloadHash ?? null,
    leiauteVersion: row.leiauteVersion ?? null,
    payloadJson: (row.payloadJson as Record<string, unknown> | null) ?? null,
    resultJson: (row.resultJson as Record<string, unknown> | null) ?? null,
    error: row.error ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function create(db: AppDatabase, input: CreateNfseJobInput): NfseJob {
  if (!input.idempotencyKey) throw new AppError('VALIDATION', 'idempotencyKey obrigatorio')
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.kind) throw new AppError('VALIDATION', 'kind obrigatorio')
  const existing = getByIdempotencyKey(db, input.idempotencyKey)
  if (existing) return existing
  const now = new Date().toISOString()
  const row: NfseJobRow = {
    id: randomUUID(),
    idempotencyKey: input.idempotencyKey,
    clientId: input.clientId,
    kind: input.kind,
    status: 'queued',
    attempts: 0,
    leaseUntil: null,
    payloadHash: input.payloadHash ?? null,
    leiauteVersion: input.leiauteVersion ?? null,
    payloadJson: input.payloadJson ?? null,
    resultJson: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(nfseJobs).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      const raced = getByIdempotencyKey(db, input.idempotencyKey)
      if (raced) return raced
    }
    throw error
  }
  return mapJob(row)
}

export function get(db: AppDatabase, id: string): NfseJob | null {
  const row = db.select().from(nfseJobs).where(eq(nfseJobs.id, id)).get()
  return row ? mapJob(row) : null
}

export function getByIdempotencyKey(db: AppDatabase, key: string): NfseJob | null {
  const row = db.select().from(nfseJobs).where(eq(nfseJobs.idempotencyKey, key)).get()
  return row ? mapJob(row) : null
}

export function list(
  db: AppDatabase,
  filter: { status?: string; clientId?: string; limit?: number } = {},
): NfseJob[] {
  const conditions = []
  if (filter.status) conditions.push(eq(nfseJobs.status, filter.status))
  if (filter.clientId) conditions.push(eq(nfseJobs.clientId, filter.clientId))
  return db
    .select()
    .from(nfseJobs)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(nfseJobs.createdAt))
    .limit(Math.min(Math.max(filter.limit ?? 100, 1), 500))
    .all()
    .map(mapJob)
}

export function acquire(
  db: AppDatabase,
  id: string,
  options: { leaseMs?: number; now?: string } = {},
): NfseJob | null {
  const now = options.now ?? new Date().toISOString()
  const leaseMs = options.leaseMs ?? 60_000
  const leaseUntil = new Date(Date.parse(now) + leaseMs).toISOString()
  const rows = db
    .update(nfseJobs)
    .set({ status: 'running', leaseUntil, attempts: sql`${nfseJobs.attempts} + 1`, updatedAt: now })
    .where(
      and(
        eq(nfseJobs.id, id),
        inArray(nfseJobs.status, ['queued', 'failed']),
        or(isNull(nfseJobs.leaseUntil), lte(nfseJobs.leaseUntil, now)),
      ),
    )
    .returning()
    .all()
  return rows[0] ? mapJob(rows[0]) : null
}

export function complete(
  db: AppDatabase,
  id: string,
  resultJson?: Record<string, unknown> | null,
): NfseJob {
  const now = new Date().toISOString()
  db.update(nfseJobs)
    .set({ status: 'done', leaseUntil: null, resultJson: resultJson ?? null, updatedAt: now })
    .where(eq(nfseJobs.id, id))
    .run()
  const job = get(db, id)
  if (!job) throw new AppError('NOT_FOUND', 'Job nao encontrado')
  return job
}

export function fail(
  db: AppDatabase,
  id: string,
  error: string,
  options: { dead?: boolean } = {},
): NfseJob {
  const current = get(db, id)
  if (!current) throw new AppError('NOT_FOUND', 'Job nao encontrado')
  const dead = options.dead ?? current.attempts >= 3
  const now = new Date().toISOString()
  db.update(nfseJobs)
    .set({
      status: dead ? 'dead' : 'failed',
      error,
      leaseUntil: null,
      updatedAt: now,
    })
    .where(eq(nfseJobs.id, id))
    .run()
  const job = get(db, id)
  if (!job) throw new AppError('NOT_FOUND', 'Job nao encontrado')
  return job
}

export function retry(db: AppDatabase, id: string): NfseJob {
  const current = get(db, id)
  if (!current) throw new AppError('NOT_FOUND', 'Job nao encontrado')
  if (current.status === 'running') throw new AppError('CONFLICT', 'Job em execucao')
  const now = new Date().toISOString()
  db.update(nfseJobs)
    .set({ status: 'queued', leaseUntil: null, error: null, updatedAt: now })
    .where(eq(nfseJobs.id, id))
    .run()
  const job = get(db, id)
  if (!job) throw new AppError('NOT_FOUND', 'Job nao encontrado')
  return job
}

export function cancel(db: AppDatabase, id: string): NfseJob {
  const current = get(db, id)
  if (!current) throw new AppError('NOT_FOUND', 'Job nao encontrado')
  if (current.status === 'done' || current.status === 'dead') {
    throw new AppError('CONFLICT', 'Job ja finalizado')
  }
  const now = new Date().toISOString()
  db.update(nfseJobs)
    .set({ status: 'dead', error: 'CANCELLED', leaseUntil: null, updatedAt: now })
    .where(eq(nfseJobs.id, id))
    .run()
  const job = get(db, id)
  if (!job) throw new AppError('NOT_FOUND', 'Job nao encontrado')
  return job
}

export function status(db: AppDatabase, id: string): NfseJob {
  const job = get(db, id)
  if (!job) throw new AppError('NOT_FOUND', 'Job nao encontrado')
  return job
}
