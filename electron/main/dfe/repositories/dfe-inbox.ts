import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeInboxItems, dfeQuarantine } from '../../db/schema'
import type { DfeInboxItemRow, DfeQuarantineRow } from '../../db/schema'

/** Versão do classificador/aplicador do inbox. Replay usa itens com versão menor. */
export const DFE_INBOX_PARSER_VERSION = '2'

export interface DfeInboxItem {
  id: string
  companyId: string
  cnpjConsulta: string
  service: string
  ambiente: string
  nsu: string | null
  schemaName: string | null
  xmlHash: string
  xmlPath: string
  status: string
  reasonCode: string | null
  reasonMessage: string | null
  parserVersion: string
  attemptCount: number
  createdAt: string
  updatedAt: string
  appliedAt: string | null
}

export interface DfeQuarantineItem {
  id: string
  inboxItemId: string
  companyId: string
  cnpjConsulta: string
  service: string
  ambiente: string
  nsu: string | null
  chaveAcesso: string | null
  reasonCode: string
  reasonMessage: string | null
  schemaName: string | null
  xmlHash: string
  xmlPath: string
  parserVersion: string
  status: string
  attemptCount: number
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
}

function mapInbox(row: DfeInboxItemRow): DfeInboxItem {
  return {
    id: row.id,
    companyId: row.companyId,
    cnpjConsulta: row.cnpjConsulta,
    service: row.service,
    ambiente: row.ambiente,
    nsu: row.nsu,
    schemaName: row.schemaName,
    xmlHash: row.xmlHash,
    xmlPath: row.xmlPath,
    status: row.status,
    reasonCode: row.reasonCode,
    reasonMessage: row.reasonMessage,
    parserVersion: row.parserVersion,
    attemptCount: row.attemptCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    appliedAt: row.appliedAt,
  }
}

function mapQuarantine(row: DfeQuarantineRow): DfeQuarantineItem {
  return {
    id: row.id,
    inboxItemId: row.inboxItemId,
    companyId: row.companyId,
    cnpjConsulta: row.cnpjConsulta,
    service: row.service,
    ambiente: row.ambiente,
    nsu: row.nsu,
    chaveAcesso: row.chaveAcesso,
    reasonCode: row.reasonCode,
    reasonMessage: row.reasonMessage,
    schemaName: row.schemaName,
    xmlHash: row.xmlHash,
    xmlPath: row.xmlPath,
    parserVersion: row.parserVersion,
    status: row.status,
    attemptCount: row.attemptCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    resolvedAt: row.resolvedAt,
  }
}

const nowIso = () => new Date().toISOString()

export interface StageInboxInput {
  companyId: string
  cnpjConsulta: string
  service: string
  ambiente: string
  nsu: string | null
  schemaName: string | null
  xmlHash: string
  xmlPath: string
}

/**
 * Registra um `docZip` no inbox (idempotente por sequência NSU do CNPJ
 * consultado). Se o NSU já foi recebido com o **mesmo** conteúdo, devolve o
 * item existente; conteúdo divergente para o mesmo NSU é erro de infra —
 * o lote não avança e a divergência fica visível no log de sync.
 */
