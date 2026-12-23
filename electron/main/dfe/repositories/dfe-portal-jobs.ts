import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfePortalJobs } from '../../db/schema'
import type { DfePortalJobRow, NewDfePortalJobRow } from '../../db/schema'
import { registrar } from './dfe-fila-tentativas'

/**
 * Fila DEDICADA de download de NF-e pelo portal da SEFAZ-CE (SIGA/SIGET).
 *
 * Separada de `dfe_chave_jobs`: a chave que a distribuição nacional recusou
 * (641) é baixada no portal com lease próprio, sem disputar o lote da
 * distribuição. O lease (locked_at/locked_until) garante um único worker por
 * chave; nada vive só em memória, então fechar o app não perde o pedido.
 *
 * Captcha NÃO é retry: o job vira `requer-humano` (com motivo e próxima
 * verificação), sai da fila automática e só volta por ação explícita.
 */
export type DfePortalJobStatus =
  | 'pendente'
  | 'baixando'
  | 'importado'
  | 'ja_arquivado'
  | 'erro'
  | 'captcha'
  | 'requer-humano'
  | 'cancelado'

/** Status legado aceito na entrada e normalizado na escrita. */
const STATUS_ALIAS: Record<string, DfePortalJobStatus> = {
  captcha: 'requer-humano',
}

export function normalizarStatus(status: DfePortalJobStatus | string): DfePortalJobStatus {
  return STATUS_ALIAS[status] ?? (status as DfePortalJobStatus)
}

export interface DfePortalJob {
  id: string
  companyId: string
  cnpj: string
  chaveAcesso: string
  origem: string
  status: DfePortalJobStatus
  attempts: number
  nextRetryAt: string | null
  lastError: string | null
  httpStatus: number | null
  documentId: string | null
  sourceRef: string | null
  lockedAt: string | null
  lockedUntil: string | null
  createdAt: string
  updatedAt: string
}

