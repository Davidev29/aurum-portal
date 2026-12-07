import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { syncAllCompanies } from '../../electron/main/dfe/dfe-sync'

describe('DF-e multi-client smoke', () => {
  it('consulta todas as empresas ativas, inclusive sem certificado', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-multi-'))
    const { db, close } = createDatabase(path.join(dir, 't.db'))
    try {
      createClient(db, { name: 'EMP1', document: '11222333000181', type: 'PJ' })
      const c2 = createClient(db, { name: 'EMP2', document: '12345678000195', type: 'PJ' })

      const fetchImpl = (async () =>
        new Response(
          '<cStat>137</cStat><ultNSU>000000000000005</ultNSU><maxNSU>000000000000005</maxNSU>',
        )) as typeof fetch
      // EMP2 terá certificado (transporte injetado via resolveTransports), EMP1/EMP3 não
      const result = await syncAllCompanies(db, null, {
        rootPath: dir,
        fetchImpl: undefined,
        now: () => Date.parse('2026-11-28T14:00:00.000Z'),
        sleep: async () => {},
        intervalMs: 0,
        companyDelayMs: 0,
        resolveTransports: (companyId) =>
          companyId === c2.id
            ? [{ fetchImpl, certificateId: 'cert-2', cnpj: '12345678000195' }]
            : [],
      })
      expect(result.totalCompanies).toBe(2)
      expect(result.processedCompanies).toBe(2)
      const statuses = result.results.map((r) => r.status).sort()
      expect(statuses).toContain('completed')
      expect(statuses).toContain('no_certificate')
      const noCert = result.results.filter((r) => r.status === 'no_certificate')
      expect(noCert.length).toBe(1)
    } finally {
      close()
    }
  })
})
