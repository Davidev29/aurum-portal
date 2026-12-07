import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { certificates } from '../../electron/main/db/schema'
import { resolveDfeTransportsAsync } from '../../electron/main/dfe/dfe-transport'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-winstore-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, {
    name: 'Empresa Loja Windows',
    document: '11222333000181',
    type: 'PJ',
  })
  return { db, close, clientId: client.id }
}

function seedWindowsCert(
  db: ReturnType<typeof createDatabase>['db'],
  id: string,
  clientId: string,
  document: string,
  thumbprintChar: string,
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
      thumbprintSha1: thumbprintChar.repeat(40),
      thumbprintSha256: thumbprintChar.repeat(64),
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
}

describe('DF-e transport — certificados da loja do Windows (sem PFX no cofre)', () => {
  it('resolve via exportação transitória da loja quando não há PFX no cofre', async () => {
    const { db, close, clientId } = setup()
    try {
      seedWindowsCert(db, 'win-ok', clientId, '11222333000181', 'A')
      let exportedThumbprint: string | null = null
      const transports = await resolveDfeTransportsAsync(db, null, clientId, Date.now(), {
        exportWindowsPfx: async (thumbprint) => {
          exportedThumbprint = thumbprint
          return { pfx: Buffer.from('pfx-exportado'), password: 'segredo' }
        },
      })
      expect(exportedThumbprint).toBe('A'.repeat(40))
      expect(transports).toHaveLength(1)
      expect(transports[0]?.cnpj).toBe('11222333000181')
      expect(transports[0]?.certificateId).toBe('win-ok')
      expect(typeof transports[0]?.fetchImpl).toBe('function')
    } finally {
      close()
    }
  })

  it('isola falha de exportação (chave não-exportável) e tenta o próximo certificado', async () => {
    const { db, close, clientId } = setup()
    try {
      // CNPJ do titular diferente do cliente (certificado vinculado de filial/outro)
      seedWindowsCert(db, 'win-bad', clientId, '12345678000195', 'B')
      seedWindowsCert(db, 'win-good', clientId, '11222333000181', 'A')
      const transports = await resolveDfeTransportsAsync(db, null, clientId, Date.now(), {
        exportWindowsPfx: async (thumbprint) => {
          if (thumbprint.startsWith('B')) throw new Error('chave não-exportável')
          return { pfx: Buffer.from('pfx'), password: 'x' }
        },
      })
      expect(transports).toHaveLength(1)
      expect(transports[0]?.certificateId).toBe('win-good')
    } finally {
      close()
    }
  })

  it('ignora certificado vinculado de outra raiz e aceita filial da mesma raiz', async () => {
    const { db, close, clientId } = setup()
    try {
      // Mesma raiz (11222333) do cliente 11222333000181 — filial, deve aceitar
      seedWindowsCert(db, 'win-filial', clientId, '11222333000200', 'C')
      // Outra raiz/cliente — deve ser ignorado mesmo vinculado
      seedWindowsCert(db, 'win-outra', clientId, '99999999000100', 'D')
      const exported: string[] = []
      const transports = await resolveDfeTransportsAsync(db, null, clientId, Date.now(), {
        exportWindowsPfx: async (thumbprint) => {
          exported.push(thumbprint)
          return { pfx: Buffer.from('pfx'), password: 'x' }
        },
      })
      expect(transports.map((t) => t.cnpj)).toEqual(['11222333000200'])
      expect(exported).toEqual(['C'.repeat(40)])
    } finally {
      close()
    }
  })

  it('countByModelo deriva o modelo da chave mesmo com modelo gravado vazio', () => {
    const { db, close, clientId } = setup()
    try {
      const chave65 = '35260112345678000199650010000001021000001020'
      const chave55 = '35260112345678000199550010000001011000001010'
      docRepo.upsert(db, {
        companyId: clientId,
        chaveAcesso: chave65,
        modelo: '',
        tipo: 'NFC-e',
        status: 'COMPLETO',
      })
      docRepo.upsert(db, {
        companyId: clientId,
        chaveAcesso: chave55,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
      })
      const counts = docRepo.countByModelo(db, 'all')
      expect(counts).toEqual(
        expect.arrayContaining([
          { modelo: '55', total: 1 },
          { modelo: '65', total: 1 },
        ]),
      )
      expect(docRepo.countByModelo(db, clientId)).toHaveLength(2)
    } finally {
      close()
    }
  })
})
