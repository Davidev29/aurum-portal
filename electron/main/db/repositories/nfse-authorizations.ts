import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { nfseAuthorizations, type NfseAuthorizationRow } from '../schema'

export interface NfseAuthorization {
  id: string
  clientId: string
  provider: string
  externalRef: string
  outorganteName: string | null
  outorganteDocument: string | null
  procuradorName: string | null
  procuradorDocument: string | null
  serviceName: string | null
  validFrom: string | null
  validTo: string | null
  evidenceHash: string | null
  createdAt: string
  updatedAt: string
}

function map(row: NfseAuthorizationRow): NfseAuthorization {
  return {
    id: row.id,
    clientId: row.clientId,
    provider: row.provider,
    externalRef: row.externalRef,
    outorganteName: row.outorganteName ?? null,
    outorganteDocument: row.outorganteDocument ?? null,
    procuradorName: row.procuradorName ?? null,
    procuradorDocument: row.procuradorDocument ?? null,
    serviceName: row.serviceName ?? null,
    validFrom: row.validFrom ?? null,
    validTo: row.validTo ?? null,
    evidenceHash: row.evidenceHash ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function listByClient(db: AppDatabase, clientId: string): NfseAuthorization[] {
  if (!clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  return db
    .select()
    .from(nfseAuthorizations)
    .where(eq(nfseAuthorizations.clientId, clientId))
    .all()
    .map(map)
}

export function create(
  db: AppDatabase,
  input: Omit<NfseAuthorization, 'id' | 'createdAt' | 'updatedAt'>,
): NfseAuthorization {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.provider) throw new AppError('VALIDATION', 'provider obrigatorio')
  if (!input.externalRef) throw new AppError('VALIDATION', 'externalRef obrigatorio')
  const now = new Date().toISOString()
  const row: NfseAuthorizationRow = {
    id: randomUUID(),
    clientId: input.clientId,
    provider: input.provider,
    externalRef: input.externalRef,
    outorganteName: input.outorganteName ?? null,
    outorganteDocument: input.outorganteDocument ?? null,
    procuradorName: input.procuradorName ?? null,
    procuradorDocument: input.procuradorDocument ?? null,
    serviceName: input.serviceName ?? null,
    validFrom: input.validFrom ?? null,
    validTo: input.validTo ?? null,
    evidenceHash: input.evidenceHash ?? null,
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(nfseAuthorizations).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Autorizacao ja cadastrada')
    }
    throw error
  }
  return map(row)
}

export function update(
  db: AppDatabase,
  id: string,
  input: Partial<Omit<NfseAuthorization, 'id' | 'clientId' | 'createdAt' | 'updatedAt'>>,
): NfseAuthorization {
  const current = db.select().from(nfseAuthorizations).where(eq(nfseAuthorizations.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Autorizacao nao encontrada')
  const now = new Date().toISOString()
  const next: NfseAuthorizationRow = {
    ...current,
    provider: input.provider ?? current.provider,
    externalRef: input.externalRef ?? current.externalRef,
    outorganteName:
      input.outorganteName === undefined ? current.outorganteName : input.outorganteName,
    outorganteDocument:
      input.outorganteDocument === undefined
        ? current.outorganteDocument
        : input.outorganteDocument,
    procuradorName:
      input.procuradorName === undefined ? current.procuradorName : input.procuradorName,
    procuradorDocument:
      input.procuradorDocument === undefined
        ? current.procuradorDocument
        : input.procuradorDocument,
    serviceName: input.serviceName === undefined ? current.serviceName : input.serviceName,
    validFrom: input.validFrom === undefined ? current.validFrom : input.validFrom,
    validTo: input.validTo === undefined ? current.validTo : input.validTo,
    evidenceHash: input.evidenceHash === undefined ? current.evidenceHash : input.evidenceHash,
    updatedAt: now,
  }
  db.update(nfseAuthorizations).set(next).where(eq(nfseAuthorizations.id, id)).run()
  return map(next)
}

export function remove(db: AppDatabase, id: string): { deleted: true } {
  const current = db.select().from(nfseAuthorizations).where(eq(nfseAuthorizations.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Autorizacao nao encontrada')
  db.delete(nfseAuthorizations).where(eq(nfseAuthorizations.id, id)).run()
  return { deleted: true }
}
