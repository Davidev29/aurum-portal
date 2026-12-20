import { eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeSigaRecuperacao } from '../../db/schema'
import type { DfeSigaRecuperacaoRow } from '../../db/schema'
import type { SigaFalhaClasse } from '../dfe-siga-sessao-fonte'

/**
 * Estado durável da recuperação de sessão SIGA (camadas L1–L4).
 *
 * Fica no banco porque o orçamento de recuperação precisa sobreviver a
 * reinício do app: sem isso cada boot recomeçaria o ciclo e martelaria o
 * portal. A classe da falha decide a política: só SESSAO/CERTIFICADO escalam a
 * cascata L1→L4 (5 min, 15 min, 1 h, 6 h); CONTRATO, THROTTLE, CAPTCHA e
 * TRANSIENTE têm prazo próprio e nunca limpam a partição. Um sucesso zera os
 * ciclos e, se a empresa estava em reciclagem/estacionamento, abre época nova.
 */
export type SigaRecuperacaoFase =
  'sadio' | 'renovando' | 'reiniciando' | 'reciclando' | 'estacionado'

export interface SigaRecuperacaoEstado {
  companyId: string
  fase: SigaRecuperacaoFase
  /** Classe da última falha (null após sucesso). */
  classe: SigaFalhaClasse | null
  motivo: string | null
  ciclos: number
  epoca: number
  proximaEm: string
  ultimoSucessoEm: string | null
  atualizadoEm: string
}

/** Backoff por ciclo de sessão: 5 min, 15 min, 1 h e 6 h (o último se repete). */
const BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000]

/** Prazos próprios por classe que não é falha de sessão. */
const ESPERA_POR_CLASSE: Record<Exclude<SigaFalhaClasse, 'SESSAO' | 'CERTIFICADO'>, number> = {
  CAPTCHA: 24 * 60 * 60_000,
  THROTTLE: 60 * 60_000,
  CONTRATO: 6 * 60 * 60_000,
  TRANSIENTE: 5 * 60_000,
  DESCONHECIDO: 15 * 60_000,
}

function mapa(row: DfeSigaRecuperacaoRow): SigaRecuperacaoEstado {
  return {
    companyId: row.companyId,
    fase: (row.fase as SigaRecuperacaoFase) ?? 'sadio',
    classe: (row.classe as SigaFalhaClasse | null) ?? null,
    motivo: row.motivo ?? null,
    ciclos: row.ciclos ?? 0,
    epoca: row.epoca ?? 0,
    proximaEm: row.proximaEm,
    ultimoSucessoEm: row.ultimoSucessoEm ?? null,
    atualizadoEm: row.atualizadoEm,
  }
}

/** Fase pela quantidade de falhas de sessão seguidas. */
export function faseDeCiclos(ciclos: number): SigaRecuperacaoFase {
  if (ciclos <= 0) return 'sadio'
  if (ciclos === 1) return 'renovando'
  if (ciclos === 2) return 'reiniciando'
  if (ciclos <= 4) return 'reciclando'
  return 'estacionado'
}

/** Espera após a n-ésima falha de sessão (1-based), em ms. */
export function backoffDeCiclos(ciclos: number): number {
  return BACKOFF_MS[Math.min(Math.max(ciclos, 1) - 1, BACKOFF_MS.length - 1)]!
}

/**
 * Próximo estado de recuperação para uma falha de classe conhecida.
 *
 * Determinístico e sem relógio: a classe decide se a cascata de sessão avança
 * (SESSAO/CERTIFICADO) ou se o caso tem prazo próprio. Falha de contrato nunca
 * escala a cascata: uma planilha com layout novo não conserta sessão limpando
 * cookies, só desperdiça SSO e atrasa a empresa.
 */
