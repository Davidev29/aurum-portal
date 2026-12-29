import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeChaveJobs, dfeStatusChecks } from '../../electron/main/db/schema'
import {
  candidatoDaFila,
  progressoPorChaves,
} from '../../electron/main/dfe/repositories/dfe-coleta-progresso'

const ALPHA = '11222333000181'
const K_CHAVE = '35261112345678000199550030000012341000012340'
const K_CHAVE_B = '35261112345678000199550030000012341000012341'
const K_STATUS = '35261112345678000199550030000012341000012342'
/** Mesma chave com modelo 65 (NFC-e) — fora do escopo DF-e. */
const K_NFCE = `${K_CHAVE.slice(0, 20)}65${K_CHAVE.slice(22)}`

describe('progresso de coleta por chave', () => {
  it('mapeia as filas DF-e (chave e status) para fases legíveis e respeita a empresa', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      const now = new Date().toISOString()
      db.insert(dfeChaveJobs)
        .values({
          id: 'j1',
          companyId: client.id,
          cnpj: ALPHA,
          chaveAcesso: K_CHAVE,
          status: 'consultando',
          origem: 'teste',
          attempts: 2,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      db.insert(dfeStatusChecks)
        .values({
          companyId: client.id,
          chaveAcesso: K_STATUS,
          ambiente: 'producao',
          situacao: 'bloqueada',
          cstat: '656',
          xmotivo: 'Consumo indevido',
          proximaConsultaAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .run()

      const porChave = new Map(
        progressoPorChaves(db, client.id, [K_CHAVE, K_CHAVE_B, K_STATUS]).map((p) => [
          p.chaveAcesso,
          p,
        ]),
      )
      expect(porChave.get(K_CHAVE)).toMatchObject({ fase: 'consultando', fonte: 'chave' })
      expect(porChave.get(K_CHAVE_B)).toBeUndefined()
      expect(porChave.get(K_STATUS)).toMatchObject({ fase: 'bloqueado', fonte: 'status' })

      // Outra empresa não vê nada.
      const outra = createClient(db, { type: 'PJ', name: 'BETA', document: '11444777000161' })
      expect(progressoPorChaves(db, outra.id, [K_CHAVE])).toEqual([])
    } finally {
      close()
    }
  })

  it('ignora modelo 65 e origens legadas (SIGA/SVRS/portal CE) no progresso e no candidato', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      const now = new Date().toISOString()
      const legados = [
        ['l1', `${K_CHAVE.slice(0, 43)}5`, 'siga-xlsx'],
        ['l2', `${K_CHAVE.slice(0, 43)}6`, 'portal-backfill'],
        ['l3', `${K_CHAVE.slice(0, 43)}7`, 'documento-resumo'],
        ['l4', `${K_CHAVE.slice(0, 43)}8`, 'validacao-svrs'],
        ['l5', K_NFCE, 'manual'],
      ] as const
      for (const [id, chave, origem] of legados) {
        db.insert(dfeChaveJobs)
          .values({
            id,
            companyId: client.id,
            cnpj: ALPHA,
            chaveAcesso: chave,
            status: 'pendente',
            origem,
            attempts: 0,
            createdAt: now,
            updatedAt: now,
          })
          .run()
      }
      expect(progressoPorChaves(db, client.id, [K_CHAVE, K_NFCE])).toEqual([])
      expect(candidatoDaFila(db, client.id, now)).toBeNull()

      db.insert(dfeChaveJobs)
        .values({
          id: 'ok1',
          companyId: client.id,
          cnpj: ALPHA,
          chaveAcesso: K_CHAVE_B,
          status: 'pendente',
          origem: 'manual',
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      const c = candidatoDaFila(db, client.id, now)
      expect(c).toMatchObject({ chaveAcesso: K_CHAVE_B, modelo: '55', naFila: 1 })
      expect(progressoPorChaves(db, client.id, [K_CHAVE_B])).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('status "pendente"/"autorizada" nunca vira concluído (a consulta não baixa XML)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      const now = new Date().toISOString()
      db.insert(dfeStatusChecks)
        .values([
          {
            companyId: client.id,
            chaveAcesso: K_STATUS,
            ambiente: 'producao',
            situacao: 'pendente',
            createdAt: now,
            updatedAt: now,
          },
          {
            companyId: client.id,
            chaveAcesso: K_CHAVE,
            ambiente: 'producao',
            situacao: 'autorizada',
            cstat: '100',
            createdAt: now,
            updatedAt: now,
          },
        ])
        .run()
      const porChave = new Map(
        progressoPorChaves(db, client.id, [K_STATUS, K_CHAVE]).map((p) => [p.chaveAcesso, p]),
      )
      expect(porChave.get(K_STATUS)?.fase).toBe('aguardando')
      expect(porChave.get(K_CHAVE)?.fase).toBe('aguardando')
    } finally {
      close()
    }
  })

  it('a fila de chaves manda mais que a consulta de situação mais recente', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      const velho = new Date(Date.now() - 60_000).toISOString()
      const novo = new Date().toISOString()
      db.insert(dfeChaveJobs)
        .values({
          id: 'j9',
          companyId: client.id,
          cnpj: ALPHA,
          chaveAcesso: K_CHAVE,
          status: 'bloqueado',
          origem: 'teste',
          attempts: 1,
          createdAt: velho,
          updatedAt: velho,
        })
        .run()
      db.insert(dfeStatusChecks)
        .values({
          companyId: client.id,
          chaveAcesso: K_CHAVE,
          ambiente: 'producao',
          situacao: 'pendente',
          createdAt: novo,
          updatedAt: novo,
        })
        .run()
      const p = progressoPorChaves(db, client.id, [K_CHAVE])[0]
      expect(p?.fonte).toBe('chave')
      expect(p?.fase).toBe('bloqueado')
    } finally {
      close()
    }
  })

  it('erro com retry agendado é "aguardando"; sem retry é "erro"', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      const now = new Date().toISOString()
      const futuro = new Date(Date.now() + 60_000).toISOString()
      for (const [id, chave, nextRetryAt] of [
        ['j2', K_CHAVE, futuro],
        ['j3', K_CHAVE_B, null],
      ] as const) {
        db.insert(dfeChaveJobs)
          .values({
            id,
            companyId: client.id,
            cnpj: ALPHA,
            chaveAcesso: chave,
            status: 'erro',
            origem: 'teste',
            attempts: 3,
            nextRetryAt,
            createdAt: now,
            updatedAt: now,
          })
          .run()
      }
      const porChave = new Map(
        progressoPorChaves(db, client.id, [K_CHAVE, K_CHAVE_B]).map((p) => [p.chaveAcesso, p]),
      )
      expect(porChave.get(K_CHAVE)?.fase).toBe('aguardando')
      expect(porChave.get(K_CHAVE_B)?.fase).toBe('erro')
    } finally {
      close()
    }
  })
})

