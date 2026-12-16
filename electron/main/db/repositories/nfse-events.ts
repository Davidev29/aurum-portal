import { and, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { nfseEvents, type NfseEventRow } from '../schema'

/** pendente = sem nota-pai (reaplica quando ela chegar); ignorado = sem efeito. */
export type NfseEventStatus = 'pendente' | 'aplicado' | 'ignorado'
export type NfseEventEfeito = 'cancelada' | 'substituida' | null

export interface NfseEvent {
  id: string
  clientId: string
  /** Chave NFS-e referenciada (50 posições alfanuméricas). */
  chaveNfse: string
  dedupeKey: string
  idEvento: string | null
  tipoEvento: string | null
  nSeqEvento: string | null
  descricao: string | null
  dataEvento: string | null
  efeito: NfseEventEfeito
  status: NfseEventStatus
  nsu: string | null
  xmlRelativePath: string | null
  xmlSha256: string | null
  createdAt: string
  updatedAt: string
}

export interface NfseEventInput {
  clientId: string
  chaveNfse: string
  dedupeKey: string
  idEvento?: string | null
  tipoEvento?: string | null
  nSeqEvento?: string | null
  descricao?: string | null
  dataEvento?: string | null
  efeito?: NfseEventEfeito
  status?: NfseEventStatus
  nsu?: string | null
  xmlRelativePath?: string | null
  xmlSha256?: string | null
}

function map(row: NfseEventRow): NfseEvent {
  return {
    id: row.id,
    clientId: row.clientId,
    chaveNfse: row.chaveNfse,
    dedupeKey: row.dedupeKey,
    idEvento: row.idEvento ?? null,
    tipoEvento: row.tipoEvento ?? null,
    nSeqEvento: row.nSeqEvento ?? null,
    descricao: row.descricao ?? null,
    dataEvento: row.dataEvento ?? null,
    efeito: (row.efeito as NfseEventEfeito) ?? null,
    status: (row.status as NfseEventStatus) ?? 'pendente',
    nsu: row.nsu ?? null,
    xmlRelativePath: row.xmlRelativePath ?? null,
    xmlSha256: row.xmlSha256 ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function getByDedupeKey(
  db: AppDatabase,
  clientId: string,
  dedupeKey: string,
): NfseEvent | null {
  const row = db
    .select()
    .from(nfseEvents)
    .where(and(eq(nfseEvents.clientId, clientId), eq(nfseEvents.dedupeKey, dedupeKey)))
    .get()
  return row ? map(row) : null
}

export function create(db: AppDatabase, input: NfseEventInput): NfseEvent {
  const now = new Date().toISOString()
  const row: NfseEventRow = {
    id: randomUUID(),
    clientId: input.clientId,
    chaveNfse: input.chaveNfse,
    dedupeKey: input.dedupeKey,
    idEvento: input.idEvento ?? null,
    tipoEvento: input.tipoEvento ?? null,
    nSeqEvento: input.nSeqEvento ?? null,
    descricao: input.descricao ?? null,
    dataEvento: input.dataEvento ?? null,
    efeito: input.efeito ?? null,
    status: input.status ?? 'pendente',
    nsu: input.nsu ?? null,
    xmlRelativePath: input.xmlRelativePath ?? null,
    xmlSha256: input.xmlSha256 ?? null,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(nfseEvents).values(row).run()
  return map(row)
}

/** Insere só se (cliente, dedupeKey) ainda não existir — reentrega não duplica. */
export function createIfAbsent(
  db: AppDatabase,
  input: NfseEventInput,
): { event: NfseEvent; created: boolean } {
  const existente = getByDedupeKey(db, input.clientId, input.dedupeKey)
  if (existente) return { event: existente, created: false }
  return { event: create(db, input), created: true }
}

export function setXmlDocument(
  db: AppDatabase,
  id: string,
  xmlRelativePath: string,
  xmlSha256: string,
): void {
  db.update(nfseEvents)
    .set({ xmlRelativePath, xmlSha256, updatedAt: new Date().toISOString() })
    .where(eq(nfseEvents.id, id))
    .run()
}

export function updateStatus(db: AppDatabase, id: string, status: NfseEventStatus): void {
  db.update(nfseEvents)
    .set({ status, updatedAt: new Date().toISOString() })
    .where(eq(nfseEvents.id, id))
    .run()
}

/** Eventos ainda não resolvidos de uma nota, do mais antigo para o mais novo. */
export function listPendentesPorChave(
  db: AppDatabase,
  clientId: string,
  chaveNfse: string,
): NfseEvent[] {
  return db
    .select()
    .from(nfseEvents)
    .where(
      and(
        eq(nfseEvents.clientId, clientId),
        eq(nfseEvents.chaveNfse, chaveNfse),
        eq(nfseEvents.status, 'pendente'),
      ),
    )
    .all()
    .map(map)
    .sort(compararEventos)
}

export function listPendentes(
  db: AppDatabase,
  limite = 100,
  clientId?: string | null,
): NfseEvent[] {
  const where = clientId
    ? and(eq(nfseEvents.status, 'pendente'), eq(nfseEvents.clientId, clientId))
    : eq(nfseEvents.status, 'pendente')
  return db
    .select()
    .from(nfseEvents)
    .where(where)
    .all()
    .map(map)
    .sort(compararEventos)
    .slice(0, Math.max(1, Math.floor(limite)))
}

export function listByChave(db: AppDatabase, clientId: string, chaveNfse: string): NfseEvent[] {
  return db
    .select()
    .from(nfseEvents)
    .where(and(eq(nfseEvents.clientId, clientId), eq(nfseEvents.chaveNfse, chaveNfse)))
    .all()
    .map(map)
    .sort(compararEventos)
}

/** Ordem cronológica estável: data do evento e sequência (nulos por último). */
function compararEventos(a: NfseEvent, b: NfseEvent): number {
  const dataA = a.dataEvento ?? ''
  const dataB = b.dataEvento ?? ''
  if (dataA !== dataB) {
    if (!dataA) return 1
    if (!dataB) return -1
    return dataA < dataB ? -1 : 1
  }
  const seqA = Number(a.nSeqEvento ?? 0)
  const seqB = Number(b.nSeqEvento ?? 0)
  return seqA - seqB
}
