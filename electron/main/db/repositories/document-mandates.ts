import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import {
  autoProtocolSetSchema,
  mandateListSchema,
  mandatePairSchema,
  mandateUpsertSchema,
} from '../../../../shared/contracts'
import type { DocumentAutoProtocol, DocumentMandate } from '../../../../shared/types'
import type { AppDatabase } from '../database'
import {
  documentAutoProtocol,
  documentMandates,
  type DocumentAutoProtocolRow,
  type DocumentMandateRow,
} from '../schema'

export function mapDocumentMandate(row: DocumentMandateRow): DocumentMandate {
  return {
    id: row.id,
    clientId: row.clientId,
    obligationId: row.obligationId,
    mandateId: row.mandateId,
    finalidade: row.finalidade,
    consentAt: row.consentAt,
    active: row.active,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function mapDocumentAutoProtocol(row: DocumentAutoProtocolRow): DocumentAutoProtocol {
  return {
    clientId: row.clientId,
    obligationId: row.obligationId,
    enabled: row.enabled,
    updatedAt: row.updatedAt,
  }
}

function findMandateRow(
  db: AppDatabase,
  clientId: string,
  obligationId: string,
): DocumentMandateRow | undefined {
  return db
    .select()
    .from(documentMandates)
    .where(
      and(eq(documentMandates.clientId, clientId), eq(documentMandates.obligationId, obligationId)),
    )
    .get()
}

export function getMandate(
  db: AppDatabase,
  clientId: string,
  obligationId: string,
): DocumentMandate | null {
  const pair = mandatePairSchema.parse({ clientId, obligationId })
  const row = findMandateRow(db, pair.clientId, pair.obligationId)
  return row ? mapDocumentMandate(row) : null
}

export type MandateUpsertInput = z.input<typeof mandateUpsertSchema>

/** Upsert idempotente por par cliente/obligação; reativa um mandato inativo. */
export function upsertMandate(db: AppDatabase, input: MandateUpsertInput): DocumentMandate {
  const parsed = mandateUpsertSchema.parse(input)
  const existing = findMandateRow(db, parsed.clientId, parsed.obligationId)
  const now = new Date().toISOString()
  const row: DocumentMandateRow = {
    id: existing?.id ?? randomUUID(),
    clientId: parsed.clientId,
    obligationId: parsed.obligationId,
    mandateId: parsed.mandateId,
    finalidade: parsed.finalidade ?? existing?.finalidade ?? null,
    consentAt: parsed.consentAt ?? existing?.consentAt ?? null,
    active: true,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  db.insert(documentMandates)
    .values(row)
    .onConflictDoUpdate({
      target: [documentMandates.clientId, documentMandates.obligationId],
      set: {
        mandateId: row.mandateId,
        finalidade: row.finalidade,
        consentAt: row.consentAt,
        active: true,
        updatedAt: now,
      },
    })
    .run()
  return mapDocumentMandate(row)
}

export function listMandates(db: AppDatabase, clientId?: string): DocumentMandate[] {
  const filter = mandateListSchema.parse(clientId ? { clientId } : undefined)
  const rows = db
    .select()
    .from(documentMandates)
    .where(filter?.clientId ? eq(documentMandates.clientId, filter.clientId) : undefined)
    .orderBy(asc(documentMandates.createdAt), asc(documentMandates.id))
    .all()
  return rows.map(mapDocumentMandate)
}

export function deactivateMandate(
  db: AppDatabase,
  clientId: string,
  obligationId: string,
): DocumentMandate | null {
  const pair = mandatePairSchema.parse({ clientId, obligationId })
  const current = findMandateRow(db, pair.clientId, pair.obligationId)
  if (!current) return null
  const updatedAt = new Date().toISOString()
  db.update(documentMandates)
    .set({ active: false, updatedAt })
    .where(eq(documentMandates.id, current.id))
    .run()
  return mapDocumentMandate({ ...current, active: false, updatedAt })
}

export function getAutoProtocol(
  db: AppDatabase,
  clientId: string,
  obligationId: string,
): DocumentAutoProtocol | null {
  const pair = mandatePairSchema.parse({ clientId, obligationId })
  const row = db
    .select()
    .from(documentAutoProtocol)
    .where(
      and(
        eq(documentAutoProtocol.clientId, pair.clientId),
        eq(documentAutoProtocol.obligationId, pair.obligationId),
      ),
    )
    .get()
  return row ? mapDocumentAutoProtocol(row) : null
}

export function setAutoProtocol(
  db: AppDatabase,
  clientId: string,
  obligationId: string,
  enabled: boolean,
): DocumentAutoProtocol {
  const parsed = autoProtocolSetSchema.parse({ clientId, obligationId, enabled })
  const updatedAt = new Date().toISOString()
  db.insert(documentAutoProtocol)
    .values({
      clientId: parsed.clientId,
      obligationId: parsed.obligationId,
      enabled: parsed.enabled,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: [documentAutoProtocol.clientId, documentAutoProtocol.obligationId],
      set: { enabled: parsed.enabled, updatedAt },
    })
    .run()
  return {
    clientId: parsed.clientId,
    obligationId: parsed.obligationId,
    enabled: parsed.enabled,
    updatedAt,
  }
}

/** Fallback global (settings) só quando não há linha por par. */
export function isAutoProtocolEnabled(
  db: AppDatabase,
  clientId: string,
  obligationId: string,
  globalDefault: boolean,
): boolean {
  return getAutoProtocol(db, clientId, obligationId)?.enabled ?? globalDefault
}