export function stage(db: AppDatabase, input: StageInboxInput): DfeInboxItem {
  const nsu = input.nsu?.trim() ? input.nsu.trim() : null
  let insertNsu = nsu
  if (nsu) {
    const existing = db
      .select()
      .from(dfeInboxItems)
      .where(
        and(
          eq(dfeInboxItems.companyId, input.companyId),
          eq(dfeInboxItems.cnpjConsulta, input.cnpjConsulta),
          eq(dfeInboxItems.service, input.service),
          eq(dfeInboxItems.ambiente, input.ambiente),
          eq(dfeInboxItems.nsu, nsu),
        ),
      )
      .get()
    if (existing) {
      if (existing.xmlHash === input.xmlHash) {
        return mapInbox(existing)
      }
      // Mesmo NSU com conteúdo divergente (reentrega alterada ou lote com
      // NSUs repetidos): item novo sem NSU para não colidir com a unicidade
      // da sequência — o processamento decide o destino.
      insertNsu = null
    }
  }
  const now = nowIso()
  const id = randomUUID()
  const inserted = db
    .insert(dfeInboxItems)
    .values({
      id,
      companyId: input.companyId,
      cnpjConsulta: input.cnpjConsulta,
      service: input.service,
      ambiente: input.ambiente,
      nsu: insertNsu,
      schemaName: input.schemaName,
      xmlHash: input.xmlHash,
      xmlPath: input.xmlPath,
      status: 'received',
      parserVersion: DFE_INBOX_PARSER_VERSION,
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get()
  if (!inserted) throw new Error('dfe_inbox_items insert failed')
  return mapInbox(inserted)
}

export function getById(db: AppDatabase, id: string): DfeInboxItem | null {
  const row = db.select().from(dfeInboxItems).where(eq(dfeInboxItems.id, id)).get()
  return row ? mapInbox(row) : null
}

export function markApplied(db: AppDatabase, id: string): void {
  const now = nowIso()
  db.update(dfeInboxItems)
    .set({
      status: 'applied',
      reasonCode: null,
      reasonMessage: null,
      attemptCount: sql`${dfeInboxItems.attemptCount} + 1`,
      appliedAt: now,
      updatedAt: now,
    })
    .where(eq(dfeInboxItems.id, id))
    .run()
}

export interface QuarantineInput {
  reasonCode: string
  reasonMessage?: string | null
  chaveAcesso?: string | null
}

/** Marca o item como quarentena (raw preservado) e abre/atualiza o registro. */
export function markQuarantined(db: AppDatabase, item: DfeInboxItem, input: QuarantineInput): void {
  const now = nowIso()
  const message = (input.reasonMessage ?? '').slice(0, 1000) || null
  db.transaction((tx) => {
    tx.update(dfeInboxItems)
      .set({
        status: 'quarantined',
        reasonCode: input.reasonCode,
        reasonMessage: message,
        attemptCount: item.attemptCount + 1,
        updatedAt: now,
      })
      .where(eq(dfeInboxItems.id, item.id))
      .run()

    const existing = tx
      .select()
      .from(dfeQuarantine)
      .where(eq(dfeQuarantine.inboxItemId, item.id))
      .get()
    if (existing) {
      tx.update(dfeQuarantine)
        .set({
          status: 'open',
          reasonCode: input.reasonCode,
          reasonMessage: message,
          chaveAcesso: input.chaveAcesso ?? existing.chaveAcesso,
          attemptCount: existing.attemptCount + 1,
          resolvedAt: null,
          updatedAt: now,
        })
        .where(eq(dfeQuarantine.id, existing.id))
        .run()
    } else {
      tx.insert(dfeQuarantine)
        .values({
          id: randomUUID(),
          inboxItemId: item.id,
          companyId: item.companyId,
          cnpjConsulta: item.cnpjConsulta,
          service: item.service,
          ambiente: item.ambiente,
          nsu: item.nsu,
          chaveAcesso: input.chaveAcesso ?? null,
          reasonCode: input.reasonCode,
          reasonMessage: message,
          schemaName: item.schemaName,
          xmlHash: item.xmlHash,
          xmlPath: item.xmlPath,
          parserVersion: DFE_INBOX_PARSER_VERSION,
          status: 'open',
          attemptCount: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run()
    }
  })
}

export function resolveQuarantine(db: AppDatabase, inboxItemId: string): void {
  const now = nowIso()
  db.update(dfeQuarantine)
    .set({ status: 'resolved', resolvedAt: now, updatedAt: now })
    .where(eq(dfeQuarantine.inboxItemId, inboxItemId))
    .run()
}

export function getQuarantineById(db: AppDatabase, id: string): DfeQuarantineItem | null {
  const row = db.select().from(dfeQuarantine).where(eq(dfeQuarantine.id, id)).get()
  return row ? mapQuarantine(row) : null
}

export function getQuarantineByInboxItemId(
  db: AppDatabase,
  inboxItemId: string,
): DfeQuarantineItem | null {
  const row = db
    .select()
    .from(dfeQuarantine)
    .where(eq(dfeQuarantine.inboxItemId, inboxItemId))
    .get()
  return row ? mapQuarantine(row) : null
}

/**
 * Reabre a quarentena de um item para uma nova tentativa (retomada manual ou
 * automática). O XML cru continua em `xml_path`; nada é apagado. Retorna false
 * quando o item não está mais em quarentena (alguém já aplicou/resolveu).
 */
export function reopenQuarantineForRetry(db: AppDatabase, quarantineId: string): boolean {
  const now = nowIso()
  const res = db
    .update(dfeQuarantine)
    .set({ status: 'open', resolvedAt: null, updatedAt: now })
    .where(and(eq(dfeQuarantine.id, quarantineId), eq(dfeQuarantine.status, 'open')))
    .run()
  return Number(res.changes) > 0
}

/**
 * Quarentena ABERTA do mesmo conteúdo (hash) e motivo para a empresa. Evita
 * duplicar a fila quando a mesma falha se repete a cada tentativa de retry.
 */
export function findOpenQuarantineByHash(
  db: AppDatabase,
  companyId: string,
  xmlHash: string,
  reasonCode: string,
): DfeQuarantineItem | null {
  const row = db
    .select()
    .from(dfeQuarantine)
    .where(
      and(
        eq(dfeQuarantine.companyId, companyId),
        eq(dfeQuarantine.xmlHash, xmlHash),
        eq(dfeQuarantine.reasonCode, reasonCode),
        eq(dfeQuarantine.status, 'open'),
      ),
    )
    .get()
  return row ? mapQuarantine(row) : null
}

/** Incrementa tentativas sem mudar o estado (falha de infra durante a aplicação). */
export function recordAttemptFailure(db: AppDatabase, id: string, reasonMessage: string): void {
  db.update(dfeInboxItems)
    .set({
      reasonMessage: reasonMessage.slice(0, 1000),
      attemptCount: sql`${dfeInboxItems.attemptCount} + 1`,
      updatedAt: nowIso(),
    })
    .where(eq(dfeInboxItems.id, id))
    .run()
}

export function listReceived(
  db: AppDatabase,
  filter: { companyId?: string | null; service?: string | null; limit?: number } = {},
): DfeInboxItem[] {
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 5000)
  const conditions = [eq(dfeInboxItems.status, 'received')]
  if (filter.companyId) conditions.push(eq(dfeInboxItems.companyId, filter.companyId))
  if (filter.service) conditions.push(eq(dfeInboxItems.service, filter.service))
  return db
    .select()
    .from(dfeInboxItems)
    .where(and(...conditions))
    .orderBy(asc(dfeInboxItems.createdAt))
    .limit(limit)
    .all()
    .map(mapInbox)
}

export function listQuarantined(
  db: AppDatabase,
  filter: { companyId?: string | null; status?: string | null; limit?: number } = {},
): DfeQuarantineItem[] {
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 5000)
  const conditions = [eq(dfeQuarantine.status, filter.status ?? 'open')]
  if (filter.companyId) conditions.push(eq(dfeQuarantine.companyId, filter.companyId))
  return db
    .select()
    .from(dfeQuarantine)
    .where(and(...conditions))
    .orderBy(asc(dfeQuarantine.createdAt))
    .limit(limit)
    .all()
    .map(mapQuarantine)
}

/**
 * Itens de quarentena **abertos** mais recentes primeiro (desc por `createdAt`),
 * com `offset` para paginação leve. Leitor aditivo para a observabilidade na
 * Central — `listQuarantined` (asc, fila de processamento) permanece intacto.
 */
export function listQuarantineRecent(
  db: AppDatabase,
  filter: { companyId?: string | null; limit?: number; offset?: number } = {},
): DfeQuarantineItem[] {
  const limit = Math.min(Math.max(Math.round(filter.limit ?? 50) || 50, 1), 200)
  const offset = Math.max(Math.round(filter.offset ?? 0) || 0, 0)
  const conditions = [eq(dfeQuarantine.status, 'open')]
  if (filter.companyId) conditions.push(eq(dfeQuarantine.companyId, filter.companyId))
  return db
    .select()
    .from(dfeQuarantine)
    .where(and(...conditions))
    .orderBy(desc(dfeQuarantine.createdAt), desc(dfeQuarantine.id))
    .limit(limit)
    .offset(offset)
    .all()
    .map(mapQuarantine)
}

export interface DfeQuarantineReasonCount {
  companyId: string
  reasonCode: string
  total: number
}

/**
 * Contagem de itens de quarentena **abertos** agrupada por empresa ×
 * `reasonCode` (GROUP BY no banco — total exato, sem depender de limite de
 * lista). Com `companyId`, restringe à empresa.
 */
export function countQuarantineByReasonCode(
  db: AppDatabase,
  companyId?: string | null,
): DfeQuarantineReasonCount[] {
  const conditions = [eq(dfeQuarantine.status, 'open')]
  if (companyId) conditions.push(eq(dfeQuarantine.companyId, companyId))
  const rows = db
    .select({
      companyId: dfeQuarantine.companyId,
      reasonCode: dfeQuarantine.reasonCode,
      total: sql<number>`count(*)`,
    })
    .from(dfeQuarantine)
    .where(and(...conditions))
    .groupBy(dfeQuarantine.companyId, dfeQuarantine.reasonCode)
    .orderBy(asc(dfeQuarantine.companyId), asc(dfeQuarantine.reasonCode))
    .all()
  return rows.map((r) => ({
    companyId: r.companyId,
    reasonCode: r.reasonCode,
    total: Number(r.total),
  }))
}

export interface DfeInboxCounts {
  received: number
  applied: number
  quarantined: number
}

export function counts(db: AppDatabase, companyId?: string | null): DfeInboxCounts {
  const where = companyId ? eq(dfeInboxItems.companyId, companyId) : sql`1 = 1`
  const rows = db
    .select({ status: dfeInboxItems.status, n: sql<number>`count(*)` })
    .from(dfeInboxItems)
    .where(where)
    .groupBy(dfeInboxItems.status)
    .all()
  const byStatus = new Map(rows.map((r) => [r.status, Number(r.n)]))
  return {
    received: byStatus.get('received') ?? 0,
    applied: byStatus.get('applied') ?? 0,
    quarantined: byStatus.get('quarantined') ?? 0,
  }
}
