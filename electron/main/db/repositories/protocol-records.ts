import { randomInt, randomUUID } from 'node:crypto'
import { desc, eq, sql } from 'drizzle-orm'
import { formatProtocolTrace, protocolTraceBody } from '../../../../shared/protocol-trace'
import { protocolRecords, protocolTraceSequence, type ProtocolRecordRow } from '../schema'
import type { AppDatabase } from '../database'
import { maybeCreateProtocolAudit } from './protocol-audits'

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
  /** Versão do motor que produziu a evidência; sem ela não há auditoria. */
  engineVersion?: string | null
  /** Taxa do sorteio (testes); produção usa o padrão. */
  auditRate?: number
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
    traceCode: nextProtocolTraceCode(db),
    origin: input.origin ?? 'conference',
    canonicalized: input.canonicalized ?? false,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(protocolRecords).values(row).run()
  if (input.engineVersion) {
    try {
      maybeCreateProtocolAudit(db, {
        fileId: row.fileId,
        traceCode: row.traceCode,
        engineVersion: input.engineVersion,
        sha256: input.sha256,
        rate: input.auditRate,
      })
    } catch {
      // Sorteio/telemetria é melhor-esforço: nunca derruba o protocolo.
    }
  }
  return row
}

/**
 * Próximo código `AUR-XXXXXX-000`: incrementa a sequência global persistida e
 * sorteia o corpo até achar um código ainda inexistente. O índice único do
 * banco é a garantia final; o laço evita colisão antes do insert.
 */
export function nextProtocolTraceCode(db: AppDatabase): string {
  return db.transaction((tx) => {
    // Em bancos criados sem registros prévios, o `INSERT ... SELECT` da v59 não
    // insere linha alguma. Sem esta garantia o UPDATE afeta 0 linhas e a
    // sequência fica presa em 001 para sempre.
    tx.insert(protocolTraceSequence).values({ id: 1, value: 0 }).onConflictDoNothing().run()
    tx.update(protocolTraceSequence)
      .set({ value: sql`${protocolTraceSequence.value} + 1` })
      .where(eq(protocolTraceSequence.id, 1))
      .run()
    const sequence =
      tx
        .select({ value: protocolTraceSequence.value })
        .from(protocolTraceSequence)
        .where(eq(protocolTraceSequence.id, 1))
        .get()?.value ?? 1
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = formatProtocolTrace(
        protocolTraceBody(() => randomInt(0, 1_000_000) / 1_000_000),
        sequence,
      )
      const exists = tx
        .select({ id: protocolRecords.id })
        .from(protocolRecords)
        .where(eq(protocolRecords.traceCode, code))
        .get()
      if (!exists) return code
    }
    throw new Error('Não foi possível gerar um código de rastreio único')
  })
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
