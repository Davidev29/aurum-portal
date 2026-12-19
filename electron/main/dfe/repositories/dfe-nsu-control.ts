import { eq, and } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeNsuControl } from '../../db/schema'
import type { DfeNsuControlRow } from '../../db/schema'

export interface DfeNsuControl {
  companyId: string
  cnpj: string
  ambiente: string
  ultNsu: string
  maxNsu: string
  lastSyncAt: string | null
  lastError: string | null
  status: string
  backoffUntil: string | null
  janelaInicio: string | null
  janelaCount: number
  createdAt: string
  updatedAt: string
}

function map(row: DfeNsuControlRow): DfeNsuControl {
  return {
    companyId: row.companyId,
    cnpj: row.cnpj,
    ambiente: row.ambiente,
    ultNsu: row.ultNsu,
    maxNsu: row.maxNsu,
    lastSyncAt: row.lastSyncAt,
    lastError: row.lastError,
    status: row.status,
    backoffUntil: row.backoffUntil ?? null,
    janelaInicio: row.janelaInicio ?? null,
    janelaCount: row.janelaCount ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function get(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao' = 'producao',
): DfeNsuControl | null {
  const row = db
    .select()
    .from(dfeNsuControl)
    .where(
      and(
        eq(dfeNsuControl.companyId, companyId),
        eq(dfeNsuControl.cnpj, cnpj),
        eq(dfeNsuControl.ambiente, ambiente),
      ),
    )
    .get()
  return row ? map(row) : null
}

/**
 * Lista todos os cursores NSU da NF-e (um por empresa × CNPJ × ambiente),
 * ordenados por empresa, CNPJ e ambiente. Leitor aditivo para observabilidade
 * (saúde da coleta na Central); `companyId` opcional restringe à empresa.
 */
export function listAll(db: AppDatabase, companyId?: string | null): DfeNsuControl[] {
  const rows = (
    companyId
      ? db.select().from(dfeNsuControl).where(eq(dfeNsuControl.companyId, companyId))
      : db.select().from(dfeNsuControl)
  )
    .orderBy(dfeNsuControl.companyId, dfeNsuControl.cnpj, dfeNsuControl.ambiente)
    .all()
  return rows.map(map)
}

export function upsert(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  patch: Partial<
    Pick<
      DfeNsuControl,
      'ultNsu' | 'maxNsu' | 'lastSyncAt' | 'lastError' | 'status' | 'backoffUntil'
    >
  >,
  ambiente: 'producao' | 'homologacao' = 'producao',
): DfeNsuControl {
  const now = new Date().toISOString()
  const existing = get(db, companyId, cnpj, ambiente)
  if (existing) {
    db.update(dfeNsuControl)
      .set({
        ultNsu: patch.ultNsu !== undefined ? patch.ultNsu : existing.ultNsu,
        maxNsu: patch.maxNsu !== undefined ? patch.maxNsu : existing.maxNsu,
        lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : existing.lastSyncAt,
        lastError: patch.lastError !== undefined ? patch.lastError : existing.lastError,
        status: patch.status !== undefined ? patch.status : existing.status,
        backoffUntil: patch.backoffUntil !== undefined ? patch.backoffUntil : existing.backoffUntil,
        updatedAt: now,
      })
      .where(
        and(
          eq(dfeNsuControl.companyId, companyId),
          eq(dfeNsuControl.cnpj, cnpj),
          eq(dfeNsuControl.ambiente, ambiente),
        ),
      )
      .run()
  } else {
    db.insert(dfeNsuControl)
      .values({
        companyId,
        cnpj,
        ambiente,
        ultNsu: patch.ultNsu ?? '000000000000000',
        maxNsu: patch.maxNsu ?? '000000000000000',
        lastSyncAt: patch.lastSyncAt ?? null,
        lastError: patch.lastError !== undefined ? patch.lastError : null,
        status: patch.status !== undefined ? patch.status : 'idle',
        backoffUntil: patch.backoffUntil !== undefined ? patch.backoffUntil : null,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  }
  const result = get(db, companyId, cnpj, ambiente)
  if (!result) throw new Error('dfe_nsu_control upsert failed')
  return result
}

// ---------------------------------------------------------------------------
// Orçamento compartilhado de consultas por CNPJ (anti-656)
// ---------------------------------------------------------------------------

/**
 * Limite seguro por hora. A SEFAZ bloqueia com 656 acima de ~20 consultas/hora
 * por CNPJ na distribuição; 18 reserva margem para retentativas e para o
 * protocolo. TODAS as lanes (NSU, completude, chave, status) devem debitar
 * aqui: orçamentos independentes somavam e estouravam a cota.
 */
export const LIMITE_CONSULTAS_POR_HORA = 18

const JANELA_CONSULTA_MS = 60 * 60_000

/** Backoff ativo (ISO) para o CNPJ, ou null. */
export function emBackoff(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao' = 'producao',
  nowMs: number = Date.now(),
): string | null {
  const ctrl = get(db, companyId, cnpj, ambiente)
  if (!ctrl?.backoffUntil) return null
  const until = Date.parse(ctrl.backoffUntil)
  return Number.isFinite(until) && until > nowMs ? ctrl.backoffUntil : null
}

/**
 * Debita UMA consulta da janela móvel do CNPJ. Devolve `permitido: false`
 * quando a janela já gastou o limite (o chamador agenda retry para o fim da
 * janela em vez de arriscar 656).
 */
export function consumirConsulta(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao' = 'producao',
  nowMs: number = Date.now(),
  limite: number = LIMITE_CONSULTAS_POR_HORA,
): { permitido: boolean; restantes: number; janelaInicio: string } {
  const nowIso = new Date(nowMs).toISOString()
  let ctrl = get(db, companyId, cnpj, ambiente)
  if (!ctrl) ctrl = upsert(db, companyId, cnpj, {}, ambiente)
  const inicioMs = ctrl.janelaInicio ? Date.parse(ctrl.janelaInicio) : NaN
  let janelaInicio = ctrl.janelaInicio
  let count = ctrl.janelaCount
  if (!janelaInicio || !Number.isFinite(inicioMs) || nowMs - inicioMs >= JANELA_CONSULTA_MS) {
    janelaInicio = nowIso
    count = 0
  }
  if (count >= limite) {
    return { permitido: false, restantes: 0, janelaInicio }
  }
  count += 1
  db.update(dfeNsuControl)
    .set({ janelaInicio, janelaCount: count, updatedAt: nowIso })
    .where(
      and(
        eq(dfeNsuControl.companyId, companyId),
        eq(dfeNsuControl.cnpj, cnpj),
        eq(dfeNsuControl.ambiente, ambiente),
      ),
    )
    .run()
  return { permitido: true, restantes: Math.max(0, limite - count), janelaInicio }
}

/**
 * Registra bloqueio 656. Nunca encurta um backoff existente: nova tentativa
 * antes da hora zeraria a contagem na SEFAZ e reiniciaria o bloqueio.
 */
export function registrarBackoff(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao',
  nowMs: number,
  duracaoMs: number,
  motivo: string,
): string {
  const ctrl = get(db, companyId, cnpj, ambiente)
  const existente = ctrl?.backoffUntil ? Date.parse(ctrl.backoffUntil) : NaN
  const alvo = nowMs + duracaoMs
  const untilMs = Number.isFinite(existente) ? Math.max(existente, alvo) : alvo
  const until = new Date(untilMs).toISOString()
  upsert(
    db,
    companyId,
    cnpj,
    { status: 'backoff', backoffUntil: until, lastError: motivo.slice(0, 500) },
    ambiente,
  )
  return until
}
