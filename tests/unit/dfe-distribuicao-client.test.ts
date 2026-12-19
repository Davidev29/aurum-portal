import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  buildEnvelope,
  buildEnvelopeConsChNFe,
  parseDistribuicaoXml,
} from '../../electron/main/dfe/dfe-distribuicao-client'

const CNPJ = '11222333000181'
const CHAVE = '35261112345678000199550030000012341000012340'

describe('distribuição DF-e de NF-e', () => {
  it('cUFAutor é omitido quando a UF é desconhecida e usa o código real quando informada', () => {
    expect(buildEnvelope(CNPJ, '0')).not.toContain('cUFAutor')
    expect(buildEnvelope(CNPJ, '0', '1', '23')).toContain('<cUFAutor>23</cUFAutor>')
    expect(buildEnvelopeConsChNFe(CNPJ, CHAVE)).not.toContain('cUFAutor')
    expect(buildEnvelopeConsChNFe(CNPJ, CHAVE, '1', '23')).toContain('<cUFAutor>23</cUFAutor>')
  })

  it('consChNFe carrega a chave e o CNPJ em 14 dígitos', () => {
    const envelope = buildEnvelopeConsChNFe(CNPJ, CHAVE)
    expect(envelope).toContain(`<chNFe>${CHAVE}</chNFe>`)
    expect(envelope).toContain(`<CNPJ>${CNPJ}</CNPJ>`)
  })

  it('parseia docZip gzip+base64 e mantém o lote', () => {
    const xml = '<resNFe><chNFe>1</chNFe></resNFe>'
    const body = `<retDistDFeInt><cStat>138</cStat><xMotivo>Documento localizado</xMotivo><ultNSU>1</ultNSU><maxNSU>2</maxNSU><loteDistDFeInt><docZip NSU="1" schema="resNFe_v1.01.xsd">${gzipSync(
      Buffer.from(xml),
    ).toString('base64')}</docZip></loteDistDFeInt></retDistDFeInt>`
    const res = parseDistribuicaoXml(body, '0')
    expect(res.cStat).toBe('138')
    expect(res.ultNsu).toBe('1')
    expect(res.maxNsu).toBe('2')
    expect(res.documentos).toHaveLength(1)
    expect(res.documentos[0]?.xml).toBe(xml)
    expect(res.documentos[0]?.schema).toBe('resNFe_v1.01.xsd')
  })

  it('docZip corrompido não lança: vira xml vazio', () => {
    const body = `<retDistDFeInt><cStat>138</cStat><loteDistDFeInt><docZip NSU="1" schema="procNFe_v4.00.xsd">%%%nao-e-base64%%%</docZip></loteDistDFeInt></retDistDFeInt>`
    const res = parseDistribuicaoXml(body, '0')
    expect(res.documentos[0]?.xml).toBe('')
  })
})
