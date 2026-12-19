import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'

const ALPHA = '11222333000181'
const CNPJ = '12345678000199'

describe('orçamento compartilhado de consultas por CNPJ (anti-656)', () => {
  it('permite o limite por janela e recusa a próxima', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      for (let i = 0; i < nsuRepo.LIMITE_CONSULTAS_POR_HORA; i++) {
        expect(nsuRepo.consumirConsulta(db, client.id, CNPJ).permitido).toBe(true)
      }
      const excedente = nsuRepo.consumirConsulta(db, client.id, CNPJ)
      expect(excedente.permitido).toBe(false)
      expect(excedente.restantes).toBe(0)
    } finally {
      close()
    }
  })

  it('a janela volta a valer depois de 1h', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      const agora = Date.now()
      for (let i = 0; i < nsuRepo.LIMITE_CONSULTAS_POR_HORA; i++) {
        nsuRepo.consumirConsulta(db, client.id, CNPJ, 'producao', agora)
      }
      expect(nsuRepo.consumirConsulta(db, client.id, CNPJ, 'producao', agora).permitido).toBe(false)
      expect(
        nsuRepo.consumirConsulta(db, client.id, CNPJ, 'producao', agora + 61 * 60_000).permitido,
      ).toBe(true)
    } finally {
      close()
    }
  })

  it('backoff nunca é encurtado por uma nova ocorrência de 656', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
      const agora = Date.now()
      const primeiro = nsuRepo.registrarBackoff(
        db,
        client.id,
        CNPJ,
        'producao',
        agora,
        60 * 60_000,
        '656',
      )
      const segundo = nsuRepo.registrarBackoff(
        db,
        client.id,
        CNPJ,
        'producao',
        agora + 10 * 60_000,
        60 * 60_000,
        '656 de novo',
      )
      expect(Date.parse(segundo)).toBeGreaterThanOrEqual(Date.parse(primeiro))
      expect(nsuRepo.emBackoff(db, client.id, CNPJ, 'producao', agora + 5 * 60_000)).toBeTruthy()
      expect(nsuRepo.emBackoff(db, client.id, CNPJ, 'producao', agora + 2 * 60 * 60_000)).toBeNull()
    } finally {
      close()
    }
  })
})
