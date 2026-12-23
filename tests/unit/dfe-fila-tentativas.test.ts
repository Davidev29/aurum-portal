import { describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { MIGRATIONS } from '../../electron/main/db/migrations'
import { dfeChaveJobs, dfeColetaCasos, dfeDocuments } from '../../electron/main/db/schema'
import * as chaveJobsRepo from '../../electron/main/dfe/repositories/dfe-chave-jobs'
import * as portalJobsRepo from '../../electron/main/dfe/repositories/dfe-portal-jobs'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as casoRepo from '../../electron/main/dfe/repositories/dfe-coleta-casos'
import { listarPorJob } from '../../electron/main/dfe/repositories/dfe-fila-tentativas'

const CNPJ = '11222333000181'
const CHAVE = '35261112345678000199550030000012341000012340'
const T0 = '2026-12-15T12:00:00.000Z'
const T1 = '2026-12-15T12:05:00.000Z'

function setup() {
  const { db, sqlite, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'EMPRESA TESTE LTDA', document: CNPJ })
  return { db, sqlite, close, client }
}

describe('histórico append-only das filas (dfe_fila_tentativas)', () => {
  it('portal: enqueue, claim, release e recoverStale viram trilha imutável', () => {
    const { db, close, client } = setup()
    try {
      const { id } = portalJobsRepo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE,
      })
      expect(portalJobsRepo.claim(db, id, T0, 60_000)).toBe(true)
      portalJobsRepo.release(db, id, { status: 'erro', attempts: 1, lastError: 'timeout' })
      expect(portalJobsRepo.recoverStale(db, '2026-12-15T13:00:00.000Z')).toBe(0)

      const trilha = listarPorJob(db, 'portal', id)
      expect(trilha.map((t) => t.evento)).toEqual(['enfileirado', 'reivindicado', 'liberado'])
      expect(trilha[1]).toMatchObject({ statusAnterior: 'pendente', statusNovo: 'baixando' })
      expect(trilha[2]).toMatchObject({
        statusAnterior: 'baixando',
        statusNovo: 'erro',
        motivo: 'timeout',
      })
    } finally {
      close()
    }
  })

  it('chave: enqueue, claim, patch e resetStaleConsultando viram trilha', () => {
    const { db, close, client } = setup()
    try {
      const r = chaveJobsRepo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaves: [CHAVE],
      })
      expect(r.enfileiradas).toBe(1)
      const job = chaveJobsRepo.getByCompanyChave(db, client.id, CHAVE)!
      expect(chaveJobsRepo.claim(db, job.id, T0)).toBe(true)
      chaveJobsRepo.patch(db, job.id, { status: 'consultando' })
      const daquiUmMinuto = new Date(Date.now() + 60_000).toISOString()
      expect(chaveJobsRepo.resetStaleConsultando(db, daquiUmMinuto)).toBe(1)

      const trilha = listarPorJob(db, 'chave', job.id)
      expect(trilha.map((t) => t.evento)).toEqual(['enfileirado', 'reivindicado', 'recuperado'])
      expect(trilha[2]).toMatchObject({
        statusAnterior: 'consultando',
        statusNovo: 'pendente',
        tentativa: 1,
        motivo: 'consulta presa por queda do app',
      })
    } finally {
      close()
    }
  })

  it('chave: resetStaleConsultando estaciona após 5 interrupções (sem loop infinito)', () => {
    const { db, close, client } = setup()
    try {
      chaveJobsRepo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaves: [CHAVE] })
      const job = chaveJobsRepo.getByCompanyChave(db, client.id, CHAVE)!
      const daquiUmMinuto = new Date(Date.now() + 60_000).toISOString()
      for (let i = 0; i < 5; i++) {
        expect(chaveJobsRepo.claim(db, job.id, T0)).toBe(true)
        expect(chaveJobsRepo.resetStaleConsultando(db, daquiUmMinuto)).toBe(1)
      }
      const parado = chaveJobsRepo.get(db, job.id)!
      expect(parado.status).toBe('erro')
      expect(parado.attempts).toBe(5)
      expect(parado.nextRetryAt).toBeNull()
      expect(parado.lastError).toMatch(/Interrompido repetidamente/)
    } finally {
      close()
    }
  })

  it('UPDATE e DELETE no histórico são abortados pelo trigger', () => {
    const { db, sqlite, close, client } = setup()
    try {
      portalJobsRepo.enqueue(db, { companyId: client.id, cnpj: CNPJ, chaveAcesso: CHAVE })
      expect(() => sqlite.exec(`UPDATE dfe_fila_tentativas SET motivo = 'x'`)).toThrow(
        /append-only/,
      )
      expect(() => sqlite.exec('DELETE FROM dfe_fila_tentativas')).toThrow(/append-only/)
    } finally {
      close()
    }
  })

  it('migração v69 move captcha para requer-humano preservando a linha', () => {
    const { db, sqlite, close, client } = setup()
    try {
      // Simula o banco ANTES da v69: repõe a linha no estado antigo.
      const { id } = portalJobsRepo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE,
      })
      db.run(
        sql`UPDATE dfe_portal_jobs
               SET status = 'captcha',
                   attempts = 3,
                   last_error = 'portal pediu captcha',
                   next_retry_at = '2026-12-16T00:00:00.000Z',
                   locked_at = '2026-12-15T00:00:00.000Z',
                   locked_until = '2026-12-15T00:05:00.000Z'
             WHERE id = ${id}`,
      )
      const v69 = MIGRATIONS.find((m) => m.version === 69)!
      sqlite.exec(v69.sql)

      const job = portalJobsRepo.get(db, id)!
      expect(job.status).toBe('requer-humano')
      expect(job.attempts).toBe(3)
      expect(job.lastError).toBe('portal pediu captcha')
      expect(job.nextRetryAt).toBe('2026-12-16T00:00:00.000Z')
      expect(job.lockedAt).toBeNull()
      expect(job.lockedUntil).toBeNull()

      const trilha = listarPorJob(db, 'portal', id)
      expect(trilha.at(-1)).toMatchObject({
        evento: 'migrado',
        statusAnterior: 'captcha',
        statusNovo: 'requer-humano',
        tentativa: 3,
      })
    } finally {
      close()
    }
  })
})

