import { and, eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeSaidaCoverage } from '../../db/schema'
import type { DfeSaidaCoverageRow } from '../../db/schema'

export type DfeSaidaCoverageStatus =
  'pendente' | 'solicitado' | 'baixado' | 'sem-movimento' | 'erro'

export interface DfeSaidaCoverage {
  companyId: string
  cnpj: string
  competencia: string
  status: DfeSaidaCoverageStatus
  requestedAt: string | null
  downloadedAt: string | null
  attempts: number
  nextRetryAt: string | null
  lastError: string | null
  lastStep: string | null
  lastOutcome: string | null
  docsCount: number
  createdAt: string
  updatedAt: string
}

function map(row: DfeSaidaCoverageRow): DfeSaidaCoverage {
  return {
    companyId: row.companyId,
    cnpj: row.cnpj,
    competencia: row.competencia,
    status: (row.status as DfeSaidaCoverageStatus) ?? 'pendente',
    requestedAt: row.requestedAt ?? null,
    downloadedAt: row.downloadedAt ?? null,
    attempts: row.attempts ?? 0,
    nextRetryAt: row.nextRetryAt ?? null,
    lastError: row.lastError ?? null,
    lastStep: row.lastStep ?? null,
    lastOutcome: row.lastOutcome ?? null,
    docsCount: row.docsCount ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function get(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  competencia: string,
): DfeSaidaCoverage | null {
  const row = db
    .select()
    .from(dfeSaidaCoverage)
    .where(
      and(
        eq(dfeSaidaCoverage.companyId, companyId),
        eq(dfeSaidaCoverage.cnpj, cnpj),
        eq(dfeSaidaCoverage.competencia, competencia),
      ),
    )
    .get()
  return row ? map(row) : null
}

export function listByCompany(db: AppDatabase, companyId: string): DfeSaidaCoverage[] {
  return db
    .select()
    .from(dfeSaidaCoverage)
    .where(eq(dfeSaidaCoverage.companyId, companyId))
    .orderBy(dfeSaidaCoverage.cnpj, dfeSaidaCoverage.competencia)
    .all()
    .map(map)
}

export function listAll(db: AppDatabase): DfeSaidaCoverage[] {
  return db.select().from(dfeSaidaCoverage).all().map(map)
}

export type DfeSaidaCoveragePatch = Partial<
  Pick<
    DfeSaidaCoverage,
    | 'status'
    | 'requestedAt'
    | 'downloadedAt'
    | 'attempts'
    | 'nextRetryAt'
    | 'lastError'
    | 'lastStep'
    | 'lastOutcome'
    | 'docsCount'
  >
>

export function upsert(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  competencia: string,
  patch: DfeSaidaCoveragePatch = {},
): DfeSaidaCoverage {
  const now = new Date().toISOString()
  const existing = get(db, companyId, cnpj, competencia)
  if (existing) {
    db.update(dfeSaidaCoverage)
      .set({
        status: patch.status !== undefined ? patch.status : existing.status,
        requestedAt: patch.requestedAt !== undefined ? patch.requestedAt : existing.requestedAt,
        downloadedAt: patch.downloadedAt !== undefined ? patch.downloadedAt : existing.downloadedAt,
        attempts: patch.attempts !== undefined ? patch.attempts : existing.attempts,
        nextRetryAt: patch.nextRetryAt !== undefined ? patch.nextRetryAt : existing.nextRetryAt,
        lastError: patch.lastError !== undefined ? patch.lastError : existing.lastError,
        lastStep: patch.lastStep !== undefined ? patch.lastStep : existing.lastStep,
        lastOutcome: patch.lastOutcome !== undefined ? patch.lastOutcome : existing.lastOutcome,
        docsCount: patch.docsCount !== undefined ? patch.docsCount : existing.docsCount,
        updatedAt: now,
      })
      .where(
        and(
          eq(dfeSaidaCoverage.companyId, companyId),
          eq(dfeSaidaCoverage.cnpj, cnpj),
          eq(dfeSaidaCoverage.competencia, competencia),
        ),
      )
      .run()
  } else {
    db.insert(dfeSaidaCoverage)
      .values({
        companyId,
        cnpj,
        competencia,
        status: patch.status ?? 'pendente',
        requestedAt: patch.requestedAt ?? null,
        downloadedAt: patch.downloadedAt ?? null,
        attempts: patch.attempts ?? 0,
        nextRetryAt: patch.nextRetryAt ?? null,
        lastError: patch.lastError ?? null,
        lastStep: patch.lastStep ?? null,
        lastOutcome: patch.lastOutcome ?? null,
        docsCount: patch.docsCount ?? 0,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  }
  const result = get(db, companyId, cnpj, competencia)
  if (!result) throw new Error('dfe_saida_coverage upsert failed')
  return result
}

/** Garante as linhas da janela de competências (idempotente; nunca rebaixa existentes). */
export function ensureCompetencias(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  competencias: string[],
): DfeSaidaCoverage[] {
  const out: DfeSaidaCoverage[] = []
  for (const competencia of competencias) {
    out.push(upsert(db, companyId, cnpj, competencia, {}))
  }
  return out
}

export interface DfeSaidaCoverageCounts {
  pendentes: number
  solicitados: number
  baixados: number
  semMovimento: number
  erros: number
}

export function countsByStatus(db: AppDatabase): DfeSaidaCoverageCounts {
  const counts: DfeSaidaCoverageCounts = {
    pendentes: 0,
    solicitados: 0,
    baixados: 0,
    semMovimento: 0,
    erros: 0,
  }
  try {
    for (const row of db.select().from(dfeSaidaCoverage).all()) {
      if (row.status === 'pendente') counts.pendentes++
      else if (row.status === 'solicitado') counts.solicitados++
      else if (row.status === 'baixado') counts.baixados++
      else if (row.status === 'sem-movimento') counts.semMovimento++
      else if (row.status === 'erro') counts.erros++
    }
  } catch {
    /* banco pré-v38 (testes parciais): contadores zerados */
  }
  return counts
}

/**
 * Autocorreção por documentos já presentes: mês com SAÍDA arquivada nunca
 * fica "pendente/solicitado". Devolve quantas linhas foram reconciliadas.
 */
export function reconcileWithDocs(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  docsByCompetencia: ReadonlyMap<string, number>,
): number {
  let repaired = 0
  for (const row of listByCompany(db, companyId)) {
    if (row.cnpj !== cnpj) continue
    const docs = docsByCompetencia.get(row.competencia) ?? 0
    if (docs > 0 && row.status !== 'baixado') {
      upsert(db, companyId, cnpj, row.competencia, {
        status: 'baixado',
        docsCount: docs,
        downloadedAt: row.downloadedAt ?? new Date().toISOString(),
        nextRetryAt: null,
        lastError: null,
        lastOutcome: 'reconciliado-documentos',
      })
      repaired++
    } else if (docs > 0 && row.docsCount !== docs) {
      upsert(db, companyId, cnpj, row.competencia, { docsCount: docs })
    }
  }
  return repaired
}
