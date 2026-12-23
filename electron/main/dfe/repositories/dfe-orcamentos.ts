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

/**
 * Créditos de reserva já debitados e ainda não usados por uma chamada externa.
 *
 * O despachante do orquestrador reserva a cota SVRS ANTES de ativar o
 * especialista; quando o especialista finalmente chama o portal, o adapter de
 * `dfe-portal-consumo` consome este crédito em vez de debitar a mesma chamada
 * uma segunda vez. O débito durável continua sendo um só (na linha do banco);
 * o crédito é só o encontro entre quem reservou e quem usou, dentro da mesma
 * execução. Escopo por banco (WeakMap) para nunca vazar entre execuções/testes.
 */
const creditosPorBanco = new WeakMap<AppDatabase, Map<string, number>>()

function creditos(db: AppDatabase): Map<string, number> {
  let mapa = creditosPorBanco.get(db)
  if (!mapa) {
    mapa = new Map()
    creditosPorBanco.set(db, mapa)
  }
  return mapa
}

function chaveCredito(dimensao: DimensaoOrcamento, chave: string): string {
  return `${dimensao}\u0000${chave}`
}

function somarCredito(
  db: AppDatabase,
  dimensao: DimensaoOrcamento,
  chave: string,
  n: number,
): void {
  const mapa = creditos(db)
  const k = chaveCredito(dimensao, chave)
  mapa.set(k, (mapa.get(k) ?? 0) + n)
}

/**
 * Consome um crédito de reserva. `true` = a chamada já foi paga por uma reserva
 * anterior e NÃO deve ser debitada de novo.
 */
export function consumirCredito(
  db: AppDatabase,
  dimensao: DimensaoOrcamento,
  chave: string,
  n = 1,
): boolean {
  const mapa = creditos(db)
  const k = chaveCredito(dimensao, chave)
  const atual = mapa.get(k) ?? 0
  if (atual < n) return false
  if (atual === n) mapa.delete(k)
  else mapa.set(k, atual - n)
  return true
}

/** Desconta créditos devolvidos (reserva elástica que não virou chamada). */
function descontarCredito(
  db: AppDatabase,
  dimensao: DimensaoOrcamento,
  chave: string,
  n: number,
): void {
  const mapa = creditos(db)
  const k = chaveCredito(dimensao, chave)
  const atual = mapa.get(k) ?? 0
  const novo = Math.max(0, atual - n)
  if (novo === 0) mapa.delete(k)
  else mapa.set(k, novo)
}

/** Créditos pendentes (diagnóstico/painel e testes). */
export function creditosPendentes(
  db: AppDatabase,
  dimensao: DimensaoOrcamento,
  chave: string,
): number {
  return creditos(db).get(chaveCredito(dimensao, chave)) ?? 0
}

export interface OrcamentoEstado {
  dimensao: DimensaoOrcamento
  chave: string
  janelaInicio: string | null
  contagem: number
  limite: number
  bloqueadoAte: string | null
  /** Último instante de bloqueio gravado (mesmo após expirar). */
  ultimoBloqueioAt: string | null
  /** Consecutivas de recusa registradas (escalonamento 1h→2h→4h→6h). */
  recusas: number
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
      ultimoBloqueioAt: null,
      recusas: 0,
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
    ultimoBloqueioAt: row.ultimoBloqueioAt ?? null,
    recusas: row.recusas ?? 0,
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
  if (res.changes > 0) {
    // A reserva vira crédito para a chamada externa que a usará: sem isso o
    // adapter do portal debitaria a mesma chamada de novo.
    if (input.dimensao === 'svrs') somarCredito(db, input.dimensao, input.chave, n)
    return { ok: true }
  }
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
    /** Motivo observado (exibido no painel); nunca substitui um bloqueio maior. */
    motivo?: string | null
  },
): void {
  db.run(sql`
    UPDATE dfe_orcamentos
       SET bloqueado_ate = CASE
             WHEN bloqueado_ate IS NULL OR bloqueado_ate < ${input.ateIso}
             THEN ${input.ateIso} ELSE bloqueado_ate END,
           ultimo_bloqueio_ate = ${input.ateIso},
           atualizado_em = ${input.agoraIso},
           ultimo_erro = COALESCE(${input.motivo ?? null}, ultimo_erro)
     WHERE dimensao = ${input.dimensao} AND chave = ${input.chave}
  `)
}

/**
 * Marca uma chamada como bem-sucedida (download obtido/qualquer resposta que
 * não foi recusa): zera o contador de recusas consecutivas para que a próxima
 * recusa reinicie o escalonamento em 1h.
 */
export function registrarSucesso(
  db: AppDatabase,
  input: { dimensao: DimensaoOrcamento; chave: string; agoraIso: string },
): void {
  db.run(sql`
    UPDATE dfe_orcamentos
       SET recusas = 0,
           atualizado_em = ${input.agoraIso}
     WHERE dimensao = ${input.dimensao} AND chave = ${input.chave}
  `)
}

/** Todas as linhas de uma dimensão (painel e reconciliação de janela). */
export function listarPorDimensao(db: AppDatabase, dimensao: DimensaoOrcamento): OrcamentoEstado[] {
  return db
    .select()
    .from(dfeOrcamentos)
    .where(eq(dfeOrcamentos.dimensao, dimensao))
    .all()
    .map((row) => ({
      dimensao: row.dimensao as DimensaoOrcamento,
      chave: row.chave,
      janelaInicio: row.janelaInicio ?? null,
      contagem: row.contagem ?? 0,
      limite: row.limite,
      bloqueadoAte: row.bloqueadoAte ?? null,
      ultimoBloqueioAt: row.ultimoBloqueioAt ?? null,
      recusas: row.recusas ?? 0,
      atualizadoEm: row.atualizadoEm,
    }))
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
  // A reserva devolvida não pode continuar valendo como crédito de chamada.
  if (input.dimensao === 'svrs') descontarCredito(db, input.dimensao, input.chave, input.n)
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
