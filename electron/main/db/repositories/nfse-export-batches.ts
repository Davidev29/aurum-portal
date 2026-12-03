import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { nfseExportBatches, type NfseExportBatchRow } from '../schema'

export interface NfseExportBatch {
  id: string
  idempotencyKey: string
  clientId: string | null
  filtersJson: Record<string, unknown> | null
  artifactId: string | null
  zipHash: string | null
  status: string
  createdAt: string
  updatedAt: string
}

function map(row: NfseExportBatchRow): NfseExportBatch {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    clientId: row.clientId ?? null,
    filtersJson: (row.filtersJson as Record<string, unknown> | null) ?? null,
    artifactId: row.artifactId ?? null,
    zipHash: row.zipHash ?? null,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function create(
  db: AppDatabase,
  input: {
    idempotencyKey: string
    clientId?: string | null
    filtersJson?: Record<string, unknown> | null
    status?: string
  },
): NfseExportBatch {
  if (!input.idempotencyKey) throw new AppError('VALIDATION', 'idempotencyKey obrigatorio')
  const now = new Date().toISOString()
  const row: NfseExportBatchRow = {
    id: randomUUID(),
    idempotencyKey: input.idempotencyKey,
    clientId: input.clientId ?? null,
    filtersJson: input.filtersJson ?? null,
    artifactId: null,
    zipHash: null,
    status: input.status ?? 'queued',
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(nfseExportBatches).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      const existing = getByIdempotencyKey(db, input.idempotencyKey)
      if (existing) return existing
    }
    throw error
  }
  return map(row)
}

export function get(db: AppDatabase, id: string): NfseExportBatch | null {
  const row = db.select().from(nfseExportBatches).where(eq(nfseExportBatches.id, id)).get()
  return row ? map(row) : null
}

export function getByIdempotencyKey(db: AppDatabase, key: string): NfseExportBatch | null {
  const row = db
    .select()
    .from(nfseExportBatches)
    .where(eq(nfseExportBatches.idempotencyKey, key))
    .get()
  return row ? map(row) : null
}

export function update(
  db: AppDatabase,
  id: string,
  input: Partial<Pick<NfseExportBatch, 'status' | 'artifactId' | 'zipHash' | 'filtersJson'>>,
): NfseExportBatch {
  const current = db.select().from(nfseExportBatches).where(eq(nfseExportBatches.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Lote nao encontrado')
  const now = new Date().toISOString()
  const next: NfseExportBatchRow = {
    ...current,
    status: input.status ?? current.status,
    artifactId: input.artifactId === undefined ? current.artifactId : input.artifactId,
    zipHash: input.zipHash === undefined ? current.zipHash : input.zipHash,
    filtersJson: input.filtersJson === undefined ? current.filtersJson : input.filtersJson,
    updatedAt: now,
  }
  db.update(nfseExportBatches).set(next).where(eq(nfseExportBatches.id, id)).run()
  return map(next)
}
