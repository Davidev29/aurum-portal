import { beforeEach, describe, expect, it } from 'vitest'
import { empresasDaBusca, useBuscaNotasStore } from '../../src/lib/busca-notas-store'

describe('store do toast fixo "Buscar novas notas"', () => {
  beforeEach(() => useBuscaNotasStore.getState().limpar())

  it('inicia, agrega por empresa/modelo sem duplicar e finaliza', async () => {
    useBuscaNotasStore.getState().iniciar([
      { id: 'nfe', label: 'NF-e (55)' },
      { id: 'nfse', label: 'NFS-e' },
    ])
    expect(useBuscaNotasStore.getState().visivel).toBe(true)
    expect(useBuscaNotasStore.getState().executando).toBe(true)
    expect(useBuscaNotasStore.getState().passos).toHaveLength(2)

    const registrar = useBuscaNotasStore.getState().registrar
    registrar({
      companyId: 'c1',
      nome: 'Empresa 1',
      cnpj: '11222333000181',
      modelo: 'nfe',
      notas: 2,
    })
    // Mesmo modelo/empresa: mantém o maior, nunca soma evento duplicado.
    registrar({ companyId: 'c1', modelo: 'nfe', notas: 3 })
    registrar({ companyId: 'c1', modelo: 'nfse', notas: 1 })
    registrar({ companyId: 'c2', nome: 'Empresa 2', modelo: 'cte', notas: 4 })

    // `registrar` coalesce por empresa numa microtask: aguarda o flush.
    await Promise.resolve()
    await Promise.resolve()

    const state = useBuscaNotasStore.getState()
    expect(state.ordem).toEqual(['c2', 'c1'])
    expect(state.empresas['c1']?.nome).toBe('Empresa 1')
    expect(state.empresas['c1']?.notas).toEqual({
      nfe: 3,
      cte: 0,
      nfse: 1,
      saidaNfe: 0,
      saidaNfce: 0,
    })
    expect(state.totalNotas).toBe(8) // 3 + 1 + 4
    expect(empresasDaBusca(state).map((e) => e.companyId)).toEqual(['c2', 'c1'])

    useBuscaNotasStore.getState().iniciarPasso('nfse')
    expect(useBuscaNotasStore.getState().passos.find((p) => p.id === 'nfse')?.status).toBe(
      'rodando',
    )
    useBuscaNotasStore.getState().concluirPasso('nfse', { notas: 5 })
    expect(useBuscaNotasStore.getState().passos.find((p) => p.id === 'nfse')).toMatchObject({
      status: 'ok',
      notas: 5,
    })

    useBuscaNotasStore.getState().concluirPasso('nfe', { ok: false, mensagem: 'falhou' })
    expect(useBuscaNotasStore.getState().erros).toBe(1)

    useBuscaNotasStore.getState().finalizar()
    expect(useBuscaNotasStore.getState().executando).toBe(false)
    expect(useBuscaNotasStore.getState().finalizadoEm).toBeTruthy()

    useBuscaNotasStore.getState().limpar()
    expect(useBuscaNotasStore.getState().visivel).toBe(false)
    expect(useBuscaNotasStore.getState().totalNotas).toBe(0)
    expect(useBuscaNotasStore.getState().ordem).toEqual([])
  })

  it('guarda o escopo e atualiza o passo ao vivo sem concluí-lo', () => {
    useBuscaNotasStore.getState().iniciar([{ id: 'nfe', label: 'NF-e (55)' }], {
      escopo: 'ALPHA LTDA',
    })
    expect(useBuscaNotasStore.getState().escopo).toBe('ALPHA LTDA')

    useBuscaNotasStore.getState().iniciarPasso('nfe')
    useBuscaNotasStore.getState().atualizarPasso('nfe', { notas: 7 })
    const passo = useBuscaNotasStore.getState().passos[0]
    expect(passo).toMatchObject({ id: 'nfe', status: 'rodando', notas: 7 })

    // Atualização de um passo inexistente não cria nada.
    useBuscaNotasStore.getState().atualizarPasso('nfse', { notas: 3 })
    expect(useBuscaNotasStore.getState().passos).toHaveLength(1)
  })
})
