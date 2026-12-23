import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  buildEnvelope,
  buildEnvelopeConsChNFe,
  parseDistribuicaoXml,
} from '../../electron/main/dfe/dfe-distribuicao-client'
import { consultarDistribuicaoServico } from '../../electron/main/dfe/dfe-servico-distribuicao'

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

  it('B1: teto AGREGADO de inflate por resposta (vários docZips não somam sem limite)', () => {
    const xml = `<resNFe>${'x'.repeat(200)}</resNFe>`
    const b64 = gzipSync(Buffer.from(xml, 'utf8')).toString('base64')
    const docZip = (nsu: number) => `<docZip NSU="${nsu}" schema="resNFe_v1.01.xsd">${b64}</docZip>`
    const body = `<retDistDFeInt><cStat>138</cStat><loteDistDFeInt>${docZip(1)}${docZip(2)}${docZip(3)}</loteDistDFeInt></retDistDFeInt>`
    // Orçamento de 250 bytes: só o primeiro docZip (~220) cabe; o segundo
    // estouraria a soma e é descartado (o lote já lido permanece).
    expect(parseDistribuicaoXml(body, '0', 250).documentos).toHaveLength(1)
    // Sem aperto, os três entram.
    expect(parseDistribuicaoXml(body, '0').documentos).toHaveLength(3)
  })

  it('B2: resposta do serviço de distribuição é lida pelo stream com teto (nunca res.text())', async () => {
    const corpo =
      '<retDistDFeInt><cStat>137</cStat><xMotivo>Nenhum documento localizado</xMotivo><ultNSU>000000000000001</ultNSU><maxNSU>000000000000001</maxNSU></retDistDFeInt>'
    const fakeRes = {
      ok: true,
      status: 200,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(corpo))
          controller.close()
        },
      }),
      text: () => {
        throw new Error('res.text() sem teto foi usado')
      },
      arrayBuffer: () => {
        throw new Error('res.arrayBuffer() sem teto foi usado')
      },
    } as unknown as Response
    const fetchImpl = (async () => fakeRes) as unknown as typeof fetch
    const res = await consultarDistribuicaoServico('cte', 'https://exemplo', CNPJ, '0', fetchImpl)
    expect(res.cStat).toBe('137')
  })
})
