import { and, eq, sql } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeOrcamentos } from '../../db/schema'
import type { DimensaoOrcamento } from '../orquestrador/tipos'

/**
 * Um contador por dimensão REAL de orçamento.
 *
 * Dimensões diferentes têm donos e limites diferentes (SEFAZ por CNPJ, SVRS
 * por IP, sessão SIGA, certificado, empresa); fundi-las num "governador" que
 * soma tudo erraria para mais ou para menos em pelo menos uma. O débito é
 * atômico e condicional: nunca leitura-modificação-escrita fora do banco.
 */

export const JANELA_PADRAO_MS = 60 * 60_000

export interface OrcamentoEstado {
  dimensao: DimensaoOrcamento
  chave: string
  janelaInicio: string | null
  contagem: number
  limite: number
  bloqueadoAte: string | null
  atualizadoEm: string
}

export type ReservaResultado =
  { ok: true } | { ok: false; motivo: 'bloqueado' | 'limite' | 'sem-linha'; retryAt: string }

/** Cria a linha da dimensão (idempotente). Sem linha, nenhuma reserva ocorre. */
export function garantir(
  db: AppDatabase,
  input: {
    dimensao: DimensaoOrcamento
    chave: string
    limite: number
    agoraIso: string
  },
): void {
  db.insert(dfeOrcamentos)
    .values({
      dimensao: input.dimensao,
      chave: input.chave,
      janelaInicio: null,
      contagem: 0,
      limite: input.limite,
      bloqueadoAte: null,
      atualizadoEm: input.agoraIso,
    })
    .onConflictDoNothing()
    .run()
}

export function estado(
  db: AppDatabase,
  dimensao: DimensaoOrcamento,
  chave: string,
): OrcamentoEstado | null {
  const row = db
    .select()
    .from(dfeOrcamentos)
    .where(and(eq(dfeOrcamentos.dimensao, dimensao), eq(dfeOrcamentos.chave, chave)))
    .get()
  if (!row) return null
  return {
    dimensao: row.dimensao as DimensaoOrcamento,
    chave: row.chave,
    janelaInicio: row.janelaInicio ?? null,
    contagem: row.contagem ?? 0,
    limite: row.limite,
    bloqueadoAte: row.bloqueadoAte ?? null,
    atualizadoEm: row.atualizadoEm,
  }
}

/**
 * Reserva `n` na janela da dimensão.
 *
 * A atualização condicional faz reset da janela, soma e verifica o limite numa
 * única instrução SQL: duas lanes concorrentes nunca passam do limite juntas.
 */
export function reservar(
  db: AppDatabase,
  input: {
    dimensao: DimensaoOrcamento
    chave: string
    n?: number
    agoraIso: string
    janelaMs?: number
  },
): ReservaResultado {
  const n = input.n ?? 1
  const janelaMs = input.janelaMs ?? JANELA_PADRAO_MS
  const janelaLimite = new Date(Date.parse(input.agoraIso) - janelaMs).toISOString()
  const res = db.run(sql`
    UPDATE dfe_orcamentos
       SET janela_inicio = CASE
             WHEN janela_inicio IS NULL OR janela_inicio <= ${janelaLimite}
             THEN ${input.agoraIso} ELSE janela_inicio END,
           contagem = CASE
             WHEN janela_inicio IS NULL OR janela_inicio <= ${janelaLimite}
             THEN ${n} ELSE contagem + ${n} END,
           atualizado_em = ${input.agoraIso}
     WHERE dimensao = ${input.dimensao}
       AND chave = ${input.chave}
       AND (bloqueado_ate IS NULL OR bloqueado_ate <= ${input.agoraIso})
       AND (CASE
             WHEN janela_inicio IS NULL OR janela_inicio <= ${janelaLimite}
             THEN ${n} ELSE contagem + ${n} END) <= limite
  `)
  if (res.changes > 0) return { ok: true }
  const atual = estado(db, input.dimensao, input.chave)
  if (!atual) return { ok: false, motivo: 'sem-linha', retryAt: input.agoraIso }
  if (atual.bloqueadoAte && atual.bloqueadoAte > input.agoraIso) {
    return { ok: false, motivo: 'bloqueado', retryAt: atual.bloqueadoAte }
  }
  const retryAt = atual.janelaInicio
    ? new Date(Date.parse(atual.janelaInicio) + janelaMs).toISOString()
    : input.agoraIso
  return { ok: false, motivo: 'limite', retryAt }
}

/** Bloqueio durável (ex.: 429/656): nunca encurta o existente. */
export function registrarBloqueio(
  db: AppDatabase,
  input: {
    dimensao: DimensaoOrcamento
    chave: string
    ateIso: string
    agoraIso: string
  },
): void {
  db.run(sql`
    UPDATE dfe_orcamentos
       SET bloqueado_ate = CASE
             WHEN bloqueado_ate IS NULL OR bloqueado_ate < ${input.ateIso}
             THEN ${input.ateIso} ELSE bloqueado_ate END,
           atualizado_em = ${input.agoraIso}
     WHERE dimensao = ${input.dimensao} AND chave = ${input.chave}
  `)
}

/** Devolve reserva não usada ao pool (reserva elástica). */
export function devolver(
  db: AppDatabase,
  input: { dimensao: DimensaoOrcamento; chave: string; n: number; agoraIso: string },
): void {
  db.run(sql`
    UPDATE dfe_orcamentos
       SET contagem = MAX(0, contagem - ${input.n}), atualizado_em = ${input.agoraIso}
     WHERE dimensao = ${input.dimensao} AND chave = ${input.chave}
  `)
}

/** Cota restante na janela atual (para prioridade e painel). */
export function cotaRestante(
  db: AppDatabase,
  dimensao: DimensaoOrcamento,
  chave: string,
): number | null {
  const atual = estado(db, dimensao, chave)
  if (!atual) return null
  return Math.max(0, atual.limite - atual.contagem)
}
