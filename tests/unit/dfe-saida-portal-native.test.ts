import { describe, expect, it, vi } from 'vitest'
import {
  competenciaDeDataSiget,
  executeSaidaPortalStepNative,
  situacaoPedidoXml,
  type DteApi,
  type SaidaPortalNativeDeps,
  type SigetNfeApi,
} from '../../electron/main/dfe/dfe-saida-portal-native'
import { DteSigetError } from '../../electron/main/dfe/dte-siget-client'

const MATERIAL = { pfx: Buffer.from('pfx'), passphrase: 'senha', cnpj: '11222333000181' }

function fakeDte(overrides: Partial<DteApi> = {}): DteApi {
  return {
    autenticar: vi.fn(async () => ({ token: 'tok', empresas: [], usuario: null, raw: {} })),
    abrirSiget: vi.fn(async () => ({
      url: 'http://siget.test/SigetPortal?token=tok',
      token: 'tok',
    })),
    ...overrides,
  }
}

function fakeSiget(overrides: Partial<SigetNfeApi> = {}): SigetNfeApi {
  return {
    quantidadeArquivos: vi.fn(async () => 5),
    valorTaxa: vi.fn(async () => 0),
    inserirPedido: vi.fn(async () => ({ ok: true })),
    pedidosFeitos: vi.fn(async () => []),
    pedidoLotes: vi.fn(async () => []),
    baixarXml: vi.fn(async () => Buffer.from('zip')),
    baixarXmlPorLote: vi.fn(async () => Buffer.from('zip')),
    ...overrides,
  }
}

function deps(dte: DteApi, siget: SigetNfeApi): SaidaPortalNativeDeps {
  return {
    resolveCertificate: async () => MATERIAL,
    createDte: () => dte,
    createSiget: () => siget,
  }
}

