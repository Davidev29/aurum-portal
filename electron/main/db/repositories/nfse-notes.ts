import { eq, and, desc } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import {
  nfseNotes,
  nfseNoteEvents,
  nfseNoteDocuments,
  type NfseNoteRow,
  type NfseNoteEventRow,
  type NfseNoteDocumentRow,
} from '../schema'

export interface NfseNote {
  id: string
  dpsId: string
  clientId: string
  chaveAcesso: string | null
  protocolo: string | null
  competencia: string | null
  dCompet: string | null
  dhEmi: string | null
  situacao: string | null
  ultimaVerificacao: string | null
  situacaoEvento: string | null
  erroNormalizado: Record<string, unknown> | null
  draftPayload: Record<string, unknown> | null
  replacesNoteId: string | null
  snapshotJson: Record<string, unknown> | null
  createdAt: string
  updatedAt: string
}

export interface NfseNoteEvent {
  id: string
  noteId: string
  tipo: string
  seq: number
  payloadJson: Record<string, unknown> | null
  createdAt: string
}

export interface NfseNoteDocument {
  id: string
  noteId: string
  kind: string
  relativePath: string
  sha256: string | null
  canonicalized: boolean
  createdAt: string
  updatedAt: string
}

export interface CreateNoteInput {
  dpsId: string
  clientId: string
  chaveAcesso?: string | null
  protocolo?: string | null
  competencia?: string | null
  dCompet?: string | null
  dhEmi?: string | null
  situacao?: string | null
  situacaoEvento?: string | null
  erroNormalizado?: Record<string, unknown> | null
  draftPayload?: Record<string, unknown> | null
  replacesNoteId?: string | null
  snapshotJson?: Record<string, unknown> | null
}

