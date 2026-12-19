import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import {
  DFE_ITEM_COLS,
  DFE_PDF_GEOMETRY,
  DFE_PDF_LAYOUT_PRODUCER,
  extrairInfNFeSupl,
  formatCurrencyBRL,
  generateDfePdf,
  parseFiscalNumber,
  pdfLayoutIsCurrent,
  splitChaveLines,
} from '../../electron/main/dfe/dfe-pdf'

type DfePdfDocForTest = Parameters<typeof generateDfePdf>[0]

const CHAVE = '35261112345678000199550030000012341000012340'

function itemDet(n: number): string {
  return `<det nItem="${n}"><prod><cProd>PRD-${n}</cProd><xProd>PRODUTO DE TESTE COM DESCRICAO BASTANTE LONGA PARA QUEBRAR LINHAS NO DANFE ${n} UNIT</xProd><NCM>84715010</NCM><CFOP>5102</CFOP><uCom>UN</uCom><qCom>2.5000</qCom><vUnCom>4500.00</vUnCom><vProd>11250.00</vProd></prod><imposto><ICMS><ICMS00><orig>0</orig><CST>00</CST><pRedBC>10.00</pRedBC><vBC>11250.00</vBC><pICMS>18.00</pICMS><vICMS>2025.00</vICMS></ICMS00></ICMS><IPI><cEnq>999</cEnq><pIPI>5.00</pIPI><vIPI>562.50</vIPI></IPI></imposto></det>`
}

