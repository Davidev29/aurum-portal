import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { nfseTomadores, type NfseTomadorRow } from '../schema'

export interface NfseTomador {
  id: string
  clientId: string
  document: string
  name: string
  email: string | null
  addressJson: Record<string, unknown> | null
  createdAt: string
  updatedAt: string
}

export interface NfseTomadorInput {
  clientId: string
  document: string
  name: string
  email?: string | null
  addressJson?: Record<string, unknown> | null
}

function mapTomador(row: NfseTomadorRow): NfseTomador {
  return {
    id: row.id,
    clientId: row.clientId,
    document: row.document,
    name: row.name,
    email: row.email ?? null,
    addressJson: (row.addressJson as Record<string, unknown> | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function listByClient(db: AppDatabase, clientId: string): NfseTomador[] {
  if (!clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  return db
    .select()
    .from(nfseTomadores)
    .where(eq(nfseTomadores.clientId, clientId))
    .all()
    .map(mapTomador)
}

export function getById(db: AppDatabase, id: string): NfseTomador | null {
  const row = db.select().from(nfseTomadores).where(eq(nfseTomadores.id, id)).get()
  return row ? mapTomador(row) : null
}

export function create(db: AppDatabase, input: NfseTomadorInput): NfseTomador {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.document) throw new AppError('VALIDATION', 'documento obrigatorio')
  if (!input.name) throw new AppError('VALIDATION', 'nome obrigatorio')
  const now = new Date().toISOString()
  const row: NfseTomadorRow = {
    id: randomUUID(),
    clientId: input.clientId,
    document: input.document.replace(/\D/g, ''),
    name: input.name.trim(),
    email: input.email ?? null,
    addressJson: input.addressJson ?? null,
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(nfseTomadores).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Tomador ja cadastrado para este cliente/documento')
    }
    throw error
  }
  return mapTomador(row)
}

export function update(db: AppDatabase, id: string, input: Partial<NfseTomadorInput>): NfseTomador {
  const current = db.select().from(nfseTomadores).where(eq(nfseTomadores.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Tomador nao encontrado')
  const now = new Date().toISOString()
  const next: NfseTomadorRow = {
    ...current,
    clientId: input.clientId ?? current.clientId,
    document: input.document ? input.document.replace(/\D/g, '') : current.document,
    name: input.name ? input.name.trim() : current.name,
    email: input.email === undefined ? current.email : input.email,
    addressJson: input.addressJson === undefined ? current.addressJson : input.addressJson,
    updatedAt: now,
  }
  try {
    db.update(nfseTomadores).set(next).where(eq(nfseTomadores.id, id)).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Tomador ja cadastrado para este cliente/documento')
    }
    throw error
  }
  return mapTomador(next)
}

export function remove(db: AppDatabase, id: string): { deleted: true } {
  const current = db.select().from(nfseTomadores).where(eq(nfseTomadores.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Tomador nao encontrado')
  db.delete(nfseTomadores).where(eq(nfseTomadores.id, id)).run()
  return { deleted: true }
}

// aliases
export const deleteTomador = remove
