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

  it('A4: cStat do protNFe (não assinado) NÃO fixa terminal; só a consulta de status confirma', () => {
    const chave = '35200112345678000199550010000000011000000019'
    const xml = `<?xml version="1.0"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe><infNFe Id="NFe${chave}" versao="4.00">
    <ide><mod>55</mod><nNF>1</nNF></ide>
    <emit><CNPJ>12345678000199</CNPJ><xNome>EMITENTE</xNome></emit>
    <dest><CNPJ>11222333000181</CNPJ></dest>
  </infNFe></NFe>
  <protNFe><infProt><chNFe>${chave}</chNFe><cStat>101</cStat><xMotivo>Cancelamento de NF-e homologado</xMotivo></infProt></protNFe>
</nfeProc>`
    // Protocolo não é coberto pela XMLDSig: não pode encerrar o documento.
    expect(parseProcNFe(xml)?.status).toBe('COMPLETO')
    // O resumo da SEFAZ (cSitNFe) continua sendo fonte de terminal.
    expect(
      parseResNFe(RESUMO_XML.replace('<cSitNFe>1</cSitNFe>', '<cSitNFe>2</cSitNFe>'))?.status,
    ).toBe('DENEGADO')
    expect(
      parseResNFe(RESUMO_XML.replace('<cSitNFe>1</cSitNFe>', '<cSitNFe>3</cSitNFe>'))?.status,
    ).toBe('CANCELADO')
  })

  it('A1: <emit> duplicado torna o documento ilegível (nunca "o primeiro em silêncio")', () => {
    const xml = `<?xml version="1.0"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe><infNFe Id="NFe35260112345678000199550020000012341000012340" versao="4.00">
    <ide><mod>55</mod></ide>
    <emit><CNPJ>12345678000199</CNPJ><xNome>PRIMEIRO</xNome></emit>
    <emit><CNPJ>99887766000155</CNPJ><xNome>SEGUNDO</xNome></emit>
  </infNFe></NFe>
</nfeProc>`
    expect(parseProcNFe(xml)).toBeNull()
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

  it('procNFe extrai autXML (autorizadosCnpj) e emitente pela chave quando o bloco emit falha', () => {
    // Chave: cUF 35 + AAMM 2601 + CNPJ emitente 11222333000181 (pos. 7–20) + mod 55 …
    const chave = `35${'2601'}${'11222333000181'}55${'001'}${'000001234'}1${'00001234'}0`
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe${chave}" versao="4.00">
      <ide><mod>55</mod><serie>1</serie><nNF>1234</nNF><dhEmi>2026-01-20T14:30:00-03:00</dhEmi></ide>
      <emit><xNome>EMPRESA EMITENTE LTDA</xNome></emit>
      <dest><CNPJ>44555666000177</CNPJ><xNome>CLIENTE DESTINO LTDA</xNome></dest>
      <autXML><CNPJ>99999999000199</CNPJ></autXML>
      <total><ICMSTot><vNF>99.00</vNF></ICMSTot></total>
    </infNFe>
  </NFe>
</nfeProc>`
    const r = parseProcNFe(xml)
    expect(r).not.toBeNull()
    expect(r?.emitenteCnpj).toBe('11222333000181')
    expect(r?.autorizadosCnpj).toEqual(['99999999000199'])
    expect(r?.autXmlCnpjs).toEqual(['99999999000199'])
  })

  it('resNFe com autXML em texto e dest só com xNome não quebra (destinatário CNPJ null)', () => {
    const xml = `<?xml version="1.0"?>
<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <chNFe>35200112345678000199550010000000011000000019</chNFe>
  <CNPJ>12345678000199</CNPJ>
  <xNome>EMITENTE TESTE</xNome>
  <autXML>11222333000181</autXML>
  <dhEmi>2026-01-15T10:00:00-03:00</dhEmi>
  <tpNF>1</tpNF>
  <vNF>10.00</vNF>
  <cSitNFe>1</cSitNFe>
</resNFe>`
    const r = parseResNFe(xml)
    expect(r).not.toBeNull()
    expect(r?.autorizadosCnpj).toEqual(['11222333000181'])
    expect(r?.emitenteCnpj).toBe('12345678000199')

    const destSemCnpj = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe><infNFe Id="NFe35260112345678000199550020000012341000012340" versao="4.00">
    <ide><mod>55</mod><serie>2</serie><nNF>1234</nNF><dhEmi>2026-01-20T14:30:00-03:00</dhEmi></ide>
    <emit><CNPJ>12345678000199</CNPJ><xNome>FORNECEDOR</xNome></emit>
    <dest><xNome>CONSUMIDOR FINAL SEM DOC</xNome></dest>
    <total><ICMSTot><vNF>10.00</vNF></ICMSTot></total>
  </infNFe></NFe>
</nfeProc>`
    const r2 = parseProcNFe(destSemCnpj)
    expect(r2).not.toBeNull()
    expect(r2?.destinatarioCnpj).toBeNull()
    expect(r2?.destinatarioNome).toBe('CONSUMIDOR FINAL SEM DOC')
  })
})