const ADVERSARIAL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${CHAVE}" versao="4.00">
<ide><cUF>35</cUF><natOp>VENDA DE MERCADORIA ADQUIRIDA DE TERCEIROS COM TEXTO LONGO PARA QUEBRA</natOp><mod>55</mod><serie>3</serie><nNF>1234</nNF><dhEmi>2026-12-07T22:30:00-03:00</dhEmi><tpNF>1</tpNF></ide>
<emit><CNPJ>12345678000199</CNPJ><xNome>DISTRIBUIDORA NACIONAL DE PRODUTOS ALIMENTICIOS E BEBIDAS LTDA COM RAZAO SOCIAL EXTREMAMENTE LONGA PARA TESTE</xNome><enderEmit><xLgr>RUA DAS FLORES MUITO LONGA COM NUMERO ALTO</xLgr><nro>12345</nro><xCpl>GALPAO 7 BLOCO B</xCpl><xBairro>DISTARITO INDUSTRIAL NORTE</xBairro><cMun>3550308</cMun><xMun>SAO PAULO</xMun><UF>SP</UF><CEP>01001000</CEP></enderEmit><IE>123456789012</IE><IEST>987654321098</IEST><CRT>3</CRT></emit>
<dest><CNPJ>11222333000181</CNPJ><xNome>COMERCIO AURUMBIT DESTINATARIO DE MERCADORIAS EM GERAL LTDA EIRELI COM NOME LONGO</xNome><enderDest><xLgr>AVENIDA PAULISTA</xLgr><nro>1000</nro><xBairro>BELA VISTA</xBairro><xMun>SAO PAULO</xMun><UF>SP</UF><CEP>01310100</CEP></enderDest><IE>111111111111</IE></dest>
${Array.from({ length: 40 }, (_, i) => itemDet(i + 1)).join('')}
<total><ICMSTot><vBC>450000.00</vBC><vICMS>81000.00</vICMS><vBCST>0.00</vBCST><vST>0.00</vST><vFCP>0.00</vFCP><vProd>450000.00</vProd><vFrete>1500.00</vFrete><vSeg>250.75</vSeg><vDesc>1000.00</vDesc><vII>0.00</vII><vIPI>22500.00</vIPI><vPIS>7425.00</vPIS><vCOFINS>34200.00</vCOFINS><vOutro>0.00</vOutro><vNF>483525.75</vNF><vICMSUFDest>12500.00</vICMSUFDest><vFCPUFDest>2500.00</vFCPUFDest><vBCFCP>450000.00</vBCFCP></ICMSTot><IBSCBSTot><vBCIBSCBS>450000.00</vBCIBSCBS><vCBS>3960.00</vCBS><vIBSUF>4500.00</vIBSUF><vIBSMun>2250.00</vIBSMun><vIS>0.00</vIS></IBSCBSTot></total>
<transp><modFrete>1</modFrete><transporta><xNome>TRANSPORTES RAPIDOS BRASIL LTDA</xNome><IE>222222222222</IE><xEnder>RODOVIA ANHANGUERA KM 28</xEnder><xMun>OSASCO</xMun><UF>SP</UF><CNPJ>22334455000166</CNPJ></transporta><veicTransp><placa>ABC1D23</placa><UF>SP</UF></veicTransp><vol><qVol>120</qVol><esp>CX</esp><marca>PROPRIA</marca><nVol>1-120</nVol><pesoL>8500.000</pesoL><pesoB>8700.000</pesoB></vol></transp>
<cobr><fat><nFat>1234</nFat><vOrig>483525.75</vOrig><vDesc>1000.00</vDesc><vLiq>482525.75</vLiq></fat>${Array.from({ length: 12 }, (_, i) => `<dup><nDup>${i + 1}</nDup><dVenc>2027-0${(i % 9) + 1}-15</dVenc><vDup>40210.48</vDup></dup>`).join('')}</cobr>
<infAdic><infCpl>${'INFORMACAO COMPLEMENTAR LONGA PARA TESTAR QUEBRA DE PAGINA E FLUXO CONTINUO SEM ESTOURAR A MARGEN INFERIOR DO DANFE. '.repeat(18)}</infCpl></infAdic>
</infNFe></NFe>
<protNFe versao="4.00"><infProt><chNFe>${CHAVE}</chNFe><dhRecbto>2026-12-07T22:31:00-03:00</dhRecbto><nProt>135260001234567</nProt><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>
</nfeProc>`

describe('DANFE NF-e 55 — geometria parametrizada', () => {
  it('extrai o QR oficial e a urlChave do infNFeSupl (nunca inventa a URL)', () => {
    const xml = `<nfeProc><NFe><infNFeSupl><qrCode><![CDATA[https://www.sefaz.rs.gov.br/NFCE/NFCE-COM.aspx?p=3526|2|1|1|ABC]]></qrCode><urlChave>www.sefaz.rs.gov.br/NFCE</urlChave></infNFeSupl></NFe></nfeProc>`
    expect(extrairInfNFeSupl(xml)).toEqual({
      qrCode: 'https://www.sefaz.rs.gov.br/NFCE/NFCE-COM.aspx?p=3526|2|1|1|ABC',
      urlChave: 'www.sefaz.rs.gov.br/NFCE',
    })
    expect(extrairInfNFeSupl('<nfeProc/>')).toEqual({ qrCode: null, urlChave: null })
  })

  it('soma das colunas dos itens fecha exatamente na largura útil', () => {
    const sum = DFE_ITEM_COLS.reduce((acc, c) => acc + c.w, 0)
    expect(sum).toBeGreaterThan(DFE_PDF_GEOMETRY.contentWidth - 0.5)
    expect(sum).toBeLessThanOrEqual(DFE_PDF_GEOMETRY.contentWidth + 0.5)
    for (const col of DFE_ITEM_COLS) expect(col.w).toBeGreaterThan(0)
    expect(DFE_ITEM_COLS.map((c) => c.key)).toContain('pIpi')
  })

  it('parseFiscalNumber entende ponto decimal XML e vírgula pt-BR (sem inflar 100×)', () => {
    expect(parseFiscalNumber('9000.00')).toBe(9000)
    expect(parseFiscalNumber('4500.00')).toBe(4500)
    expect(parseFiscalNumber('2.0000')).toBe(2)
    expect(parseFiscalNumber('1.234,56')).toBe(1234.56)
    expect(parseFiscalNumber('1.234.567,89')).toBe(1234567.89)
    expect(formatCurrencyBRL('9000.00')).toContain('9.000,00')
    expect(formatCurrencyBRL('10.50')).toContain('10,50')
  })

  it('splitChaveLines produz 2 linhas completas (sem truncar a chave)', () => {
    const [l1, l2] = splitChaveLines(CHAVE)
    expect(`${l1} ${l2}`.replace(/ /g, '')).toBe(CHAVE)
    expect(l1.length).toBeLessThanOrEqual(29)
    expect(l2.length).toBeLessThanOrEqual(29)
  })

  it('gera DANFE adversarial multipágina válido com layout v3', async () => {
    const doc: DfePdfDocForTest = {
      id: 'pdf-layout-doc',
      companyId: 'company-1',
      companyName: 'ALPHA LTDA',
      companyCnpj: '11222333000181',
      chaveAcesso: CHAVE,
      modelo: '55',
      tipo: 'NF-e',
      nsu: '000000000000101',
      status: 'COMPLETO',
      emitenteCnpj: '12345678000199',
      emitenteNome: 'DISTRIBUIDORA NACIONAL S/A',
      destinatarioCnpj: '11222333000181',
      destinatarioNome: 'ALPHA LTDA',
      tomadorCnpj: '11222333000181',
      tomadorNome: 'ALPHA LTDA',
      cfop: '5102',
      numero: '1234',
      serie: '3',
      valorTotal: '483525.75',
      dataEmissao: '2026-12-07T22:30:00-03:00',
      xmlPath: null,
      xmlHash: null,
      rawResumoJson: null,
      createdAt: '2026-12-07T12:00:00.000Z',
      updatedAt: '2026-12-07T12:00:00.000Z',
    }
    const bytes = await generateDfePdf(doc, ADVERSARIAL_XML)
    expect(Buffer.from(bytes.subarray(0, 7)).toString('utf8')).toBe('%PDF-1.')
    expect(bytes.byteLength).toBeGreaterThan(8000)
    expect(DFE_PDF_LAYOUT_PRODUCER).toContain('v3')
    expect(await pdfLayoutIsCurrent(bytes)).toBe(true)

    const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
    expect(pdf.getProducer()).toBe(DFE_PDF_LAYOUT_PRODUCER)
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(2)
    for (const page of pdf.getPages()) {
      expect(page.getWidth()).toBeCloseTo(DFE_PDF_GEOMETRY.pageWidth, 1)
      expect(page.getHeight()).toBeCloseTo(DFE_PDF_GEOMETRY.pageHeight, 1)
    }
  })
})
