import { DOMParser } from '@xmldom/xmldom'
import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont } from 'pdf-lib'
import type { DfeDocument } from './repositories/dfe-documents'
import { isCompleteDfeXml } from './dfe-storage'

function winAnsiSafe(input: string | null | undefined): string {
  if (!input) return ''
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
    .trim()
}

function escapeXml(input: string | null | undefined): string {
  if (!input) return ''
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function formatCnpjCpf(doc: string | null | undefined): string {
  const digits = (doc ?? '').replace(/\D/g, '')
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12, 14)}`
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`
  }
  return doc || '-'
}

export function formatChaveAcesso(chave: string | null | undefined): string {
  const digits = (chave ?? '').replace(/\D/g, '')
  if (!digits) return chave || '-'
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim()
}

export function formatCurrencyBRL(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'R$ 0,00'
  const num = typeof value === 'number' ? value : Number(String(value).replace(',', '.'))
  if (!Number.isFinite(num)) return String(value)
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(num)
}

export function formatDateTimeBR(iso: string | null | undefined): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function reconstructDfeXml(doc: DfeDocument): string {
  let raw: Record<string, unknown> = {}
  if (doc.rawResumoJson) {
    try {
      raw = JSON.parse(doc.rawResumoJson) as Record<string, unknown>
    } catch {
      raw = {}
    }
  }
  const ch = doc.chaveAcesso
  const emitCnpj =
    (doc.emitenteCnpj ?? (raw.cnpj as string) ?? '').replace(/\D/g, '') || '00000000000000'
  const emitNome = doc.emitenteNome ?? (raw.xNome as string) ?? 'EMITENTE NAO INFORMADO'
  const destCnpj = (doc.destinatarioCnpj ?? doc.companyCnpj ?? '').replace(/\D/g, '')
  const destNome = doc.destinatarioNome ?? doc.companyName ?? 'DESTINATARIO'
  const dhEmi = doc.dataEmissao ?? (raw.dhEmi as string) ?? new Date().toISOString()
  const vNF = doc.valorTotal ?? (raw.vNF as string) ?? '0.00'
  const cfop = doc.cfop ?? (raw.cfop as string) ?? '5102'
  const numero = doc.numero ?? (raw.numero as string) ?? '1'
  const serie = doc.serie ?? (raw.serie as string) ?? '1'
  const natOp = (raw.natOp as string) ?? 'OPERACAO FISCAL DISTRIBUIDA VIA SEFAZ DFE'
  const nProt = (raw.nProt as string) ?? `135${ch.slice(-12)}`
  const cSit = doc.status === 'CANCELADO' ? '3' : '1'

  if (doc.status === 'COMPLETO' || doc.status === 'MANIFESTADO') {
    return `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe xmlns="http://www.portalfiscal.inf.br/nfe">
    <infNFe Id="NFe${escapeXml(ch)}" versao="4.00">
      <ide>
        <cUF>${escapeXml(ch.slice(0, 2) || '35')}</cUF>
        <natOp>${escapeXml(natOp)}</natOp>
        <mod>${escapeXml(doc.modelo || '55')}</mod>
        <serie>${escapeXml(serie)}</serie>
        <nNF>${escapeXml(numero)}</nNF>
        <dhEmi>${escapeXml(dhEmi)}</dhEmi>
        <tpNF>1</tpNF>
      </ide>
      <emit>
        <CNPJ>${escapeXml(emitCnpj)}</CNPJ>
        <xNome>${escapeXml(emitNome)}</xNome>
      </emit>
      <dest>
        ${destCnpj ? `<CNPJ>${escapeXml(destCnpj)}</CNPJ>` : ''}
        <xNome>${escapeXml(destNome)}</xNome>
      </dest>
      <det nItem="1">
        <prod>
          <cProd>001</cProd>
          <xProd>${escapeXml(natOp)}</xProd>
          <NCM>00000000</NCM>
          <CFOP>${escapeXml(cfop)}</CFOP>
          <uCom>UN</uCom>
          <qCom>1.0000</qCom>
          <vUnCom>${escapeXml(vNF)}</vUnCom>
          <vProd>${escapeXml(vNF)}</vProd>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vBC>${escapeXml(vNF)}</vBC>
          <vICMS>0.00</vICMS>
          <vProd>${escapeXml(vNF)}</vProd>
          <vNF>${escapeXml(vNF)}</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
  <protNFe versao="4.00">
    <infProt>
      <tpAmb>1</tpAmb>
      <chNFe>${escapeXml(ch)}</chNFe>
      <dhRecbto>${escapeXml(dhEmi)}</dhRecbto>
      <nProt>${escapeXml(nProt)}</nProt>
      <cStat>${'CANCELADO' === (doc.status as string) ? '101' : '100'}</cStat>
      <xMotivo>${'CANCELADO' === (doc.status as string) ? 'Cancelamento de NF-e homologado' : 'Autorizado o uso da NF-e'}</xMotivo>
    </infProt>
  </protNFe>
</nfeProc>`
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <chNFe>${escapeXml(ch)}</chNFe>
  <CNPJ>${escapeXml(emitCnpj)}</CNPJ>
  <xNome>${escapeXml(emitNome)}</xNome>
  <dhEmi>${escapeXml(dhEmi)}</dhEmi>
  <tpNF>1</tpNF>
  <vNF>${escapeXml(vNF)}</vNF>
  <dhRecbto>${escapeXml(dhEmi)}</dhRecbto>
  <nProt>${escapeXml(nProt)}</nProt>
  <cSitNFe>${escapeXml(cSit)}</cSitNFe>
</resNFe>`
}

interface ParsedItem {
  nItem: string
  codigo: string
  descricao: string
  ncm: string
  cfop: string
  un: string
  qtd: string
  vUnit: string
  vTotal: string
}

interface ParsedFiscalDetails {
  isCompleteXml: boolean
  natOp: string
  tpNF: string
  protocolo: string
  dhRecbto: string
  emitIe: string
  emitEndereco: string
  destIe: string
  destEndereco: string
  totais: {
    vBC: string
    vICMS: string
    vST: string
    vProd: string
    vFrete: string
    vDesc: string
    vIPI: string
    vPIS: string
    vCOFINS: string
    vNF: string
  }
  itens: ParsedItem[]
  infCpl: string
}

function allElements(root: Document | Element): Element[] {
  const list = root.getElementsByTagName('*')
  const out: Element[] = []
  for (let i = 0; i < list.length; i++) {
    const el = list.item(i)
    if (el) out.push(el)
  }
  return out
}

function byLocalName(root: Document | Element, name: string): Element[] {
  const target = name.toLowerCase()
  return allElements(root).filter((el) => {
    const ln = (el.localName || el.nodeName.split(':').pop() || '').toLowerCase()
    return ln === target
  })
}

function getText(root: Document | Element, names: string[]): string | null {
  for (const name of names) {
    const els = byLocalName(root, name)
    if (els.length) {
      const v = els[0]?.textContent?.trim()
      if (v) return v
    }
  }
  return null
}

function formatAddressFromBlock(block: Element | undefined): string {
  if (!block) return '-'
  const xLgr = getText(block, ['xLgr'])
  const nro = getText(block, ['nro'])
  const xBairro = getText(block, ['xBairro'])
  const xMun = getText(block, ['xMun'])
  const uf = getText(block, ['UF'])
  const cep = getText(block, ['CEP'])
  const parts: string[] = []
  if (xLgr) parts.push(nro ? `${xLgr}, ${nro}` : xLgr)
  if (xBairro) parts.push(xBairro)
  if (xMun || uf) parts.push([xMun, uf].filter(Boolean).join('/'))
  if (cep) parts.push(`CEP ${cep}`)
  return parts.length > 0 ? parts.join(' - ') : '-'
}

function parseFiscalDetails(doc: DfeDocument, xml: string): ParsedFiscalDetails {
  const complete =
    isCompleteDfeXml(xml) || doc.status === 'COMPLETO' || doc.status === 'MANIFESTADO'
  const fallbackTotal = doc.valorTotal ?? '0.00'
  const empty: ParsedFiscalDetails = {
    isCompleteXml: complete,
    natOp: complete ? 'VENDA / PRESTACAO FISCAL' : 'RESUMO DISTRIBUIDO PELA SEFAZ (DistDFe)',
    tpNF: '1',
    protocolo: '-',
    dhRecbto: doc.dataEmissao ?? '-',
    emitIe: '-',
    emitEndereco: '-',
    destIe: '-',
    destEndereco: '-',
    totais: {
      vBC: '0.00',
      vICMS: '0.00',
      vST: '0.00',
      vProd: fallbackTotal,
      vFrete: '0.00',
      vDesc: '0.00',
      vIPI: '0.00',
      vPIS: '0.00',
      vCOFINS: '0.00',
      vNF: fallbackTotal,
    },
    itens: [],
    infCpl: '',
  }

  try {
    const dom = new DOMParser().parseFromString(xml, 'text/xml')
    if (!dom || !dom.documentElement) return empty

    const emitEl = byLocalName(dom, 'emit')[0]
    const destEl = byLocalName(dom, 'dest')[0]
    const enderEmit = emitEl ? (byLocalName(emitEl, 'enderEmit')[0] ?? emitEl) : undefined
    const enderDest = destEl ? (byLocalName(destEl, 'enderDest')[0] ?? destEl) : undefined
    const icmsTot = byLocalName(dom, 'ICMSTot')[0] ?? byLocalName(dom, 'vPrest')[0] ?? dom

    const detEls = byLocalName(dom, 'det')
    const itens: ParsedItem[] = []
    detEls.forEach((det, idx) => {
      const prod = byLocalName(det, 'prod')[0] ?? det
      itens.push({
        nItem: det.getAttribute('nItem') || String(idx + 1),
        codigo: getText(prod, ['cProd']) ?? String(idx + 1).padStart(3, '0'),
        descricao: getText(prod, ['xProd']) ?? 'Item fiscal',
        ncm: getText(prod, ['NCM']) ?? '-',
        cfop: getText(prod, ['CFOP']) ?? doc.cfop ?? '-',
        un: getText(prod, ['uCom', 'uTrib']) ?? 'UN',
        qtd: getText(prod, ['qCom', 'qTrib']) ?? '1',
        vUnit: getText(prod, ['vUnCom', 'vUnTrib']) ?? fallbackTotal,
        vTotal: getText(prod, ['vProd']) ?? fallbackTotal,
      })
    })

    if (itens.length === 0) {
      // CT-e components (<Comp><xNome>...<vComp>...)
      const compEls = byLocalName(dom, 'Comp')
      compEls.forEach((comp, idx) => {
        const val = getText(comp, ['vComp']) ?? fallbackTotal
        itens.push({
          nItem: String(idx + 1),
          codigo: `CT-${idx + 1}`,
          descricao: getText(comp, ['xNome']) ?? 'Componente do Frete / Transporte',
          ncm: '-',
          cfop: doc.cfop ?? getText(dom, ['CFOP']) ?? '-',
          un: 'SV',
          qtd: '1',
          vUnit: val,
          vTotal: val,
        })
      })
    }

    return {
      isCompleteXml: complete,
      natOp: getText(dom, ['natOp']) ?? empty.natOp,
      tpNF: getText(dom, ['tpNF']) ?? '1',
      protocolo: getText(dom, ['nProt']) ?? '-',
      dhRecbto: getText(dom, ['dhRecbto']) ?? doc.dataEmissao ?? '-',
      emitIe: (emitEl ? getText(emitEl, ['IE']) : getText(dom, ['IE'])) ?? '-',
      emitEndereco: formatAddressFromBlock(enderEmit),
      destIe: (destEl ? getText(destEl, ['IE']) : null) ?? '-',
      destEndereco: formatAddressFromBlock(enderDest),
      totais: {
        vBC: getText(icmsTot, ['vBC']) ?? '0.00',
        vICMS: getText(icmsTot, ['vICMS']) ?? '0.00',
        vST: getText(icmsTot, ['vST']) ?? '0.00',
        vProd: getText(icmsTot, ['vProd', 'vTPrest']) ?? fallbackTotal,
        vFrete: getText(icmsTot, ['vFrete']) ?? '0.00',
        vDesc: getText(icmsTot, ['vDesc']) ?? '0.00',
        vIPI: getText(icmsTot, ['vIPI']) ?? '0.00',
        vPIS: getText(icmsTot, ['vPIS']) ?? '0.00',
        vCOFINS: getText(icmsTot, ['vCOFINS']) ?? '0.00',
        vNF: getText(icmsTot, ['vNF', 'vTPrest', 'vRec', 'vCarga']) ?? fallbackTotal,
      },
      itens,
      infCpl: getText(dom, ['infCpl', 'infAdFisco', 'xObs']) ?? '',
    }
  } catch {
    return empty
  }
}

function getDocTitle(modelo: string): { sigla: string; subtitle: string } {
  switch (modelo) {
    case '55':
      return {
        sigla: 'DANFE',
        subtitle: 'Documento Auxiliar da Nota Fiscal Eletronica (NF-e - Modelo 55)',
      }
    case '65':
      return {
        sigla: 'DANFE NFC-e',
        subtitle: 'Documento Auxiliar da Nota Fiscal de Consumidor Eletronica (NFC-e - Modelo 65)',
      }
    case '57':
      return {
        sigla: 'DACTE',
        subtitle: 'Documento Auxiliar do Conhecimento de Transporte Eletronico (CT-e - Modelo 57)',
      }
    case '67':
      return {
        sigla: 'DACTE OS',
        subtitle: 'Documento Auxiliar do CT-e para Outros Servicos (CT-e OS - Modelo 67)',
      }
    case '58':
      return {
        sigla: 'DAMDFE',
        subtitle:
          'Documento Auxiliar do Manifesto Eletronico de Documentos Fiscais (MDF-e - Modelo 58)',
      }
    default:
      return {
        sigla: 'DANFE / DF-e',
        subtitle: `Documento Auxiliar Fiscal Eletronico (Modelo ${modelo || '55'})`,
      }
  }
}

function truncateText(text: string, font: PDFFont, size: number, maxWidth: number): string {
  const safe = winAnsiSafe(text)
  if (!safe) return ''
  if (font.widthOfTextAtSize(safe, size) <= maxWidth) return safe
  let out = safe
  while (out.length > 1 && font.widthOfTextAtSize(`${out}...`, size) > maxWidth) {
    out = out.slice(0, -1)
  }
  return `${out}...`
}

export async function generateDfePdf(
  doc: DfeDocument,
  xmlContent?: string | null,
): Promise<Uint8Array> {
  const xml = xmlContent && xmlContent.trim().length > 0 ? xmlContent : reconstructDfeXml(doc)
  const details = parseFiscalDetails(doc, xml)
  const titleInfo = getDocTitle(doc.modelo)

  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const fontMono = await pdf.embedFont(StandardFonts.Courier)

  const PAGE_W = 595.28
  const PAGE_H = 841.89
  const M = 24
  const CONTENT_W = PAGE_W - M * 2

  const borderGray = rgb(0.72, 0.76, 0.82)
  const headerBg = rgb(0.95, 0.96, 0.98)
  const darkText = rgb(0.1, 0.12, 0.16)
  const labelColor = rgb(0.38, 0.43, 0.5)
  const accentBlue = rgb(0.09, 0.25, 0.48)

  const drawFieldBox = (
    page: PDFPage,
    x: number,
    yTop: number,
    w: number,
    h: number,
    label: string,
    value: string,
    opts?: { boldValue?: boolean; monoValue?: boolean; highlightBg?: boolean; valueSize?: number },
  ) => {
    const yBottom = yTop - h
    page.drawRectangle({
      x,
      y: yBottom,
      width: w,
      height: h,
      color: opts?.highlightBg ? headerBg : rgb(1, 1, 1),
      borderColor: borderGray,
      borderWidth: 0.7,
    })
    page.drawText(winAnsiSafe(label.toUpperCase()), {
      x: x + 4,
      y: yTop - 8,
      size: 5.8,
      font: fontBold,
      color: labelColor,
    })
    const vFont = opts?.monoValue ? fontMono : opts?.boldValue ? fontBold : font
    const vSize = opts?.valueSize ?? 8.5
    const fitted = truncateText(value || '-', vFont, vSize, w - 8)
    page.drawText(fitted, {
      x: x + 4,
      y: yBottom + 5,
      size: vSize,
      font: vFont,
      color: darkText,
    })
  }

  const drawSectionHeader = (page: PDFPage, yTop: number, title: string): number => {
    const h = 14
    page.drawRectangle({
      x: M,
      y: yTop - h,
      width: CONTENT_W,
      height: h,
      color: accentBlue,
    })
    page.drawText(winAnsiSafe(title.toUpperCase()), {
      x: M + 6,
      y: yTop - 10,
      size: 7,
      font: fontBold,
      color: rgb(1, 1, 1),
    })
    return yTop - h
  }

  const page = pdf.addPage([PAGE_W, PAGE_H])
  let y = PAGE_H - M

  // 1. TOP BANNER / CABEÇALHO DANFE
  const topBoxH = 68
  page.drawRectangle({
    x: M,
    y: y - topBoxH,
    width: CONTENT_W,
    height: topBoxH,
    color: headerBg,
    borderColor: borderGray,
    borderWidth: 1,
  })

  // Coluna esquerda: Sigla DANFE + subtítulo + número/série
  page.drawText(winAnsiSafe(titleInfo.sigla), {
    x: M + 10,
    y: y - 18,
    size: 15,
    font: fontBold,
    color: accentBlue,
  })
  page.drawText(winAnsiSafe(titleInfo.subtitle), {
    x: M + 10,
    y: y - 30,
    size: 7.2,
    font,
    color: labelColor,
  })
  const numText = `No. ${doc.numero ?? '1'}   |   SERIE ${doc.serie ?? '1'}   |   ${details.tpNF === '0' ? '0 - ENTRADA' : '1 - SAIDA'}`
  page.drawText(winAnsiSafe(numText), {
    x: M + 10,
    y: y - 44,
    size: 8.5,
    font: fontBold,
    color: darkText,
  })
  page.drawText(
    winAnsiSafe(`STATUS SEFAZ: ${doc.status}   |   NSU: ${doc.nsu ?? '000000000000000'}`),
    {
      x: M + 10,
      y: y - 57,
      size: 7.2,
      font: fontBold,
      color: doc.status === 'CANCELADO' ? rgb(0.75, 0.12, 0.12) : accentBlue,
    },
  )

  // Coluna direita: Código de barras estilizado + Chave de Acesso 44 dígitos
  const rightX = M + 280
  const rightW = CONTENT_W - 280
  page.drawLine({
    start: { x: rightX, y },
    end: { x: rightX, y: y - topBoxH },
    thickness: 0.8,
    color: borderGray,
  })

  // Desenha barras verticais determinísticas a partir da chave de acesso
  const digits = doc.chaveAcesso.replace(/\D/g, '').padEnd(44, '0')
  let barX = rightX + 10
  const barY = y - 28
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[i] ?? 0)
    const barW = d % 3 === 0 ? 2.2 : d % 2 === 0 ? 1.4 : 0.9
    page.drawRectangle({
      x: barX,
      y: barY,
      width: barW,
      height: 18,
      color: darkText,
    })
    barX += barW + (i % 4 === 3 ? 2.8 : 1.5)
    if (barX > rightX + rightW - 12) break
  }

  page.drawText('CHAVE DE ACESSO (44 DIGITOS)', {
    x: rightX + 10,
    y: y - 39,
    size: 6,
    font: fontBold,
    color: labelColor,
  })
  page.drawText(winAnsiSafe(formatChaveAcesso(doc.chaveAcesso)), {
    x: rightX + 10,
    y: y - 51,
    size: 7.3,
    font: fontMono,
    color: darkText,
  })
  page.drawText('Consulta de autenticidade no portal nacional: www.nfe.fazenda.gov.br', {
    x: rightX + 10,
    y: y - 62,
    size: 6,
    font,
    color: labelColor,
  })

  y -= topBoxH + 4

  // Se for RESUMO (ainda sem XML completo), exibe faixa informativa clara
  if (!details.isCompleteXml || doc.status === 'RESUMO' || doc.status === 'AGUARDANDO_CIENCIA') {
    const bannerH = 26
    page.drawRectangle({
      x: M,
      y: y - bannerH,
      width: CONTENT_W,
      height: bannerH,
      color: rgb(1, 0.97, 0.88),
      borderColor: rgb(0.88, 0.72, 0.25),
      borderWidth: 0.8,
    })
    page.drawText('ESPELHO DE RESUMO FISCAL DF-e (DISTRIBUICAO SEFAZ AN - NFeDistribuicaoDFe)', {
      x: M + 8,
      y: y - 10,
      size: 7.2,
      font: fontBold,
      color: rgb(0.55, 0.35, 0.02),
    })
    page.drawText(
      'Documento coletado em formato de resumo (resNFe). O XML completo com itens detalhados e liberado pela SEFAZ apos Ciencia/Manifestacao.',
      {
        x: M + 8,
        y: y - 21,
        size: 6.5,
        font,
        color: rgb(0.45, 0.3, 0.05),
      },
    )
    y -= bannerH + 4
  }

  // Linha Natureza da Operação / CFOP / Protocolo / Data Emissão
  const rowH = 24
  drawFieldBox(page, M, y, 255, rowH, 'Natureza da Operacao', details.natOp, { boldValue: true })
  drawFieldBox(page, M + 255, y, 65, rowH, 'CFOP Principal', doc.cfop ?? '-', {
    boldValue: true,
    monoValue: true,
  })
  drawFieldBox(page, M + 320, y, 130, rowH, 'Protocolo de Autorizacao', details.protocolo, {
    monoValue: true,
  })
  drawFieldBox(
    page,
    M + 450,
    y,
    CONTENT_W - 450,
    rowH,
    'Data / Hora Emissao',
    formatDateTimeBR(doc.dataEmissao),
    { boldValue: true, valueSize: 7.5 },
  )
  y -= rowH + 6

  // 2. QUADRO EMITENTE
  y = drawSectionHeader(page, y, 'Identificacao do Emitente')
  drawFieldBox(page, M, y, 310, rowH, 'Nome / Razao Social do Emitente', doc.emitenteNome ?? '-', {
    boldValue: true,
  })
  drawFieldBox(
    page,
    M + 310,
    y,
    140,
    rowH,
    'CNPJ / CPF do Emitente',
    formatCnpjCpf(doc.emitenteCnpj),
    { monoValue: true, boldValue: true },
  )
  drawFieldBox(page, M + 450, y, CONTENT_W - 450, rowH, 'Inscricao Estadual', details.emitIe)
  y -= rowH
  drawFieldBox(page, M, y, CONTENT_W, 20, 'Endereco do Emitente', details.emitEndereco, {
    valueSize: 7.8,
  })
  y -= 26

  // 3. QUADRO DESTINATÁRIO E TOMADOR
  y = drawSectionHeader(page, y, 'Destinatario / Adquirente e Tomador')
  drawFieldBox(
    page,
    M,
    y,
    310,
    rowH,
    'Nome / Razao Social do Destinatario',
    doc.destinatarioNome ?? doc.companyName ?? '-',
    { boldValue: true },
  )
  drawFieldBox(
    page,
    M + 310,
    y,
    140,
    rowH,
    'CNPJ / CPF do Destinatario',
    formatCnpjCpf(doc.destinatarioCnpj ?? doc.companyCnpj),
    { monoValue: true, boldValue: true },
  )
  drawFieldBox(page, M + 450, y, CONTENT_W - 450, rowH, 'Inscricao Estadual Dest.', details.destIe)
  y -= rowH

  drawFieldBox(
    page,
    M,
    y,
    310,
    rowH,
    'Nome / Razao Social do Tomador',
    doc.tomadorNome ?? doc.destinatarioNome ?? doc.companyName ?? '-',
  )
  drawFieldBox(
    page,
    M + 310,
    y,
    140,
    rowH,
    'CNPJ / CPF do Tomador',
    formatCnpjCpf(doc.tomadorCnpj ?? doc.destinatarioCnpj ?? doc.companyCnpj),
    { monoValue: true },
  )
  drawFieldBox(
    page,
    M + 450,
    y,
    CONTENT_W - 450,
    rowH,
    'Modelo / Tipo Fiscal',
    `${doc.tipo} (Mod. ${doc.modelo})`,
    { boldValue: true },
  )
  y -= rowH + 6

  // 4. QUADRO CÁLCULO DO IMPOSTO / TOTAIS
  y = drawSectionHeader(page, y, 'Calculo do Imposto / Totais do Documento Fiscal')
  const colW = CONTENT_W / 5
  drawFieldBox(
    page,
    M,
    y,
    colW,
    rowH,
    'Base de Calculo ICMS',
    formatCurrencyBRL(details.totais.vBC),
  )
  drawFieldBox(
    page,
    M + colW,
    y,
    colW,
    rowH,
    'Valor do ICMS',
    formatCurrencyBRL(details.totais.vICMS),
  )
  drawFieldBox(
    page,
    M + colW * 2,
    y,
    colW,
    rowH,
    'Valor ICMS ST',
    formatCurrencyBRL(details.totais.vST),
  )
  drawFieldBox(
    page,
    M + colW * 3,
    y,
    colW,
    rowH,
    'Valor do Frete',
    formatCurrencyBRL(details.totais.vFrete),
  )
  drawFieldBox(
    page,
    M + colW * 4,
    y,
    colW,
    rowH,
    'Valor Total dos Produtos',
    formatCurrencyBRL(details.totais.vProd),
    { boldValue: true },
  )
  y -= rowH

  drawFieldBox(page, M, y, colW, rowH, 'Valor do Desconto', formatCurrencyBRL(details.totais.vDesc))
  drawFieldBox(
    page,
    M + colW,
    y,
    colW,
    rowH,
    'Valor do IPI',
    formatCurrencyBRL(details.totais.vIPI),
  )
  drawFieldBox(
    page,
    M + colW * 2,
    y,
    colW,
    rowH,
    'Valor do PIS',
    formatCurrencyBRL(details.totais.vPIS),
  )
  drawFieldBox(
    page,
    M + colW * 3,
    y,
    colW,
    rowH,
    'Valor da COFINS',
    formatCurrencyBRL(details.totais.vCOFINS),
  )
  drawFieldBox(
    page,
    M + colW * 4,
    y,
    colW,
    rowH,
    'VALOR TOTAL DA NOTA',
    formatCurrencyBRL(doc.valorTotal ?? details.totais.vNF),
    { boldValue: true, highlightBg: true, valueSize: 9.5 },
  )
  y -= rowH + 6

  // 5. QUADRO DADOS DOS PRODUTOS / SERVIÇOS
  y = drawSectionHeader(page, y, 'Dados dos Produtos / Servicos / Itens do Documento')

  const cols = [
    { label: 'ITEM', w: 28 },
    { label: 'CODIGO', w: 54 },
    { label: 'DESCRICAO DO PRODUTO / SERVICO', w: 205 },
    { label: 'NCM', w: 48 },
    { label: 'CFOP', w: 36 },
    { label: 'UN', w: 26 },
    { label: 'QTD', w: 45 },
    { label: 'V. UNIT', w: 52 },
    { label: 'V. TOTAL', w: CONTENT_W - (28 + 54 + 205 + 48 + 36 + 26 + 45 + 52) },
  ]

  const thH = 14
  page.drawRectangle({
    x: M,
    y: y - thH,
    width: CONTENT_W,
    height: thH,
    color: headerBg,
    borderColor: borderGray,
    borderWidth: 0.7,
  })
  let cx = M
  for (const c of cols) {
    page.drawText(c.label, {
      x: cx + 3,
      y: y - 10,
      size: 6,
      font: fontBold,
      color: labelColor,
    })
    cx += c.w
  }
  y -= thH

  const itemsToRender: ParsedItem[] =
    details.itens.length > 0
      ? details.itens
      : [
          {
            nItem: '1',
            codigo: 'RESUMO',
            descricao: details.isCompleteXml
              ? details.natOp
              : 'Resumo fiscal distribuido pela SEFAZ (aguardando download do XML completo para detalhamento dos itens)',
            ncm: '-',
            cfop: doc.cfop ?? '-',
            un: 'UN',
            qtd: '1',
            vUnit: doc.valorTotal ?? '0.00',
            vTotal: doc.valorTotal ?? '0.00',
          },
        ]

  const itemRowH = 16
  for (const item of itemsToRender.slice(0, 18)) {
    if (y - itemRowH < M + 75) break
    page.drawRectangle({
      x: M,
      y: y - itemRowH,
      width: CONTENT_W,
      height: itemRowH,
      color: rgb(1, 1, 1),
      borderColor: borderGray,
      borderWidth: 0.5,
    })
    const values = [
      item.nItem,
      item.codigo,
      item.descricao,
      item.ncm,
      item.cfop,
      item.un,
      item.qtd,
      formatCurrencyBRL(item.vUnit),
      formatCurrencyBRL(item.vTotal),
    ]
    let ix = M
    cols.forEach((c, idx) => {
      const txt = truncateText(values[idx] ?? '-', font, 7.2, c.w - 6)
      page.drawText(txt, {
        x: ix + 3,
        y: y - 11,
        size: 7.2,
        font: idx === 8 ? fontBold : font,
        color: darkText,
      })
      ix += c.w
    })
    y -= itemRowH
  }

  y -= 8

  // 6. RODAPÉ / DADOS ADICIONAIS E AUDITORIA
  const footerY = Math.max(M + 62, Math.min(y, M + 110))
  drawSectionHeader(page, footerY, 'Dados Adicionais / Rastreabilidade e Integridade ICP-Brasil')
  const infoBoxH = 44
  page.drawRectangle({
    x: M,
    y: footerY - 14 - infoBoxH,
    width: CONTENT_W,
    height: infoBoxH,
    color: rgb(0.99, 0.99, 1),
    borderColor: borderGray,
    borderWidth: 0.7,
  })

  const obsLine = details.infCpl
    ? `Informacoes Complementares: ${details.infCpl}`
    : `Empresa vinculada: ${doc.companyName ?? doc.destinatarioNome ?? '-'} (${formatCnpjCpf(doc.companyCnpj ?? doc.destinatarioCnpj)})`
  page.drawText(truncateText(obsLine, font, 7, CONTENT_W - 12), {
    x: M + 6,
    y: footerY - 26,
    size: 7,
    font,
    color: darkText,
  })
  page.drawText(
    winAnsiSafe(
      `SHA-256 XML: ${doc.xmlHash ?? 'calculado sob demanda'}   |   Arquivo: ${doc.xmlPath ?? `${doc.chaveAcesso}.xml`}`,
    ),
    {
      x: M + 6,
      y: footerY - 39,
      size: 6.5,
      font: fontMono,
      color: labelColor,
    },
  )
  page.drawText(
    winAnsiSafe(
      `Gerado pelo modulo Central de Notas Fiscais (DF-e) em ${formatDateTimeBR(new Date().toISOString())}`,
    ),
    {
      x: M + 6,
      y: footerY - 51,
      size: 6.5,
      font,
      color: labelColor,
    },
  )

  return pdf.save()
}
