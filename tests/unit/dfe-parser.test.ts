import { describe, expect, it } from 'vitest'
import {
  parseResNFe,
  parseProcNFe,
  parseEvento,
  modeloFromChave,
  tipoFromModelo,
} from '../../electron/main/dfe/dfe-parser'

const RESUMO_XML = `<?xml version="1.0"?>
<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <chNFe>35200112345678000199550010000000011000000019</chNFe>
  <CNPJ>12345678000199</CNPJ>
  <xNome>EMITENTE TESTE</xNome>
  <dhEmi>2026-01-15T10:00:00-03:00</dhEmi>
  <tpNF>1</tpNF>
  <vNF>123.45</vNF>
  <cSitNFe>1</cSitNFe>
</resNFe>`

describe('DF-e parser', () => {
  it('parse resNFe salva como RESUMO sem quebrar', () => {
    const r = parseResNFe(RESUMO_XML)
    expect(r).not.toBeNull()
    expect(r?.chaveAcesso).toBe('35200112345678000199550010000000011000000019')
    expect(r?.status).toBe('RESUMO')
    expect(r?.modelo).toBe('55')
    expect(r?.tipo).toBe('NF-e')
    expect(r?.emitenteNome).toBe('EMITENTE TESTE')
    expect(r?.valorTotal).toBe('123.45')
  })

  it('modeloFromChave/tipoFromModelo', () => {
    expect(modeloFromChave('35200112345678000199550010000000011000000019')).toBe('55')
    expect(tipoFromModelo('55')).toBe('NF-e')
    expect(tipoFromModelo('58')).toBe('MDF-e')
  })

  it('parse evento', () => {
    const ev = `<evento><infEvento><chNFe>35200112345678000199550010000000011000000019</chNFe><tpEvento>110111</tpEvento><descEvento>Cancelamento</descEvento></infEvento></evento>`
    const r = parseEvento(ev)
    expect(r?.tpEvento).toBe('110111')
    expect(r?.descricao).toBe('Cancelamento')
  })

  it('parse procNFe vira COMPLETO', () => {
    const r = parseProcNFe(RESUMO_XML)
    expect(r).not.toBeNull()
    // resNFe parser retorna status COMPLETO quando parseProcNFe
    expect(r?.status).toBe('COMPLETO')
    expect(r?.numero).toBe('1')
    expect(r?.serie).toBe('1')
  })

  it('parse procNFe completo extrai emitente, destinatario, tomador, CFOP, numero e serie', () => {
    const fullXml = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe35260112345678000199550020000012341000012340" versao="4.00">
      <ide>
        <natOp>VENDA DE MERCADORIA</natOp>
        <mod>55</mod>
        <serie>2</serie>
        <nNF>1234</nNF>
        <dhEmi>2026-01-20T14:30:00-03:00</dhEmi>
      </ide>
      <emit>
        <CNPJ>12345678000199</CNPJ>
        <xNome>FORNECEDOR INDUSTRIAL LTDA</xNome>
      </emit>
      <dest>
        <CNPJ>11222333000181</CNPJ>
        <xNome>CLIENTE DESTINATARIO S/A</xNome>
      </dest>
      <det nItem="1">
        <prod>
          <cProd>P01</cProd>
          <xProd>PRODUTO INDUSTRIAL</xProd>
          <CFOP>5101</CFOP>
          <vProd>2500.00</vProd>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vNF>2500.00</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
</nfeProc>`
    const r = parseProcNFe(fullXml)
    expect(r).not.toBeNull()
    expect(r?.status).toBe('COMPLETO')
    expect(r?.emitenteCnpj).toBe('12345678000199')
    expect(r?.emitenteNome).toBe('FORNECEDOR INDUSTRIAL LTDA')
    expect(r?.destinatarioCnpj).toBe('11222333000181')
    expect(r?.destinatarioNome).toBe('CLIENTE DESTINATARIO S/A')
    expect(r?.tomadorCnpj).toBe('11222333000181')
    expect(r?.tomadorNome).toBe('CLIENTE DESTINATARIO S/A')
    expect(r?.cfop).toBe('5101')
    expect(r?.numero).toBe('1234')
    expect(r?.serie).toBe('2')
    expect(r?.valorTotal).toBe('2500.00')
  })
})
