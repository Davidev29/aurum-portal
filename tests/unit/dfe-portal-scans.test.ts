import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfePortalScans } from '../../electron/main/db/schema'
import * as repo from '../../electron/main/dfe/repositories/dfe-portal-scans'

const CNPJ = '11222333000181'
const CNPJ_BETA = '99888777000100'
const CNPJ_GAMA = '88777666000100'
const NOW = '2026-12-15T12:00:00.000Z'
const PAST = '2026-12-15T11:00:00.000Z'
const FUTURE = '2026-12-15T13:00:00.000Z'

function setup() {
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
  return { db, close, client }
}

describe('repositório dfe_portal_scans', () => {
  it('ensure é idempotente e nunca rebaixa cursor/estado existente', () => {
    const { db, close, client } = setup()
    try {
      const first = repo.ensure(db, client.id, CNPJ)
      expect(first.companyId).toBe(client.id)
      expect(first.cnpj).toBe(CNPJ)
      expect(first.status).toBe('aguardando')
      expect(first.cursor).toBeNull()
      expect(first.nextScanAt).toBeNull()

      repo.markDone(db, client.id, { cursor: 'cursor-10', nextScanAt: FUTURE })
      const second = repo.ensure(db, client.id, CNPJ)
      expect(second.cursor).toBe('cursor-10')
      expect(second.nextScanAt).toBe(FUTURE)
      expect(db.select().from(dfePortalScans).all()).toHaveLength(1)

      expect(repo.get(db, 'empresa-inexistente')).toBeNull()
    } finally {
      close()
    }
  })

  it('markRunning/markDone controlam cursor e next_scan_at', () => {
    const { db, close, client } = setup()
    try {
      repo.ensure(db, client.id, CNPJ)
      repo.markRunning(db, client.id)
      expect(repo.get(db, client.id)?.status).toBe('executando')

      repo.markDone(db, client.id, { cursor: 'abc', nextScanAt: FUTURE })
      const done = repo.get(db, client.id)
      expect(done?.status).toBe('aguardando')
      expect(done?.cursor).toBe('abc')
      expect(done?.nextScanAt).toBe(FUTURE)
      expect(done?.lastScanAt).toBeTruthy()

      // Cursor ausente preserva o valor atual; null limpa.
      repo.markDone(db, client.id, { nextScanAt: null })
      expect(repo.get(db, client.id)?.cursor).toBe('abc')
      expect(repo.get(db, client.id)?.nextScanAt).toBeNull()

      repo.markDone(db, client.id, { cursor: null, nextScanAt: FUTURE })
      expect(repo.get(db, client.id)?.cursor).toBeNull()
      expect(repo.get(db, client.id)?.nextScanAt).toBe(FUTURE)
    } finally {
      close()
    }
  })

  it('markError incrementa tentativas, guarda o erro e agenda retry', () => {
    const { db, close, client } = setup()
    try {
      repo.ensure(db, client.id, CNPJ)
      repo.markError(db, client.id, 'captcha', FUTURE)
      const erro = repo.get(db, client.id)
      expect(erro?.status).toBe('erro')
      expect(erro?.attempts).toBe(1)
      expect(erro?.lastError).toBe('captcha')
      expect(erro?.nextScanAt).toBe(FUTURE)

      repo.markError(db, client.id, '429', null)
      expect(repo.get(db, client.id)?.attempts).toBe(2)
      expect(repo.get(db, client.id)?.nextScanAt).toBeNull()

      // Sucesso zera as falhas consecutivas.
      repo.markDone(db, client.id, { nextScanAt: null })
      expect(repo.get(db, client.id)?.attempts).toBe(0)
      expect(repo.get(db, client.id)?.lastError).toBeNull()
    } finally {
      close()
    }
  })

  it('listDue respeita next_scan_at, status e limite', () => {
    const { db, close, client } = setup()
    try {
      const beta = createClient(db, { type: 'PJ', name: 'EMPRESA BETA LTDA', document: CNPJ_BETA })
      const gama = createClient(db, { type: 'PJ', name: 'EMPRESA GAMA LTDA', document: CNPJ_GAMA })

      repo.ensure(db, client.id, CNPJ)
      repo.ensure(db, beta.id, CNPJ_BETA)
      repo.ensure(db, gama.id, CNPJ_GAMA)

      repo.markDone(db, beta.id, { nextScanAt: FUTURE })
      repo.markError(db, gama.id, 'timeout', PAST)

      // Alfa (next null) vem antes de Gama (vencido); Beta está no futuro.
      const due = repo.listDue(db, NOW, 10)
      expect(due.map((scan) => scan.companyId)).toEqual([client.id, gama.id])
      expect(repo.listDue(db, NOW, 1)).toHaveLength(1)

      // Scan em andamento não é entregue de novo.
      repo.markRunning(db, client.id)
      expect(repo.listDue(db, NOW, 10).map((scan) => scan.companyId)).toEqual([gama.id])
    } finally {
      close()
    }
  })
})