function map(row: DfePortalJobRow): DfePortalJob {
  return {
    id: row.id,
    companyId: row.companyId,
    cnpj: row.cnpj,
    chaveAcesso: row.chaveAcesso,
    origem: row.origem,
    status: (row.status as DfePortalJobStatus) ?? 'pendente',
    attempts: row.attempts ?? 0,
    nextRetryAt: row.nextRetryAt ?? null,
    lastError: row.lastError ?? null,
    httpStatus: row.httpStatus ?? null,
    documentId: row.documentId ?? null,
    sourceRef: row.sourceRef ?? null,
    lockedAt: row.lockedAt ?? null,
    lockedUntil: row.lockedUntil ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export interface EnqueuePortalJobInput {
  companyId: string
  cnpj: string
  chaveAcesso: string
  origem?: string
  sourceRef?: string | null
}

/**
 * Enfileira uma chave no portal. Idempotente por (empresa, chave): a segunda
 * chamada devolve o id existente com `inserted: false`. Exceção: job em `erro`
 * é REABERTO (nova evidência da chave merece nova tentativa); `requer-humano`
 * NÃO reabre sozinho (captcha é decisão humana) e terminais (`importado`,
 * `ja_arquivado`, `cancelado`) nunca reabrem.
 */
export function enqueue(
  db: AppDatabase,
  input: EnqueuePortalJobInput,
): { id: string; inserted: boolean } {
  const now = new Date().toISOString()
  const chaveAcesso = input.chaveAcesso.trim()
  const id = randomUUID()
  const result = db
    .insert(dfePortalJobs)
    .values({
      id,
      companyId: input.companyId,
      cnpj: input.cnpj,
      chaveAcesso,
      origem: input.origem ?? 'siga',
      status: 'pendente',
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
      httpStatus: null,
      documentId: null,
      sourceRef: input.sourceRef ?? null,
      lockedAt: null,
      lockedUntil: null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run()
  if (Number(result.changes ?? 0) > 0) {
    registrar(db, {
      fila: 'portal',
      jobId: id,
      companyId: input.companyId,
      chaveAcesso,
      evento: 'enfileirado',
      statusAnterior: null,
      statusNovo: 'pendente',
      tentativa: 0,
      motivo: input.origem ?? 'siga',
      em: now,
    })
    return { id, inserted: true }
  }
  const existing = db
    .select({ id: dfePortalJobs.id, status: dfePortalJobs.status })
    .from(dfePortalJobs)
    .where(
      and(eq(dfePortalJobs.companyId, input.companyId), eq(dfePortalJobs.chaveAcesso, chaveAcesso)),
    )
    .get()
  if (!existing) return { id, inserted: false }
  if (existing.status === 'erro') {
    db.update(dfePortalJobs)
      .set({
        status: 'pendente',
        attempts: 0,
        nextRetryAt: null,
        lastError: null,
        httpStatus: null,
        lockedAt: null,
        lockedUntil: null,
        sourceRef: input.sourceRef ?? null,
        updatedAt: now,
      })
      .where(eq(dfePortalJobs.id, existing.id))
      .run()
    registrar(db, {
      fila: 'portal',
      jobId: existing.id,
      companyId: input.companyId,
      chaveAcesso,
      evento: 'reaberto',
      statusAnterior: existing.status,
      statusNovo: 'pendente',
      tentativa: 0,
      motivo: 'nova evidência da chave',
      em: now,
    })
    // Reaberto = trabalho novo para a fila.
    return { id: existing.id, inserted: true }
  }
  return { id: existing.id, inserted: false }
}

/**
 * Jobs prontos: pendentes sem lock e com retry vencido (ou nunca tentados) e
 * também `erro` com retry agendado já vencido — o backoff gravado pelo executor
 * precisa realmente voltar à fila. `erro` sem retry (teto de tentativas),
 * `baixando`, `requer-humano` e terminais nunca entram: captcha não é retry.
 */
export function listDue(db: AppDatabase, nowIso: string, limit: number): DfePortalJob[] {
  return db
    .select()
    .from(dfePortalJobs)
    .where(
      or(
        and(
          eq(dfePortalJobs.status, 'pendente'),
          or(isNull(dfePortalJobs.nextRetryAt), lte(dfePortalJobs.nextRetryAt, nowIso)),
        ),
        and(
          eq(dfePortalJobs.status, 'erro'),
          isNotNull(dfePortalJobs.nextRetryAt),
          lte(dfePortalJobs.nextRetryAt, nowIso),
        ),
      ),
    )
    .orderBy(asc(dfePortalJobs.nextRetryAt), asc(dfePortalJobs.createdAt))
    .limit(limit)
    .all()
    .map(map)
}

export function get(db: AppDatabase, id: string): DfePortalJob | null {
  const row = db.select().from(dfePortalJobs).where(eq(dfePortalJobs.id, id)).get()
  return row ? map(row) : null
}

/**
 * Compare-and-set do lease: só assume o job quem o encontra aguardando
 * (pendente, ou erro com retry vencido) e com lock ausente/vencido.
 * Um segundo claim concorrente devolve false. `requer-humano` nunca é claim.
 */
export function claim(db: AppDatabase, id: string, nowIso: string, leaseMs: number): boolean {
  const antes = db.select().from(dfePortalJobs).where(eq(dfePortalJobs.id, id)).get()
  if (!antes) return false
  const lockedUntil = new Date(Date.parse(nowIso) + leaseMs).toISOString()
  const result = db
    .update(dfePortalJobs)
    .set({
      status: 'baixando',
      lockedAt: nowIso,
      lockedUntil,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(dfePortalJobs.id, id),
        inArray(dfePortalJobs.status, ['pendente', 'erro']),
        or(isNull(dfePortalJobs.lockedUntil), lte(dfePortalJobs.lockedUntil, nowIso)),
      ),
    )
    .run()
  const tomou = Number(result.changes ?? 0) > 0
  if (tomou) {
    registrar(db, {
      fila: 'portal',
      jobId: id,
      companyId: antes.companyId,
      chaveAcesso: antes.chaveAcesso,
      evento: 'reivindicado',
      statusAnterior: antes.status,
      statusNovo: 'baixando',
      tentativa: antes.attempts,
      em: nowIso,
    })
  }
  return tomou
}

export interface ReleasePortalJobPatch {
  status: DfePortalJobStatus
  attempts?: number
  nextRetryAt?: string | null
  lastError?: string | null
  httpStatus?: number | null
  documentId?: string | null
}

/** Próxima verificação de um job que precisa de humano (sem retry automático). */
export const RECHECK_HUMANO_MS = 24 * 60 * 60_000

/** Teto de interrupções seguidas antes de estacionar um job para humano. */
export const MAX_RECUPERACOES = 5

/** Grava o resultado da tentativa e libera o lease (sempre limpa o lock). */
export function release(db: AppDatabase, id: string, patch: ReleasePortalJobPatch): void {
  const antes = db.select().from(dfePortalJobs).where(eq(dfePortalJobs.id, id)).get()
  const agora = new Date()
  const now = agora.toISOString()
  const status = normalizarStatus(patch.status)
  const set: Partial<NewDfePortalJobRow> = {
    status,
    lockedAt: null,
    lockedUntil: null,
    updatedAt: now,
  }
  if (patch.attempts !== undefined) set.attempts = patch.attempts
  if (patch.nextRetryAt !== undefined) set.nextRetryAt = patch.nextRetryAt
  if (patch.lastError !== undefined) set.lastError = patch.lastError
  if (patch.httpStatus !== undefined) set.httpStatus = patch.httpStatus
  if (patch.documentId !== undefined) set.documentId = patch.documentId
  if (status === 'requer-humano') {
    // Captcha com dono: motivo e próxima verificação nunca ficam nulos.
    set.lastError = patch.lastError ?? antes?.lastError ?? 'captcha no portal: intervenção humana'
    set.nextRetryAt =
      patch.nextRetryAt ?? new Date(agora.getTime() + RECHECK_HUMANO_MS).toISOString()
  }
  db.update(dfePortalJobs).set(set).where(eq(dfePortalJobs.id, id)).run()
  if (antes) {
    registrar(db, {
      fila: 'portal',
      jobId: id,
      companyId: antes.companyId,
      chaveAcesso: antes.chaveAcesso,
      evento: status === 'requer-humano' ? 'estacionado' : 'liberado',
      statusAnterior: antes.status,
      statusNovo: status,
      tentativa: patch.attempts ?? antes.attempts,
      motivo: set.lastError ?? null,
      em: now,
    })
  }
}

/**
 * Devolve à fila jobs presos em 'baixando' por queda do app (lock vencido ou
 * nunca gravado). Conta a tentativa para que um download que derruba o app em
 * loop não fique eterno: no teto, estaciona em `requer-humano` com motivo e
 * próxima verificação, em vez de girar para sempre.
 * Devolve quantas linhas foram recuperadas.
 */
export function recoverStale(db: AppDatabase, nowIso: string): number {
  const stale = db
    .select()
    .from(dfePortalJobs)
    .where(
      and(
        eq(dfePortalJobs.status, 'baixando'),
        or(isNull(dfePortalJobs.lockedUntil), lt(dfePortalJobs.lockedUntil, nowIso)),
      ),
    )
    .all()
  let recuperados = 0
  for (const row of stale) {
    const attempts = (row.attempts ?? 0) + 1
    const terminal = attempts >= MAX_RECUPERACOES
    const result = db
      .update(dfePortalJobs)
      .set({
        status: terminal ? 'requer-humano' : 'pendente',
        attempts,
        nextRetryAt: terminal
          ? new Date(Date.parse(nowIso) + RECHECK_HUMANO_MS).toISOString()
          : row.nextRetryAt,
        lastError: terminal
          ? `Interrompido ${MAX_RECUPERACOES}x durante o download: requer verificação humana.`
          : row.lastError,
        lockedAt: null,
        lockedUntil: null,
        updatedAt: nowIso,
      })
      // CAS: outro worker pode ter recuperado a mesma linha.
      .where(and(eq(dfePortalJobs.id, row.id), eq(dfePortalJobs.status, 'baixando')))
      .run()
    if (Number(result.changes ?? 0) === 0) continue
    recuperados += 1
    registrar(db, {
      fila: 'portal',
      jobId: row.id,
      companyId: row.companyId,
      chaveAcesso: row.chaveAcesso,
      evento: terminal ? 'estacionado' : 'recuperado',
      statusAnterior: 'baixando',
      statusNovo: terminal ? 'requer-humano' : 'pendente',
      tentativa: attempts,
      motivo: terminal
        ? `Interrompido ${MAX_RECUPERACOES}x durante o download: requer verificação humana.`
        : 'download preso por queda do app',
      em: nowIso,
    })
  }
  return recuperados
}

/**
 * Retomada EXPLÍCITA de um job `requer-humano` (decisão humana). Preserva as
 * tentativas: o histórico continua contando o que já aconteceu.
 */
export function retomarRequerHumano(db: AppDatabase, id: string, nowIso: string): boolean {
  const antes = db.select().from(dfePortalJobs).where(eq(dfePortalJobs.id, id)).get()
  if (!antes || antes.status !== 'requer-humano') return false
  const result = db
    .update(dfePortalJobs)
    .set({
      status: 'pendente',
      nextRetryAt: null,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: nowIso,
    })
    .where(and(eq(dfePortalJobs.id, id), eq(dfePortalJobs.status, 'requer-humano')))
    .run()
  if (Number(result.changes ?? 0) === 0) return false
  registrar(db, {
    fila: 'portal',
    jobId: id,
    companyId: antes.companyId,
    chaveAcesso: antes.chaveAcesso,
    evento: 'reaberto',
    statusAnterior: 'requer-humano',
    statusNovo: 'pendente',
    tentativa: antes.attempts,
    motivo: 'retomada manual',
    em: nowIso,
  })
  return true
}

/** Idade mínima para estacionar um job sem saída automática (30 dias). */
export const ESTACIONAR_APOS_MS = 30 * 24 * 60 * 60_000

/** Próxima verificação de um job estacionado (7 dias). */
const RECHECK_ESTACIONADO_MS = 7 * 24 * 60 * 60_000

/**
 * Estaciona jobs pendentes/erro antigos quando a lane do portal está desligada:
 * sem isso eles ficariam "pendentes" para sempre, sem motivo e sem prazo. Vira
 * `requer-humano` (não terminal) com motivo e próxima verificação; o backfill
 * para a fila de chaves continua podendo retomá-los.
 */
export function estacionarSemPortal(
  db: AppDatabase,
  agoraIso: string,
  motivo: string,
  limite = 100,
): number {
  const corte = new Date(Date.parse(agoraIso) - ESTACIONAR_APOS_MS).toISOString()
  const rows = db
    .select()
    .from(dfePortalJobs)
    .where(
      and(inArray(dfePortalJobs.status, ['pendente', 'erro']), lte(dfePortalJobs.updatedAt, corte)),
    )
    .limit(Math.max(1, Math.min(limite, 500)))
    .all()
  let estacionados = 0
  for (const row of rows) {
    const result = db
      .update(dfePortalJobs)
      .set({
        status: 'requer-humano',
        lastError: motivo,
        nextRetryAt: new Date(Date.parse(agoraIso) + RECHECK_ESTACIONADO_MS).toISOString(),
        lockedAt: null,
        lockedUntil: null,
        updatedAt: agoraIso,
      })
      .where(and(eq(dfePortalJobs.id, row.id), inArray(dfePortalJobs.status, ['pendente', 'erro'])))
      .run()
    if (Number(result.changes ?? 0) === 0) continue
    estacionados += 1
    registrar(db, {
      fila: 'portal',
      jobId: row.id,
      companyId: row.companyId,
      chaveAcesso: row.chaveAcesso,
      evento: 'estacionado',
      statusAnterior: row.status,
      statusNovo: 'requer-humano',
      tentativa: row.attempts,
      motivo,
      em: agoraIso,
    })
  }
  return estacionados
}

/** Jobs que precisam de humano, agrupáveis por empresa/motivo na UI. */
export function listarRequerHumano(
  db: AppDatabase,
  filtro: { companyId?: string | null; limite?: number } = {},
): DfePortalJob[] {
  const where = [
    eq(dfePortalJobs.status, 'requer-humano'),
    ...(filtro.companyId ? [eq(dfePortalJobs.companyId, filtro.companyId)] : []),
  ]
  return db
    .select()
    .from(dfePortalJobs)
    .where(and(...where))
    .orderBy(asc(dfePortalJobs.nextRetryAt), asc(dfePortalJobs.updatedAt))
    .limit(Math.max(1, Math.min(filtro.limite ?? 500, 5000)))
    .all()
    .map(map)
}

export interface GrupoRequerHumano {
  companyId: string
  motivos: string[]
  total: number
  proximaVerificacao: string | null
}

/**
 * Agrupamento pronto para a UI: uma linha por EMPRESA, com o total de jobs, os
 * motivos distintos (resumidos) e a próxima verificação mais próxima. A soma
 * dos grupos é o total de `requer-humano`: nenhum job é escondido.
 */
export function agruparRequerHumano(db: AppDatabase): GrupoRequerHumano[] {
  const rows = db
    .select()
    .from(dfePortalJobs)
    .where(eq(dfePortalJobs.status, 'requer-humano'))
    .all()
  const grupos = new Map<string, GrupoRequerHumano>()
  for (const row of rows) {
    const motivo = row.lastError ?? 'sem motivo registrado'
    const recheck = row.nextRetryAt ?? null
    const atual = grupos.get(row.companyId)
    if (!atual) {
      grupos.set(row.companyId, {
        companyId: row.companyId,
        motivos: [motivo],
        total: 1,
        proximaVerificacao: recheck,
      })
      continue
    }
    atual.total += 1
    if (!atual.motivos.includes(motivo) && atual.motivos.length < 20) atual.motivos.push(motivo)
    if (recheck && (!atual.proximaVerificacao || recheck < atual.proximaVerificacao)) {
      atual.proximaVerificacao = recheck
    }
  }
  return [...grupos.values()].sort(
    (a, b) => b.total - a.total || a.companyId.localeCompare(b.companyId),
  )
}

/** Empresas com ao menos um job em `requer-humano` (para a retomada global). */
export function empresasComRequerHumano(db: AppDatabase): string[] {
  return db
    .selectDistinct({ companyId: dfePortalJobs.companyId })
    .from(dfePortalJobs)
    .where(eq(dfePortalJobs.status, 'requer-humano'))
    .all()
    .map((row) => row.companyId)
}

/** Contagem por status (todas as chaves do tipo sempre presentes, zeradas). */
export function counts(db: AppDatabase): Record<string, number> {
  const out: Record<string, number> = {
    pendente: 0,
    baixando: 0,
    importado: 0,
    ja_arquivado: 0,
    erro: 0,
    captcha: 0,
    'requer-humano': 0,
    cancelado: 0,
  }
  for (const row of db.select({ status: dfePortalJobs.status }).from(dfePortalJobs).all()) {
    out[row.status] = (out[row.status] ?? 0) + 1
  }
  return out
}

const TERMINAL_STATUSES: DfePortalJobStatus[] = ['importado', 'ja_arquivado', 'cancelado']

/**
 * Aposenta os jobs legados do portal que já têm a MESMA chave na fila durável
 * de chaves: o trabalho migrou e a linha antiga nunca mais seria processada
 * (a lane do portal está desligada). Cancela em vez de apagar: o histórico
 * fica em `dfe_portal_jobs` e em `dfe_fila_eventos`. Idempotente.
 */
export function aposentarMigradosParaChaves(
  db: AppDatabase,
  limite = 500,
): { aposentados: number } {
  const agora = new Date().toISOString()
  const rows = db.all<{ id: string }>(sql`
    SELECT p.id
      FROM dfe_portal_jobs p
     WHERE p.status NOT IN ('importado', 'ja_arquivado', 'cancelado')
       AND EXISTS (
         SELECT 1 FROM dfe_chave_jobs c
          WHERE c.company_id = p.company_id AND c.chave_acesso = p.chave_acesso
       )
     ORDER BY p.created_at
     LIMIT ${Math.max(1, Math.min(limite, 2000))}
  `)
  let aposentados = 0
  for (const row of rows) {
    const antes = db.select().from(dfePortalJobs).where(eq(dfePortalJobs.id, row.id)).get()
    if (!antes) continue
    const result = db
      .update(dfePortalJobs)
      .set({
        status: 'cancelado',
        nextRetryAt: null,
        lockedAt: null,
        lockedUntil: null,
        updatedAt: agora,
      })
      .where(and(eq(dfePortalJobs.id, row.id), notInArray(dfePortalJobs.status, TERMINAL_STATUSES)))
      .run()
    if (Number(result.changes ?? 0) === 0) continue
    aposentados += 1
    registrar(db, {
      fila: 'portal',
      jobId: row.id,
      companyId: antes.companyId,
      chaveAcesso: antes.chaveAcesso,
      evento: 'cancelado',
      statusAnterior: antes.status,
      statusNovo: 'cancelado',
      tentativa: antes.attempts,
      motivo: 'migrado para a fila de chaves (legado aposentado)',
      em: agora,
    })
  }
  return { aposentados }
}

/**
 * Cancela um job ainda não terminal e libera o lease. Devolve true quando o
 * job existia e foi cancelado nesta chamada.
 */
export function cancel(db: AppDatabase, id: string): boolean {
  const agora = new Date().toISOString()
  const antes = db.select().from(dfePortalJobs).where(eq(dfePortalJobs.id, id)).get()
  const result = db
    .update(dfePortalJobs)
    .set({
      status: 'cancelado',
      nextRetryAt: null,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: agora,
    })
    .where(and(eq(dfePortalJobs.id, id), notInArray(dfePortalJobs.status, TERMINAL_STATUSES)))
    .run()
  const cancelado = Number(result.changes ?? 0) > 0
  if (cancelado && antes) {
    registrar(db, {
      fila: 'portal',
      jobId: id,
      companyId: antes.companyId,
      chaveAcesso: antes.chaveAcesso,
      evento: 'cancelado',
      statusAnterior: antes.status,
      statusNovo: 'cancelado',
      tentativa: antes.attempts,
      motivo: 'cancelamento manual',
      em: agora,
    })
  }
  return cancelado
}
