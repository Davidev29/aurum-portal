import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import {
  isProtocolAuditSampled,
  PROTOCOL_AUDIT_RATE_DEFAULT,
  protocolAuditScore,
} from '../../../../shared/protocol-audit'
import { protocolAudits, type ProtocolAuditRow } from '../schema'
import type { AppDatabase } from '../database'

export interface CreateProtocolAuditInput {
  fileId: string
  traceCode?: string | null
  engineVersion: string
  sha256?: string | null
  rate?: number
  now?: string
}

/**
 * Sorteio no evento de protocolo (nunca no reconhecimento). Idempotente por
 * `file_id`: a linha guarda a taxa usada, que é o peso do estimador.
 */
export function maybeCreateProtocolAudit(
  db: AppDatabase,
  input: CreateProtocolAuditInput,
): ProtocolAuditRow | null {
  const rate = input.rate ?? PROTOCOL_AUDIT_RATE_DEFAULT
  if (!isProtocolAuditSampled({ ...input, rate })) return null
  const existing = db
    .select()
    .from(protocolAudits)
    .where(eq(protocolAudits.fileId, input.fileId))
    .get()
  if (existing) return existing
  const { hash } = protocolAuditScore(input)
  const row: ProtocolAuditRow = {
    id: randomUUID(),
    fileId: input.fileId,
    traceCode: input.traceCode ?? null,
    engineVersion: input.engineVersion,
    sampleRate: rate,
    sampleHash: hash,
    status: 'pending',
    reviewerId: null,
    reviewedAt: null,
    notes: null,
    createdAt: input.now ?? new Date().toISOString(),
  }
  db.insert(protocolAudits).values(row).run()
  return row
}

export function listPendingProtocolAudits(db: AppDatabase, limit = 50): ProtocolAuditRow[] {
  return db
    .select()
    .from(protocolAudits)
    .where(eq(protocolAudits.status, 'pending'))
    .orderBy(asc(protocolAudits.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200))
    .all()
}

export function decideProtocolAudit(
  db: AppDatabase,
  input: {
    id: string
    status: 'accepted' | 'corrected' | 'rejected' | 'skipped'
    reviewerId?: string | null
    notes?: string | null
    now?: string
  },
): ProtocolAuditRow {
  const current = db.select().from(protocolAudits).where(eq(protocolAudits.id, input.id)).get()
  if (!current) throw new Error('Auditoria não encontrada')
  const values: Partial<ProtocolAuditRow> = {
    status: input.status,
    reviewerId: input.reviewerId ?? null,
    notes: input.notes ?? null,
    reviewedAt: input.now ?? new Date().toISOString(),
  }
  db.update(protocolAudits).set(values).where(eq(protocolAudits.id, input.id)).run()
  return { ...current, ...values }
}