export function planejarRecuperacao(
  classe: SigaFalhaClasse,
  ciclosAtuais: number,
): { fase: SigaRecuperacaoFase; ciclos: number; esperaMs: number } {
  if (classe === 'SESSAO' || classe === 'CERTIFICADO') {
    const ciclos = Math.max(ciclosAtuais, 0) + 1
    return { fase: faseDeCiclos(ciclos), ciclos, esperaMs: backoffDeCiclos(ciclos) }
  }
  const fase: SigaRecuperacaoFase =
    classe === 'CAPTCHA' || classe === 'CONTRATO'
      ? 'estacionado'
      : classe === 'THROTTLE'
        ? 'reciclando'
        : 'renovando'
  return { fase, ciclos: Math.max(ciclosAtuais, 0), esperaMs: ESPERA_POR_CLASSE[classe] }
}

export function estado(db: AppDatabase, companyId: string): SigaRecuperacaoEstado | null {
  const row = db
    .select()
    .from(dfeSigaRecuperacao)
    .where(eq(dfeSigaRecuperacao.companyId, companyId))
    .get()
  return row ? mapa(row) : null
}

/** Pode tentar agora? Sem linha ou prazo vencido = sim. */
export function podeTentar(
  db: AppDatabase,
  companyId: string,
  agoraIso: string,
): { permitido: boolean; estado: SigaRecuperacaoEstado | null } {
  const atual = estado(db, companyId)
  if (!atual) return { permitido: true, estado: null }
  return { permitido: atual.proximaEm <= agoraIso, estado: atual }
}

/**
 * Registra uma falha (uma por empresa por rodada) e devolve o novo estado com
 * a fase, a classe e a próxima tentativa calculadas.
 */
export function registrarFalha(
  db: AppDatabase,
  input: { companyId: string; motivo: string; agoraIso: string; classe?: SigaFalhaClasse },
): SigaRecuperacaoEstado {
  const atual = estado(db, input.companyId)
  const classe = input.classe ?? 'SESSAO'
  const plano = planejarRecuperacao(classe, atual?.ciclos ?? 0)
  const proximaEm = new Date(Date.parse(input.agoraIso) + plano.esperaMs).toISOString()
  const motivo = input.motivo.slice(0, 300)
  db.insert(dfeSigaRecuperacao)
    .values({
      companyId: input.companyId,
      fase: plano.fase,
      classe,
      motivo,
      ciclos: plano.ciclos,
      epoca: atual?.epoca ?? 0,
      proximaEm,
      ultimoSucessoEm: atual?.ultimoSucessoEm ?? null,
      atualizadoEm: input.agoraIso,
    })
    .onConflictDoUpdate({
      target: dfeSigaRecuperacao.companyId,
      set: {
        fase: plano.fase,
        classe,
        motivo,
        ciclos: plano.ciclos,
        proximaEm,
        atualizadoEm: input.agoraIso,
      },
    })
    .run()
  return {
    companyId: input.companyId,
    fase: plano.fase,
    classe,
    motivo,
    ciclos: plano.ciclos,
    epoca: atual?.epoca ?? 0,
    proximaEm,
    ultimoSucessoEm: atual?.ultimoSucessoEm ?? null,
    atualizadoEm: input.agoraIso,
  }
}

/**
 * Sucesso de coleta: zera ciclos e volta a `sadio`. Sair de
 * reciclagem/estacionamento abre época nova. Empresa sem linha não cria
 * linha (saúde não ocupa espaço).
 */
export function registrarSucesso(
  db: AppDatabase,
  input: { companyId: string; agoraIso: string },
): void {
  const atual = estado(db, input.companyId)
  if (!atual) return
  const saiuDaEspera = atual.fase === 'reciclando' || atual.fase === 'estacionado'
  db.update(dfeSigaRecuperacao)
    .set({
      fase: 'sadio',
      classe: null,
      motivo: null,
      ciclos: 0,
      epoca: atual.epoca + (saiuDaEspera ? 1 : 0),
      proximaEm: input.agoraIso,
      ultimoSucessoEm: input.agoraIso,
      atualizadoEm: input.agoraIso,
    })
    .where(eq(dfeSigaRecuperacao.companyId, input.companyId))
    .run()
}

/** Remove o estado (ex.: empresa excluída ou reparo manual). */
export function limpar(db: AppDatabase, companyId: string): void {
  db.delete(dfeSigaRecuperacao).where(eq(dfeSigaRecuperacao.companyId, companyId)).run()
}
