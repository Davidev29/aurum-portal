import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfePortalJobs } from '../../electron/main/db/schema'
import * as repo from '../../electron/main/dfe/repositories/dfe-portal-jobs'

const CNPJ = '11222333000181'
const CNPJ_BETA = '99888777000100'
const CHAVE_A = '35261112345678000199550030000012341000012340'
const CHAVE_B = '35261112345678000199550030000012351000012350'
const CHAVE_C = '35261112345678000199550030000012361000012360'
const NOW = '2026-12-15T12:00:00.000Z'
const PAST = '2026-12-15T11:00:00.000Z'
const FUTURE = '2026-12-15T13:00:00.000Z'

function setup() {
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
  return { db, close, client }
}

function all(db: ReturnType<typeof setup>['db']) {
  return db.select().from(dfePortalJobs).all()
}

describe('repositório dfe_portal_jobs', () => {
  it('enqueue deduplica por empresa e chave (segunda chamada devolve o id existente)', () => {
    const { db, close, client } = setup()
    try {
      const first = repo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE_A,
      })
      expect(first.inserted).toBe(true)
      expect(first.id).toBeTruthy()

      const second = repo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE_A,
      })
      expect(second.inserted).toBe(false)
      expect(second.id).toBe(first.id)
      expect(all(db)).toHaveLength(1)

      const beta = createClient(db, {
        type: 'PJ',
        name: 'EMPRESA BETA LTDA',
        document: CNPJ_BETA,
      })
      const other = repo.enqueue(db, {
        companyId: beta.id,
        cnpj: CNPJ_BETA,
        chaveAcesso: CHAVE_A,
      })
      expect(other.inserted).toBe(true)
      expect(other.id).not.toBe(first.id)
      expect(all(db)).toHaveLength(2)
    } finally {
      close()
    }
  })

  it('enqueue reabre job em erro/captcha e preserva terminais', () => {
    const { db, close, client } = setup()
    try {
      const a = repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_A })
      repo.release(db, a.id, {
        status: 'erro',
        nextRetryAt: FUTURE,
        lastError: 'timeout',
        attempts: 3,
      })
      const reaberto = repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_A })
      expect(reaberto).toEqual({ id: a.id, inserted: true })
      expect(repo.get(db, a.id)).toMatchObject({
        status: 'pendente',
        attempts: 0,
        nextRetryAt: null,
        lastError: null,
      })
      repo.release(db, a.id, { status: 'importado' })
      expect(
        repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_A }).inserted,
      ).toBe(false)
    } finally {
      close()
    }
  })

  it('listDue devolve só pendentes com retry vencido, ordenados por next_retry_at/created_at', () => {
    const { db, close, client } = setup()
    try {
      const a = repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_A })
      const b = repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_B })
      const c = repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_C })

      // A: retry no futuro (não entra). B: retry vencido. C: nunca tentado (null).
      repo.release(db, a.id, { status: 'pendente', nextRetryAt: FUTURE })
      repo.release(db, b.id, { status: 'pendente', nextRetryAt: PAST })

      const due = repo.listDue(db, NOW, 10)
      expect(due.map((job) => job.chaveAcesso)).toEqual([CHAVE_C, CHAVE_B])
      expect(repo.listDue(db, NOW, 1)).toHaveLength(1)

      // erro/captcha com retry vencido voltam à fila; sem retry (teto de
      // tentativas) ou com retry futuro nunca voltam.
      repo.release(db, c.id, { status: 'erro', nextRetryAt: PAST })
      expect(repo.listDue(db, NOW, 10).map((job) => job.chaveAcesso)).toEqual([CHAVE_B, CHAVE_C])
      repo.release(db, c.id, { status: 'erro', nextRetryAt: null })
      expect(repo.listDue(db, NOW, 10).map((job) => job.chaveAcesso)).toEqual([CHAVE_B])
      repo.release(db, c.id, { status: 'captcha', nextRetryAt: FUTURE })
      expect(repo.listDue(db, NOW, 10).map((job) => job.chaveAcesso)).toEqual([CHAVE_B])
    } finally {
      close()
    }
  })

  it('claim é compare-and-set: o segundo claim concorrente devolve false', () => {
    const { db, close, client } = setup()
    try {
      const { id } = repo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE_A,
      })
      expect(repo.claim(db, id, NOW, 60_000)).toBe(true)
      expect(repo.claim(db, id, NOW, 60_000)).toBe(false)
      expect(repo.claim(db, 'job-inexistente', NOW, 60_000)).toBe(false)

      const job = repo.get(db, id)
      expect(job?.status).toBe('baixando')
      expect(job?.lockedAt).toBe(NOW)
      expect(job?.lockedUntil).toBe('2026-12-15T12:01:00.000Z')
    } finally {
      close()
    }
  })

  it('recoverStale recupera lock vencido com attempts+1 e ignora lock vivo', () => {
    const { db, close, client } = setup()
    try {
      const { id } = repo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE_A,
      })
      expect(repo.claim(db, id, NOW, 60_000)).toBe(true)

      // Lock ainda válido (12:00:30 < 12:01:00).
      expect(repo.recoverStale(db, '2026-12-15T12:00:30.000Z')).toBe(0)
      expect(repo.get(db, id)?.status).toBe('baixando')

      // Lock vencido (12:02 > 12:01).
      expect(repo.recoverStale(db, '2026-12-15T12:02:00.000Z')).toBe(1)
      const job = repo.get(db, id)
      expect(job?.status).toBe('pendente')
      expect(job?.attempts).toBe(1)
      expect(job?.lockedAt).toBeNull()
      expect(job?.lockedUntil).toBeNull()

      // Volta a ser elegível para claim.
      expect(repo.claim(db, id, '2026-12-15T12:02:00.000Z', 60_000)).toBe(true)
    } finally {
      close()
    }
  })

  it('release grava o resultado e limpa o lock; cancel encerra o job', () => {
    const { db, close, client } = setup()
    try {
      const { id } = repo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE_A,
      })
      expect(repo.claim(db, id, NOW, 60_000)).toBe(true)

      repo.release(db, id, {
        status: 'erro',
        attempts: 2,
        nextRetryAt: FUTURE,
        lastError: 'timeout',
        httpStatus: 504,
        documentId: 'doc-1',
      })
      const erro = repo.get(db, id)
      expect(erro?.status).toBe('erro')
      expect(erro?.attempts).toBe(2)
      expect(erro?.nextRetryAt).toBe(FUTURE)
      expect(erro?.lastError).toBe('timeout')
      expect(erro?.httpStatus).toBe(504)
      expect(erro?.documentId).toBe('doc-1')
      expect(erro?.lockedAt).toBeNull()
      expect(erro?.lockedUntil).toBeNull()

      expect(repo.cancel(db, id)).toBe(true)
      const cancelado = repo.get(db, id)
      expect(cancelado?.status).toBe('cancelado')
      expect(cancelado?.nextRetryAt).toBeNull()

      // Job terminal não é cancelado de novo.
      expect(repo.cancel(db, id)).toBe(false)
      expect(repo.cancel(db, 'job-inexistente')).toBe(false)
    } finally {
      close()
    }
  })

  it('counts agrega por status com todas as chaves presentes', () => {
    const { db, close, client } = setup()
    try {
      const a = repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_A })
      const b = repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_B })
      const c = repo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE_C })

      expect(repo.claim(db, a.id, NOW, 60_000)).toBe(true)
      repo.release(db, b.id, { status: 'erro' })
      repo.cancel(db, c.id)

      expect(repo.counts(db)).toEqual({
        pendente: 0,
        baixando: 1,
        importado: 0,
        ja_arquivado: 0,
        erro: 1,
        captcha: 0,
        cancelado: 1,
      })
    } finally {
      close()
    }
  })
})
