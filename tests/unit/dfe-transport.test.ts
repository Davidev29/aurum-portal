import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { certificates } from '../../electron/main/db/schema'
import { resolveDfeTransport } from '../../electron/main/dfe/dfe-transport'

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-transport-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, { name: 'Empresa', document: '11222333000181', type: 'PJ' })
  return { db, close, clientId: client.id }
}

function seedCert(
  db: ReturnType<typeof createDatabase>['db'],
  id: string,
  clientId: string,
  document: string,
) {
  const now = new Date().toISOString()
  db.insert(certificates)
    .values({
      id,
      clientId,
      label: id,
      holderName: id,
      document,
      documentType: 'CNPJ',
      subjectDn: 'CN=x',
      issuerDn: 'CN=ac',
      serialHex: id,
      thumbprintSha1: id.padEnd(40, '0').slice(0, 40).toUpperCase(),
      thumbprintSha256: id.padEnd(64, '0').slice(0, 64).toUpperCase(),
      validFrom: '2026-01-01T00:00:00.000Z',
      validTo: '2027-01-01T00:00:00.000Z',
      source: 'pfx',
      pfxEnc: `enc:${id}`,
      pfxPasswordEnc: `pwd:${id}`,
      installed: true,
      createdAt: now,
      updatedAt: now,
    })
    .run()
}

describe('DF-e transport — isolamento de erro de certificado', () => {
  it('retorna undefined quando nao ha cofre', () => {
    const { db, close, clientId } = setup()
    try {
      seedCert(db, 'cert-ok', clientId, '11111111000100')
      const result = resolveDfeTransport(db, null, clientId)
      expect(result).toBeUndefined()
    } finally {
      close()
    }
  })

  it('retorna undefined quando nao ha certificados para o cliente', () => {
    const { db, close, clientId } = setup()
    try {
      const vault = {
        openPfx: () => Buffer.from('pfx'),
        openPfxPassword: () => 'senha',
      }
      const result = resolveDfeTransport(db, vault, clientId)
      expect(result).toBeUndefined()
    } finally {
      close()
    }
  })

  it('isola erro em um certificado e usa o proximo valido', () => {
    const { db, close, clientId } = setup()
    try {
      seedCert(db, 'cert-bad', clientId, '11222333000181')
      seedCert(db, 'cert-good', clientId, '11222333000200')
      const vault = {
        openPfx: (id: string) => {
          if (id === 'cert-bad') throw new Error('falha ao abrir PFX')
          return Buffer.from('pfx')
        },
        openPfxPassword: (id: string) => {
          if (id === 'cert-bad') throw new Error('falha ao abrir senha')
          return 'senha'
        },
      }
      const result = resolveDfeTransport(db, vault, clientId)
      expect(result).toBeDefined()
      expect(result?.certificateId).toBe('cert-good')
      expect(typeof result?.fetchImpl).toBe('function')
    } finally {
      close()
    }
  })

  it('retorna undefined quando todos os certificados falham', () => {
    const { db, close, clientId } = setup()
    try {
      seedCert(db, 'cert-bad-1', clientId, '11111111000100')
      seedCert(db, 'cert-bad-2', clientId, '22222222000100')
      const vault = {
        openPfx: () => {
          throw new Error('falha')
        },
        openPfxPassword: () => {
          throw new Error('falha')
        },
      }
      const result = resolveDfeTransport(db, vault, clientId)
      expect(result).toBeUndefined()
    } finally {
      close()
    }
  })

  it('pula certificado sem material PFX e usa o proximo', () => {
    const { db, close, clientId } = setup()
    try {
      // cert without pfx
      const now = new Date().toISOString()
      db.insert(certificates)
        .values({
          id: 'cert-nopfx',
          clientId,
          label: 'nopfx',
          holderName: 'nopfx',
          document: '11222333000300',
          documentType: 'CNPJ',
          subjectDn: 'CN=x',
          issuerDn: 'CN=ac',
          serialHex: 'nopfx',
          thumbprintSha1: 'N'.padEnd(40, '0').slice(0, 40).toUpperCase(),
          thumbprintSha256: 'N'.padEnd(64, '0').slice(0, 64).toUpperCase(),
          validFrom: '2026-01-01T00:00:00.000Z',
          validTo: '2027-01-01T00:00:00.000Z',
          source: 'windows',
          pfxEnc: null,
          pfxPasswordEnc: null,
          installed: true,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      seedCert(db, 'cert-good', clientId, '11222333000200')
      const vault = {
        openPfx: () => Buffer.from('pfx'),
        openPfxPassword: () => 'senha',
      }
      const result = resolveDfeTransport(db, vault, clientId)
      expect(result?.certificateId).toBe('cert-good')
    } finally {
      close()
    }
  })
})
