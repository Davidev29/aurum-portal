import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listarClientes: vi.fn(),
  listarCandidatos: vi.fn(),
  resolverAnchor: vi.fn(),
  executarColetaSiga: vi.fn(),
  upsertDocumento: vi.fn(),
}))

vi.mock('../../electron/main/db/repositories/clients', () => ({
  listClients: mocks.listarClientes,
}))
vi.mock('../../electron/main/dfe/dfe-transport', () => ({
  listDfeLinkedCertificateCandidates: mocks.listarCandidatos,
  resolveDfeAnchorCnpj: mocks.resolverAnchor,
}))
vi.mock('../../electron/main/dfe/dfe-siga-coleta', () => ({
  executarColetaSiga: mocks.executarColetaSiga,
}))
vi.mock('../../electron/main/dfe/repositories/dfe-documents', () => ({
  upsert: mocks.upsertDocumento,
}))

import { runSigaAutomaticoTick } from '../../electron/main/dfe/dfe-siga-automatica'
import { criarMandatoRuntime, pausarOrquestrador } from '../../electron/main/dfe/dfe-saida-status'
import { SigaNaoContribuinteError } from '../../electron/main/dfe/dfe-siga-sessao-fonte'
import { createDatabase, type DatabaseContext } from '../../electron/main/db/database'

const CNPJ = '54509552000159'

interface ChaveFake {
  chaveAcesso: string
  modelo: '55' | '65'
  competencia: string
  emitenteCnpj: string
  numero: string
  serie: string
  situacao: 'autorizada' | 'cancelada' | 'denegada'
  valorCentavos: number | null
  linhaOrigem: number
}

function chaveFake(situacao: ChaveFake['situacao']): ChaveFake {
  return {
    chaveAcesso: '35' + '2612' + CNPJ + '55' + '001' + '000000001' + '1' + '00000001' + '0',
    modelo: '55',
    competencia: '2026-12',
    emitenteCnpj: CNPJ,
    numero: '000000001',
    serie: '00000001',
    situacao,
    valorCentavos: null,
    linhaOrigem: 2,
  }
}

let ctx: DatabaseContext

beforeEach(() => {
  vi.clearAllMocks()
  ctx = createDatabase(':memory:')
})

afterEach(() => {
  ctx.close()
})

