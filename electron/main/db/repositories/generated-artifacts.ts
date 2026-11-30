import { and, desc, eq, gte, lte, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type {
  GeneratedArtifact,
  GeneratedArtifactFilter,
  GeneratedArtifactList,
} from '../../../../shared/types'
import type { AppDatabase } from '../database'
import { generatedArtifacts, type GeneratedArtifactRow } from '../schema'

export function mapGeneratedArtifact(row: GeneratedArtifactRow): GeneratedArtifact {
  return {
    id: row.id,
    trackingCode: row.trackingCode,
    kind: row.kind,
    title: row.title,
    fileName: row.fileName,
    relativePath: row.relativePath,
    storage: row.storage,
    sha256: row.sha256,
    sizeBytes: row.sizeBytes,
    clientId: row.clientId,
    source: row.source,
    createdAt: row.createdAt,
  }
}

export type NewGeneratedArtifact = Omit<GeneratedArtifact, 'id' | 'createdAt'> & {
  id?: string
  createdAt?: string
}

export function insertGeneratedArtifact(
  db: AppDatabase,
  input: NewGeneratedArtifact,
): GeneratedArtifact {
  const row: GeneratedArtifactRow = {
    id: input.id ?? randomUUID(),
    trackingCode: input.trackingCode,
    kind: input.kind,
    title: input.title,
    fileName: input.fileName,
    relativePath: input.relativePath,
    storage: input.storage,
    sha256: input.sha256,
    sizeBytes: input.sizeBytes,
    clientId: input.clientId ?? null,
    source: input.source,
    createdAt: input.createdAt ?? new Date().toISOString(),
  }
  db.insert(generatedArtifacts).values(row).run()
  return mapGeneratedArtifact(row)
}

/**
 * Busca por código gerado: aceita o PV completo ou trecho, título e nome de
 * arquivo. A comparação é case-insensitive e sem normalizar pontuação — o
 * operador pode colar só o corpo do código (ex.: `K7Q2...`) e ainda encontrar.
 */
export function listGeneratedArtifacts(
  db: AppDatabase,
  filter: GeneratedArtifactFilter = {},
): GeneratedArtifactList {
  const conditions = []
  if (filter.kind && filter.kind !== 'all') {
    conditions.push(eq(generatedArtifacts.kind, filter.kind))
  }
  if (filter.from) conditions.push(gte(generatedArtifacts.createdAt, filter.from))
  if (filter.to) conditions.push(lte(generatedArtifacts.createdAt, filter.to))
  const search = filter.search?.trim().toUpperCase()
  if (search) {
    const pattern = `%${search}%`
    conditions.push(
      sql`(upper(${generatedArtifacts.trackingCode}) LIKE ${pattern}
        OR upper(${generatedArtifacts.title}) LIKE ${pattern}
        OR upper(${generatedArtifacts.fileName}) LIKE ${pattern})`,
    )
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined
  const total = db
    .select({ id: generatedArtifacts.id })
    .from(generatedArtifacts)
    .where(where)
    .all().length
  const rows = db
    .select()
    .from(generatedArtifacts)
    .where(where)
    .orderBy(desc(generatedArtifacts.createdAt))
    .limit(filter.limit ?? 50)
    .offset(filter.offset ?? 0)
    .all()
  return { items: rows.map(mapGeneratedArtifact), total }
}

export function getGeneratedArtifact(db: AppDatabase, id: string): GeneratedArtifact | null {
  const row = db.select().from(generatedArtifacts).where(eq(generatedArtifacts.id, id)).get()
  return row ? mapGeneratedArtifact(row) : null
}
