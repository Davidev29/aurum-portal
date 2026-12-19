import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfePortalJobs } from '../../db/schema'
import type { DfePortalJobRow, NewDfePortalJobRow } from '../../db/schema'

/**
 * Fila DEDICADA de download de NF-e pelo portal da SEFAZ-CE (SIGA/SIGET).
 *
 * Separada de `dfe_chave_jobs`: a chave que a distribuição nacional recusou
 * (641) é baixada no portal com lease próprio, sem disputar o lote da
 * distribuição. O lease (locked_at/locked_until) garante um único worker por
 * chave; nada vive só em memória, então fechar o app não perde o pedido.
 */
export type DfePortalJobStatus =
  'pendente' | 'baixando' | 'importado' | 'ja_arquivado' | 'erro' | 'captcha' | 'cancelado'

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
 * chamada devolve o id existente com `inserted: false`. Exceção: job em
 * `erro`/`captcha` é REABERTO (nova evidência da chave merece nova tentativa);
 * terminais (`importado`, `ja_arquivado`, `cancelado`) nunca reabrem.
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
  if (Number(result.changes ?? 0) > 0) return { id, inserted: true }
  const existing = db
    .select({ id: dfePortalJobs.id, status: dfePortalJobs.status })
    .from(dfePortalJobs)
    .where(
      and(eq(dfePortalJobs.companyId, input.companyId), eq(dfePortalJobs.chaveAcesso, chaveAcesso)),
    )
    .get()
  if (!existing) return { id, inserted: false }
  if (existing.status === 'erro' || existing.status === 'captcha') {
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
    // Reaberto = trabalho novo para a fila.
    return { id: existing.id, inserted: true }
  }
  return { id: existing.id, inserted: false }
}

/**
 * Jobs prontos: pendentes sem lock e com retry vencido (ou nunca tentados) e
 * também erro/captcha com retry agendado já vencido — o backoff gravado pelo
 * executor precisa realmente voltar à fila. `erro` sem retry (teto de
 * tentativas) e `baixando`/terminais nunca entram.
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
          inArray(dfePortalJobs.status, ['erro', 'captcha']),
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
 * (pendente, ou erro/captcha com retry vencido) e com lock ausente/vencido.
 * Um segundo claim concorrente devolve false.
 */
export function claim(db: AppDatabase, id: string, nowIso: string, leaseMs: number): boolean {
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
        inArray(dfePortalJobs.status, ['pendente', 'erro', 'captcha']),
        or(isNull(dfePortalJobs.lockedUntil), lte(dfePortalJobs.lockedUntil, nowIso)),
      ),
    )
    .run()
  return Number(result.changes ?? 0) > 0
}

export interface ReleasePortalJobPatch {
  status: DfePortalJobStatus
  attempts?: number
  nextRetryAt?: string | null
  lastError?: string | null
  httpStatus?: number | null
  documentId?: string | null
}

/** Grava o resultado da tentativa e libera o lease (sempre limpa o lock). */
export function release(db: AppDatabase, id: string, patch: ReleasePortalJobPatch): void {
  const now = new Date().toISOString()
  const set: Partial<NewDfePortalJobRow> = {
    status: patch.status,
    lockedAt: null,
    lockedUntil: null,
    updatedAt: now,
  }
  if (patch.attempts !== undefined) set.attempts = patch.attempts
  if (patch.nextRetryAt !== undefined) set.nextRetryAt = patch.nextRetryAt
  if (patch.lastError !== undefined) set.lastError = patch.lastError
  if (patch.httpStatus !== undefined) set.httpStatus = patch.httpStatus
  if (patch.documentId !== undefined) set.documentId = patch.documentId
  db.update(dfePortalJobs).set(set).where(eq(dfePortalJobs.id, id)).run()
}

/**
 * Devolve à fila jobs presos em 'baixando' por queda do app (lock vencido).
 * Conta a tentativa para que um download que derruba o app em loop não fique
 * eterno. Devolve quantas linhas foram recuperadas.
 */
export function recoverStale(db: AppDatabase, nowIso: string): number {
  const result = db
    .update(dfePortalJobs)
    .set({
      status: 'pendente',
      attempts: sql`${dfePortalJobs.attempts} + 1`,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: nowIso,
    })
    .where(and(eq(dfePortalJobs.status, 'baixando'), lt(dfePortalJobs.lockedUntil, nowIso)))
    .run()
  return Number(result.changes ?? 0)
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
    cancelado: 0,
  }
  for (const row of db.select({ status: dfePortalJobs.status }).from(dfePortalJobs).all()) {
    out[row.status] = (out[row.status] ?? 0) + 1
  }
  return out
}

const TERMINAL_STATUSES: DfePortalJobStatus[] = ['importado', 'ja_arquivado', 'cancelado']

/**
 * Cancela um job ainda não terminal e libera o lease. Devolve true quando o
 * job existia e foi cancelado nesta chamada.
 */
export function cancel(db: AppDatabase, id: string): boolean {
  const result = db
    .update(dfePortalJobs)
    .set({
      status: 'cancelado',
      nextRetryAt: null,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(dfePortalJobs.id, id), notInArray(dfePortalJobs.status, TERMINAL_STATUSES)))
    .run()
  return Number(result.changes ?? 0) > 0
}
