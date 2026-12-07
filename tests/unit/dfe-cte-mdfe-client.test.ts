import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  buildEnvelopeServico,
  consultarDistribuicaoServico,
  consultarNsuServico,
} from '../../electron/main/dfe/dfe-servico-distribuicao'

const CNPJ = '11222333000181'

describe('DF-e serviços — envelopes CT-e/MDF-e', () => {
  it('CT-e: wrapper cteDistDFeInteresse>cteDadosMsg, distDFeInt v1.00 COM cUFAutor, sem cabecMsg', () => {
    const body = buildEnvelopeServico('cte', CNPJ, { tipo: 'distNSU', ultNsu: '10' }, '1', {
      cUF: '42',
    })
    expect(body).toContain(
      '<cteDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/cte/wsdl/CTeDistribuicaoDFe">',
    )
    expect(body).toContain('<cteDadosMsg>')
    expect(body).toContain('<distDFeInt xmlns="http://www.portalfiscal.inf.br/cte" versao="1.00">')
    expect(body).toContain('<cUFAutor>42</cUFAutor>')
    expect(body).toContain(`<CNPJ>${CNPJ}</CNPJ>`)
    expect(body).toContain('<ultNSU>000000000000010</ultNSU>')
    expect(body).not.toContain('CabecMsg')
    expect(body).not.toContain('consChCTe')
  })

  it('MDF-e: header mdfeCabecMsg com cUF, mdfeDadosMsg direto, SEM cUFAutor', () => {
    const body = buildEnvelopeServico('mdfe', CNPJ, { tipo: 'distNSU', ultNsu: '0' }, '1', {
      cUF: '42',
    })
    expect(body).toContain(
      '<mdfeCabecMsg xmlns="http://www.portalfiscal.inf.br/mdfe/wsdl/MDFeDistribuicaoDFe">',
    )
    expect(body).toContain('<cUF>42</cUF><versaoDados>1.00</versaoDados>')
    expect(body).toContain(
      '<mdfeDadosMsg xmlns="http://www.portalfiscal.inf.br/mdfe/wsdl/MDFeDistribuicaoDFe">',
    )
    expect(body).toContain('<distDFeInt xmlns="http://www.portalfiscal.inf.br/mdfe" versao="1.00">')
    expect(body).toContain('<ultNSU>000000000000000</ultNSU>')
    expect(body).not.toContain('<cUFAutor>')
    expect(body).not.toContain('<mdfeDistDFeInteresse')
  })

  it('consNSU monta bloco consNSU (fallback oficial; sem consCh*)', () => {
    const body = buildEnvelopeServico('cte', CNPJ, { tipo: 'consNSU', nsu: '77' }, '2')
    expect(body).toContain('<consNSU><NSU>000000000000077</NSU></consNSU>')
    expect(body).toContain('<tpAmb>2</tpAmb>')
  })

  it('consultarDistribuicaoServico: POST com action do serviço e docZip gzip roundtrip', async () => {
    const xml = '<cteProc><CTe><infCTe Id="CTe1"/></CTe></cteProc>'
    const b64 = gzipSync(Buffer.from(xml, 'utf8')).toString('base64')
    let seenUrl = ''
    let seenHeaders: Record<string, string> = {}
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      seenUrl = String(url)
      seenHeaders = (init?.headers ?? {}) as Record<string, string>
      return new Response(
        `<retDistDFeInt><cStat>138</cStat><ultNSU>000000000000010</ultNSU><maxNSU>000000000000010</maxNSU><loteDistDFeInt><docZip schema="procCTe_v4.00.xsd" NSU="000000000000010">${b64}</docZip></loteDistDFeInt></retDistDFeInt>`,
      )
    }) as typeof fetch

    const res = await consultarDistribuicaoServico(
      'cte',
      'https://www1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx',
      CNPJ,
      '0',
      fetchImpl,
      '1',
      { cUF: '42' },
    )
    expect(seenUrl).toContain('www1.cte.fazenda.gov.br')
    expect(seenHeaders['Content-Type']).toContain(
      'action="http://www.portalfiscal.inf.br/cte/wsdl/CTeDistribuicaoDFe/cteDistDFeInteresse"',
    )
    expect(res.cStat).toBe('138')
    expect(res.documentos).toHaveLength(1)
    expect(res.documentos[0]?.xml).toBe(xml)
    expect(res.documentos[0]?.schema).toBe('procCTe_v4.00.xsd')
  })

  it('consultarNsuServico (MDF-e) anexa NSUMin quando presente (730)', async () => {
    const fetchImpl = (async () =>
      new Response(
        '<retDistDFeInt><cStat>730</cStat><xMotivo>NSU invalido</xMotivo><NSUMin>000000000001000</NSUMin></retDistDFeInt>',
      )) as typeof fetch
    const res = await consultarNsuServico(
      'mdfe',
      'https://mdfe.svrs.rs.gov.br/ws/MDFeDistribuicaoDFe/MDFeDistribuicaoDFe.asmx',
      CNPJ,
      '5',
      fetchImpl,
      '1',
    )
    expect(res.cStat).toBe('730')
    expect(res.nsuMin).toBe('000000000001000')
  })
})
