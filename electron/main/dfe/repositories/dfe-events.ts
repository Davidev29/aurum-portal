import { eq, and } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeEvents } from '../../db/schema'
import type { DfeEventRow } from '../../db/schema'

export interface DfeEvent {
  id: string
  dfeDocumentId: string | null
  chaveAcesso: string
  tpEvento: string
  descricaoEvento: string | null
  nsu: string | null
  xmlPath: string | null
  dataEvento: string | null
  createdAt: string
}

function map(row: DfeEventRow): DfeEvent {
  return {
    id: row.id,
    dfeDocumentId: row.dfeDocumentId,
    chaveAcesso: row.chaveAcesso,
    tpEvento: row.tpEvento,
    descricaoEvento: row.descricaoEvento,
    nsu: row.nsu,
    xmlPath: row.xmlPath,
    dataEvento: row.dataEvento,
    createdAt: row.createdAt,
  }
}

export function create(db: AppDatabase, input: Omit<DfeEvent, 'id' | 'createdAt'>): DfeEvent {
  const id = randomUUID()
  const now = new Date().toISOString()
  db.insert(dfeEvents)
    .values({
      id,
      dfeDocumentId: input.dfeDocumentId,
      chaveAcesso: input.chaveAcesso,
      tpEvento: input.tpEvento,
      descricaoEvento: input.descricaoEvento,
      nsu: input.nsu,
      xmlPath: input.xmlPath,
      dataEvento: input.dataEvento,
      createdAt: now,
    })
    .run()
  const row = db.select().from(dfeEvents).where(eq(dfeEvents.id, id)).get()
  if (!row) throw new Error('dfe_events insert failed')
  return map(row)
}

export function listByChave(db: AppDatabase, chaveAcesso: string): DfeEvent[] {
  return db.select().from(dfeEvents).where(eq(dfeEvents.chaveAcesso, chaveAcesso)).all().map(map)
}

export function getByChaveAndTipo(
  db: AppDatabase,
  chaveAcesso: string,
  tpEvento: string,
): DfeEvent | null {
  const row = db
    .select()
    .from(dfeEvents)
    .where(and(eq(dfeEvents.chaveAcesso, chaveAcesso), eq(dfeEvents.tpEvento, tpEvento)))
    .get()
  return row ? map(row) : null
}