function mapNote(row: NfseNoteRow): NfseNote {
  return {
    id: row.id,
    dpsId: row.dpsId,
    clientId: row.clientId,
    chaveAcesso: row.chaveAcesso ?? null,
    protocolo: row.protocolo ?? null,
    competencia: row.competencia ?? null,
    dCompet: row.dCompet ?? null,
    dhEmi: row.dhEmi ?? null,
    situacao: row.situacao ?? null,
    ultimaVerificacao: row.ultimaVerificacao ?? null,
    situacaoEvento: row.situacaoEvento ?? null,
    erroNormalizado: (row.erroNormalizado as Record<string, unknown> | null) ?? null,
    draftPayload: (row.draftPayload as Record<string, unknown> | null) ?? null,
    replacesNoteId: row.replacesNoteId ?? null,
    snapshotJson: (row.snapshotJson as Record<string, unknown> | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapEvent(row: NfseNoteEventRow): NfseNoteEvent {
  return {
    id: row.id,
    noteId: row.noteId,
    tipo: row.tipo,
    seq: row.seq,
    payloadJson: (row.payloadJson as Record<string, unknown> | null) ?? null,
    createdAt: row.createdAt,
  }
}

function mapDocument(row: NfseNoteDocumentRow): NfseNoteDocument {
  return {
    id: row.id,
    noteId: row.noteId,
    kind: row.kind,
    relativePath: row.relativePath,
    sha256: row.sha256 ?? null,
    canonicalized: Boolean(row.canonicalized),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function create(db: AppDatabase, input: CreateNoteInput): NfseNote {
  if (!input.dpsId) throw new AppError('VALIDATION', 'dpsId obrigatorio')
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  const now = new Date().toISOString()
  const row: NfseNoteRow = {
    id: randomUUID(),
    dpsId: input.dpsId,
    clientId: input.clientId,
    chaveAcesso: input.chaveAcesso ?? null,
    protocolo: input.protocolo ?? null,
    competencia: input.competencia ?? null,
    dCompet: input.dCompet ?? null,
    dhEmi: input.dhEmi ?? null,
    situacao: input.situacao ?? null,
    ultimaVerificacao: null,
    situacaoEvento: input.situacaoEvento ?? null,
    erroNormalizado: input.erroNormalizado ?? null,
    draftPayload: input.draftPayload ?? null,
    replacesNoteId: input.replacesNoteId ?? null,
    snapshotJson: input.snapshotJson ?? null,
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(nfseNotes).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Nota ja registrada (dpsId/chave)')
    }
    throw error
  }
  return mapNote(row)
}

export function getByDpsId(db: AppDatabase, dpsId: string): NfseNote | null {
  const row = db.select().from(nfseNotes).where(eq(nfseNotes.dpsId, dpsId)).get()
  return row ? mapNote(row) : null
}

export function getByChave(db: AppDatabase, chave: string): NfseNote | null {
  const row = db.select().from(nfseNotes).where(eq(nfseNotes.chaveAcesso, chave)).get()
  return row ? mapNote(row) : null
}

export function getById(db: AppDatabase, id: string): NfseNote | null {
  const row = db.select().from(nfseNotes).where(eq(nfseNotes.id, id)).get()
  return row ? mapNote(row) : null
}

export interface ListNotesFilter {
  clientId?: string
  competencia?: string
  status?: string
}

export function list(db: AppDatabase, filter: ListNotesFilter = {}): NfseNote[] {
  const conditions = []
  if (filter.clientId) conditions.push(eq(nfseNotes.clientId, filter.clientId))
  if (filter.competencia) conditions.push(eq(nfseNotes.competencia, filter.competencia))
  if (filter.status) conditions.push(eq(nfseNotes.situacao, filter.status))
  return db
    .select()
    .from(nfseNotes)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(nfseNotes.createdAt))
    .all()
    .map(mapNote)
}

export function updateStatus(
  db: AppDatabase,
  id: string,
  situacao: string,
  snapshotJson?: Record<string, unknown> | null,
): NfseNote {
  const current = db.select().from(nfseNotes).where(eq(nfseNotes.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Nota nao encontrada')
  const now = new Date().toISOString()
  const next: NfseNoteRow = {
    ...current,
    situacao,
    snapshotJson: snapshotJson === undefined ? current.snapshotJson : snapshotJson,
    updatedAt: now,
  }
  db.update(nfseNotes).set(next).where(eq(nfseNotes.id, id)).run()
  return mapNote(next)
}

export function addEvent(
  db: AppDatabase,
  noteId: string,
  tipo: string,
  seq: number,
  payloadJson?: Record<string, unknown> | null,
): NfseNoteEvent {
  if (!noteId) throw new AppError('VALIDATION', 'noteId obrigatorio')
  if (!tipo) throw new AppError('VALIDATION', 'tipo obrigatorio')
  // Só códigos do Anexo II (ex.: 101101 cancelamento, 105102 substituição, emit). 'status' genérico é proibido.
  if (tipo === 'status')
    throw new AppError('VALIDATION', 'Tipo de evento invalido (use codigo Anexo II)')
  const note = db.select().from(nfseNotes).where(eq(nfseNotes.id, noteId)).get()
  if (!note) throw new AppError('NOT_FOUND', 'Nota nao encontrada')
  const row: NfseNoteEventRow = {
    id: randomUUID(),
    noteId,
    tipo,
    seq,
    payloadJson: payloadJson ?? null,
    createdAt: new Date().toISOString(),
  }
  try {
    db.insert(nfseNoteEvents).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Evento ja registrado')
    }
    throw error
  }
  return mapEvent(row)
}

export function addDocument(
  db: AppDatabase,
  noteId: string,
  kind: string,
  relativePath: string,
  sha256?: string | null,
  canonicalized?: boolean,
): NfseNoteDocument {
  if (!noteId) throw new AppError('VALIDATION', 'noteId obrigatorio')
  if (!kind) throw new AppError('VALIDATION', 'kind obrigatorio')
  if (!relativePath) throw new AppError('VALIDATION', 'relativePath obrigatorio')
  const note = db.select().from(nfseNotes).where(eq(nfseNotes.id, noteId)).get()
  if (!note) throw new AppError('NOT_FOUND', 'Nota nao encontrada')
  const now = new Date().toISOString()
  // XML canônico é imutável byte-a-byte: INSERT OR FAIL, nunca upsert silencioso.
  if (kind === 'xml') {
    const row: NfseNoteDocumentRow = {
      id: randomUUID(),
      noteId,
      kind,
      relativePath,
      sha256: sha256 ?? null,
      canonicalized: canonicalized ?? false,
      createdAt: now,
      updatedAt: now,
    }
    try {
      db.insert(nfseNoteDocuments).values(row).run()
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
        throw new AppError('CONFLICT', 'Documento XML canonico ja existe (imutavel)')
      }
      throw error
    }
    return mapDocument(row)
  }
  const row: NfseNoteDocumentRow = {
    id: randomUUID(),
    noteId,
    kind,
    relativePath,
    sha256: sha256 ?? null,
    canonicalized: canonicalized ?? false,
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(nfseNoteDocuments).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      // update existing
      db.update(nfseNoteDocuments)
        .set({
          relativePath,
          sha256: sha256 ?? null,
          canonicalized: canonicalized ?? false,
          updatedAt: now,
        })
        .where(and(eq(nfseNoteDocuments.noteId, noteId), eq(nfseNoteDocuments.kind, kind)))
        .run()
      const updated = db
        .select()
        .from(nfseNoteDocuments)
        .where(and(eq(nfseNoteDocuments.noteId, noteId), eq(nfseNoteDocuments.kind, kind)))
        .get()
      if (updated) return mapDocument(updated)
    }
    throw error
  }
  return mapDocument(row)
}

export function listDocuments(db: AppDatabase, noteId: string): NfseNoteDocument[] {
  if (!noteId) throw new AppError('VALIDATION', 'noteId obrigatorio')
  return db
    .select()
    .from(nfseNoteDocuments)
    .where(eq(nfseNoteDocuments.noteId, noteId))
    .all()
    .map(mapDocument)
}

/**
 * Notas com chave de acesso que ainda podem mudar de estado no portal.
 * O worker consulta em lote e atualiza `ultima_verificacao`/`situacao`.
 */
export function listForStatusCheck(db: AppDatabase, limit = 50): NfseNote[] {
  return db
    .select()
    .from(nfseNotes)
    .all()
    .filter((row) => Boolean(row.chaveAcesso))
    .filter((row) =>
      ['processando', 'autorizada', 'homologada', 'emitida', 'pendente'].includes(
        row.situacao ?? '',
      ),
    )
    .sort((a, b) => {
      const aTime = a.ultimaVerificacao ? Date.parse(a.ultimaVerificacao) : 0
      const bTime = b.ultimaVerificacao ? Date.parse(b.ultimaVerificacao) : 0
      return aTime - bTime
    })
    .slice(0, limit)
    .map(mapNote)
}

export function markVerified(
  db: AppDatabase,
  id: string,
  situacao: string,
  situacaoEvento?: string | null,
): NfseNote {
  const current = db.select().from(nfseNotes).where(eq(nfseNotes.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Nota nao encontrada')
  const now = new Date().toISOString()
  const next: NfseNoteRow = {
    ...current,
    situacao,
    situacaoEvento: situacaoEvento ?? current.situacaoEvento,
    ultimaVerificacao: now,
    updatedAt: now,
  }
  db.update(nfseNotes).set(next).where(eq(nfseNotes.id, id)).run()
  return mapNote(next)
}

export function listRejected(db: AppDatabase, clientId: string): NfseNote[] {
  if (!clientId) return []
  return db
    .select()
    .from(nfseNotes)
    .where(and(eq(nfseNotes.clientId, clientId), eq(nfseNotes.situacao, 'rejeitada')))
    .orderBy(desc(nfseNotes.createdAt))
    .all()
    .map(mapNote)
}

export function markRejected(
  db: AppDatabase,
  id: string,
  erro: Record<string, unknown>,
  situacaoEvento = 'rejeitada',
): void {
  const now = new Date().toISOString()
  db.update(nfseNotes)
    .set({ situacao: 'rejeitada', situacaoEvento, erroNormalizado: erro, updatedAt: now })
    .where(eq(nfseNotes.id, id))
    .run()
}

export function nextEventSeq(db: AppDatabase, noteId: string, tipo: string): number {
  const rows = db
    .select()
    .from(nfseNoteEvents)
    .where(and(eq(nfseNoteEvents.noteId, noteId), eq(nfseNoteEvents.tipo, tipo)))
    .all()
  return rows.reduce((max, r) => Math.max(max, r.seq), 0) + 1
}

export const listByClient = (db: AppDatabase, clientId: string) => list(db, { clientId })
export const listByCompetencia = (db: AppDatabase, competencia: string) => list(db, { competencia })
export const listByStatus = (db: AppDatabase, status: string) => list(db, { status })
