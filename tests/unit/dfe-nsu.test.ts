import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'

describe('DF-e NSU control', () => {
  it('ultNSU nao avanca sem salvar (upsert explicito)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-'))
    const { db } = createDatabase(path.join(dir, 'test.db'))
    const client = createClient(db, { name: 'Empresa', document: '11222333000181', type: 'PJ' })
    const ctrl = nsuRepo.upsert(db, client.id, '11222333000181', { ultNsu: '000000000000000' })
    expect(ctrl.ultNsu).toBe('000000000000000')
    // simular falha: nao chamar upsert com novo nsu
    const after = nsuRepo.get(db, client.id, '11222333000181')
    expect(after?.ultNsu).toBe('000000000000000')
  })

  it('ultNSU persiste apos upsert', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-'))
    const { db } = createDatabase(path.join(dir, 'test.db'))
    const client = createClient(db, { name: 'Empresa', document: '11222333000181', type: 'PJ' })
    nsuRepo.upsert(db, client.id, '11222333000181', { ultNsu: '000000000000050', status: 'idle' })
    const after = nsuRepo.get(db, client.id, '11222333000181')
    expect(after?.ultNsu).toBe('000000000000050')
    expect(after?.status).toBe('idle')
  })
})
