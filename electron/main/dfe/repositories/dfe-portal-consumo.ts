import { eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfePortalConsumo } from '../../db/schema'

/**
 * Orçamento durável dos portais fiscais (v54), compartilhado por IP entre
 * empresas e reinícios do app.
 *
 * O Portal SVRS bloqueia por IP ("múltiplas consultas"), não por CNPJ: um
 * contador em memória por empresa não protege nada. Limite conservador +
 * circuit breaker com escalonamento é o que evita repetir o bloqueio.
 */
export const SERVICO_SVRS = 'svrs-download-xml'

/** Janela móvel de consultas ao SVRS. Desconhecido o limite oficial: conservador. */
export const LIMITE_SVRS_POR_HORA = 10
const JANELA_MS = 60 * 60_000
const TETO_BLOQUEIO_MS = 6 * 60 * 60_000

function ler(db: AppDatabase, servico: string) {
  return db.select().from(dfePortalConsumo).where(eq(dfePortalConsumo.servico, servico)).get()
}

function garantir(db: AppDatabase, servico: string, nowIso: string) {
  const atual = ler(db, servico)
  if (atual) return atual
  db.insert(dfePortalConsumo)
    .values({ servico, janelaCount: 0, updatedAt: nowIso })
    .onConflictDoNothing()
    .run()
  return ler(db, servico)!
}

/** Bloqueio ativo (ISO) ou null. */
export function portalBloqueadoAte(
  db: AppDatabase,
  nowMs: number = Date.now(),
  servico = SERVICO_SVRS,
): string | null {
  const row = ler(db, servico)
  if (!row?.bloqueadoAte) return null
  const ate = Date.parse(row.bloqueadoAte)
  return Number.isFinite(ate) && ate > nowMs ? row.bloqueadoAte : null
}

/**
 * Debita UMA consulta da janela. `permitido:false` quando o limite estourou
 * ou quando o serviço está bloqueado (com `bloqueadoAte` para agendar).
 */
export function consumirPortal(
  db: AppDatabase,
  nowMs: number = Date.now(),
  servico = SERVICO_SVRS,
  limite = LIMITE_SVRS_POR_HORA,
): { permitido: boolean; restantes: number; janelaInicio: string; bloqueadoAte: string | null } {
  const nowIso = new Date(nowMs).toISOString()
  const row = garantir(db, servico, nowIso)
  const bloqueadoAte = portalBloqueadoAte(db, nowMs, servico)
  if (bloqueadoAte) {
    return {
      permitido: false,
      restantes: 0,
      janelaInicio: row.janelaInicio ?? nowIso,
      bloqueadoAte,
    }
  }
  const inicioMs = row.janelaInicio ? Date.parse(row.janelaInicio) : NaN
  let janelaInicio = row.janelaInicio
  let count = row.janelaCount
  if (!janelaInicio || !Number.isFinite(inicioMs) || nowMs - inicioMs >= JANELA_MS) {
    janelaInicio = nowIso
    count = 0
  }
  if (count >= limite) {
    return { permitido: false, restantes: 0, janelaInicio, bloqueadoAte: null }
  }
  count += 1
  db.update(dfePortalConsumo)
    .set({ janelaInicio, janelaCount: count, updatedAt: nowIso })
    .where(eq(dfePortalConsumo.servico, servico))
    .run()
  return {
    permitido: true,
    restantes: Math.max(0, limite - count),
    janelaInicio,
    bloqueadoAte: null,
  }
}

/**
 * Fotografia da janela para o painel: quantas consultas já foram usadas na
 * hora corrente, quanto resta e se há bloqueio ativo. Somente leitura.
 */
export function resumoJanela(
  db: AppDatabase,
  nowMs: number = Date.now(),
  servico = SERVICO_SVRS,
): {
  janelaInicio: string
  usadas: number
  limite: number
  restantes: number
  bloqueadoAte: string | null
  ultimoErro: string | null
} {
  const row = ler(db, servico)
  const bloqueadoAte = portalBloqueadoAte(db, nowMs, servico)
  const inicioMs = row?.janelaInicio ? Date.parse(row.janelaInicio) : NaN
  const valida = Number.isFinite(inicioMs) && nowMs - inicioMs < JANELA_MS
  const usadas = valida ? (row?.janelaCount ?? 0) : 0
  return {
    janelaInicio: valida ? row!.janelaInicio! : new Date(nowMs).toISOString(),
    usadas,
    limite: LIMITE_SVRS_POR_HORA,
    restantes: Math.max(0, LIMITE_SVRS_POR_HORA - usadas),
    bloqueadoAte,
    ultimoErro: row?.lastError ?? null,
  }
}

/**
 * Registra bloqueio do portal. Escalona quando já havia bloqueio ativo
 * (1h → 2h → ... até 6h) em vez de reiniciar sempre em 1h, que era o que
 * permitia um novo ciclo de martelada a cada hora.
 */
export function registrarBloqueioPortal(
  db: AppDatabase,
  nowMs: number,
  duracaoMs: number,
  motivo: string,
  servico = SERVICO_SVRS,
): string {
  const nowIso = new Date(nowMs).toISOString()
  const row = garantir(db, servico, nowIso)
  const existente = row.bloqueadoAte ? Date.parse(row.bloqueadoAte) : NaN
  const base = Number.isFinite(existente) && existente > nowMs ? existente : nowMs
  const untilMs = Math.min(base + duracaoMs, nowMs + TETO_BLOQUEIO_MS)
  const bloqueadoAte = new Date(untilMs).toISOString()
  db.update(dfePortalConsumo)
    .set({ bloqueadoAte, lastError: motivo.slice(0, 500), updatedAt: nowIso })
    .where(eq(dfePortalConsumo.servico, servico))
    .run()
  return bloqueadoAte
}
