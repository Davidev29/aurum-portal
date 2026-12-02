import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { nfseCertificateLeases, type NfseCertificateLeaseRow } from '../schema'

export interface NfseLease {
  id: string
  certificateId: string
  clientId: string
  leaseUntil: string | null
  createdAt: string
  updatedAt: string
}

function map(row: NfseCertificateLeaseRow): NfseLease {
  return {
    id: row.id,
    certificateId: row.certificateId,
    clientId: row.clientId,
    leaseUntil: row.leaseUntil ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function listByClient(db: AppDatabase, clientId: string): NfseLease[] {
  if (!clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  return db
    .select()
    .from(nfseCertificateLeases)
    .where(eq(nfseCertificateLeases.clientId, clientId))
    .all()
    .map(map)
}

export function create(
  db: AppDatabase,
  input: { certificateId: string; clientId: string; leaseUntil?: string | null },
): NfseLease {
  if (!input.certificateId) throw new AppError('VALIDATION', 'certificateId obrigatorio')
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  const now = new Date().toISOString()
  const row: NfseCertificateLeaseRow = {
    id: randomUUID(),
    certificateId: input.certificateId,
    clientId: input.clientId,
    leaseUntil: input.leaseUntil ?? null,
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(nfseCertificateLeases).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Lease ja existe para certificado/cliente')
    }
    throw error
  }
  return map(row)
}

export function update(
  db: AppDatabase,
  id: string,
  input: { leaseUntil?: string | null },
): NfseLease {
  const current = db
    .select()
    .from(nfseCertificateLeases)
    .where(eq(nfseCertificateLeases.id, id))
    .get()
  if (!current) throw new AppError('NOT_FOUND', 'Lease nao encontrado')
  const now = new Date().toISOString()
  const next: NfseCertificateLeaseRow = {
    ...current,
    leaseUntil: input.leaseUntil === undefined ? current.leaseUntil : input.leaseUntil,
    updatedAt: now,
  }
  db.update(nfseCertificateLeases).set(next).where(eq(nfseCertificateLeases.id, id)).run()
  return map(next)
}

export function remove(db: AppDatabase, id: string): { deleted: true } {
  const current = db
    .select()
    .from(nfseCertificateLeases)
    .where(eq(nfseCertificateLeases.id, id))
    .get()
  if (!current) throw new AppError('NOT_FOUND', 'Lease nao encontrado')
  db.delete(nfseCertificateLeases).where(eq(nfseCertificateLeases.id, id)).run()
  return { deleted: true }
}
