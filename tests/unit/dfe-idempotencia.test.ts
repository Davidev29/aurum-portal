import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-'))
  const { db } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, { name: 'Empresa', document: '11222333000181', type: 'PJ' })
  return { db, clientId: client.id }
}

describe('DF-e idempotencia', () => {
  it('processar mesmo lote 2x nao duplica', () => {
    const { db, clientId } = setup()
    const chave = '35200112345678000199550010000000011000000019'
    docRepo.upsert(db, {
      companyId: clientId,
      chaveAcesso: chave,
      modelo: '55',
      tipo: 'NF-e',
      status: 'RESUMO',
    })
    docRepo.upsert(db, {
      companyId: clientId,
      chaveAcesso: chave,
      modelo: '55',
      tipo: 'NF-e',
      status: 'COMPLETO',
      xmlPath: 'x.xml',
    })
    const list = docRepo.listByCompanyAndModelo(db, clientId, '55')
    expect(list).toHaveLength(1)
    expect(list[0]!.status).toBe('COMPLETO')
    expect(list[0]!.xmlPath).toBe('x.xml')
  })
})
