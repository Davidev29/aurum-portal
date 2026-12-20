import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as repo from '../../electron/main/dfe/repositories/dfe-siga-recuperacao'

/**
 * Orçamento durável da recuperação SIGA: escala L1→L4, respeita o prazo,
 * sobrevive a reinício (é banco) e zera com sucesso abrindo época nova.
 */
let close: (() => void) | null = null

afterEach(() => {
  close?.()
  close = null
})

function setup() {
  const aberto = createDatabase(':memory:')
  close = aberto.close
  const client = createClient(aberto.db, {
    type: 'PJ',
    name: 'EMPRESA',
    document: '11222333000181',
  })
  return { db: aberto.db, companyId: client.id }
}

const T0 = '2026-12-19T12:00:00.000Z'
const emMin = (iso: string, min: number) => new Date(Date.parse(iso) + min * 60_000).toISOString()

describe('estado durável da recuperação SIGA', () => {
  it('sem linha pode tentar; sucesso de empresa saudável não cria linha', () => {
    const { db, companyId } = setup()
    expect(repo.podeTentar(db, companyId, T0)).toEqual({ permitido: true, estado: null })
    repo.registrarSucesso(db, { companyId, agoraIso: T0 })
    expect(repo.estado(db, companyId)).toBeNull()
  })

  it('escala L1→L4 com backoff de 5/15/60/60/360 min', () => {
    const { db, companyId } = setup()
    const esperado = [
      { fase: 'renovando', ciclos: 1, min: 5 },
      { fase: 'reiniciando', ciclos: 2, min: 15 },
      { fase: 'reciclando', ciclos: 3, min: 60 },
      { fase: 'reciclando', ciclos: 4, min: 360 },
      { fase: 'estacionado', ciclos: 5, min: 360 },
    ] as const
    for (const e of esperado) {
      const r = repo.registrarFalha(db, { companyId, motivo: 'Bearer ausente', agoraIso: T0 })
      expect(r).toMatchObject({ fase: e.fase, ciclos: e.ciclos, proximaEm: emMin(T0, e.min) })
    }
  })

  it('respeita o prazo e o sucesso zera o ciclo abrindo época', () => {
    const { db, companyId } = setup()
    for (let i = 0; i < 5; i += 1) {
      repo.registrarFalha(db, { companyId, motivo: 'x', agoraIso: T0 })
    }
    expect(repo.podeTentar(db, companyId, emMin(T0, 10)).permitido).toBe(false)
    expect(repo.podeTentar(db, companyId, emMin(T0, 361)).permitido).toBe(true)
    repo.registrarSucesso(db, { companyId, agoraIso: emMin(T0, 361) })
    expect(repo.estado(db, companyId)).toMatchObject({
      fase: 'sadio',
      ciclos: 0,
      epoca: 1,
      motivo: null,
    })
    expect(repo.podeTentar(db, companyId, emMin(T0, 361)).permitido).toBe(true)
  })

  it('contrato nunca escala a cascata de sessão: estaciona com prazo próprio', () => {
    const { db, companyId } = setup()
    const r = repo.registrarFalha(db, {
      companyId,
      motivo: 'planilha com layout novo',
      classe: 'CONTRATO',
      agoraIso: T0,
    })
    expect(r).toMatchObject({
      fase: 'estacionado',
      classe: 'CONTRATO',
      ciclos: 0,
      proximaEm: emMin(T0, 6 * 60),
    })
    // Outra falha de contrato continua sem consumir ciclos de sessão.
    const r2 = repo.registrarFalha(db, {
      companyId,
      motivo: 'planilha com layout novo',
      classe: 'CONTRATO',
      agoraIso: emMin(T0, 6 * 60),
    })
    expect(r2).toMatchObject({ fase: 'estacionado', ciclos: 0 })
  })

  it('classe decide a espera: CAPTCHA 24 h, THROTTLE 1 h, TRANSIENTE 5 min', () => {
    for (const [classe, min, fase] of [
      ['CAPTCHA', 24 * 60, 'estacionado'],
      ['THROTTLE', 60, 'reciclando'],
      ['TRANSIENTE', 5, 'renovando'],
    ] as const) {
      const { db, companyId } = setup()
      const r = repo.registrarFalha(db, { companyId, motivo: 'x', classe, agoraIso: T0 })
      expect(r).toMatchObject({ fase, classe, ciclos: 0, proximaEm: emMin(T0, min) })
    }
  })

  it('sucesso depois de estacionar abre época nova', () => {
    const { db, companyId } = setup()
    repo.registrarFalha(db, { companyId, motivo: 'captcha', classe: 'CAPTCHA', agoraIso: T0 })
    repo.registrarSucesso(db, { companyId, agoraIso: emMin(T0, 60) })
    expect(repo.estado(db, companyId)).toMatchObject({
      fase: 'sadio',
      classe: null,
      ciclos: 0,
      epoca: 1,
    })
  })

  it('limpar remove o estado', () => {
    const { db, companyId } = setup()
    repo.registrarFalha(db, { companyId, motivo: 'x', agoraIso: T0 })
    repo.limpar(db, companyId)
    expect(repo.estado(db, companyId)).toBeNull()
  })
})
