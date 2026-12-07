import { eq, and } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeNsuControl } from '../../db/schema'
import type { DfeNsuControlRow } from '../../db/schema'

export interface DfeNsuControl {
  companyId: string
  cnpj: string
  ultNsu: string
  maxNsu: string
  lastSyncAt: string | null
  lastError: string | null
  status: string
  backoffUntil: string | null
  createdAt: string
  updatedAt: string
}

function map(row: DfeNsuControlRow): DfeNsuControl {
  return {
    companyId: row.companyId,
    cnpj: row.cnpj,
    ultNsu: row.ultNsu,
    maxNsu: row.maxNsu,
    lastSyncAt: row.lastSyncAt,
    lastError: row.lastError,
    status: row.status,
    backoffUntil: row.backoffUntil ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function get(db: AppDatabase, companyId: string, cnpj: string): DfeNsuControl | null {
  const row = db
    .select()
    .from(dfeNsuControl)
    .where(and(eq(dfeNsuControl.companyId, companyId), eq(dfeNsuControl.cnpj, cnpj)))
    .get()
  return row ? map(row) : null
}

export function upsert(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  patch: Partial<
    Pick<
      DfeNsuControl,
      'ultNsu' | 'maxNsu' | 'lastSyncAt' | 'lastError' | 'status' | 'backoffUntil'
    >
  >,
): DfeNsuControl {
  const now = new Date().toISOString()
  const existing = get(db, companyId, cnpj)
  if (existing) {
    db.update(dfeNsuControl)
      .set({
        ultNsu: patch.ultNsu !== undefined ? patch.ultNsu : existing.ultNsu,
        maxNsu: patch.maxNsu !== undefined ? patch.maxNsu : existing.maxNsu,
        lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : existing.lastSyncAt,
        lastError: patch.lastError !== undefined ? patch.lastError : existing.lastError,
        status: patch.status !== undefined ? patch.status : existing.status,
        backoffUntil: patch.backoffUntil !== undefined ? patch.backoffUntil : existing.backoffUntil,
        updatedAt: now,
      })
      .where(and(eq(dfeNsuControl.companyId, companyId), eq(dfeNsuControl.cnpj, cnpj)))
      .run()
  } else {
    db.insert(dfeNsuControl)
      .values({
        companyId,
        cnpj,
        ultNsu: patch.ultNsu ?? '000000000000000',
        maxNsu: patch.maxNsu ?? '000000000000000',
        lastSyncAt: patch.lastSyncAt ?? null,
        lastError: patch.lastError !== undefined ? patch.lastError : null,
        status: patch.status !== undefined ? patch.status : 'idle',
        backoffUntil: patch.backoffUntil !== undefined ? patch.backoffUntil : null,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  }
  const result = get(db, companyId, cnpj)
  if (!result) throw new Error('dfe_nsu_control upsert failed')
  return result
}
