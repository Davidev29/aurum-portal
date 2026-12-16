import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfePortalScans } from '../../db/schema'
import type { DfePortalScanRow, NewDfePortalScanRow } from '../../db/schema'

/**
 * Estado da varredura do portal da SEFAZ-CE (SIGA) por empresa: cursor da
 * última listagem, resultado e próximo horário permitido. Uma linha por
 * empresa (PK company_id) para que a varredura seja retomável e o backoff
 * sobreviva a reinícios.
 */
export type DfePortalScanStatus = 'aguardando' | 'executando' | 'erro'

export interface DfePortalScan {
  companyId: string
  cnpj: string | null
  status: DfePortalScanStatus
  cursor: string | null
  lastScanAt: string | null
  nextScanAt: string | null
  attempts: number
  lastError: string | null
  updatedAt: string
}

function map(row: DfePortalScanRow): DfePortalScan {
  return {
    companyId: row.companyId,
    cnpj: row.cnpj ?? null,
    status: (row.status as DfePortalScanStatus) ?? 'aguardando',
    cursor: row.cursor ?? null,
    lastScanAt: row.lastScanAt ?? null,
    nextScanAt: row.nextScanAt ?? null,
    attempts: row.attempts ?? 0,
    lastError: row.lastError ?? null,
    updatedAt: row.updatedAt,
  }
}

export function get(db: AppDatabase, companyId: string): DfePortalScan | null {
  const row = db.select().from(dfePortalScans).where(eq(dfePortalScans.companyId, companyId)).get()
  return row ? map(row) : null
}

/**
 * Garante a linha da empresa (idempotente). Nunca rebaixa o estado existente:
 * cursor, backoff e tentativas são preservados se a linha já existe.
 */
export function ensure(db: AppDatabase, companyId: string, cnpj: string): DfePortalScan {
  const now = new Date().toISOString()
  db.insert(dfePortalScans)
    .values({
      companyId,
      cnpj,
      status: 'aguardando',
      cursor: null,
      lastScanAt: null,
      nextScanAt: null,
      attempts: 0,
      lastError: null,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run()
  const row = get(db, companyId)
  if (!row) throw new Error('dfe_portal_scans ensure failed')
  return row
}

/** Marca a varredura como em andamento (evita dois scans da mesma empresa). */
export function markRunning(db: AppDatabase, companyId: string): void {
  db.update(dfePortalScans)
    .set({ status: 'executando', updatedAt: new Date().toISOString() })
    .where(eq(dfePortalScans.companyId, companyId))
    .run()
}

export interface MarkScanDonePatch {
  cursor?: string | null
  nextScanAt: string | null
}

/**
 * Varredura concluída: grava cursor (quando informado) e agenda a próxima.
 * `cursor` ausente preserva o valor atual; `null` limpa. Zera o contador de
 * falhas consecutivas.
 */
export function markDone(db: AppDatabase, companyId: string, patch: MarkScanDonePatch): void {
  const now = new Date().toISOString()
  const set: Partial<NewDfePortalScanRow> = {
    status: 'aguardando',
    lastScanAt: now,
    nextScanAt: patch.nextScanAt,
    attempts: 0,
    lastError: null,
    updatedAt: now,
  }
  if (patch.cursor !== undefined) set.cursor = patch.cursor
  db.update(dfePortalScans).set(set).where(eq(dfePortalScans.companyId, companyId)).run()
}

/** Varredura falhou: incrementa tentativas, guarda o erro e agenda o retry. */
export function markError(
  db: AppDatabase,
  companyId: string,
  error: string,
  nextScanAt: string | null,
): void {
  db.update(dfePortalScans)
    .set({
      status: 'erro',
      attempts: sql`${dfePortalScans.attempts} + 1`,
      lastError: error,
      nextScanAt,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(dfePortalScans.companyId, companyId))
    .run()
}

/** Empresas com varredura devida (aguardando/erro e next_scan_at vencido). */
export function listDue(db: AppDatabase, nowIso: string, limit: number): DfePortalScan[] {
  return db
    .select()
    .from(dfePortalScans)
    .where(
      and(
        inArray(dfePortalScans.status, ['aguardando', 'erro']),
        or(isNull(dfePortalScans.nextScanAt), lte(dfePortalScans.nextScanAt, nowIso)),
      ),
    )
    .orderBy(asc(dfePortalScans.nextScanAt), asc(dfePortalScans.companyId))
    .limit(limit)
    .all()
    .map(map)
}
