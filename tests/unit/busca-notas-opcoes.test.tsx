import { beforeEach, describe, expect, it, vi } from 'vitest'

const CLIENTES = [
  { id: 'company-a', name: 'ALPHA LTDA', document: '11222333000181', status: 'active' },
  { id: 'company-b', name: 'BETA LTDA', document: '12345678000195', status: 'active' },
]

vi.mock('../../src/lib/api', () => ({
  aurumBitPortal: () => ({
    clients: { list: vi.fn(async () => CLIENTES) },
  }),
}))

vi.mock('../../src/lib/dfe-api', () => ({
  dfeSyncAll: vi.fn(async () => ({
    ok: true,
    totalCompanies: 1,
    totalLocated: 2,
    totalSaved: 2,
    throttledCount: 0,
    errorsCount: 0,
    results: [
      {
        companyId: 'company-a',
        companyName: 'ALPHA LTDA',
        cnpj: '11222333000181',
        cStat: '138',
        qtdDocumentos: 2,
        qtdEventos: 0,
        status: 'completed',
      },
    ],
  })),
  dfeSync: vi.fn(async () => ({ qtdDocumentos: 1, qtdEventos: 0, cStat: '138' })),
  dfeSigaRunNow: vi.fn(async () => ({
    ok: true,
    empresas: 1,
    enfileiradas: 1,
    coletando: 1,
    denegados: 0,
    status: 'ok',
    porEmpresa: [{ companyId: 'company-a', enfileiradas: 1, coletando: 1, denegados: 0 }],
  })),
}))

const buscarNfse = vi.fn(async () => ({ encontradas: 1, novas: 1, atualizadas: 0, hasMore: false }))
const buscarTodasNfse = vi.fn(async () => ({
  ran: true,
  empresasConsultadas: 2,
  novas: 3,
  perCompany: [
    { companyId: 'company-a', companyName: 'ALPHA LTDA', outcome: 'coletado', novas: 2 },
    { companyId: 'company-b', companyName: 'BETA LTDA', outcome: 'coletado', novas: 1 },
  ],
}))

vi.mock('../../src/lib/nfse-api', () => ({
  nfseApi: () => ({
    coletas: { buscar: buscarNfse, buscarTodas: buscarTodasNfse },
  }),
}))

import { buscarNovasNotas } from '../../src/lib/busca-notas'
import { useBuscaNotasStore } from '../../src/lib/busca-notas-store'
import { useDfeSyncStore } from '../../src/lib/dfe-sync-store'
import { dfeSigaRunNow, dfeSync, dfeSyncAll } from '../../src/lib/dfe-api'

describe('busca de notas com opções', () => {
  beforeEach(() => {
    useBuscaNotasStore.getState().limpar()
    useDfeSyncStore.getState().dismiss()
    vi.clearAllMocks()
  })

  it('restringe a coleta a uma empresa, aos modelos escolhidos e ao período', async () => {
    await buscarNovasNotas({
      companyId: 'company-a',
      modelos: ['nfe', 'nfse'],
      periodo: { from: '2026-01', to: '2026-03' },
    })

    // Só a empresa escolhida entrou no lote de NF-e.
    expect(dfeSyncAll).toHaveBeenCalledTimes(1)
    const entrada = vi.mocked(dfeSyncAll).mock.calls[0]?.[0]
    expect(entrada?.companyId).toBe('company-a')
    expect(entrada?.companies).toEqual([
      { id: 'company-a', name: 'ALPHA LTDA', document: '11222333000181' },
    ])

    // NFS-e consultada por empresa, com o período do ADN.
    expect(buscarNfse).toHaveBeenCalledWith({
      clientId: 'company-a',
      periodoInicio: '2026-01',
      periodoFim: '2026-03',
      limite: 1000,
    })
    expect(buscarTodasNfse).not.toHaveBeenCalled()

    // Modelos não escolhidos não rodaram.
    expect(dfeSync).not.toHaveBeenCalled()
    expect(dfeSigaRunNow).not.toHaveBeenCalled()

    const state = useBuscaNotasStore.getState()
    expect(state.escopo).toBe('ALPHA LTDA')
    expect(state.passos.map((p) => p.id)).toEqual(['nfe', 'nfse'])
    expect(state.executando).toBe(false)
  })

  it('sem opções mantém o fluxo antigo: todas as empresas e todos os passos', async () => {
    await buscarNovasNotas()

    expect(dfeSyncAll).toHaveBeenCalledTimes(1)
    expect(vi.mocked(dfeSyncAll).mock.calls[0]?.[0]?.companyId).toBeUndefined()
    expect(dfeSync).toHaveBeenCalledTimes(2) // CT-e por empresa PJ
    expect(buscarTodasNfse).toHaveBeenCalledTimes(1)

    const state = useBuscaNotasStore.getState()
    expect(state.escopo).toBe('todas as empresas')
    expect(state.passos.map((p) => p.id)).toEqual(['nfe', 'cte', 'nfse', 'saida'])
    expect(dfeSigaRunNow).toHaveBeenCalledTimes(1)
    expect(state.totalNotas).toBeGreaterThan(0)
    expect(state.executando).toBe(false)
  })
})
