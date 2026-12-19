/**
 * Consulta de protocolo NF-e (SVRS): envelope SOAP 1.2 e parser tolerante.
 * Nenhuma rede: o fetch é injetado.
 */
import { describe, expect, it } from 'vitest'
import {
  buildConsultaProtocoloEnvelope,
  consultarProtocoloNfe,
  NFE_CONSULTA_PROTOCOLO_URLS,
  parseConsultaProtocolo,
} from '../../electron/main/dfe/nfe-consulta-protocolo-client'

const CHAVE = '23261254509552000159550010000141671074265980'

describe('buildConsultaProtocoloEnvelope', () => {
  it('monta o consSitNFe v4.00 com tpAmb e xServ', () => {
    const xml = buildConsultaProtocoloEnvelope(CHAVE, '1')
    expect(xml).toContain('xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeConsultaProtocolo4"')
    expect(xml).toContain('consSitNFe')
    expect(xml).toContain(
      `<consSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>1</tpAmb><xServ>CONSULTAR</xServ><chNFe>${CHAVE}</chNFe></consSitNFe>`,
    )
    expect(xml).toContain(`<chNFe>${CHAVE}</chNFe>`)
    expect(xml).toContain('<xServ>CONSULTAR</xServ>')
    expect(xml).toContain('versao="4.00"')
    expect(() => buildConsultaProtocoloEnvelope('123')).toThrow(/44/)
  })
})

describe('parseConsultaProtocolo', () => {
  it('lê protocolo autorizado (sem XML completo)', () => {
    const resposta = `<soap:Envelope><soap:Body><nfeResultMsg>
      <retConsSitNFe versao="4.00"><tpAmb>1</tpAmb><cStat>100</cStat>
      <xMotivo>Autorizado o uso da NF-e</xMotivo><chNFe>${CHAVE}</chNFe>
      <protNFe><infProt><nProt>123456789012345</nProt>
      <dhRecbto>2026-12-17T10:00:00-03:00</dhRecbto><digVal>abc=</digVal></infProt></protNFe>
      </retConsSitNFe></nfeResultMsg></soap:Body></soap:Envelope>`
    const r = parseConsultaProtocolo(resposta)
    expect(r).toMatchObject({
      cStat: '100',
      chNFe: CHAVE,
      nProt: '123456789012345',
      dhRecbto: '2026-12-17T10:00:00-03:00',
      cancelada: false,
      xml: null,
    })
  })

  it('detecta cancelamento por cStat terminal ou evento 110111', () => {
    expect(parseConsultaProtocolo('<cStat>101</cStat><xMotivo>Cancelado</xMotivo>').cancelada).toBe(
      true,
    )
    const comEvento = `<cStat>135</cStat><procEventoNFe><evento><infEvento>
      <tpEvento>110111</tpEvento></infEvento></evento></procEventoNFe>`
    expect(parseConsultaProtocolo(comEvento).cancelada).toBe(true)
  })

  it('extrai nfeProc quando o serviço devolver o documento completo', () => {
    const resposta = `<retConsSitNFe><cStat>100</cStat><nfeProc versao="4.00"><NFe><infNFe Id="NFe${CHAVE}"></infNFe></NFe><protNFe></protNFe></nfeProc></retConsSitNFe>`
    const r = parseConsultaProtocolo(resposta)
    expect(r.xml?.toString('utf8')).toContain('<nfeProc')
    expect(r.xml?.toString('utf8')).toContain(CHAVE)
  })
})

describe('consultarProtocoloNfe', () => {
  it('usa a URL de produção, ação SOAP e o fetch mTLS injetado', async () => {
    const chamadas: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      chamadas.push({ url: String(url), init })
      return new Response('<retConsSitNFe><cStat>100</cStat><xMotivo>ok</xMotivo></retConsSitNFe>')
    }) as typeof fetch
    const r = await consultarProtocoloNfe({ fetchImpl, chave: CHAVE })
    expect(r.cStat).toBe('100')
    expect(chamadas[0]?.url).toBe(NFE_CONSULTA_PROTOCOLO_URLS.producao)
    expect(JSON.stringify(chamadas[0]?.init?.headers)).toContain(
      'NFeConsultaProtocolo4/nfeConsultaNF',
    )
  })
})
