import type { AppDatabase } from '../../db/database'
import {
  devolver,
  estado,
  garantir,
  registrarBloqueio,
  reservar,
} from '../repositories/dfe-orcamentos'
import type { DimensaoOrcamento, ReservaOrcamento } from './tipos'

/**
 * Governador de orçamento do orquestrador autônomo.
 *
 * É o ponto único de reserva por dimensão REAL (SEFAZ por CNPJ, SVRS por IP,
 * sessão SIGA, certificado, empresa). Cada dimensão tem contador e limite
 * próprios: fundi-las num contador só erraria para mais ou para menos em pelo
 * menos uma. O débito atômico mora no repositório (`reservar` é um único
 * UPDATE condicional); aqui ficam a composição de conjuntos, a devolução em
 * falha e o bloqueio durável.
 *
 * Nenhuma função lê o relógio do sistema: `agoraIso` entra por parâmetro (o
 * orquestrador injeta um GovernadorDeps), o que torna janela, bloqueio e
 * expiração determinísticos nos testes.
 */

/** Relógio injetável do orquestrador; os testes trocam por um relógio fixo. */
export interface GovernadorDeps {
  agoraIso: () => string
}

/**
 * Limites iniciais por dimensão (docs/estudos/ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md §5.5).
 *
 * São apenas o valor de criação da linha: um limite já existente no banco
 * nunca é sobrescrito por estes números.
 */
export const LIMITES_PADRAO: Record<DimensaoOrcamento, number> = {
  sefaz: 18,
  svrs: 10,
  siga: 1,
  certificado: 1,
  empresa: 1,
}

/**
 * Garante a linha de cada (dimensão, chave).
 *
 * Idempotente e conservadora: cria com o limite padrão da dimensão, mas se a
 * linha já existe mantém o limite vigente (pode ter sido ajustado por
 * configuração ou por um breaker mais restritivo).
 */
export function garantirReservas(
  db: AppDatabase,
  reservas: ReservaOrcamento[],
  agoraIso: string,
): void {
  for (const reserva of reservas) {
    garantir(db, {
      dimensao: reserva.dimensao,
      chave: reserva.chave,
      limite: LIMITES_PADRAO[reserva.dimensao],
      agoraIso,
    })
  }
}

/**
 * Reserva o conjunto em ordem, tudo ou nada.
 *
 * Se uma reserva falha, as anteriores já concedidas são devolvidas ao pool
 * antes de retornar: uma ativação nunca começa com cota parcial presa. A
 * atomicidade por linha vem do UPDATE condicional do repositório; o conjunto
 * é recomposto pela devolução.
 *
 * As linhas precisam existir (chame `garantirReservas` antes): sem linha o
 * repositório responde `sem-linha` e nada é reservado.
 */
export function reservarReservas(
  db: AppDatabase,
  reservas: ReservaOrcamento[],
  agoraIso: string,
): { ok: true } | { ok: false; retryAt: string; motivo: string; reserva: ReservaOrcamento } {
  const concedidas: ReservaOrcamento[] = []
  let falha: { retryAt: string; motivo: string; reserva: ReservaOrcamento } | null = null
  try {
    for (const reserva of reservas) {
      const resultado = reservar(db, {
        dimensao: reserva.dimensao,
        chave: reserva.chave,
        n: reserva.n,
        agoraIso,
      })
      if (resultado.ok) {
        concedidas.push(reserva)
        continue
      }
      falha = { retryAt: resultado.retryAt, motivo: resultado.motivo, reserva }
      break
    }
  } catch (erro) {
    // Exceção no meio do conjunto (ex.: SQLite indisponível) também não pode
    // deixar cota presa; devolve o que já foi debitado e propaga o erro.
    devolverReservas(db, concedidas, agoraIso)
    throw erro
  }
  if (falha) {
    // Devolução fora do try: se o próprio devolver falhar, não devolvemos de novo.
    devolverReservas(db, concedidas, agoraIso)
    return { ok: false, retryAt: falha.retryAt, motivo: falha.motivo, reserva: falha.reserva }
  }
  return { ok: true }
}

/** Devolve reservas não usadas ao pool (reserva elástica / falha antes da chamada). */
export function devolverReservas(
  db: AppDatabase,
  reservas: ReservaOrcamento[],
  agoraIso: string,
): void {
  for (const reserva of reservas) {
    devolver(db, {
      dimensao: reserva.dimensao,
      chave: reserva.chave,
      n: reserva.n,
      agoraIso,
    })
  }
}

/**
 * Garante, reserva e executa `fn` sob a cota.
 *
 * Contrato de posse (importante): no sucesso a reserva NÃO é devolvida. A
 * chamada externa aconteceu e a cota foi consumida; devolver aqui permitiria
 * estourar o limite do portal. Se `fn` lançar, a reserva TAMBÉM permanece
 * consumida e a exceção propaga: quem chamou decide explicitamente entre
 * registrar bloqueio (recusa do portal) ou devolver (falha antes de qualquer
 * chamada externa). Nada neste módulo engole erro nem libera cota sozinho.
 */
export async function comReservas<T>(
  db: AppDatabase,
  reservas: ReservaOrcamento[],
  agoraIso: string,
  fn: () => Promise<T>,
): Promise<{ ok: true; valor: T } | { ok: false; retryAt: string; motivo: string }> {
  garantirReservas(db, reservas, agoraIso)
  const reservado = reservarReservas(db, reservas, agoraIso)
  if (!reservado.ok) {
    return { ok: false, retryAt: reservado.retryAt, motivo: reservado.motivo }
  }
  return { ok: true, valor: await fn() }
}

/**
 * Registra bloqueio durável da dimensão/chave até `ateIso`.
 *
 * Garante a linha antes porque `registrarBloqueio` é um UPDATE: um bloqueio
 * para chave ainda não vista sumiria em silêncio. O bloqueio existente nunca
 * é encurtado (o CASE do repositório só estende).
 */
export function bloquear(
  db: AppDatabase,
  dimensao: DimensaoOrcamento,
  chave: string,
  ateIso: string,
  agoraIso: string,
): void {
  garantir(db, { dimensao, chave, limite: LIMITES_PADRAO[dimensao], agoraIso })
  registrarBloqueio(db, { dimensao, chave, ateIso, agoraIso })
}

/**
 * Cota restante e bloqueio persistido da dimensão/chave.
 *
 * `bloqueadoAte` é o valor bruto gravado (pode já estar no passado): sem
 * relógio no contrato desta leitura, quem chama compara com o seu `agoraIso`.
 * `restante` reflete a janela corrente; uma janela vencida só é zerada na
 * próxima reserva.
 */
export function disponivel(
  db: AppDatabase,
  dimensao: DimensaoOrcamento,
  chave: string,
): { restante: number | null; bloqueadoAte: string | null } {
  const atual = estado(db, dimensao, chave)
  if (!atual) return { restante: null, bloqueadoAte: null }
  return {
    restante: Math.max(0, atual.limite - atual.contagem),
    bloqueadoAte: atual.bloqueadoAte,
  }
}
