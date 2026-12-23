import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as repo from '../../electron/main/dfe/repositories/dfe-chave-jobs'

const CHAVE = '1'.repeat(44)
const NOW = '2026-12-23T12:00:00.000Z'

describe('dueWhere/listDue: job bloqueado não monopoliza a fila', () => {
  it('bloqueado com nextRetryAt futuro não é devido; com vencido é', () => {
    const { db, close } = createDatabase(':memory:')
    const client = createClient(db, {
      type: 'PJ',
      name: 'EMPRESA TESTE LTDA',
      document: '11222333000181',
    })
    try {
      const enq = repo.enqueue(db, {
        companyId: client.id,
        cnpj: '11222333000181',
        chaves: [CHAVE],
      })
      expect(enq.enfileiradas).toBe(1)
      const jobs = repo.list(db)
      const id = jobs[0]?.id
      if (!id) throw new Error('job não criado')
      // Job bloqueado pelo SVRS com o bloqueio REAL ainda em vigor: não é
      // devido (o lock vence sozinho).
      expect(
        repo.patch(db, id, { status: 'bloqueado', nextRetryAt: '2030-01-01T00:00:00.000Z' }),
      ).not.toBeNull()
      expect(repo.listDue(db, NOW, 10)).toHaveLength(0)
      // O bloqueio venceu: o job volta a ser devido (retry do bloqueio real).
      expect(repo.patch(db, id, { status: 'bloqueado', nextRetryAt: NOW })).not.toBeNull()
      expect(repo.listDue(db, NOW, 10)).toHaveLength(1)
    } finally {
      close()
    }
  })
})
