import { eq } from 'drizzle-orm'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { nfseCertificateLeases } from '../schema'

/** Lease atômico de certificado: 1 emissão por (certificate,client) por vez. TTL 10min, renovável. */
export function acquireCertificateLease(
  db: AppDatabase,
  input: { certificateId: string; clientId: string; ttlMs?: number },
): { acquired: boolean; leaseUntil: string } {
  if (!input.certificateId) throw new AppError('VALIDATION', 'certificateId obrigatorio')
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  const now = new Date().toISOString()
  const existing = db
    .select()
    .from(nfseCertificateLeases)
    .where(eq(nfseCertificateLeases.certificateId, input.certificateId))
    .get()
  if (
    existing &&
    existing.leaseUntil &&
    existing.leaseUntil > now &&
    existing.clientId !== input.clientId
  ) {
    throw new AppError('CONFLICT', 'Certificado em uso por outro cliente (lease)')
  }
  const leaseUntil = new Date(Date.parse(now) + (input.ttlMs ?? 10 * 60 * 1000)).toISOString()
  if (!existing) {
    db.insert(nfseCertificateLeases)
      .values({
        id: `${input.certificateId}:${input.clientId}`,
        certificateId: input.certificateId,
        clientId: input.clientId,
        leaseUntil,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  } else {
    db.update(nfseCertificateLeases)
      .set({ leaseUntil, updatedAt: now, clientId: input.clientId })
      .where(eq(nfseCertificateLeases.id, existing.id))
      .run()
  }
  return { acquired: true, leaseUntil }
}

export function releaseCertificateLease(
  db: AppDatabase,
  certificateId: string,
  clientId: string,
): void {
  const row = db
    .select()
    .from(nfseCertificateLeases)
    .where(eq(nfseCertificateLeases.certificateId, certificateId))
    .get()
  if (!row) return
  if (row.clientId !== clientId) return
  db.update(nfseCertificateLeases)
    .set({ leaseUntil: null, updatedAt: new Date().toISOString() })
    .where(eq(nfseCertificateLeases.id, row.id))
    .run()
}
