import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { getSettings, saveSettings } from '../../electron/main/db/seed'
import { certificates } from '../../electron/main/db/schema'
import { resolveDfeTransportsAsync } from '../../electron/main/dfe/dfe-transport'

function seedWindowsCert(
  db: ReturnType<typeof createDatabase>['db'],
  id: string,
  document: string,
  thumbprintChar: string,
) {
  const now = new Date().toISOString()
  db.insert(certificates)
    .values({
      id,
      clientId: null,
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
      validTo: '2029-01-01T00:00:00.000Z',
      source: 'windows',
      pfxEnc: null,
      pfxPasswordEnc: null,
      installed: true,
      createdAt: now,
      updatedAt: now,
    })
    .run()
}

describe('DF-e — certificado procurador da contabilidade (empresa responsável)', () => {
  it('cliente sem certificado próprio coleta com o da contabilidade, consultando o CNPJ do cliente', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-procurador-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Cliente Sem Certificado',
        document: '11222333000181',
        type: 'PJ',
      })
      seedWindowsCert(db, 'office-cert', '12345678000195', 'C')
      saveSettings(db, { ...getSettings(db), officeCertificateId: 'office-cert' })

      const transports = await resolveDfeTransportsAsync(db, null, client.id, Date.now(), {
        exportWindowsPfx: async () => ({ pfx: Buffer.from('pfx-office'), password: 'segredo' }),
      })

      expect(transports).toHaveLength(1)
      expect(transports[0]?.certificateId).toBe('office-cert')
      // Consulta é do CNPJ do cliente; o titular do certificado é a contabilidade.
      expect(transports[0]?.cnpj).toBe('11222333000181')
      expect(transports[0]?.holderCnpj).toBe('12345678000195')
      expect(transports[0]?.viaOffice).toBe(true)
    } finally {
      close()
    }
  })

  it('sem empresa responsável marcada, cliente sem certificado continua sem transporte', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-procurador-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Cliente Sem Certificado',
        document: '11222333000181',
        type: 'PJ',
      })
      const transports = await resolveDfeTransportsAsync(db, null, client.id, Date.now(), {
        exportWindowsPfx: async () => ({ pfx: Buffer.from('pfx'), password: 'segredo' }),
      })
      expect(transports).toHaveLength(0)
    } finally {
      close()
    }
  })
})