describe('casos terminais são write-once (trigger v70)', () => {
  it('não muda de estado depois de terminal', () => {
    const { db, close, client } = setup()
    try {
      const { caso } = casoRepo.ensure(
        db,
        { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
        T0,
      )
      expect(
        casoRepo.aplicarTransicao(db, {
          id: caso.id,
          de: 'novo',
          para: 'cancelado',
          versaoEsperada: caso.versao,
          agoraIso: T1,
        }),
      ).toBe(true)
      const terminal = casoRepo.getById(db, caso.id)!
      expect(terminal.estado).toBe('cancelado')
      expect(() =>
        db
          .update(dfeColetaCasos)
          .set({ estado: 'em_coleta' })
          .where(eq(dfeColetaCasos.id, caso.id))
          .run(),
      ).toThrow(/write-once/)
    } finally {
      close()
    }
  })
})

describe('ambiente na identidade (v71)', () => {
  it('mesma chave em produção e homologação coexiste em dfe_documents', () => {
    const { db, close, client } = setup()
    try {
      const base = {
        companyId: client.id,
        chaveAcesso: CHAVE,
        modelo: '55',
        tipo: 'NF-e',
      }
      docRepo.upsert(db, { ...base, ambiente: 'producao', status: 'COMPLETO' })
      docRepo.upsert(db, { ...base, ambiente: 'homologacao', status: 'RESUMO' })
      expect(db.select().from(dfeDocuments).all()).toHaveLength(2)
      expect(docRepo.getByChave(db, client.id, CHAVE)?.status).toBe('COMPLETO')
      expect(docRepo.getByChave(db, client.id, CHAVE, 'homologacao')?.status).toBe('RESUMO')
    } finally {
      close()
    }
  })

  it('mesma chave em produção e homologação coexiste em dfe_chave_jobs', () => {
    const { db, close, client } = setup()
    try {
      const producao = chaveJobsRepo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaves: [CHAVE],
      })
      const homologacao = chaveJobsRepo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaves: [CHAVE],
        ambiente: 'homologacao',
      })
      expect(producao.enfileiradas).toBe(1)
      expect(homologacao.enfileiradas).toBe(1)
      expect(totalChaves(db)).toBe(2)
    } finally {
      close()
    }
  })
})

function totalChaves(db: ReturnType<typeof setup>['db']): number {
  return Number(
    db
      .select({ n: sql<number>`count(*)` })
      .from(dfeChaveJobs)
      .get()?.n ?? 0,
  )
}
