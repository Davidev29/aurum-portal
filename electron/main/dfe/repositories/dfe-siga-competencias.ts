import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeSigaCompetencias } from '../../db/schema'
import type { DfeSigaCompetenciaRow } from '../../db/schema'

/**
 * Fila durável da coleta de chaves de saída no SIGA: uma linha por
 * empresa+modelo+competência. Um crash perde no máximo o mês em execução;
 * cada mês tem status próprio (concluído, parcial, sem dados, erro) e o
 * mês corrente nunca é fechado como concluído.
 */
export type DfeSigaCompetenciaStatus =
  'pendente' | 'executando' | 'concluido' | 'parcial' | 'sem-dados' | 'erro' | 'cancelado'

export interface DfeSigaCompetencia {
  id: string
  companyId: string
  cnpj: string
  modelo: string
  competencia: string
  tipoOperacao: string
  status: DfeSigaCompetenciaStatus
  origem: string
  attempts: number
  nextRetryAt: string | null
  lastError: string | null
  chaves: number
  enfileiradas: number
  documentadas: number
  lockedAt: string | null
  lockedUntil: string | null
  createdAt: string
  updatedAt: string
}

function map(row: DfeSigaCompetenciaRow): DfeSigaCompetencia {
  return {
    id: row.id,
    companyId: row.companyId,
    cnpj: row.cnpj,
    modelo: row.modelo,
    competencia: row.competencia,
    tipoOperacao: row.tipoOperacao ?? 'SAIDA',
    status: (row.status as DfeSigaCompetenciaStatus) ?? 'pendente',
    origem: row.origem,
    attempts: row.attempts,
    nextRetryAt: row.nextRetryAt,
    lastError: row.lastError,
    chaves: row.chaves,
    enfileiradas: row.enfileiradas,
    documentadas: row.documentadas,
    lockedAt: row.lockedAt,
    lockedUntil: row.lockedUntil,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** Statuses que ainda podem ser processados. */
const RETOMAVEIS: DfeSigaCompetenciaStatus[] = ['pendente', 'parcial', 'erro']

export interface EnsureSigaCompetenciaInput {
  companyId: string
  cnpj: string
  modelo: '55' | '65'
  competencia: string
  tipoOperacao?: 'SAIDA' | 'ENTRADA'
  origem?: string
}

/**
 * Garante a linha da competência. Idempotente e SEM efeito colateral em linha
 * existente: nunca reseta backoff nem reabre um mês concluído.
 */
export function ensure(
  db: AppDatabase,
  input: EnsureSigaCompetenciaInput,
): { id: string; created: boolean; status: DfeSigaCompetenciaStatus } {
  const now = new Date().toISOString()
  const id = randomUUID()
  const tipoOperacao = input.tipoOperacao ?? 'SAIDA'
  db.insert(dfeSigaCompetencias)
    .values({
      id,
      companyId: input.companyId,
      cnpj: input.cnpj,
      modelo: input.modelo,
      competencia: input.competencia,
      tipoOperacao,
      status: 'pendente',
      origem: input.origem ?? 'automatico',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run()
  const row = get(db, input.companyId, input.modelo, input.competencia, tipoOperacao)
  return { id: row?.id ?? id, created: row?.id === id, status: row?.status ?? 'pendente' }
}

export function get(
  db: AppDatabase,
  companyId: string,
  modelo: string,
  competencia: string,
  tipoOperacao: 'SAIDA' | 'ENTRADA' = 'SAIDA',
): DfeSigaCompetencia | null {
  const row = db
    .select()
    .from(dfeSigaCompetencias)
    .where(
      and(
        eq(dfeSigaCompetencias.companyId, companyId),
        eq(dfeSigaCompetencias.modelo, modelo),
        eq(dfeSigaCompetencias.competencia, competencia),
        eq(dfeSigaCompetencias.tipoOperacao, tipoOperacao),
      ),
    )
    .get()
  return row ? map(row) : null
}

export function getById(db: AppDatabase, id: string): DfeSigaCompetencia | null {
  const row = db.select().from(dfeSigaCompetencias).where(eq(dfeSigaCompetencias.id, id)).get()
  return row ? map(row) : null
}

/** Competências prontas para processar (retry vencido ou nunca tentadas). */
export function listDue(
  db: AppDatabase,
  nowIso: string,
  limit: number,
  filtro: { companyIds?: string[]; modelos?: string[]; tiposOperacao?: string[] } = {},
): DfeSigaCompetencia[] {
  const condicoes = [
    or(
      and(
        eq(dfeSigaCompetencias.status, 'pendente'),
        or(isNull(dfeSigaCompetencias.nextRetryAt), lte(dfeSigaCompetencias.nextRetryAt, nowIso)),
      ),
      and(
        inArray(dfeSigaCompetencias.status, ['parcial', 'erro']),
        isNotNull(dfeSigaCompetencias.nextRetryAt),
        lte(dfeSigaCompetencias.nextRetryAt, nowIso),
      ),
    ),
  ]
  if (filtro.companyIds?.length) {
    condicoes.push(inArray(dfeSigaCompetencias.companyId, filtro.companyIds))
  }
  if (filtro.modelos?.length) {
    condicoes.push(inArray(dfeSigaCompetencias.modelo, filtro.modelos))
  }
  if (filtro.tiposOperacao?.length) {
    condicoes.push(inArray(dfeSigaCompetencias.tipoOperacao, filtro.tiposOperacao))
  }
  return db
    .select()
    .from(dfeSigaCompetencias)
    .where(and(...condicoes))
    .orderBy(asc(dfeSigaCompetencias.nextRetryAt), asc(dfeSigaCompetencias.competencia))
    .limit(limit)
    .all()
    .map(map)
}

/**
 * Menor `nextRetryAt` futuro entre linhas retomáveis (de uma empresa ou de
 * todas). É o "próximo trabalho devido" quando NADA está devido agora: o
 * orquestrador/worker agenda o próximo tick por aqui em vez de estacionar a
 * empresa por 24 h e perder o backoff de 5/15/60 min.
 */
export function proximaRetomada(
  db: AppDatabase,
  nowIso: string,
  companyIds?: string[],
): string | null {
  // Linhas já vencidas (nextRetryAt no passado) também contam: o próximo
  // tick deve acordar agora em vez de atrasar para o próximo futuro.
  const condicoes = [
    inArray(dfeSigaCompetencias.status, RETOMAVEIS),
    isNotNull(dfeSigaCompetencias.nextRetryAt),
  ]
  if (companyIds?.length) {
    condicoes.push(inArray(dfeSigaCompetencias.companyId, companyIds))
  }
  const row = db
    .select({ nextRetryAt: dfeSigaCompetencias.nextRetryAt })
    .from(dfeSigaCompetencias)
    .where(and(...condicoes))
    .orderBy(asc(dfeSigaCompetencias.nextRetryAt))
    .limit(1)
    .get()
  return row?.nextRetryAt ?? null
}

/**
 * Compare-and-set do processamento: assume a linha quem a encontra retomável e
 * com lock ausente/vencido. Um segundo worker concorrente recebe false.
 */
export function claim(db: AppDatabase, id: string, nowIso: string, leaseMs: number): boolean {
  const lockedUntil = new Date(Date.parse(nowIso) + leaseMs).toISOString()
  const result = db
    .update(dfeSigaCompetencias)
    .set({
      status: 'executando',
      lockedAt: nowIso,
      lockedUntil,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(dfeSigaCompetencias.id, id),
        inArray(dfeSigaCompetencias.status, RETOMAVEIS),
        or(isNull(dfeSigaCompetencias.lockedUntil), lte(dfeSigaCompetencias.lockedUntil, nowIso)),
      ),
    )
    .run()
  return Number(result.changes ?? 0) > 0
}

/**
 * Devolve à fila linhas presas em 'executando' por queda do app (lock vencido).
 * Conta a tentativa para não repetir para sempre.
 */
export function recoverStale(db: AppDatabase, nowIso: string): number {
  const result = db
    .update(dfeSigaCompetencias)
    .set({
      status: 'pendente',
      attempts: sql`${dfeSigaCompetencias.attempts} + 1`,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(dfeSigaCompetencias.status, 'executando'),
        isNotNull(dfeSigaCompetencias.lockedUntil),
        lte(dfeSigaCompetencias.lockedUntil, nowIso),
      ),
    )
    .run()
  return Number(result.changes ?? 0)
}

export interface FinalizarSigaCompetenciaPatch {
  status: DfeSigaCompetenciaStatus
  attempts?: number
  nextRetryAt?: string | null
  lastError?: string | null
  chaves?: number
  enfileiradas?: number
  documentadas?: number
}

export function finalizar(db: AppDatabase, id: string, patch: FinalizarSigaCompetenciaPatch): void {
  const now = new Date().toISOString()
  db.update(dfeSigaCompetencias)
    .set({
      status: patch.status,
      attempts: patch.attempts,
      nextRetryAt: patch.nextRetryAt,
      lastError: patch.lastError,
      chaves: patch.chaves,
      enfileiradas: patch.enfileiradas,
      documentadas: patch.documentadas,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: now,
    })
    .where(eq(dfeSigaCompetencias.id, id))
    .run()
}

/** Statuses que ainda podem ser processados. */
const ABERTOS: DfeSigaCompetenciaStatus[] = ['pendente', 'executando', 'parcial', 'erro']

/**
 * Vereditos de "seleção de contribuintes vazia" antes de encerrar a empresa
 * como `sem-dados`. Um único veredito não basta: a página pode estar vazia por
 * sessão não autenticada, atraso da SPA ou clique que não navegou.
 */
export const VEREDITOS_SEM_CONTRIBUINTE_PARA_TERMINAL = 5

/**
 * Registra UM veredito de "não apareceu na seleção de contribuintes".
 *
 * Incrementa as tentativas de TODAS as linhas abertas da empresa (não só da
 * linha reivindicada: o veredito é da empresa, não do mês) e agenda a próxima
 * conferência. Só a repetição em rodadas independentes encerra como
 * `sem-dados` (terminal). Devolve o estado aplicado para o chamador registrar
 * a evidência.
 */
export function registrarVereditoSemContribuinte(
  db: AppDatabase,
  companyId: string,
  input: { motivo: string; proximaEm: string; limite?: number },
): { terminal: boolean; tentativas: number; linhas: number; motivo: string } {
  const limite = Math.max(1, input.limite ?? VEREDITOS_SEM_CONTRIBUINTE_PARA_TERMINAL)
  const now = new Date().toISOString()
  return db.transaction((tx) => {
    const rows = tx
      .select()
      .from(dfeSigaCompetencias)
      .where(
        and(
          eq(dfeSigaCompetencias.companyId, companyId),
          inArray(dfeSigaCompetencias.status, ABERTOS),
        ),
      )
      .all()
    if (rows.length === 0) {
      return { terminal: false, tentativas: 0, linhas: 0, motivo: input.motivo.slice(0, 300) }
    }
    const tentativas = Math.max(...rows.map((row) => row.attempts ?? 0)) + 1
    const terminal = tentativas >= limite
    const motivo = terminal
      ? `${input.motivo} (confirmado em ${tentativas} conferências independentes)`.slice(0, 300)
      : `${input.motivo} (conferência ${tentativas}/${limite}; nova tentativa após o prazo)`.slice(
          0,
          300,
        )
    tx.update(dfeSigaCompetencias)
      .set(
        terminal
          ? {
              status: 'sem-dados',
              attempts: 0,
              nextRetryAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
              lastError: motivo,
              lockedAt: null,
              lockedUntil: null,
              updatedAt: now,
            }
          : {
              status: 'erro',
              attempts: tentativas,
              nextRetryAt: input.proximaEm,
              lastError: motivo,
              lockedAt: null,
              lockedUntil: null,
              updatedAt: now,
            },
      )
      .where(
        and(
          eq(dfeSigaCompetencias.companyId, companyId),
          inArray(dfeSigaCompetencias.status, ABERTOS),
        ),
      )
      .run()
    return { terminal, tentativas, linhas: rows.length, motivo }
  })
}

/**
 * Reabre linhas terminais `sem-dados` como `pendente` (decisão explícita do
 * operador). O veredito de não-contribuinte pode ter sido falso; reabrir é uma
 * ação humana, nunca automática, e zera o contador de vereditos. Devolve
 * quantas linhas reabriu.
 */
export function reabrirSemDados(
  db: AppDatabase,
  filtro: { companyId?: string; periodoIni?: string; periodoFim?: string } = {},
): number {
  const now = new Date().toISOString()
  const where = [eq(dfeSigaCompetencias.status, 'sem-dados')]
  if (filtro.companyId) where.push(eq(dfeSigaCompetencias.companyId, filtro.companyId))
  if (filtro.periodoIni) where.push(gtOrEqCompetencia(filtro.periodoIni))
  if (filtro.periodoFim) where.push(ltOrEqCompetencia(filtro.periodoFim))
  const result = db
    .update(dfeSigaCompetencias)
    .set({
      status: 'pendente',
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: now,
    })
    .where(and(...where))
    .run()
  return Number(result.changes ?? 0)
}

function gtOrEqCompetencia(competencia: string) {
  return sql`${dfeSigaCompetencias.competencia} >= ${competencia}`
}

function ltOrEqCompetencia(competencia: string) {
  return sql`${dfeSigaCompetencias.competencia} <= ${competencia}`
}

/**
 * Empresa que não é contribuinte no SIGA: encerra TODAS as linhas abertas
 * (pendente, executando, parcial, erro) como `sem-dados` — terminal, sem
 * retry. Concluídas nunca são tocadas. Devolve quantas linhas encerrou.
 *
 * Use `registrarVereditoSemContribuinte` no fluxo automático: este encerramento
 * direto só é honesto quando o veredito já foi confirmado.
 */
/**
 * Reabre automaticamente linhas `sem-dados` cujo `nextRetryAt` (30 d) venceu.
 * Evita que um veredito baseado em timing seja permanente sem intervenção humana.
 */
export function reabrirSemDadosExpirados(db: AppDatabase, nowIso: string): number {
  const result = db
    .update(dfeSigaCompetencias)
    .set({
      status: 'pendente',
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(dfeSigaCompetencias.status, 'sem-dados'),
        sql`${dfeSigaCompetencias.nextRetryAt} IS NOT NULL AND ${dfeSigaCompetencias.nextRetryAt} <= ${nowIso}`,
      ),
    )
    .run()
  return Number(result.changes ?? 0)
}

export function finalizarSemDados(db: AppDatabase, companyId: string, motivo: string): number {
  const now = new Date().toISOString()
  const result = db
    .update(dfeSigaCompetencias)
    .set({
      status: 'sem-dados',
      attempts: 0,
      nextRetryAt: null,
      lastError: motivo,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(dfeSigaCompetencias.companyId, companyId),
        inArray(dfeSigaCompetencias.status, ['pendente', 'executando', 'parcial', 'erro']),
      ),
    )
    .run()
  return Number(result.changes ?? 0)
}

/**
 * Adia as linhas abertas da empresa para `proximaEm` SEM consumir tentativa:
 * é o orçamento durável de recuperação de sessão em espera. Devolve quantas.
 *
 * `executando` fica de fora: uma linha reivindicada por outra lane não pode
 * ser adiada (perderia o lock e voltaria a ser processada em paralelo).
 */
export function adiarEmpresa(
  db: AppDatabase,
  companyId: string,
  proximaEm: string,
  motivo: string,
): number {
  const now = new Date().toISOString()
  const result = db
    .update(dfeSigaCompetencias)
    .set({
      nextRetryAt: proximaEm,
      lastError: motivo,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(dfeSigaCompetencias.companyId, companyId),
        inArray(dfeSigaCompetencias.status, ['pendente', 'parcial', 'erro']),
      ),
    )
    .run()
  return Number(result.changes ?? 0)
}

/** Contagem por status (painel/diagnóstico). */ export function resumo(
  db: AppDatabase,
  filtro: { companyId?: string } = {},
): Record<DfeSigaCompetenciaStatus, number> {
  const base: Record<DfeSigaCompetenciaStatus, number> = {
    pendente: 0,
    executando: 0,
    concluido: 0,
    parcial: 0,
    'sem-dados': 0,
    erro: 0,
    cancelado: 0,
  }
  const rows = db
    .select({ status: dfeSigaCompetencias.status, n: sql<number>`count(*)` })
    .from(dfeSigaCompetencias)
    .where(filtro.companyId ? eq(dfeSigaCompetencias.companyId, filtro.companyId) : undefined)
    .groupBy(dfeSigaCompetencias.status)
    .all()
  for (const row of rows) {
    const status = row.status as DfeSigaCompetenciaStatus
    if (status in base) base[status] = Number(row.n)
  }
  return base
}
