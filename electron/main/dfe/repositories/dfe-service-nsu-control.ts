import { eq, and } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeServiceNsuControl } from '../../db/schema'
import type { DfeServiceNsuControlRow } from '../../db/schema'

/**
 * Controle de NSU dos serviços de distribuição CT-e/MDF-e. Espelha
 * `dfe-nsu-control.ts` (NF-e) com a dimensão extra `service`+`ambiente`:
 * cada Ambiente Nacional tem sequência NSU própria e independente.
 * A tabela legada da NF-e NÃO é tocada por este módulo.
 */
export type DfeDistribuicaoServicoId = 'cte' | 'mdfe'
export type DfeServicoAmbiente = 'producao' | 'homologacao'

export interface DfeServiceNsuControl {
  companyId: string
  cnpj: string
  service: string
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

function map(row: DfeServiceNsuControlRow): DfeServiceNsuControl {
  return {
    companyId: row.companyId,
    cnpj: row.cnpj,
    service: row.service,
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
  service: DfeDistribuicaoServicoId,
  ambiente: DfeServicoAmbiente = 'producao',
): DfeServiceNsuControl | null {
  const row = db
    .select()
    .from(dfeServiceNsuControl)
    .where(
      and(
        eq(dfeServiceNsuControl.companyId, companyId),
        eq(dfeServiceNsuControl.cnpj, cnpj),
        eq(dfeServiceNsuControl.service, service),
        eq(dfeServiceNsuControl.ambiente, ambiente),
      ),
    )
    .get()
  return row ? map(row) : null
}

export interface DfeServiceNsuPatch {
  ultNsu?: string
  maxNsu?: string
  lastSyncAt?: string | null
  lastError?: string | null
  status?: string
  backoffUntil?: string | null
}

export function upsert(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  service: DfeDistribuicaoServicoId,
  ambiente: DfeServicoAmbiente,
  patch: DfeServiceNsuPatch,
): DfeServiceNsuControl {
  const now = new Date().toISOString()
  const existing = get(db, companyId, cnpj, service, ambiente)
  if (existing) {
    db.update(dfeServiceNsuControl)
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
          eq(dfeServiceNsuControl.companyId, companyId),
          eq(dfeServiceNsuControl.cnpj, cnpj),
          eq(dfeServiceNsuControl.service, service),
          eq(dfeServiceNsuControl.ambiente, ambiente),
        ),
      )
      .run()
  } else {
    db.insert(dfeServiceNsuControl)
      .values({
        companyId,
        cnpj,
        service,
        ambiente,
        ultNsu: patch.ultNsu ?? '000000000000000',
        maxNsu: patch.maxNsu ?? '000000000000000',
        lastSyncAt: patch.lastSyncAt ?? null,
        lastError: patch.lastError ?? null,
        status: patch.status ?? 'idle',
        backoffUntil: patch.backoffUntil ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  }
  const result = get(db, companyId, cnpj, service, ambiente)
  if (!result) throw new Error('dfe_service_nsu_control upsert failed')
  return result
}

export function listAll(db: AppDatabase): DfeServiceNsuControl[] {
  return db.select().from(dfeServiceNsuControl).all().map(map)
}
