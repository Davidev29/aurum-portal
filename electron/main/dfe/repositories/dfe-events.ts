import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeEvents } from '../../db/schema'
import type { DfeEventRow } from '../../db/schema'

/** pendente = sem documento-pai; ignorado = evento sem efeito fiscal. */
export type DfeEventStatus = 'pendente' | 'aplicado' | 'ignorado'
export type DfeEventEfeito = 'cancelado' | null

export interface DfeEvent {
  id: string
  dfeDocumentId: string | null
  chaveAcesso: string
  tpEvento: string
  descricaoEvento: string | null
  nsu: string | null
  xmlPath: string | null
  dataEvento: string | null
  nSeqEvento: string | null
  status: DfeEventStatus
  efeito: DfeEventEfeito
  dedupeKey: string | null
  createdAt: string
  updatedAt: string | null
}

export interface DfeEventInput {
  dfeDocumentId: string | null
  chaveAcesso: string
  tpEvento: string
  descricaoEvento?: string | null
  nsu?: string | null
  xmlPath?: string | null
  dataEvento?: string | null
  nSeqEvento?: string | null
  status?: DfeEventStatus
  efeito?: DfeEventEfeito
  dedupeKey?: string | null
}

function map(row: DfeEventRow): DfeEvent {
  return {
    id: row.id,
    dfeDocumentId: row.dfeDocumentId ?? null,
    chaveAcesso: row.chaveAcesso,
    tpEvento: row.tpEvento,
    descricaoEvento: row.descricaoEvento ?? null,
    nsu: row.nsu ?? null,
    xmlPath: row.xmlPath ?? null,
    dataEvento: row.dataEvento ?? null,
    nSeqEvento: row.nSeqEvento ?? null,
    status: (row.status as DfeEventStatus) ?? 'pendente',
    efeito: (row.efeito as DfeEventEfeito) ?? null,
    dedupeKey: row.dedupeKey ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? null,
  }
}

/** Identidade do evento: chave|tipo|sequência, com NSU (ou 'manual') como fallback. */
export function dedupeKeyDe(
  input: Pick<DfeEventInput, 'chaveAcesso' | 'tpEvento' | 'nSeqEvento' | 'nsu'>,
): string {
  return `${input.chaveAcesso}|${input.tpEvento}|${input.nSeqEvento ?? input.nsu ?? 'manual'}`
}

export function create(db: AppDatabase, input: DfeEventInput): DfeEvent {
  const id = randomUUID()
  const now = new Date().toISOString()
  const dedupeKey = input.dedupeKey ?? dedupeKeyDe(input)
  db.insert(dfeEvents)
    .values({
      id,
      dfeDocumentId: input.dfeDocumentId,
      chaveAcesso: input.chaveAcesso,
      tpEvento: input.tpEvento,
      descricaoEvento: input.descricaoEvento ?? null,
      nsu: input.nsu ?? null,
      xmlPath: input.xmlPath ?? null,
      dataEvento: input.dataEvento ?? null,
      nSeqEvento: input.nSeqEvento ?? null,
      status: input.status ?? 'pendente',
      efeito: input.efeito ?? null,
      dedupeKey,
      createdAt: now,
      updatedAt: now,
    })
    .run()
  const row = db.select().from(dfeEvents).where(eq(dfeEvents.id, id)).get()
  if (!row) throw new Error('dfe_events insert failed')
  return map(row)
}

/**
 * Cria o evento apenas se ainda não existir para a chave de dedupe
 * (chave|tipo|sequência). Retorna `created` para o chamador contar só novos.
 */
export function createIfAbsent(
  db: AppDatabase,
  input: DfeEventInput,
): { event: DfeEvent; created: boolean } {
  const dedupeKey = input.dedupeKey ?? dedupeKeyDe(input)
  const existing = getByDedupeKey(db, dedupeKey)
  if (existing) return { event: existing, created: false }
  return { event: create(db, { ...input, dedupeKey }), created: true }
}

export function getByDedupeKey(db: AppDatabase, dedupeKey: string): DfeEvent | null {
  const row = db.select().from(dfeEvents).where(eq(dfeEvents.dedupeKey, dedupeKey)).get()
  return row ? map(row) : null
}

export function setXmlPath(db: AppDatabase, id: string, xmlPath: string): void {
  db.update(dfeEvents)
    .set({ xmlPath, updatedAt: new Date().toISOString() })
    .where(eq(dfeEvents.id, id))
    .run()
}

export function linkDocument(db: AppDatabase, id: string, dfeDocumentId: string): void {
  db.update(dfeEvents)
    .set({ dfeDocumentId, updatedAt: new Date().toISOString() })
    .where(eq(dfeEvents.id, id))
    .run()
}

export function updateStatus(
  db: AppDatabase,
  id: string,
  status: DfeEventStatus,
  efeito?: DfeEventEfeito,
): void {
  db.update(dfeEvents)
    .set({
      status,
      ...(efeito !== undefined ? { efeito } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(dfeEvents.id, id))
    .run()
}

export function listByChave(db: AppDatabase, chaveAcesso: string): DfeEvent[] {
  return db
    .select()
    .from(dfeEvents)
    .where(eq(dfeEvents.chaveAcesso, chaveAcesso))
    .all()
    .map(map)
    .sort(compararEventos)
}

export function getByChaveAndTipo(
  db: AppDatabase,
  chaveAcesso: string,
  tpEvento: string,
): DfeEvent | null {
  const row = db
    .select()
    .from(dfeEvents)
    .where(eq(dfeEvents.chaveAcesso, chaveAcesso))
    .all()
    .find((e) => e.tpEvento === tpEvento)
  return row ? map(row) : null
}

export function listPendentesPorChave(db: AppDatabase, chaveAcesso: string): DfeEvent[] {
  return listByChave(db, chaveAcesso).filter((e) => e.status === 'pendente')
}

export function listPendentes(db: AppDatabase, limite = 200): DfeEvent[] {
  return db
    .select()
    .from(dfeEvents)
    .where(eq(dfeEvents.status, 'pendente'))
    .all()
    .map(map)
    .sort(compararEventos)
    .slice(0, Math.max(1, Math.floor(limite)))
}

/** Ordem cronológica estável: data do evento e sequência (nulos por último). */
function compararEventos(a: DfeEvent, b: DfeEvent): number {
  const dataA = a.dataEvento ?? ''
  const dataB = b.dataEvento ?? ''
  if (dataA !== dataB) {
    if (!dataA) return 1
    if (!dataB) return -1
    return dataA < dataB ? -1 : 1
  }
  return Number(a.nSeqEvento ?? 0) - Number(b.nSeqEvento ?? 0)
}
