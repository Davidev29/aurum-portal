import { and, desc, eq, sql } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeErroCenso, type DfeErroCensoRow } from '../../db/schema'

/**
 * Censo de erros: nenhum desfecho desconhecido é descartado.
 *
 * O fingerprint chega normalizado (sem ids, tempos, query, CNPJ, chave ou
 * token); este repositório só persiste, agrupa e registra a triagem. A triagem
 * é decisão humana auditada: regra nova com teste, ou descarte justificado.
 */

export type CensoStatus = 'novo' | 'triado' | 'regra-criada' | 'descartado'

export interface DfeErroCenso {
  fingerprint: string
  lane: string | null
  endpoint: string | null
  httpStatus: number | null
  cstat: string | null
  classe: string
  status: CensoStatus
  ocorrencias: number
  primeiraEm: string
  ultimaEm: string
  exemplo: string | null
  regraRef: string | null
  fixtureRef: string | null
  atualizadoEm: string
}

function map(row: DfeErroCensoRow): DfeErroCenso {
  return {
    fingerprint: row.fingerprint,
    lane: row.lane ?? null,
    endpoint: row.endpoint ?? null,
    httpStatus: row.httpStatus ?? null,
    cstat: row.cstat ?? null,
    classe: row.classe,
    status: row.status as CensoStatus,
    ocorrencias: row.ocorrencias ?? 1,
    primeiraEm: row.primeiraEm,
    ultimaEm: row.ultimaEm,
    exemplo: row.exemplo ?? null,
    regraRef: row.regraRef ?? null,
    fixtureRef: row.fixtureRef ?? null,
    atualizadoEm: row.atualizadoEm,
  }
}

export interface RegistrarCensoInput {
  fingerprint: string
  lane?: string | null
  endpoint?: string | null
  httpStatus?: number | null
  cstat?: string | null
  classe: string
  exemplo?: string | null
  agoraIso: string
}

/** Registra (ou incrementa) o fingerprint. Idempotente por fingerprint. */
export function registrar(db: AppDatabase, input: RegistrarCensoInput): void {
  db.insert(dfeErroCenso)
    .values({
      fingerprint: input.fingerprint,
      lane: input.lane ?? null,
      endpoint: input.endpoint ?? null,
      httpStatus: input.httpStatus ?? null,
      cstat: input.cstat ?? null,
      classe: input.classe,
      status: 'novo',
      ocorrencias: 1,
      primeiraEm: input.agoraIso,
      ultimaEm: input.agoraIso,
      exemplo: input.exemplo ?? null,
      atualizadoEm: input.agoraIso,
    })
    .onConflictDoUpdate({
      target: dfeErroCenso.fingerprint,
      set: {
        ocorrencias: sql`${dfeErroCenso.ocorrencias} + 1`,
        ultimaEm: input.agoraIso,
        atualizadoEm: input.agoraIso,
        classe: input.classe,
        exemplo: input.exemplo ?? undefined,
      },
    })
    .run()
}

export function get(db: AppDatabase, fingerprint: string): DfeErroCenso | null {
  const row = db.select().from(dfeErroCenso).where(eq(dfeErroCenso.fingerprint, fingerprint)).get()
  return row ? map(row) : null
}

export function listar(
  db: AppDatabase,
  opcoes: { status?: CensoStatus; limite?: number } = {},
): DfeErroCenso[] {
  const base = db.select().from(dfeErroCenso)
  const rows = opcoes.status
    ? base
        .where(eq(dfeErroCenso.status, opcoes.status))
        .orderBy(desc(dfeErroCenso.ultimaEm))
        .limit(Math.max(1, Math.min(opcoes.limite ?? 100, 500)))
        .all()
    : base
        .orderBy(desc(dfeErroCenso.ultimaEm))
        .limit(Math.max(1, Math.min(opcoes.limite ?? 100, 500)))
        .all()
  return rows.map(map)
}

/**
 * Triagem: só sai de `novo` com decisão explícita. `regra-criada` exige a
 * referência da regra; `descartado` exige justificativa no campo de regra.
 */
export function triar(
  db: AppDatabase,
  input: {
    fingerprint: string
    status: Exclude<CensoStatus, 'novo'>
    regraRef?: string | null
    fixtureRef?: string | null
    agoraIso: string
  },
): boolean {
  if (input.status === 'regra-criada' && !input.regraRef) return false
  if (input.status === 'descartado' && !input.regraRef) return false
  const res = db
    .update(dfeErroCenso)
    .set({
      status: input.status,
      regraRef: input.regraRef ?? null,
      fixtureRef: input.fixtureRef ?? null,
      atualizadoEm: input.agoraIso,
    })
    .where(and(eq(dfeErroCenso.fingerprint, input.fingerprint), eq(dfeErroCenso.status, 'novo')))
    .run()
  return res.changes > 0
}

/** Fingerprints sem triagem: o KPI de "erros não mapeados". */
export function contarAbertos(db: AppDatabase): number {
  const row = db
    .select({ total: sql<number>`count(*)` })
    .from(dfeErroCenso)
    .where(eq(dfeErroCenso.status, 'novo'))
    .get()
  return Number(row?.total ?? 0)
}
