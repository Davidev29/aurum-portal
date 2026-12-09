import { eq, and } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { nfseNsuControl } from '../../db/schema'
import type { NfseNsuControlRow } from '../../db/schema'
import type { SefinAmbiente } from './sefin-adapter'

/**
 * Cursor NSU persistido da distribuição ADN/SEFIN de NFS-e tomadas.
 * Espelha `dfe/repositories/dfe-service-nsu-control.ts` (CT-e/MDF-e):
 * uma linha por (cliente, ambiente, CNPJ consultado) guardando o maior
 * NSU já persistido em `nfse_collected_notes`. A coleta seguinte parte
 * desse cursor — o NSU digitado na tela só vale na 1ª coleta (sem linha).
 */
export type NfseNsuAmbiente = SefinAmbiente

export interface NfseNsuControl {
  clientId: string
  ambiente: string
  cnpjConsulta: string
  ultNsu: string
  lastSyncAt: string | null
  lastError: string | null
  backoffUntil: string | null
  errorCount: number
  createdAt: string
  updatedAt: string
}

export interface NfseNsuControlPatch {
  ultNsu?: string
  lastSyncAt?: string | null
  lastError?: string | null
  backoffUntil?: string | null
  errorCount?: number
}

export interface NfseNsuControlUpsertInput {
  clientId: string
  cnpjConsulta: string
  /** Default 'producao' (mesma convenção do schema/migração v37). */
  ambiente?: NfseNsuAmbiente
  ultNsu?: string
  lastSyncAt?: string | null
  lastError?: string | null
  backoffUntil?: string | null
  errorCount?: number
}

function map(row: NfseNsuControlRow): NfseNsuControl {
  return {
    clientId: row.clientId,
    ambiente: row.ambiente,
    cnpjConsulta: row.cnpjConsulta,
    ultNsu: row.ultNsu,
    lastSyncAt: row.lastSyncAt ?? null,
    lastError: row.lastError ?? null,
    backoffUntil: row.backoffUntil ?? null,
    errorCount: row.errorCount ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function normalizarCnpj(cnpjConsulta: string): string {
  return (cnpjConsulta ?? '').replace(/\D/g, '')
}

/** Comparação de NSU como inteiro decimal (sem perder precisão em 15 dígitos). */
function maiorNsu(a: string, b: string): string {
  const normaliza = (v: string) => v.replace(/\D/g, '').replace(/^0+(?=\d)/, '') || '0'
  const na = normaliza(a)
  const nb = normaliza(b)
  if (na.length !== nb.length) return na.length > nb.length ? a : b
  return na >= nb ? a : b
}

export function get(
  db: AppDatabase,
  clientId: string,
  cnpjConsulta: string,
  ambiente: NfseNsuAmbiente = 'producao',
): NfseNsuControl | null {
  const cnpj = normalizarCnpj(cnpjConsulta)
  const row = db
    .select()
    .from(nfseNsuControl)
    .where(
      and(
        eq(nfseNsuControl.clientId, clientId),
        eq(nfseNsuControl.ambiente, ambiente),
        eq(nfseNsuControl.cnpjConsulta, cnpj),
      ),
    )
    .get()
  return row ? map(row) : null
}

export function upsert(db: AppDatabase, input: NfseNsuControlUpsertInput): NfseNsuControl {
  const ambiente: NfseNsuAmbiente = input.ambiente ?? 'producao'
  const cnpj = normalizarCnpj(input.cnpjConsulta)
  const now = new Date().toISOString()
  const existing = get(db, input.clientId, cnpj, ambiente)
  if (existing) {
    // Cursor nunca regride: um upsert com NSU menor (reprocesso parcial,
    // retry de página antiga) não pode apagar o avanço já persistido.
    const ultNsu =
      input.ultNsu !== undefined ? maiorNsu(existing.ultNsu, input.ultNsu) : existing.ultNsu
    db.update(nfseNsuControl)
      .set({
        ultNsu,
        lastSyncAt: input.lastSyncAt !== undefined ? input.lastSyncAt : existing.lastSyncAt,
        lastError: input.lastError !== undefined ? input.lastError : existing.lastError,
        backoffUntil: input.backoffUntil !== undefined ? input.backoffUntil : existing.backoffUntil,
        errorCount: input.errorCount !== undefined ? input.errorCount : existing.errorCount,
        updatedAt: now,
      })
      .where(
        and(
          eq(nfseNsuControl.clientId, input.clientId),
          eq(nfseNsuControl.ambiente, ambiente),
          eq(nfseNsuControl.cnpjConsulta, cnpj),
        ),
      )
      .run()
  } else {
    db.insert(nfseNsuControl)
      .values({
        clientId: input.clientId,
        ambiente,
        cnpjConsulta: cnpj,
        ultNsu: input.ultNsu ?? '0',
        lastSyncAt: input.lastSyncAt ?? null,
        lastError: input.lastError ?? null,
        backoffUntil: input.backoffUntil ?? null,
        errorCount: input.errorCount ?? 0,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  }
  const result = get(db, input.clientId, cnpj, ambiente)
  if (!result) throw new Error('nfse_nsu_control upsert failed')
  return result
}

export function listAll(db: AppDatabase): NfseNsuControl[] {
  return db.select().from(nfseNsuControl).all().map(map)
}