describe('DF-e SAÍDA nativo — DT-e + SIGET', () => {
  it('solicita o mês sem taxa e sem abrir navegador', async () => {
    const dte = fakeDte()
    const siget = fakeSiget()
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'solicitar',
      deps: deps(dte, siget),
    })
    expect(result).toMatchObject({ ok: true, stage: 'solicitado', fee: 0 })
    expect(siget.inserirPedido).toHaveBeenCalledWith(
      expect.objectContaining({
        quantidadePedido: 5,
        valor: 0,
        lotes: [expect.objectContaining({ dtI: '01112026000000', dtF: '30112026000000' })],
      }),
    )
  })

  it('taxa maior que zero para em manual sem gerar pedido nem DAE', async () => {
    const siget = fakeSiget({ valorTaxa: vi.fn(async () => 12.5) })
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'solicitar',
      deps: deps(fakeDte(), siget),
    })
    expect(result).toMatchObject({ ok: false, stage: 'manual', fee: 12.5 })
    expect(result.detail).toBe('taxa-12.50')
    expect(siget.inserirPedido).not.toHaveBeenCalled()
  })

  it('mês sem documentos encerra como solicitado (sem pedido)', async () => {
    const siget = fakeSiget({ quantidadeArquivos: vi.fn(async () => 0) })
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'solicitar',
      deps: deps(fakeDte(), siget),
    })
    expect(result).toMatchObject({ ok: true, detail: 'sem-documentos' })
    expect(siget.inserirPedido).not.toHaveBeenCalled()
    expect(siget.valorTaxa).not.toHaveBeenCalled()
  })

  it('escolhe a empresa do CNPJ e reautentica com codigoEmpresa', async () => {
    const autenticar = vi
      .fn<DteApi['autenticar']>()
      .mockResolvedValueOnce({
        token: 'tok-1',
        empresas: [
          { codigo: 1, cnpj: '99999999000199', nome: null, raw: {} },
          { codigo: 2, cnpj: MATERIAL.cnpj, nome: null, raw: {} },
        ],
        usuario: null,
        raw: {},
      })
      .mockResolvedValueOnce({ token: 'tok-2', empresas: [], usuario: null, raw: {} })
    const dte = fakeDte({ autenticar })
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'solicitar',
      deps: deps(dte, fakeSiget()),
    })
    expect(result.ok).toBe(true)
    expect(autenticar).toHaveBeenNthCalledWith(2, MATERIAL, { codigoEmpresa: 2 })
  })

  it('ambiguidade de empresa para em manual antes de tocar o SIGET', async () => {
    const createSiget = vi.fn()
    const dte = fakeDte({
      autenticar: vi.fn(async () => ({
        token: 'tok',
        empresas: [
          { codigo: 1, cnpj: '99999999000199', nome: null, raw: {} },
          { codigo: 2, cnpj: '88888888000188', nome: null, raw: {} },
        ],
        usuario: null,
        raw: {},
      })),
    })
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'solicitar',
      deps: { ...deps(dte, fakeSiget()), createSiget },
    })
    expect(result).toMatchObject({ ok: false, stage: 'manual', detail: 'empresa-nao-identificada' })
    expect(createSiget).not.toHaveBeenCalled()
  })

  it('baixa por lote quando o pedido está disponível', async () => {
    const siget = fakeSiget({
      pedidosFeitos: vi.fn(async () => ({
        nfeRecibos: [{ idReciboObterNfe: 7, icAtendido: '1' }],
      })),
      pedidoLotes: vi.fn(async () => [{ dtInicio: '01/11/2026', numeroLote: 3 }]),
      baixarXmlPorLote: vi.fn(async () => Buffer.from('zip-do-lote')),
    })
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'baixar',
      deps: deps(fakeDte(), siget),
    })
    expect(result).toMatchObject({ ok: true, stage: 'baixando' })
    expect(siget.baixarXmlPorLote).toHaveBeenCalledWith(7, 3)
    expect(result.downloaded[0]?.data.toString()).toBe('zip-do-lote')
  })

  it('pedido aguardando pagamento vira manual (nunca paga sozinho)', async () => {
    const siget = fakeSiget({
      pedidosFeitos: vi.fn(async () => [{ idReciboObterNfe: 8, icAtendido: '2' }]),
    })
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'baixar',
      deps: deps(fakeDte(), siget),
    })
    expect(result).toMatchObject({ stage: 'manual', detail: 'aguardando-pagamento' })
    expect(siget.baixarXml).not.toHaveBeenCalled()
  })

  it('sem pedido disponível vira erro tipado', async () => {
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'baixar',
      deps: deps(fakeDte(), fakeSiget({ pedidosFeitos: vi.fn(async () => []) })),
    })
    expect(result).toMatchObject({ ok: false, stage: 'erro', detail: 'sem-pedido-disponivel' })
  })

  it('erro do SIGET conserva a etapa sem vazar token', async () => {
    const siget = fakeSiget({
      quantidadeArquivos: vi.fn(async () => {
        throw new DteSigetError('quantidade-arquivos', 'Excesso de requisições no SIGET', {
          status: 429,
          retryAfterMs: 5000,
        })
      }),
    })
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'solicitar',
      deps: deps(fakeDte(), siget),
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('quantidade-arquivos')
    expect(result.detail).not.toContain('tok')
  })

  it('sem certificado com PFX não tenta o portal', async () => {
    const createDte = vi.fn()
    const result = await executeSaidaPortalStepNative({
      companyId: 'c1',
      competencia: '2026-11',
      etapa: 'solicitar',
      deps: { resolveCertificate: async () => null, createDte },
    })
    expect(result).toMatchObject({ ok: false, detail: 'certificado-indisponivel' })
    expect(createDte).not.toHaveBeenCalled()
  })
})

describe('DF-e SAÍDA nativo — helpers do SIGET', () => {
  it('normaliza situação do pedido', () => {
    expect(situacaoPedidoXml('1')).toBe('disponivel')
    expect(situacaoPedidoXml(2)).toBe('aguardando-pagamento')
    expect(situacaoPedidoXml('0')).toBe('processando')
    expect(situacaoPedidoXml(undefined)).toBe('outra')
  })

  it('extrai competência de dd/MM/yyyy, ddMMyyyy... e ISO', () => {
    expect(competenciaDeDataSiget('01/11/2026')).toBe('2026-11')
    expect(competenciaDeDataSiget('01112026000000')).toBe('2026-11')
    expect(competenciaDeDataSiget('2026-11-01T00:00:00')).toBe('2026-11')
    expect(competenciaDeDataSiget('')).toBeNull()
    expect(competenciaDeDataSiget('99/99/2026')).toBeNull()
  })
})
