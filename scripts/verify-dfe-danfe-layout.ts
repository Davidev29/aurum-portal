/**
 * Prova real do layout DANFE NF-e 55 v3:
 * gera um PDF adversarial (nomes/descrições/valores longos, 40 itens,
 * cobrança com 12 duplicatas, informações complementares extensas),
 * grava em docs/evidencias/dfe/danfe55-layout-v3.pdf e confere via pdfjs
 * que NENHUM fragmento de texto sai da largura da página.
 *
 * Uso: npx tsx scripts/verify-dfe-danfe-layout.ts
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DFE_PDF_LAYOUT_PRODUCER, generateDfePdf } from '../electron/main/dfe/dfe-pdf'
import type { DfeDocument } from '../electron/main/dfe/repositories/dfe-documents'

const CHAVE = '35261112345678000199550030000012341000012340'

function det(n: number): string {
  return `<det nItem="${n}"><prod><cProd>PRD-${n}</cProd><xProd>PRODUTO COM DESCRICAO BASTANTE LONGA PARA QUEBRAR LINHAS NO DANFE ${n} INDUSTRIAL ELECTRICO</xProd><NCM>84715010</NCM><CFOP>5102</CFOP><uCom>UN</uCom><qCom>2.5000</qCom><vUnCom>4500.00</vUnCom><vProd>11250.00</vProd></prod><imposto><ICMS><ICMS00><CST>00</CST><vBC>11250.00</vBC><pICMS>18.00</pICMS><vICMS>2025.00</vICMS></ICMS00></ICMS><IPI><pIPI>5.00</pIPI><vIPI>562.50</vIPI></IPI></imposto></det>`
}

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${CHAVE}" versao="4.00">
<ide><cUF>35</cUF><natOp>VENDA DE MERCADORIA ADQUIRIDA DE TERCEIROS</natOp><mod>55</mod><serie>3</serie><nNF>1234</nNF><dhEmi>2026-12-07T22:30:00-03:00</dhEmi><tpNF>1</tpNF></ide>
<emit><CNPJ>12345678000199</CNPJ><xNome>DISTRIBUIDORA NACIONAL DE PRODUTOS ALIMENTICIOS E BEBIDAS LTDA</xNome><enderEmit><xLgr>RUA DAS FLORES MUITO LONGA COM NUMERO ALTO</xLgr><nro>12345</nro><xCpl>GALPAO 7 BLOCO B</xCpl><xBairro>DISTARITO INDUSTRIAL NORTE</xBairro><xMun>SAO PAULO</xMun><UF>SP</UF><CEP>01001000</CEP></enderEmit><IE>123456789012</IE><IEST>987654321098</IEST><CRT>3</CRT></emit>
<dest><CNPJ>11222333000181</CNPJ><xNome>COMERCIO AURUMBIT DESTINATARIO DE MERCADORIAS EM GERAL LTDA</xNome><enderDest><xLgr>AVENIDA PAULISTA</xLgr><nro>1000</nro><xBairro>BELA VISTA</xBairro><xMun>SAO PAULO</xMun><UF>SP</UF><CEP>01310100</CEP></enderDest><IE>111111111111</IE></dest>
${Array.from({ length: 40 }, (_, i) => det(i + 1)).join('')}
<total><ICMSTot><vBC>450000.00</vBC><vICMS>81000.00</vICMS><vProd>450000.00</vProd><vFrete>1500.00</vFrete><vSeg>250.75</vSeg><vDesc>1000.00</vDesc><vIPI>22500.00</vIPI><vPIS>7425.00</vPIS><vCOFINS>34200.00</vCOFINS><vNF>483525.75</vNF></ICMSTot></total>
<transp><modFrete>1</modFrete><transporta><xNome>TRANSPORTES RAPIDOS BRASIL LTDA</xNome><IE>222222222222</IE><xEnder>RODOVIA ANHANGUERA KM 28</xEnder><xMun>OSASCO</xMun><UF>SP</UF><CNPJ>22334455000166</CNPJ></transporta><veicTransp><placa>ABC1D23</placa><UF>SP</UF></veicTransp><vol><qVol>120</qVol><esp>CX</esp><pesoL>8500.000</pesoL><pesoB>8700.000</pesoB></vol></transp>
<cobr><fat><nFat>1234</nFat><vOrig>483525.75</vOrig><vDesc>1000.00</vDesc><vLiq>482525.75</vLiq></fat>${Array.from({ length: 12 }, (_, i) => `<dup><nDup>${i + 1}</nDup><dVenc>2027-01-15</dVenc><vDup>40210.48</vDup></dup>`).join('')}</cobr>
<infAdic><infCpl>${'INFORMACAO COMPLEMENTAR PARA TESTAR QUEBRA DE PAGINA SEM ESTOURAR A MARGEM INFERIOR DO DANFE. '.repeat(14)}</infCpl></infAdic>
</infNFe></NFe>
<protNFe versao="4.00"><infProt><chNFe>${CHAVE}</chNFe><dhRecbto>2026-12-07T22:31:00-03:00</dhRecbto><nProt>135260001234567</nProt><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>
</nfeProc>`

const doc: DfeDocument = {
  id: 'verify-danfe-doc',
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

async function main(): Promise<void> {
  const bytes = await generateDfePdf(doc, XML)
  const outDir = path.join(process.cwd(), 'docs', 'evidencias', 'dfe')
  mkdirSync(outDir, { recursive: true })
  const outPath = path.join(outDir, 'danfe55-layout-v3.pdf')
  writeFileSync(outPath, bytes)
  console.log(`PDF gravado: ${outPath} (${bytes.byteLength} bytes)`)
  console.log(`Producer esperado: ${DFE_PDF_LAYOUT_PRODUCER}`)

  // pdfjs-dist (legacy) para extrair texto/posições sem renderer visual.
  const pdfjsPath = path.join(
    process.cwd(),
    'node_modules',
    'pdfjs-dist',
    'legacy',
    'build',
    'pdf.mjs',
  )
  const workerPath = path.join(
    process.cwd(),
    'node_modules',
    'pdfjs-dist',
    'legacy',
    'build',
    'pdf.worker.mjs',
  )
  const pdfjs = (await import(pathToFileURL(pdfjsPath).href)) as {
    GlobalWorkerOptions: { workerSrc: string }
    getDocument: (args: { data: Uint8Array }) => { promise: Promise<unknown> }
  }
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href
  const loading = pdfjs.getDocument({ data: bytes })
  const pdfDoc = (await loading.promise) as {
    numPages: number
    getPage: (n: number) => Promise<{
      view: number[]
      getTextContent: () => Promise<{
        items: Array<{ str: string; transform: number[]; width: number; height: number }>
      }>
    }>
  }
  console.log(`Páginas: ${pdfDoc.numPages}`)

  let violations = 0
  let maxRight = 0
  const samples: string[] = []
  for (let p = 1; p <= pdfDoc.numPages; p += 1) {
    const page = await pdfDoc.getPage(p)
    const pageWidth = page.view[2] ?? 595.28
    const { items } = await page.getTextContent()
    for (const item of items) {
      const x = item.transform[4] ?? 0
      const right = x + (item.width ?? 0)
      if (right > maxRight) maxRight = right
      if (x < -0.5 || right > pageWidth + 0.5) {
        violations += 1
        if (violations <= 5) {
          console.log(
            `VIOLAÇÃO pág ${p}: x=${x.toFixed(1)} right=${right.toFixed(1)} "${item.str.slice(0, 60)}"`,
          )
        }
      }
      if (samples.length < 4000) samples.push(item.str)
    }
    const firstOnPage = items
      .slice(0, 6)
      .map((i) => i.str)
      .join(' | ')
    console.log(`Pág ${p}: ${items.length} fragmentos — início: ${firstOnPage.slice(0, 140)}`)
  }
  const allText = samples.join(' ')
  const checks: Array<[string, boolean]> = [
    ['chave completa presente', allText.replace(/ /g, '').includes(CHAVE)],
    ['cabeçalho ALÍQ presente', allText.includes('ALÍQ')],
    ['valor total formatado', allText.includes('483.525,75')],
    ['valor unitário formatado', allText.includes('4.500,00')],
    ['alíquota ICMS', allText.includes('18,00%')],
    ['alíquota IPI', allText.includes('5,00%')],
    ['protocolo', allText.includes('135260001234567')],
  ]
  for (const [name, ok] of checks) console.log(`${ok ? 'OK  ' : 'FALHA'} ${name}`)
  console.log(`Maior borda direita de texto: ${maxRight.toFixed(1)}pt (página 595.28pt)`)
  console.log(`Violações de margem: ${violations}`)
  if (violations > 0 || checks.some(([, ok]) => !ok)) {
    process.exitCode = 1
  }
}

void main()
