/**
 * Fila durável da coleta SIGA por competência: unicidade, CAS do lease,
 * recuperação após crash e retry/backoff.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as repo from '../../electron/main/dfe/repositories/dfe-siga-competencias'

const CNPJ = '11222333000181'
const AGORA = '2026-12-17T12:00:00.000Z'
const PASSADO = '2026-12-17T11:00:00.000Z'
const FUTURO = '2026-12-17T13:00:00.000Z'

let close: (() => void) | null = null

function setup() {
  const aberto = createDatabase(':memory:')
  close = aberto.close
  const client = createClient(aberto.db, { type: 'PJ', name: 'EMPRESA', document: CNPJ })
  return { db: aberto.db, companyId: client.id }
}

afterEach(() => {
  close?.()
  close = null
})

function planejar(
  db: ReturnType<typeof setup>['db'],
  companyId: string,
  competencia: string,
): { id: string; created: boolean } {
  const r = repo.ensure(db, {
    companyId,
    cnpj: CNPJ,
    modelo: '55',
    competencia,
  })
  return { id: r.id, created: r.created }
}

describe('dfe_siga_competencias (repositório)', () => {
  it('ensure é idempotente por empresa+modelo+competência', () => {
    const { db, companyId } = setup()
    const a = planejar(db, companyId, '2026-10')
    const b = planejar(db, companyId, '2026-10')
    expect(a.created).toBe(true)
    expect(b.created).toBe(false)
    expect(b.id).toBe(a.id)
    expect(repo.resumo(db).pendente).toBe(1)
  })

  it('SAIDA e ENTRADA do mesmo mês/modelo coexistem e get distingue a direção', () => {
    const { db, companyId } = setup()
    const saida = repo.ensure(db, { companyId, cnpj: CNPJ, modelo: '65', competencia: '2026-12' })
    const entrada = repo.ensure(db, {
      companyId,
      cnpj: CNPJ,
      modelo: '65',
      competencia: '2026-12',
      tipoOperacao: 'ENTRADA',
    })
    expect(saida.created).toBe(true)
    expect(entrada.created).toBe(true)
    expect(entrada.id).not.toBe(saida.id)
    expect(repo.get(db, companyId, '65', '2026-12')?.id).toBe(saida.id)
    expect(repo.get(db, companyId, '65', '2026-12', 'ENTRADA')?.id).toBe(entrada.id)
    expect(
      repo.listDue(db, AGORA, 10, { tiposOperacao: ['ENTRADA'] }).map((j) => j.tipoOperacao),
    ).toEqual(['ENTRADA'])
  })

  it('listDue pega pendente e parcial vencido, nunca retry futuro ou erro terminal', () => {
    const { db, companyId } = setup()
    const a = planejar(db, companyId, '2026-10')
    const b = planejar(db, companyId, '2026-11')
    const c = planejar(db, companyId, '2026-12')
    repo.finalizar(db, b.id, { status: 'erro', attempts: 1, nextRetryAt: FUTURO })
    repo.finalizar(db, c.id, { status: 'parcial', nextRetryAt: PASSADO })
    expect(repo.listDue(db, AGORA, 10).map((j) => j.competencia)).toEqual(['2026-10', '2026-12'])
    repo.finalizar(db, b.id, { status: 'erro', nextRetryAt: null })
    expect(repo.listDue(db, AGORA, 10).map((j) => j.competencia)).toEqual(['2026-10', '2026-12'])
    expect(repo.listDue(db, AGORA, 10, { modelos: ['65'] })).toEqual([])
    expect(repo.listDue(db, AGORA, 1)).toHaveLength(1)
    expect(a.id).toBeTruthy()
  })

  it('claim é CAS: só um worker assume a linha', () => {
    const { db, companyId } = setup()
    const { id } = planejar(db, companyId, '2026-10')
    expect(repo.claim(db, id, AGORA, 60_000)).toBe(true)
    expect(repo.claim(db, id, AGORA, 60_000)).toBe(false)
    expect(repo.getById(db, id)?.status).toBe('executando')
  })

  it('recoverStale devolve à fila linha presa após crash e conta tentativa', () => {
    const { db, companyId } = setup()
    const { id } = planejar(db, companyId, '2026-10')
    expect(repo.claim(db, id, PASSADO, 1_000)).toBe(true)
    expect(repo.recoverStale(db, AGORA)).toBe(1)
    const linha = repo.getById(db, id)
    expect(linha?.status).toBe('pendente')
    expect(linha?.attempts).toBe(1)
    expect(linha?.lockedUntil).toBeNull()
  })

  it('finalizar grava contagens, limpa lock e resumo agrega', () => {
    const { db, companyId } = setup()
    const { id } = planejar(db, companyId, '2026-10')
    repo.claim(db, id, AGORA, 60_000)
    repo.finalizar(db, id, {
      status: 'concluido',
      attempts: 0,
      nextRetryAt: null,
      lastError: null,
      chaves: 5,
      enfileiradas: 4,
      documentadas: 5,
    })
    expect(repo.getById(db, id)).toMatchObject({
      status: 'concluido',
      chaves: 5,
      enfileiradas: 4,
      lockedUntil: null,
    })
    expect(repo.resumo(db).concluido).toBe(1)
  })

  it('veredito de não-contribuinte só é terminal na quinta conferência', () => {
    const { db, companyId } = setup()
    planejar(db, companyId, '2026-11')
    planejar(db, companyId, '2026-12')

    const v1 = repo.registrarVereditoSemContribuinte(db, companyId, {
      motivo: 'seleção vazia',
      proximaEm: FUTURO,
    })
    expect(v1).toMatchObject({ terminal: false, tentativas: 1, linhas: 2 })
    expect(repo.resumo(db).erro).toBe(2)
    expect(repo.resumo(db)['sem-dados']).toBe(0)

    const v2 = repo.registrarVereditoSemContribuinte(db, companyId, {
      motivo: 'seleção vazia',
      proximaEm: FUTURO,
    })
    expect(v2).toMatchObject({ terminal: false, tentativas: 2 })
    expect(repo.resumo(db).erro).toBe(2)

    const v3 = repo.registrarVereditoSemContribuinte(db, companyId, {
      motivo: 'seleção vazia',
      proximaEm: FUTURO,
    })
    expect(v3).toMatchObject({ terminal: false, tentativas: 3 })
    expect(repo.resumo(db).erro).toBe(2)

    const v4 = repo.registrarVereditoSemContribuinte(db, companyId, {
      motivo: 'seleção vazia',
      proximaEm: FUTURO,
    })
    expect(v4).toMatchObject({ terminal: false, tentativas: 4 })
    expect(repo.resumo(db).erro).toBe(2)

    const v5 = repo.registrarVereditoSemContribuinte(db, companyId, {
      motivo: 'seleção vazia',
      proximaEm: FUTURO,
    })
    expect(v5).toMatchObject({ terminal: true, tentativas: 5 })
    expect(repo.resumo(db)['sem-dados']).toBe(2)
    expect(repo.resumo(db).erro).toBe(0)
  })

  it('reabrirSemDados devolve meses encerrados à fila e respeita o período', () => {
    const { db, companyId } = setup()
    planejar(db, companyId, '2026-11')
    planejar(db, companyId, '2026-12')
    for (let i = 0; i < 5; i++) {
      repo.registrarVereditoSemContribuinte(db, companyId, {
        motivo: 'seleção vazia',
        proximaEm: FUTURO,
      })
    }
    expect(repo.resumo(db)['sem-dados']).toBe(2)
    // Filtro por período reabre só o mês pedido.
    expect(
      repo.reabrirSemDados(db, { companyId, periodoIni: '2026-12', periodoFim: '2026-12' }),
    ).toBe(1)
    expect(repo.resumo(db)['sem-dados']).toBe(1)
    expect(repo.resumo(db).pendente).toBe(1)
    // Sem filtro de período, reabre o restante.
    expect(repo.reabrirSemDados(db, { companyId })).toBe(1)
    expect(repo.resumo(db)['sem-dados']).toBe(0)
    expect(repo.resumo(db).pendente).toBe(2)
  })
})
