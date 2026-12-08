import { eq, and } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeNsuControl } from '../../db/schema'
import type { DfeNsuControlRow } from '../../db/schema'

export interface DfeNsuControl {
  companyId: string
  cnpj: string
  ambiente: string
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
    ambiente: row.ambiente,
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

export function get(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao' = 'producao',
): DfeNsuControl | null {
  const row = db
    .select()
    .from(dfeNsuControl)
    .where(
      and(
        eq(dfeNsuControl.companyId, companyId),
        eq(dfeNsuControl.cnpj, cnpj),
        eq(dfeNsuControl.ambiente, ambiente),
      ),
    )
    .get()
  return row ? map(row) : null
}

/**
 * Lista todos os cursores NSU da NF-e (um por empresa × CNPJ × ambiente),
 * ordenados por empresa, CNPJ e ambiente. Leitor aditivo para observabilidade
 * (saúde da coleta na Central); `companyId` opcional restringe à empresa.
 */
export function listAll(
  db: AppDatabase,
  companyId?: string | null,
): DfeNsuControl[] {
  const rows = (
    companyId
      ? db
          .select()
          .from(dfeNsuControl)
          .where(eq(dfeNsuControl.companyId, companyId))
      : db.select().from(dfeNsuControl)
  )
    .orderBy(dfeNsuControl.companyId, dfeNsuControl.cnpj, dfeNsuControl.ambiente)
    .all()
  return rows.map(map)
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
  ambiente: 'producao' | 'homologacao' = 'producao',
): DfeNsuControl {
  const now = new Date().toISOString()
  const existing = get(db, companyId, cnpj, ambiente)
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
      .where(
        and(
          eq(dfeNsuControl.companyId, companyId),
          eq(dfeNsuControl.cnpj, cnpj),
          eq(dfeNsuControl.ambiente, ambiente),
        ),
      )
      .run()
  } else {
    db.insert(dfeNsuControl)
      .values({
        companyId,
        cnpj,
        ambiente,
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
  const result = get(db, companyId, cnpj, ambiente)
  if (!result) throw new Error('dfe_nsu_control upsert failed')
  return result
}