describe('runSigaAutomaticoTick', () => {
  it('sem fonte registra não-calibrada e não consulta empresas', async () => {
    const result = await runSigaAutomaticoTick({ db: ctx.db })
    expect(result).toEqual({
      empresas: 0,
      enfileiradas: 0,
      coletando: 0,
      denegados: 0,
      erros: 0,
      semContribuinte: 0,
      status: 'não-calibrada',
      porEmpresa: [],
    })
    expect(mocks.listarClientes).not.toHaveBeenCalled()
    expect(mocks.executarColetaSiga).not.toHaveBeenCalled()
  })

  it('empresa de fora do Ceará não é consultada (UF decide o portal)', async () => {
    mocks.listarClientes.mockReturnValue([
      { id: 'c1', type: 'PJ', status: 'active', document: CNPJ, uf: 'SP' },
      { id: 'c2', type: 'PJ', status: 'active', document: CNPJ, uf: null },
    ])
    mocks.listarCandidatos.mockReturnValue([{}])
    const result = await runSigaAutomaticoTick({ db: ctx.db, fonte: {} as never })
    expect(result.status).toBe('sem-empresas')
    expect(mocks.listarCandidatos).not.toHaveBeenCalled()
    expect(mocks.executarColetaSiga).not.toHaveBeenCalled()
  })

  it('empresa sem certificado vinculado é ignorada (fail-closed por elegibilidade)', async () => {
    mocks.listarClientes.mockReturnValue([
      { id: 'c1', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
    ])
    mocks.listarCandidatos.mockReturnValue([])
    const result = await runSigaAutomaticoTick({ db: ctx.db, fonte: {} as never })
    expect(result.status).toBe('sem-empresas')
    expect(result.empresas).toBe(0)
    expect(mocks.executarColetaSiga).not.toHaveBeenCalled()
  })

  it('cada chave cria registro com status COLETANDO/CANCELADO/DENEGADO', async () => {
    mocks.listarClientes.mockReturnValue([
      { id: 'c1', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
    ])
    mocks.listarCandidatos.mockReturnValue([{}])
    mocks.resolverAnchor.mockReturnValue(CNPJ)
    mocks.executarColetaSiga.mockResolvedValue({
      companyId: 'c1',
      cnpj: CNPJ,
      modelos: [
        {
          modelo: '55',
          layout: 'analitico',
          chavesUnicas: 3,
          enfileiradas: 2,
          jaExistiam: 0,
          canceladas: 1,
          denegadas: 1,
          duplicadas: 0,
          rejeitadas: 0,
          chaves: [chaveFake('autorizada'), chaveFake('cancelada'), chaveFake('denegada')],
          diagnosticos: [],
        },
      ],
      totalEnfileiradas: 2,
    })
    const result = await runSigaAutomaticoTick({ db: ctx.db, fonte: {} as never })
    expect(result.status).toBe('ok')
    expect(result.empresas).toBe(1)
    expect(result.enfileiradas).toBe(2)
    expect(result.coletando).toBe(2)
    expect(result.denegados).toBe(1)
    expect(mocks.executarColetaSiga).toHaveBeenCalledTimes(1)
    expect(mocks.upsertDocumento).toHaveBeenCalledTimes(3)
    expect(mocks.upsertDocumento).toHaveBeenNthCalledWith(1, ctx.db, {
      companyId: 'c1',
      chaveAcesso: expect.any(String),
      modelo: '55',
      tipo: 'NF-e',
      status: 'COLETANDO',
      emitenteCnpj: CNPJ,
      consultaCnpj: CNPJ,
    })
    expect(mocks.upsertDocumento).toHaveBeenNthCalledWith(
      2,
      ctx.db,
      expect.objectContaining({ status: 'CANCELADO' }),
    )
    expect(mocks.upsertDocumento).toHaveBeenNthCalledWith(
      3,
      ctx.db,
      expect.objectContaining({ status: 'DENEGADO' }),
    )
  })

  it('falha de uma empresa fica no resumo (com motivo) e não derruba as demais', async () => {
    mocks.listarClientes.mockReturnValue([
      { id: 'c1', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
      { id: 'c2', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
    ])
    mocks.listarCandidatos.mockReturnValue([{}])
    mocks.resolverAnchor.mockReturnValue(CNPJ)
    mocks.executarColetaSiga
      .mockRejectedValueOnce(new Error('O SIGA recusou a exportação (HTTP 400)'))
      .mockResolvedValueOnce({
        companyId: 'c2',
        cnpj: CNPJ,
        modelos: [
          {
            modelo: '55',
            layout: 'analitico',
            chavesUnicas: 1,
            enfileiradas: 1,
            jaExistiam: 0,
            canceladas: 0,
            denegadas: 0,
            duplicadas: 0,
            rejeitadas: 0,
            chaves: [chaveFake('autorizada')],
            diagnosticos: [],
          },
        ],
        totalEnfileiradas: 1,
      })
    const result = await runSigaAutomaticoTick({ db: ctx.db, fonte: {} as never })
    expect(result.erros).toBe(1)
    expect(result.enfileiradas).toBe(1)
    expect(result.porEmpresa).toHaveLength(2)
    expect(result.porEmpresa[0]).toMatchObject({
      companyId: 'c1',
      erro: expect.stringContaining('HTTP 400'),
    })
    expect(result.porEmpresa[1]).toMatchObject({ companyId: 'c2', erro: null })
    expect(result.porEmpresa[1]?.modelos[0]).toMatchObject({ modelo: '55', enfileiradas: 1 })
  })

  it('empresa não contribuinte é pulada com veredito informativo, não erro', async () => {
    mocks.listarClientes.mockReturnValue([
      { id: 'c1', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
      { id: 'c2', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
    ])
    mocks.listarCandidatos.mockReturnValue([{}])
    mocks.resolverAnchor.mockReturnValue(CNPJ)
    mocks.executarColetaSiga
      .mockRejectedValueOnce(new SigaNaoContribuinteError())
      .mockResolvedValueOnce({ companyId: 'c2', cnpj: CNPJ, modelos: [], totalEnfileiradas: 0 })
    const result = await runSigaAutomaticoTick({ db: ctx.db, fonte: {} as never })
    expect(result.semContribuinte).toBe(1)
    expect(result.erros).toBe(0)
    expect(result.porEmpresa[0]).toMatchObject({
      companyId: 'c1',
      naoContribuinte: true,
      erro: null,
    })
    expect(result.porEmpresa[1]).toMatchObject({ companyId: 'c2', erro: null })
  })

  it('maxEmpresas limita o tick (rotação sem histórico)', async () => {
    mocks.listarClientes.mockReturnValue([
      { id: 'c1', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
      { id: 'c2', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
      { id: 'c3', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
    ])
    mocks.listarCandidatos.mockReturnValue([{}])
    mocks.resolverAnchor.mockReturnValue(CNPJ)
    mocks.executarColetaSiga.mockResolvedValue({
      companyId: 'x',
      cnpj: CNPJ,
      modelos: [],
      totalEnfileiradas: 0,
    })
    const result = await runSigaAutomaticoTick({
      db: ctx.db,
      fonte: {} as never,
      maxEmpresas: 2,
    })
    expect(result.empresas).toBe(2)
    expect(mocks.executarColetaSiga).toHaveBeenCalledTimes(2)
  })

  it('mandato bloqueia empresa pausada mesmo em ação manual, sem abrir sessão', async () => {
    mocks.listarClientes.mockReturnValue([
      { id: 'c1', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
      { id: 'c2', type: 'PJ', status: 'active', document: CNPJ, uf: 'CE' },
    ])
    mocks.listarCandidatos.mockReturnValue([{}])
    mocks.resolverAnchor.mockReturnValue(CNPJ)
    mocks.executarColetaSiga.mockResolvedValue({
      companyId: 'c2',
      cnpj: CNPJ,
      modelos: [],
      totalEnfileiradas: 0,
    })
    pausarOrquestrador(ctx.db, {
      escopo: 'empresa',
      companyId: 'c1',
      motivo: 'investigação',
      ator: 'ana',
    })
    const result = await runSigaAutomaticoTick({
      db: ctx.db,
      fonte: {} as never,
      mandato: criarMandatoRuntime({ db: ctx.db, modoAmbiente: 'shadow' }),
    })
    expect(result.bloqueadas).toBe(1)
    expect(result.empresas).toBe(1)
    expect(result.porEmpresa.find((empresa) => empresa.companyId === 'c1')).toMatchObject({
      bloqueada: true,
      erro: expect.stringContaining('investigação'),
    })
    expect(mocks.executarColetaSiga).toHaveBeenCalledTimes(1)
    expect(mocks.executarColetaSiga.mock.calls[0]?.[0]).toMatchObject({ companyId: 'c2' })
  })
})
