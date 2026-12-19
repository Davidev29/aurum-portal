import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeChaveJobs, dfePortalJobs, dfeStatusChecks } from '../../electron/main/db/schema'
import { progressoPorChaves } from '../../electron/main/dfe/repositories/dfe-coleta-progresso'

const ALPHA = '11222333000181'
const K_CHAVE = '35261112345678000199550030000012341000012340'
const K_PORTAL = '35261112345678000199550030000012341000012341'
const K_STATUS = '35261112345678000199550030000012341000012342'

describe('progresso de coleta por chave', () => {
  it('mapeia as três filas para fases legíveis e respeita a empresa', () => {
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
      db.insert(dfePortalJobs)
        .values({
          id: 'p1',
          companyId: client.id,
          cnpj: ALPHA,
          chaveAcesso: K_PORTAL,
          status: 'captcha',
          origem: 'teste',
          attempts: 1,
          lastError: 'portal pediu captcha',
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
        progressoPorChaves(db, client.id, [K_CHAVE, K_PORTAL, K_STATUS]).map((p) => [
          p.chaveAcesso,
          p,
        ]),
      )
      expect(porChave.get(K_CHAVE)).toMatchObject({ fase: 'consultando', fonte: 'chave' })
      expect(porChave.get(K_PORTAL)).toMatchObject({ fase: 'aguardando', fonte: 'portal' })
      expect(porChave.get(K_STATUS)).toMatchObject({ fase: 'bloqueado', fonte: 'status' })

      // Outra empresa não vê nada.
      const outra = createClient(db, { type: 'PJ', name: 'BETA', document: '11444777000161' })
      expect(progressoPorChaves(db, outra.id, [K_CHAVE])).toEqual([])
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
        ['j3', K_PORTAL, null],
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
        progressoPorChaves(db, client.id, [K_CHAVE, K_PORTAL]).map((p) => [p.chaveAcesso, p]),
      )
      expect(porChave.get(K_CHAVE)?.fase).toBe('aguardando')
      expect(porChave.get(K_PORTAL)?.fase).toBe('erro')
    } finally {
      close()
    }
  })
})
