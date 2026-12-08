import { randomUUID } from 'node:crypto'
import { and, desc, eq, isNull } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeSyncLogs } from '../../db/schema'
import type { DfeSyncLogRow } from '../../db/schema'

export interface DfeSyncLogInput {
  companyId: string
  /** Serviço de distribuição ('nfe' legado, 'cte', 'mdfe'). Default 'nfe'. */
  service?: string
  ultNsuInicio?: string | null
  ultNsuFim?: string | null
  qtdDocumentos?: number
  qtdEventos?: number
  /** Contabilidade do inbox (v34): recebidos = docsNovos+docsUpgrade+eventosNovos+duplicados+quarentena. */
  recebidos?: number
  docsNovos?: number
  docsUpgrade?: number
  duplicados?: number
  quarentena?: number
  cstat?: string | null
  erro?: string | null
  duracaoMs?: number | null
  /** Trilha de coleta (v36): ambiente da distribuição ('producao'|'homologacao'). */
  ambiente?: string | null
  /** CNPJ consultado na distribuição que originou a rodada. */
  cnpjConsulta?: string | null
  qtdEntradas?: number
  qtdSaidas?: number
  /** Origem da rodada (ex.: 'sync', 'manual', worker) — texto livre do chamador. */
  origem?: string | null
}

export function create(db: AppDatabase, input: DfeSyncLogInput): void {
  db.insert(dfeSyncLogs)
    .values({
      id: randomUUID(),
      companyId: input.companyId,
      service: input.service ?? 'nfe',
      ultNsuInicio: input.ultNsuInicio ?? null,
      ultNsuFim: input.ultNsuFim ?? null,
      qtdDocumentos: input.qtdDocumentos ?? 0,
      qtdEventos: input.qtdEventos ?? 0,
      recebidos: input.recebidos ?? 0,
      docsNovos: input.docsNovos ?? 0,
      docsUpgrade: input.docsUpgrade ?? 0,
      duplicados: input.duplicados ?? 0,
      quarentena: input.quarentena ?? 0,
      cstat: input.cstat ?? null,
      erro: input.erro ?? null,
      duracaoMs: input.duracaoMs ?? null,
      ambiente: input.ambiente ?? null,
      cnpjConsulta: input.cnpjConsulta ?? null,
      qtdEntradas: input.qtdEntradas ?? 0,
      qtdSaidas: input.qtdSaidas ?? 0,
      origem: input.origem ?? null,
      createdAt: new Date().toISOString(),
    })
    .run()
}

export interface DfeSyncLog {
  id: string
  companyId: string
  service: string
  ultNsuInicio: string | null
  ultNsuFim: string | null
  qtdDocumentos: number
  qtdEventos: number
  recebidos: number
  docsNovos: number
  docsUpgrade: number
  duplicados: number
  quarentena: number
  cstat: string | null
  erro: string | null
  duracaoMs: number | null
  ambiente: string | null
  cnpjConsulta: string | null
  qtdEntradas: number
  qtdSaidas: number
  origem: string | null
  createdAt: string
}

function map(row: DfeSyncLogRow): DfeSyncLog {
  return { ...row }
}

/** Registros de coleta mais recentes da empresa (todos os serviços), desc por `createdAt`. */
export function listRecentByCompany(
  db: AppDatabase,
  companyId: string,
  limit = 20,
): DfeSyncLog[] {
  const safeLimit = Math.min(Math.max(Math.round(limit) || 20, 1), 500)
  const rows = db
    .select()
    .from(dfeSyncLogs)
    .where(eq(dfeSyncLogs.companyId, companyId))
    .orderBy(desc(dfeSyncLogs.createdAt), desc(dfeSyncLogs.id))
    .limit(safeLimit)
    .all()
  return rows.map(map)
}

function latestWhere(db: AppDatabase, conditions: ReturnType<typeof and>): DfeSyncLog | null {
  const row = db
    .select()
    .from(dfeSyncLogs)
    .where(conditions)
    .orderBy(desc(dfeSyncLogs.createdAt), desc(dfeSyncLogs.id))
    .get()
  return row ? map(row) : null
}

/**
 * Último registro de sync da NF-e de uma empresa × CNPJ consultado × ambiente.
 *
 * Tolerante às linhas legadas (pré-v36) em que `cnpjConsulta`/`ambiente` são
 * nulos: tenta primeiro o casamento exato e depois os casamentos com uma
 * coluna legada nula (ambiente exato com CNPJ nulo; e, só para `producao` —
 * único ambiente existente antes da trilha v36 — CNPJ exato com ambiente
 * nulo e ambos nulos). Sem casamento, devolve `null` (nunca inventa).
 */
export function getLatestByCompanyCnpjAmbiente(
  db: AppDatabase,
  companyId: string,
  cnpjConsulta: string,
  ambiente: 'producao' | 'homologacao',
): DfeSyncLog | null {
  const base = [eq(dfeSyncLogs.companyId, companyId), eq(dfeSyncLogs.service, 'nfe')]
  const tiers: Array<ReturnType<typeof and>> = [
    and(
      ...base,
      eq(dfeSyncLogs.cnpjConsulta, cnpjConsulta),
      eq(dfeSyncLogs.ambiente, ambiente),
    ),
    and(...base, isNull(dfeSyncLogs.cnpjConsulta), eq(dfeSyncLogs.ambiente, ambiente)),
  ]
  if (ambiente === 'producao') {
    tiers.push(
      and(...base, eq(dfeSyncLogs.cnpjConsulta, cnpjConsulta), isNull(dfeSyncLogs.ambiente)),
      and(...base, isNull(dfeSyncLogs.cnpjConsulta), isNull(dfeSyncLogs.ambiente)),
    )
  }
  for (const tier of tiers) {
    const found = latestWhere(db, tier)
    if (found) return found
  }
  return null
}
