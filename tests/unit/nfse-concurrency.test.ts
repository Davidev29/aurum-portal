import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient, setNfseEmissionEnabled } from '../../electron/main/db/repositories/clients'
import * as jobsRepo from '../../electron/main/db/repositories/nfse-jobs'
import {
  acquireCertificateLease,
  releaseCertificateLease,
} from '../../electron/main/db/repositories/nfse-leases'
import { certificates } from '../../electron/main/db/schema'

describe('NFS-e — concorrência / duplo clique (fila + lease)', () => {
  it('acquireCertificateLease: segundo cliente com mesmo certificado é bloqueado', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const c1 = createClient(db, { type: 'PJ', name: 'A', document: '11222333000181' })
      const c2 = createClient(db, { type: 'PJ', name: 'B', document: '04252011000110' })
      const now = new Date().toISOString()
      db.insert(certificates)
        .values({
          id: 'cert-shared',
          clientId: c1.id,
          label: 'C',
          holderName: 'A',
          document: '11222333000181',
          documentType: 'CNPJ',
          subjectDn: 'CN=A',
          issuerDn: 'CN=AC',
          serialHex: '01',
          thumbprintSha1: 'AA',
          thumbprintSha256: 'T',
          validFrom: '2026-01-01',
          validTo: '2027-01-01',
          source: 'pfx',
          installed: false,
          createdAt: now,
          updatedAt: now,
        })
        .run()

      const first = acquireCertificateLease(db, { certificateId: 'cert-shared', clientId: c1.id })
      expect(first.acquired).toBe(true)
      let blocked = false
      try {
        acquireCertificateLease(db, { certificateId: 'cert-shared', clientId: c2.id })
      } catch (e) {
        blocked = /em uso por outro cliente/i.test(String((e as Error)?.message ?? e))
      }
      expect(blocked).toBe(true)
      // libera e permite novo acquire
      releaseCertificateLease(db, 'cert-shared', c1.id)
      const third = acquireCertificateLease(db, { certificateId: 'cert-shared', clientId: c2.id })
      expect(third.acquired).toBe(true)
    } finally {
      close()
    }
  })

  it('jobs.acquire: duplo clique não processa duas vezes', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'P', document: '11222333000181' })
      const job = jobsRepo.create(db, {
        idempotencyKey: crypto.randomUUID(),
        clientId: cli.id,
        kind: 'nfse_emit',
      })
      const a = jobsRepo.acquire(db, job.id, { leaseMs: 60_000 })
      const b = jobsRepo.acquire(db, job.id, { leaseMs: 60_000 })
      expect(a).not.toBeNull()
      expect(b).toBeNull()
    } finally {
      close()
    }
  })

  it('jobs.acquire: lease expirado permite reprocessamento', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'P', document: '11222333000181' })
      const job = jobsRepo.create(db, {
        idempotencyKey: crypto.randomUUID(),
        clientId: cli.id,
        kind: 'nfse_emit',
      })
      const past = new Date(Date.now() - 1000).toISOString()
      // força lease expirado
      // Simula job que falhou e cujo lease expirou: deve ser reprocessável.
      db.run(
        require('drizzle-orm')
          .sql`UPDATE nfse_jobs SET lease_until = ${past}, status = 'failed' WHERE id = ${job.id}`,
      )
      const ok = jobsRepo.acquire(db, job.id, { leaseMs: 60_000, now: new Date().toISOString() })
      expect(ok).not.toBeNull()
    } finally {
      close()
    }
  })
})
