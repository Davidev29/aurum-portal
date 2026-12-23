import { and, asc, eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeFilaTentativas, type DfeFilaTentativaRow } from '../../db/schema'

/**
 * Histórico append-only por tentativa das filas fiscais (v68).
 *
 * Cada transição relevante de `dfe_chave_jobs`/`dfe_portal_jobs` vira uma
 * linha imutável (triggers no-update/no-delete no banco). Os contadores
 * `attempts` das filas continuam existindo: este histórico é a trilha do
 * porquê, não o placar.
 */

export type FilaTentativa = 'chave' | 'portal'

export type EventoTentativa =
  | 'enfileirado'
  | 'reaberto'
  | 'reivindicado'
  | 'liberado'
  | 'recuperado'
  | 'estacionado'
  | 'cancelado'
  | 'migrado'

export interface RegistrarTentativaInput {
  fila: FilaTentativa
  jobId: string
  companyId?: string | null
  chaveAcesso?: string | null
  evento: EventoTentativa
  statusAnterior?: string | null
  statusNovo?: string | null
  tentativa?: number | null
  motivo?: string | null
  em: string
}

export function registrar(db: AppDatabase, input: RegistrarTentativaInput): void {
  db.insert(dfeFilaTentativas)
    .values({
      fila: input.fila,
      jobId: input.jobId,
      companyId: input.companyId ?? null,
      chaveAcesso: input.chaveAcesso ?? null,
      evento: input.evento,
      statusAnterior: input.statusAnterior ?? null,
      statusNovo: input.statusNovo ?? null,
      tentativa: input.tentativa ?? null,
      motivo: input.motivo ? input.motivo.slice(0, 1000) : null,
      em: input.em,
    })
    .run()
}

function map(row: DfeFilaTentativaRow) {
  return {
    seq: row.seq,
    fila: row.fila as FilaTentativa,
    jobId: row.jobId,
    companyId: row.companyId ?? null,
    chaveAcesso: row.chaveAcesso ?? null,
    evento: row.evento as EventoTentativa,
    statusAnterior: row.statusAnterior ?? null,
    statusNovo: row.statusNovo ?? null,
    tentativa: row.tentativa ?? null,
    motivo: row.motivo ?? null,
    em: row.em,
  }
}

/** Trilha de um job, em ordem cronológica (mais antiga primeiro). */
export function listarPorJob(db: AppDatabase, fila: FilaTentativa, jobId: string) {
  return db
    .select()
    .from(dfeFilaTentativas)
    .where(and(eq(dfeFilaTentativas.fila, fila), eq(dfeFilaTentativas.jobId, jobId)))
    .orderBy(asc(dfeFilaTentativas.seq))
    .all()
    .map(map)
}

/** Últimas linhas da fila (painel/diagnóstico). */
export function listarRecentes(db: AppDatabase, fila: FilaTentativa, limite = 100) {
  return db
    .select()
    .from(dfeFilaTentativas)
    .where(eq(dfeFilaTentativas.fila, fila))
    .orderBy(asc(dfeFilaTentativas.seq))
    .limit(Math.max(1, Math.min(limite, 1000)))
    .all()
    .map(map)
}
