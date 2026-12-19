import { describe, expect, it } from 'vitest'
import type { DfeDocument } from '../../electron/main/dfe/repositories/dfe-documents'
import { extrairImpostos } from '../../electron/main/dfe/dfe-impostos'

const CHAVE = '35261112345678000199550030000012341000012340'

function doc(patch: Partial<DfeDocument> = {}): DfeDocument {
  return {
    id: 'doc-1',
    companyId: 'company-1',
    chaveAcesso: CHAVE,
    modelo: '55',
    tipo: 'NF-e',
    nsu: null,
    status: 'COMPLETO',
    emitenteCnpj: '12345678000199',
    emitenteNome: 'EMITENTE',
    destinatarioCnpj: '11222333000181',
    destinatarioNome: 'DESTINATARIO',
    tomadorCnpj: null,
    tomadorNome: null,
    cfop: '5102',
    numero: '1',
    serie: '1',
    valorTotal: '100.00',
    dataEmissao: '2026-12-01T10:00:00-03:00',
    xmlPath: 'cliente/nota.xml',
    xmlHash: 'hash',
    rawResumoJson: null,
    ...patch,
  } as unknown as DfeDocument
}

const NFE = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
<NFe><infNFe Id="NFe${CHAVE}" versao="4.00">
<ide><mod>55</mod><serie>1</serie><nNF>1</nNF><dhEmi>2026-12-01T10:00:00-03:00</dhEmi><natOp>VENDA</natOp></ide>
<emit><CNPJ>12345678000199</CNPJ><xNome>EMITENTE</xNome></emit>
<dest><CNPJ>11222333000181</CNPJ><xNome>DESTINATARIO</xNome></dest>
<det nItem="1">
 <prod><cProd>1</cProd><xProd>PRODUTO TESTE</xProd><NCM>12345678</NCM><CFOP>5102</CFOP><uCom>UN</uCom><qCom>1</qCom><vUnCom>100.00</vUnCom><vProd>100.00</vProd></prod>
 <imposto>
  <ICMS><ICMS00><CST>00</CST><vBC>100.00</vBC><pICMS>18.00</pICMS><vICMS>18.00</vICMS><vFCP>2.00</vFCP></ICMS00></ICMS>
  <IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>100.00</vBC><pIPI>5.00</pIPI><vIPI>5.00</vIPI></IPITrib></IPI>
  <PIS><PISAliq><CST>01</CST><vBC>100.00</vBC><pPIS>1.65</pPIS><vPIS>1.65</vPIS></PISAliq></PIS>
  <COFINS><COFINSAliq><CST>01</CST><vBC>100.00</vBC><pCOFINS>7.60</pCOFINS><vCOFINS>7.60</vCOFINS></COFINSAliq></COFINS>
  <IBSCBS><CST>200</CST><cClassTrib>200003</cClassTrib><gIBSCBS><vBC>100.00</vBC><gIBSUF><pIBSUF>0.10</pIBSUF><vIBSUF>0.10</vIBSUF></gIBSUF><gIBSMun><pIBSMun>0.10</pIBSMun><vIBSMun>0.10</vIBSMun></gIBSMun><gCBS><pCBS>0.90</pCBS><vCBS>0.90</vCBS></gCBS></gIBSCBS></IBSCBS>
  <ISSQN><vBC>100.00</vBC><pAliq>5.00</pAliq><vISSQN>5.00</vISSQN><cMunFG>2310209</cMunFG><cListServ>01.01</cListServ></ISSQN>
 </imposto>
</det>
<total><ICMSTot><vProd>100.00</vProd><vNF>100.00</vNF><vBC>100.00</vBC><vICMS>18.00</vICMS><vPIS>1.65</vPIS><vCOFINS>7.60</vCOFINS></ICMSTot><IBSCBSTot><vBCIBSCBS>100.00</vBCIBSCBS><vCBS>0.90</vCBS><vIBSUF>0.10</vIBSUF><vIBSMun>0.10</vIBSMun></IBSCBSTot></total>
</infNFe></NFe>
<protNFe versao="4.00"><infProt><chNFe>${CHAVE}</chNFe><cStat>100</cStat><xMotivo>Autorizado</xMotivo></infProt></protNFe>
</nfeProc>`

const MDFE = `<?xml version="1.0" encoding="UTF-8"?>
<mdfeProc xmlns="http://www.portalfiscal.inf.br/mdfe" versao="3.00"><MDFe><infMDFe Id="MDFe${CHAVE}" versao="3.00"><ide><mod>58</mod><nMDF>1</nMDF><serie>1</serie><dhEmi>2026-12-01T10:00:00-03:00</dhEmi></ide><emit><CNPJ>11222333000181</CNPJ></emit><tot><vCarga>1000.00</vCarga></tot></infMDFe></MDFe></mdfeProc>`

describe('extrairImpostos (visão fiscal do modal)', () => {
  it('NF-e: ICMS/ST/FCP, IPI, PIS, COFINS, IBS/CBS/IS e ISS por item + totais', () => {
    const r = extrairImpostos(doc(), NFE)
    expect(r.temXmlCompleto).toBe(true)
    expect(r.itens).toHaveLength(1)
    const item = r.itens[0]!
    expect(item.descricao).toBe('PRODUTO TESTE')
    expect(item.icms).toMatchObject({ cst: '00', vICMS: '18.00', pICMS: '18.00', vFCP: '2.00' })
    expect(item.ipi).toMatchObject({ pIPI: '5.00', vIPI: '5.00' })
    expect(item.pis).toMatchObject({ cst: '01', aliquota: '1.65', valor: '1.65' })
    expect(item.cofins).toMatchObject({ aliquota: '7.60', valor: '7.60' })
    expect(item.ibsCbs).toMatchObject({ cClassTrib: '200003', vIbsUf: '0.10', vCbs: '0.90' })
    expect(item.iss).toMatchObject({ vISS: '5.00', cListServ: '01.01' })
    const chaves = r.totais.map((t) => t.chave)
    expect(chaves).toContain('vICMS')
    expect(chaves).toContain('ibs-vCBS')
  })

  it('MDF-e: não inventa imposto e avisa que o documento não destaca tributos', () => {
    const r = extrairImpostos(doc({ modelo: '58', tipo: 'MDF-e' }), MDFE)
    expect(r.itens).toHaveLength(0)
    expect(r.observacoes.join(' ')).toMatch(/MDF-e não destaca impostos/)
  })

  it('resumo SEFAZ: avisa que os impostos por item só vêm com o XML completo', () => {
    const resumo = `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${CHAVE}</chNFe><CNPJ>11222333000181</CNPJ><vNF>10.00</vNF></resNFe>`
    const r = extrairImpostos(doc({ status: 'RESUMO' }), resumo)
    expect(r.temXmlCompleto).toBe(false)
    expect(r.observacoes.join(' ')).toMatch(/resumo/i)
  })
})
