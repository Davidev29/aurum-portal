import { randomUUID } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import { protocolRecords, type ProtocolRecordRow } from '../schema'
import type { AppDatabase } from '../database'

export type ProtocolOrigin = 'conference' | 'panel' | 'batch' | 'worker'

export interface RecordProtocolInput {
  fileId: string
  clientId: string
  obligationId: string | null
  competence: string | null
  dueDate?: string | null
  deliveryId?: string | null
  relativePath: string
  storedName: string
  sha256?: string | null
  origin?: ProtocolOrigin
  canonicalized?: boolean
}

export function recordProtocol(db: AppDatabase, input: RecordProtocolInput): ProtocolRecordRow {
  const now = new Date().toISOString()
  const existing = db
    .select()
    .from(protocolRecords)
    .where(eq(protocolRecords.fileId, input.fileId))
    .get()
  if (existing) {
    const updated: ProtocolRecordRow = {
      ...existing,
      deliveryId: input.deliveryId ?? existing.deliveryId,
      relativePath: input.relativePath,
      storedName: input.storedName,
      dueDate: input.dueDate ?? existing.dueDate,
      canonicalized: input.canonicalized ?? existing.canonicalized,
      updatedAt: now,
    }
    db.update(protocolRecords)
      .set({
        deliveryId: updated.deliveryId,
        relativePath: updated.relativePath,
        storedName: updated.storedName,
        dueDate: updated.dueDate,
        canonicalized: updated.canonicalized,
        updatedAt: now,
      })
      .where(eq(protocolRecords.id, existing.id))
      .run()
    return updated
  }
  const row: ProtocolRecordRow = {
    id: randomUUID(),
    fileId: input.fileId,
    clientId: input.clientId,
    obligationId: input.obligationId,
    competence: input.competence,
    dueDate: input.dueDate ?? null,
    deliveryId: input.deliveryId ?? null,
    relativePath: input.relativePath,
    storedName: input.storedName,
    sha256: input.sha256 ?? null,
    origin: input.origin ?? 'conference',
    canonicalized: input.canonicalized ?? false,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(protocolRecords).values(row).run()
  return row
}

export function markProtocolCanonicalized(
  db: AppDatabase,
  fileId: string,
  relativePath: string,
  storedName: string,
): void {
  const now = new Date().toISOString()
  db.update(protocolRecords)
    .set({ relativePath, storedName, canonicalized: true, updatedAt: now })
    .where(eq(protocolRecords.fileId, fileId))
    .run()
}

export function getProtocolByFile(db: AppDatabase, fileId: string): ProtocolRecordRow | undefined {
  return db.select().from(protocolRecords).where(eq(protocolRecords.fileId, fileId)).get()
}

export function listRecentProtocols(db: AppDatabase, limit = 50): ProtocolRecordRow[] {
  const safe = Math.min(Math.max(limit, 1), 200)
  return db
    .select()
    .from(protocolRecords)
    .orderBy(desc(protocolRecords.createdAt))
    .limit(safe)
    .all()
}

export function listPendingProtocols(db: AppDatabase, limit = 50): ProtocolRecordRow[] {
  const safe = Math.min(Math.max(limit, 1), 200)
  return db
    .select()
    .from(protocolRecords)
    .where(eq(protocolRecords.canonicalized, false))
    .orderBy(desc(protocolRecords.createdAt))
    .limit(safe)
    .all()
}

export function countProtocolsByClient(
  db: AppDatabase,
  clientId: string,
): { total: number; pending: number } {
  const rows = db
    .select({ canonicalized: protocolRecords.canonicalized })
    .from(protocolRecords)
    .where(eq(protocolRecords.clientId, clientId))
    .all()
  return {
    total: rows.length,
    pending: rows.filter((row) => !row.canonicalized).length,
  }
}