describe('nota candidata do momento', () => {
  const AGORA = '2026-12-19T12:00:00.000Z'

  function job(
    db: ReturnType<typeof createDatabase>['db'],
    input: {
      id: string
      companyId: string
      chave: string
      status: string
      createdAt: string
      attempts?: number
    },
  ) {
    db.insert(dfeChaveJobs)
      .values({
        id: input.id,
        companyId: input.companyId,
        cnpj: ALPHA,
        chaveAcesso: input.chave,
        status: input.status,
        origem: 'teste',
        attempts: input.attempts ?? 0,
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      })
      .run()
  }

  it('sem fila devolve null (a legenda some, nunca inventa candidato)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      expect(candidatoDaFila(db, client.id, AGORA)).toBeNull()
    } finally {
      close()
    }
  })

  it('pega o primeiro da fila FIFO e informa posição, total e identidade da nota', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA LTDA', document: ALPHA })
      job(db, {
        id: 'j1',
        companyId: client.id,
        chave: K_CHAVE,
        status: 'pendente',
        createdAt: '2026-12-19T10:00:00.000Z',
      })
      job(db, {
        id: 'j2',
        companyId: client.id,
        chave: K_CHAVE_B,
        status: 'pendente',
        createdAt: '2026-12-19T11:00:00.000Z',
      })
      const c = candidatoDaFila(db, client.id, AGORA)
      expect(c).toMatchObject({
        chaveAcesso: K_CHAVE,
        empresa: 'ALFA LTDA',
        modelo: '55',
        numero: '1234',
        serie: '3',
        fase: 'na-fila',
        posicao: 1,
        naFila: 2,
        executando: false,
      })
    } finally {
      close()
    }
  })

  it('job em execução manda mais que a fila e continua contando a fila devida', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      job(db, {
        id: 'j1',
        companyId: client.id,
        chave: K_CHAVE,
        status: 'pendente',
        createdAt: '2026-12-19T10:00:00.000Z',
      })
      job(db, {
        id: 'j2',
        companyId: client.id,
        chave: K_CHAVE_B,
        status: 'consultando',
        createdAt: '2026-12-19T11:00:00.000Z',
      })
      const c = candidatoDaFila(db, client.id, AGORA)
      expect(c).toMatchObject({
        chaveAcesso: K_CHAVE_B,
        fase: 'consultando',
        posicao: 1,
        naFila: 2,
        executando: true,
      })
    } finally {
      close()
    }
  })

  it('respeita o escopo da empresa', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const alfa = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      const beta = createClient(db, { type: 'PJ', name: 'BETA', document: '11444777000161' })
      job(db, {
        id: 'j1',
        companyId: alfa.id,
        chave: K_CHAVE,
        status: 'pendente',
        createdAt: '2026-12-19T10:00:00.000Z',
      })
      expect(candidatoDaFila(db, beta.id, AGORA)).toBeNull()
      expect(candidatoDaFila(db, alfa.id, AGORA)?.chaveAcesso).toBe(K_CHAVE)
    } finally {
      close()
    }
  })
})
