import { DOMParser } from '@xmldom/xmldom'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont } from 'pdf-lib'
import type { DfeDocument } from './repositories/dfe-documents'
import { isCompleteDfeXml } from './dfe-storage'
import { assertSafeXml } from './dfe-xml-security'

/**
 * Layout oficial do DANFE (MOC Anexo II) + NT 2026.010 (Reforma Tributária):
 * - DANFE modelo 55 em retrato A4, campos oficiais (emitente, destinatário,
 *   produtos/serviços, totais ICMS/IPI, transportador, cobrança, informações
 *   complementares, reservado ao fisco);
 * - código de barras CODE-128C real da chave (bwip-js, altura ≥ 0,8cm) e chave
 *   em 11 blocos de 4 dígitos;
 * - NT 2026.010: CRT no emitente, bloco "Total do IBS/CBS/IS" e campos IBS/CBS/IS
 *   por item SOMENTE quando presentes no XML (vedado inventar informação);
 * - DACTE (57/67) e DAMDFE (58) em quadros oficiais simplificados;
 * - PDF marcado com Producer = marcador de versão do layout (o worker regera
 *   os PDFs arquivados quando o marcador muda).
 */
export const DFE_PDF_LAYOUT_PRODUCER = 'AurumBit DANFE Layout v3 (NT 2026.010)'

export async function pdfLayoutIsCurrent(bytes: Uint8Array): Promise<boolean> {
  try {
    // updateMetadata:false é obrigatório: o load() padrão do pdf-lib
    // sobrescreve Creator/Producer em memória com "pdf-lib (...)" e a
    // comparação nunca casaria (worker regeraria todo PDF em toda ronda).
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
    return pdf.getProducer() === DFE_PDF_LAYOUT_PRODUCER
  } catch {
    return false
  }
}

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
    .replace(/"/g, '&amp;quot;')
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

/**
 * Número fiscal em qualquer representação:
 * - XML SEFAZ usa ponto decimal ("9000.00", qtd "2.0000") → ponto é decimal.
 * - pt-BR formatado usa vírgula decimal e ponto de milhar ("9.000,00").
 * A versão anterior removia TODOS os pontos ("9000.00" → 900000), inflando
 * valores do DANFE em 100×.
 */
export function parseFiscalNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const raw = String(value)
    .replace(/R\$\s*/g, '')
    .trim()
  if (!raw) return null
  const normalized = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw
  const num = Number(normalized)
  return Number.isFinite(num) ? num : null
}

export function formatCurrencyBRL(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'R$ 0,00'
  const num = parseFiscalNumber(value)
  if (num === null) return String(value)
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(num)
}

/** Número monetário sem símbolo — formato das células/totais do DANFE. */
export function formatMoneyPlain(value: string | null | undefined): string {
  const num = parseFiscalNumber(value)
  if (num === null) return '-'
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num)
}

export function formatDateTimeBR(iso: string | null | undefined): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatDateBR(iso: string | null | undefined): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`
}

function formatMoney(value: string | null | undefined): string {
  // Células do DANFE levam o valor puro (sem "R$"), como no layout oficial.
  return formatMoneyPlain(value)
}

function formatQty(value: string | null | undefined): string {
  const num = parseFiscalNumber(value)
  if (num === null) return '-'
  // Sem zeros à direita: "2.0000" (XML) vira "2"; "1.2345" → "1,2345".
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  }).format(num)
}

function formatPercent(value: string | null | undefined): string {
  const num = parseFiscalNumber(value)
  if (num === null) return '-'
  return `${new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(num)}%`
}

/**
 * Reconstrução em memória SOMENTE no formato resumo (resNFe) a partir dos dados
 * já coletados. Nunca fabrica um XML completo: o DANFE oficial exige o XML real
 * autorizado (a completude é garantida pela coleta — ciência + consulta por chave).
 */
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
  const dhEmi = doc.dataEmissao ?? (raw.dhEmi as string) ?? new Date().toISOString()
  const vNF = doc.valorTotal ?? (raw.vNF as string) ?? '0.00'
  const nProt = (raw.nProt as string) ?? ''
  const cSit = doc.status === 'CANCELADO' ? '3' : doc.status === 'DENEGADO' ? '2' : '1'
  const tpNF =
    (raw.tpNF as string) ?? (doc.direcao === 'ENTRADA' || doc.direcao === 'AMBAS' ? '0' : '1')

  return `<?xml version="1.0" encoding="UTF-8"?>
<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <chNFe>${escapeXml(ch)}</chNFe>
  <CNPJ>${escapeXml(emitCnpj)}</CNPJ>
  <xNome>${escapeXml(emitNome)}</xNome>
  <dhEmi>${escapeXml(dhEmi)}</dhEmi>
  <tpNF>${escapeXml(tpNF)}</tpNF>
  <vNF>${escapeXml(vNF)}</vNF>
  ${nProt ? `<nProt>${escapeXml(nProt)}</nProt>` : ''}
  <cSitNFe>${escapeXml(cSit)}</cSitNFe>
</resNFe>`
}

// ---------------------------------------------------------------------------
// Parsing fiscal (campos do XML autorizado — nada é inventado)
// ---------------------------------------------------------------------------

interface PartyInfo {
  nome: string
  cnpj: string
  ie: string
  iest: string
  crt: string
  endereco: string
  email: string
}

export interface ParsedItem {
  nItem: string
  codigo: string
  descricao: string
  ncm: string
  cst: string
  cfop: string
  un: string
  qtd: string
  vUnit: string
  vTotal: string
  vBC: string
  vICMS: string
  pICMS: string
  vIPI: string
  pIpi: string | null
  // PIS/COFINS
  cstPis: string | null
  vBCPis: string | null
  pPis: string | null
  vPis: string | null
  cstCofins: string | null
  vBCCofins: string | null
  pCofins: string | null
  vCofins: string | null
  // ICMS-ST/FCP/desoneração
  vBCST: string | null
  pICMSST: string | null
  vICMSST: string | null
  vFCP: string | null
  vICMSDeson: string | null
  // ISS (serviços)
  cstIss: string | null
  vBCIss: string | null
  pIss: string | null
  vIss: string | null
  cMunFG: string | null
  cListServ: string | null
  // IBS/CBS/IS (NT 2025.002) — null quando ausentes no XML
  cClassTrib: string | null
  bcIbsCbs: string | null
  aliqIbsUf: string | null
  vIbsUf: string | null
  aliqIbsMun: string | null
  vIbsMun: string | null
  aliqCbs: string | null
  vCbs: string | null
  bcIs: string | null
  aliqIs: string | null
  vIs: string | null
}

interface IbsTotais {
  vBCIBSCBS: string | null
  vCBS: string | null
  vIBSUF: string | null
  vIBSMun: string | null
  vIS: string | null
  vIBSMono: string | null
  vCBSMono: string | null
  vIBSMonoReten: string | null
  vCBSMonoReten: string | null
}

export interface ParsedFiscalDetails {
  isCompleteXml: boolean
  natOp: string
  tpNF: string
  /** Número/série/emissão/CFOP do grupo <ide> do XML (preferidos aos do banco). */
  numeroIde: string | null
  serieIde: string | null
  dhEmiIde: string | null
  cfopIde: string | null
  dhSaiEnt: string | null
  protocolo: string
  dhRecbto: string
  cStatProt: string
  xMotivoProt: string
  emitente: PartyInfo
  destinatario: PartyInfo
  remetente: PartyInfo | null
  expedidor: PartyInfo | null
  recebedor: PartyInfo | null
  totais: Record<string, string>
  totaisIbs: IbsTotais | null
  transp: {
    modFrete: string
    nome: string
    ie: string
    cnpj: string
    endereco: string
    munUf: string
    placa: string
    ufVeic: string
    qVol: string
    esp: string
    marca: string
    nVol: string
    pesoL: string
    pesoB: string
  } | null
  cobr: {
    nFat: string
    vOrig: string
    vDesc: string
    vLiq: string
    dups: Array<{ nDup: string; dVenc: string; vDup: string }>
  } | null
  itens: ParsedItem[]
  docsVinculados: string[]
  infCpl: string
}

function allElements(root: XmlDocument | XmlElement): XmlElement[] {
  const list = root.getElementsByTagName('*')
  const out: XmlElement[] = []
  for (let i = 0; i < list.length; i++) {
    const el = list.item(i)
    if (el) out.push(el)
  }
  return out
}

function byLocalName(root: XmlDocument | XmlElement, name: string): XmlElement[] {
  const target = name.toLowerCase()
  return allElements(root).filter((el) => {
    const ln = (el.localName || el.nodeName.split(':').pop() || '').toLowerCase()
    return ln === target
  })
}

function getText(root: XmlDocument | XmlElement, names: string[]): string | null {
  for (const name of names) {
    const els = byLocalName(root, name)
    if (els.length) {
      const v = els[0]?.textContent?.trim()
      if (v) return v
    }
  }
  return null
}

function formatAddressFromBlock(block: XmlElement | undefined): string {
  if (!block) return '-'
  const xLgr = getText(block, ['xLgr'])
  const nro = getText(block, ['nro'])
  const xCpl = getText(block, ['xCpl'])
  const xBairro = getText(block, ['xBairro'])
  const xMun = getText(block, ['xMun'])
  const uf = getText(block, ['UF'])
  const cep = getText(block, ['CEP'])
  const parts: string[] = []
  if (xLgr) parts.push(`${nro ? `${xLgr}, ${nro}` : xLgr}${xCpl ? ` - ${xCpl}` : ''}`)
  if (xBairro) parts.push(xBairro)
  if (xMun || uf) parts.push([xMun, uf].filter(Boolean).join('/'))
  if (cep) parts.push(`CEP ${cep}`)
  return parts.length > 0 ? parts.join(' - ') : '-'
}

function partyFromBlock(doc: XmlDocument, blockNames: string[]): PartyInfo {
  const empty: PartyInfo = {
    nome: '-',
    cnpj: '-',
    ie: '-',
    iest: '-',
    crt: '-',
    endereco: '-',
    email: '-',
  }
  for (const bName of blockNames) {
    const blocks = byLocalName(doc, bName)
    for (const block of blocks) {
      const nome = getText(block, ['xNome', 'xFant'])
      const cnpj = getText(block, ['CNPJ', 'CPF'])
      if (!nome && !cnpj) continue
      const ender =
        byLocalName(block, 'enderEmit')[0] ?? byLocalName(block, 'enderDest')[0] ?? block
      return {
        nome: nome ?? '-',
        cnpj: formatCnpjCpf(cnpj),
        ie: getText(block, ['IE']) ?? '-',
        iest: getText(block, ['IEST']) ?? '-',
        crt: getText(block, ['CRT']) ?? '-',
        endereco: formatAddressFromBlock(ender),
        email: getText(block, ['email']) ?? '-',
      }
    }
  }
  return empty
}

function emptyParty(doc: DfeDocument, role: 'emitente' | 'destinatario'): PartyInfo {
  if (role === 'emitente') {
    return {
      nome: doc.emitenteNome ?? '-',
      cnpj: formatCnpjCpf(doc.emitenteCnpj),
      ie: '-',
      iest: '-',
      crt: '-',
      endereco: '-',
      email: '-',
    }
  }
  return {
    nome: doc.destinatarioNome ?? doc.companyName ?? '-',
    cnpj: formatCnpjCpf(doc.destinatarioCnpj ?? doc.companyCnpj),
    ie: '-',
    iest: '-',
    crt: '-',
    endereco: '-',
    email: '-',
  }
}

export function parseFiscalDetails(doc: DfeDocument, xml: string): ParsedFiscalDetails {
  const complete = isCompleteDfeXml(xml)
  const fallbackTotal = doc.valorTotal ?? '0.00'
  const empty: ParsedFiscalDetails = {
    isCompleteXml: complete,
    natOp: complete ? '-' : 'RESUMO DISTRIBUIDO PELA SEFAZ (DistDFe) - AGUARDANDO XML COMPLETO',
    tpNF: '1',
    numeroIde: null,
    serieIde: null,
    dhEmiIde: null,
    cfopIde: null,
    dhSaiEnt: null,
    protocolo: '-',
    dhRecbto: doc.dataEmissao ?? '-',
    cStatProt: '',
    xMotivoProt: '',
    emitente: emptyParty(doc, 'emitente'),
    destinatario: emptyParty(doc, 'destinatario'),
    remetente: null,
    expedidor: null,
    recebedor: null,
    totais: {
      vBC: '',
      vICMS: '',
      vBCST: '',
      vST: '',
      vFCP: '',
      vFCPST: '',
      vProd: fallbackTotal,
      vFrete: '',
      vSeg: '',
      vDesc: '',
      vII: '',
      vIPI: '',
      vPIS: '',
      vCOFINS: '',
      vOutro: '',
      vNF: fallbackTotal,
      vICMSUFDest: '',
      vFCPUFDest: '',
      vBCFCP: '',
      vTPrest: '',
      vRec: '',
    },
    totaisIbs: null,
    transp: null,
    cobr: null,
    itens: [],
    docsVinculados: [],
    infCpl: '',
  }

  try {
    // DOCTYPE/ENTITY nunca chegam ao parser (billion laughs).
    if (!assertSafeXml(xml).ok) return empty
    const dom = new DOMParser().parseFromString(xml, 'text/xml')
    if (!dom || !dom.documentElement) return empty

    const emitente = partyFromBlock(dom, ['emit'])
    const destinatario = partyFromBlock(dom, ['dest'])
    const remetenteRaw = partyFromBlock(dom, ['rem'])
    const expedidorRaw = partyFromBlock(dom, ['exped'])
    const recebedorRaw = partyFromBlock(dom, ['receb'])

    const icmsTotEl = byLocalName(dom, 'ICMSTot')[0]
    const totalEl = byLocalName(dom, 'total')[0] ?? icmsTotEl ?? dom
    const pickTot = (names: string[], fallback: string) =>
      getText(totalEl, names) ?? getText(icmsTotEl ?? dom, names) ?? fallback
    const totais: Record<string, string> = {
      // Ausente no XML → '' (renderizado '-'), nunca inventar 0,00.
      vBC: pickTot(['vBC'], ''),
      vICMS: pickTot(['vICMS'], ''),
      vBCST: pickTot(['vBCST'], ''),
      vST: pickTot(['vST'], ''),
      vFCP: pickTot(['vFCP'], ''),
      vFCPST: pickTot(['vFCPST'], ''),
      vProd: pickTot(['vProd', 'vTPrest'], fallbackTotal),
      vFrete: pickTot(['vFrete'], ''),
      vSeg: pickTot(['vSeg'], ''),
      vDesc: pickTot(['vDesc'], ''),
      vII: pickTot(['vII'], ''),
      vIPI: pickTot(['vIPI'], ''),
      vPIS: pickTot(['vPIS'], ''),
      vCOFINS: pickTot(['vCOFINS'], ''),
      vOutro: pickTot(['vOutro'], ''),
      vNF: pickTot(['vNF', 'vTPrest', 'vRec', 'vCarga'], fallbackTotal),
      vICMSUFDest: getText(totalEl, ['vICMSUFDest']) ?? '',
      vFCPUFDest: getText(totalEl, ['vFCPUFDest']) ?? '',
      vBCFCP: getText(totalEl, ['vBCFCP']) ?? '',
      vTPrest: getText(dom, ['vTPrest']) ?? '',
      vRec: getText(dom, ['vRec']) ?? '',
    }

    // Totais IBS/CBS/IS (NT 2025.002 / NT 2026.010) — apenas quando o grupo existe
    const ibsTotEl = byLocalName(dom, 'IBSCBSTot')[0]
    const totaisIbs: IbsTotais | null = ibsTotEl
      ? {
          vBCIBSCBS: getText(ibsTotEl, ['vBCIBSCBS']),
          vCBS: getText(ibsTotEl, ['vCBS']),
          vIBSUF: getText(ibsTotEl, ['vIBSUF']),
          vIBSMun: getText(ibsTotEl, ['vIBSMun']),
          vIS: getText(ibsTotEl, ['vIS']),
          vIBSMono: getText(ibsTotEl, ['vIBSMono']),
          vCBSMono: getText(ibsTotEl, ['vCBSMono']),
          vIBSMonoReten: getText(ibsTotEl, ['vIBSMonoReten']),
          vCBSMonoReten: getText(ibsTotEl, ['vCBSMonoReten']),
        }
      : null

    const detEls = byLocalName(dom, 'det')
    const itens: ParsedItem[] = []
    detEls.forEach((det, idx) => {
      const prod = byLocalName(det, 'prod')[0] ?? det
      const icmsEl = byLocalName(det, 'ICMS')[0]
      const ipiEl = byLocalName(det, 'IPI')[0]
      const ibsEl = byLocalName(det, 'IBSCBS')[0]
      const isEl = byLocalName(det, 'IS')[0]
      const pisEl = byLocalName(det, 'PIS')[0]
      const cofinsEl = byLocalName(det, 'COFINS')[0]
      const issEl = byLocalName(det, 'ISSQN')[0] ?? byLocalName(det, 'ISS')[0]
      const gIbsUf = ibsEl ? byLocalName(ibsEl, 'gIBSUF')[0] : undefined
      const gIbsMun = ibsEl ? byLocalName(ibsEl, 'gIBSMun')[0] : undefined
      const gCbs = ibsEl ? byLocalName(ibsEl, 'gCBS')[0] : undefined
      const aliqEfet = (scope: XmlElement | undefined, names: string[]) =>
        scope ? getText(scope, ['pAliqEfet', ...names]) : null
      itens.push({
        nItem: det.getAttribute('nItem') || String(idx + 1),
        codigo: getText(prod, ['cProd']) ?? String(idx + 1).padStart(3, '0'),
        descricao: getText(prod, ['xProd']) ?? 'Item fiscal',
        ncm: getText(prod, ['NCM']) ?? '-',
        cst: icmsEl ? (getText(icmsEl, ['CST', 'CSOSN']) ?? '-') : '-',
        cfop: getText(prod, ['CFOP']) ?? doc.cfop ?? '-',
        un: getText(prod, ['uTrib', 'uCom']) ?? 'UN',
        qtd: getText(prod, ['qTrib', 'qCom']) ?? '1',
        vUnit: getText(prod, ['vUnTrib', 'vUnCom']) ?? '',
        vTotal: getText(prod, ['vProd', 'vItemFrete']) ?? '',
        vBC: icmsEl ? (getText(icmsEl, ['vBC']) ?? '') : '',
        vICMS: icmsEl ? (getText(icmsEl, ['vICMS']) ?? '') : '',
        // pRedBC é redução de base — nunca exibir como se fosse alíquota.
        pICMS: icmsEl ? (getText(icmsEl, ['pICMS']) ?? '-') : '-',
        vIPI: ipiEl ? (getText(ipiEl, ['vIPI']) ?? '') : '',
        pIpi: ipiEl ? getText(ipiEl, ['pIPI']) : null,
        cstPis: pisEl ? (getText(pisEl, ['CST']) ?? null) : null,
        vBCPis: pisEl ? (getText(pisEl, ['vBC']) ?? null) : null,
        pPis: pisEl ? (getText(pisEl, ['pPIS']) ?? null) : null,
        vPis: pisEl ? (getText(pisEl, ['vPIS']) ?? null) : null,
        cstCofins: cofinsEl ? (getText(cofinsEl, ['CST']) ?? null) : null,
        vBCCofins: cofinsEl ? (getText(cofinsEl, ['vBC']) ?? null) : null,
        pCofins: cofinsEl ? (getText(cofinsEl, ['pCOFINS']) ?? null) : null,
        vCofins: cofinsEl ? (getText(cofinsEl, ['vCOFINS']) ?? null) : null,
        vBCST: icmsEl ? (getText(icmsEl, ['vBCST']) ?? null) : null,
        pICMSST: icmsEl ? (getText(icmsEl, ['pICMSST']) ?? null) : null,
        vICMSST: icmsEl ? (getText(icmsEl, ['vICMSST']) ?? null) : null,
        vFCP: icmsEl ? (getText(icmsEl, ['vFCP']) ?? null) : null,
        vICMSDeson: icmsEl ? (getText(icmsEl, ['vICMSDeson']) ?? null) : null,
        cstIss: issEl ? (getText(issEl, ['CST', 'indISS']) ?? null) : null,
        vBCIss: issEl ? (getText(issEl, ['vBC']) ?? null) : null,
        pIss: issEl ? (getText(issEl, ['pAliq', 'pISS']) ?? null) : null,
        vIss: issEl ? (getText(issEl, ['vISSQN', 'vISS']) ?? null) : null,
        cMunFG: issEl ? (getText(issEl, ['cMunFG', 'cLocIncid']) ?? null) : null,
        cListServ: issEl ? (getText(issEl, ['cListServ']) ?? null) : null,
        cClassTrib: ibsEl ? getText(ibsEl, ['cClassTrib']) : null,
        bcIbsCbs: ibsEl ? getText(ibsEl, ['vBC']) : null,
        aliqIbsUf: aliqEfet(gIbsUf, ['pIBSUF']),
        vIbsUf: gIbsUf ? getText(gIbsUf, ['vIBSUF']) : null,
        aliqIbsMun: aliqEfet(gIbsMun, ['pIBSMun']),
        vIbsMun: gIbsMun ? getText(gIbsMun, ['vIBSMun']) : null,
        aliqCbs: aliqEfet(gCbs, ['pCBS']),
        vCbs: gCbs ? getText(gCbs, ['vCBS']) : null,
        bcIs: isEl ? getText(isEl, ['vBCIS']) : null,
        aliqIs: isEl ? getText(isEl, ['pIS']) : null,
        vIs: isEl ? getText(isEl, ['vIS']) : null,
      })
    })
    if (itens.length === 0) {
      byLocalName(dom, 'Comp').forEach((comp, idx) => {
        const val = getText(comp, ['vComp']) ?? fallbackTotal
        itens.push({
          nItem: String(idx + 1),
          codigo: `CT-${idx + 1}`,
          descricao: getText(comp, ['xNome']) ?? 'Componente do Frete / Transporte',
          ncm: '-',
          cst: '-',
          cfop: doc.cfop ?? getText(dom, ['CFOP']) ?? '-',
          un: 'SV',
          qtd: '1',
          vUnit: val,
          vTotal: val,
          vBC: '',
          vICMS: '',
          pICMS: '-',
          vIPI: '',
          pIpi: null,
          cstPis: null,
          vBCPis: null,
          pPis: null,
          vPis: null,
          cstCofins: null,
          vBCCofins: null,
          pCofins: null,
          vCofins: null,
          vBCST: null,
          pICMSST: null,
          vICMSST: null,
          vFCP: null,
          vICMSDeson: null,
          cstIss: null,
          vBCIss: null,
          pIss: null,
          vIss: null,
          cMunFG: null,
          cListServ: null,
          cClassTrib: null,
          bcIbsCbs: null,
          aliqIbsUf: null,
          vIbsUf: null,
          aliqIbsMun: null,
          vIbsMun: null,
          aliqCbs: null,
          vCbs: null,
          bcIs: null,
          aliqIs: null,
          vIs: null,
        })
      })
    }

    const transpEl = byLocalName(dom, 'transp')[0]
    let transp: ParsedFiscalDetails['transp'] = null
    if (transpEl) {
      const transporta = byLocalName(transpEl, 'transporta')[0]
      const veic = byLocalName(transpEl, 'veicTransp')[0]
      const vol = byLocalName(transpEl, 'vol')[0]
      transp = {
        modFrete: getText(transpEl, ['modFrete']) ?? '-',
        nome: transporta ? (getText(transporta, ['xNome']) ?? '-') : '-',
        ie: transporta ? (getText(transporta, ['IE']) ?? '-') : '-',
        cnpj: transporta ? formatCnpjCpf(getText(transporta, ['CNPJ', 'CPF'])) : '-',
        endereco: transporta ? (getText(transporta, ['xEnder']) ?? '-') : '-',
        munUf: transporta
          ? [getText(transporta, ['xMun']), getText(transporta, ['UF'])].filter(Boolean).join('/')
          : '-',
        placa: veic ? (getText(veic, ['placa']) ?? '-') : '-',
        ufVeic: veic ? (getText(veic, ['UF']) ?? '-') : '-',
        qVol: vol ? (getText(vol, ['qVol']) ?? '-') : '-',
        esp: vol ? (getText(vol, ['esp']) ?? '-') : '-',
        marca: vol ? (getText(vol, ['marca']) ?? '-') : '-',
        nVol: vol ? (getText(vol, ['nVol']) ?? '-') : '-',
        pesoL: vol ? (getText(vol, ['pesoL']) ?? '-') : '-',
        pesoB: vol ? (getText(vol, ['pesoB']) ?? '-') : '-',
      }
    }

    const cobrEl = byLocalName(dom, 'cobr')[0]
    let cobr: ParsedFiscalDetails['cobr'] = null
    if (cobrEl) {
      const fat = byLocalName(cobrEl, 'fat')[0]
      cobr = {
        nFat: fat ? (getText(fat, ['nFat']) ?? '-') : '-',
        vOrig: fat ? (getText(fat, ['vOrig']) ?? '-') : '-',
        vDesc: fat ? (getText(fat, ['vDesc']) ?? '-') : '-',
        vLiq: fat ? (getText(fat, ['vLiq']) ?? '-') : '-',
        dups: byLocalName(cobrEl, 'dup').map((dup) => ({
          nDup: getText(dup, ['nDup']) ?? '-',
          dVenc: getText(dup, ['dVenc']) ?? '-',
          vDup: getText(dup, ['vDup']) ?? '-',
        })),
      }
    }

    const infAdic = byLocalName(dom, 'infAdic')[0]
    const obsParts = [
      infAdic ? getText(infAdic, ['infCpl']) : null,
      ...byLocalName(dom, 'obsFisco').map((o) => getText(o, ['xTexto'])),
      ...byLocalName(dom, 'obsCont').map((o) => getText(o, ['xTexto'])),
    ].filter(Boolean) as string[]

    const docsVinculados = [
      ...byLocalName(dom, 'chCTe').map((e) => e.textContent?.trim() ?? ''),
      ...byLocalName(dom, 'chNFe').map((e) => e.textContent?.trim() ?? ''),
    ].filter(Boolean)

    const has = (p: PartyInfo | null) => p && p.nome !== '-'
    const ideEl = byLocalName(dom, 'ide')[0] ?? dom
    return {
      isCompleteXml: complete,
      natOp: getText(dom, ['natOp']) ?? empty.natOp,
      tpNF: getText(dom, ['tpNF']) ?? '1',
      numeroIde: getText(ideEl, ['nNF', 'nCT', 'nMDF']),
      serieIde: getText(ideEl, ['serie']),
      dhEmiIde: getText(ideEl, ['dhEmi', 'dEmi']),
      cfopIde: getText(ideEl, ['CFOP']) ?? getText(dom, ['CFOP']),
      dhSaiEnt: getText(dom, ['dhSaiEnt']),
      protocolo: getText(dom, ['nProt']) ?? '-',
      dhRecbto: getText(dom, ['dhRecbto']) ?? doc.dataEmissao ?? '-',
      cStatProt: getText(dom, ['cStat']) ?? '',
      xMotivoProt: getText(dom, ['xMotivo']) ?? '',
      emitente: emitente.nome !== '-' || emitente.cnpj !== '-' ? emitente : empty.emitente,
      destinatario:
        destinatario.nome !== '-' || destinatario.cnpj !== '-' ? destinatario : empty.destinatario,
      remetente: has(remetenteRaw) ? remetenteRaw : null,
      expedidor: has(expedidorRaw) ? expedidorRaw : null,
      recebedor: has(recebedorRaw) ? recebedorRaw : null,
      totais,
      totaisIbs,
      transp,
      cobr,
      itens,
      docsVinculados,
      infCpl: obsParts.join(' '),
    }
  } catch {
    return empty
  }
}

// ---------------------------------------------------------------------------
// Layout engine
// ---------------------------------------------------------------------------

const PAGE_W = 595.28
const PAGE_H = 841.89
const MARGIN = 18
const CONTENT_W = PAGE_W - MARGIN * 2

/** Métricas exported para teste de regressão do layout (soma das colunas). */
export const DFE_PDF_GEOMETRY = {
  pageWidth: PAGE_W,
  pageHeight: PAGE_H,
  margin: MARGIN,
  contentWidth: CONTENT_W,
} as const

/**
 * Colunas da grade de itens do DANFE — as larguras somam EXATAMENTE
 * CONTENT_W (a versão anterior somava 646pt e clipava as últimas colunas).
 * A descrição absorve a diferença para a soma fechar parametrizada.
 */
export const DFE_ITEM_COLS: Array<{
  key: string
  label: string
  w: number
  align: 'left' | 'center' | 'right'
}> = (() => {
  const fixed: Array<{
    key: string
    label: string
    w: number
    align: 'left' | 'center' | 'right'
  }> = [
    { key: 'codigo', label: 'CÓD. PRODUTO', w: 40, align: 'left' },
    { key: 'ncm', label: 'NCM/SH', w: 36, align: 'center' },
    { key: 'cst', label: 'CST', w: 22, align: 'center' },
    { key: 'cfop', label: 'CFOP', w: 25, align: 'center' },
    { key: 'un', label: 'UNID.', w: 22, align: 'center' },
    { key: 'qtd', label: 'QTD.', w: 36, align: 'right' },
    { key: 'vUnit', label: 'VL. UNIT.', w: 46, align: 'right' },
    { key: 'vTotal', label: 'VL. TOTAL', w: 46, align: 'right' },
    { key: 'vBC', label: 'BC ICMS', w: 42, align: 'right' },
    { key: 'vICMS', label: 'VL. ICMS', w: 40, align: 'right' },
    { key: 'vIPI', label: 'VL. IPI', w: 34, align: 'right' },
    { key: 'pICMS', label: 'ALÍQ. ICMS', w: 30, align: 'right' },
    { key: 'pIpi', label: 'ALÍQ. IPI', w: 30, align: 'right' },
  ]
  const fixedSum = fixed.reduce((acc, c) => acc + c.w, 0)
  const descW = CONTENT_W - fixedSum
  return [
    fixed[0]!,
    { key: 'descricao', label: 'DESCRIÇÃO DO PRODUTO/SERVIÇO', w: descW, align: 'left' as const },
    ...fixed.slice(1),
  ]
})()

/** Chave em blocos de 4: duas linhas que cabem na caixa do código de barras. */
export function splitChaveLines(chave: string | null | undefined): [string, string] {
  const digits = (chave ?? '').replace(/\D/g, '')
  const blocks = digits.match(/.{1,4}/g) ?? []
  const first = blocks.slice(0, 6).join(' ')
  const second = blocks.slice(6).join(' ')
  return [first, second]
}

const C_BORDER = rgb(0.35, 0.38, 0.42)
const C_HEADER_BG = rgb(0.92, 0.94, 0.97)
const C_TEXT = rgb(0.08, 0.1, 0.13)
const C_LABEL = rgb(0.32, 0.35, 0.4)
const C_ACCENT = rgb(0.08, 0.22, 0.45)

interface LayoutCtx {
  pdf: PDFDocument
  font: PDFFont
  bold: PDFFont
  mono: PDFFont
  page: PDFPage
  pages: PDFPage[]
  y: number
  pageNo: number
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const safe = winAnsiSafe(text)
  if (!safe) return []
  const words = safe.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ''
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= maxWidth
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (fits(candidate)) {
      current = candidate
    } else {
      if (current) lines.push(current)
      if (fits(word)) {
        current = word
      } else {
        // palavra maior que a linha: quebra por caracteres
        let chunk = ''
        for (const ch of word) {
          if (fits(chunk + ch)) chunk += ch
          else {
            if (chunk) lines.push(chunk)
            chunk = ch
          }
        }
        current = chunk
      }
    }
  }
  if (current) lines.push(current)
  return lines
}

/** Maior fonte (reduzindo até o piso) em que o texto cabe na largura. */
function fitFontSize(font: PDFFont, text: string, size: number, maxWidth: number): number {
  let s = size
  while (s > 5 && font.widthOfTextAtSize(text, s) > maxWidth) s -= 0.4
  return Math.max(5, s)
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

function drawTextLines(
  ctx: LayoutCtx,
  x: number,
  yTop: number,
  maxWidth: number,
  text: string | null | undefined,
  opts: {
    size?: number
    font?: PDFFont
    color?: typeof C_TEXT
    lineHeight?: number
    maxLines?: number
  } = {},
): number {
  const size = opts.size ?? 8
  const font = opts.font ?? ctx.font
  const color = opts.color ?? C_TEXT
  const lineHeight = opts.lineHeight ?? size + 2.5
  let lines = wrapText(text ?? '', font, size, maxWidth)
  if (opts.maxLines && lines.length > opts.maxLines) {
    // Última linha visível absorve o restante com reticências — nada vaza da caixa.
    const kept = lines.slice(0, opts.maxLines)
    const rest = lines.slice(opts.maxLines - 1).join(' ')
    kept[opts.maxLines - 1] = truncateText(rest, font, size, maxWidth)
    lines = kept
  }
  let y = yTop
  for (const line of lines) {
    y -= lineHeight
    ctx.page.drawText(line, { x, y, size, font, color })
  }
  return y
}

/** Caixa rotulada (padrão DANFE): rótulo miúdo no topo, valor abaixo. */
function drawFieldBox(
  ctx: LayoutCtx,
  x: number,
  yTop: number,
  w: number,
  h: number,
  label: string,
  value: string,
  opts: { boldValue?: boolean; monoValue?: boolean; valueSize?: number } = {},
): void {
  const yBottom = yTop - h
  ctx.page.drawRectangle({
    x,
    y: yBottom,
    width: w,
    height: h,
    borderColor: C_BORDER,
    borderWidth: 0.7,
  })
  ctx.page.drawText(truncateText(label.toUpperCase(), ctx.bold, 5.8, w - 6), {
    x: x + 3,
    y: yTop - 8,
    size: 5.8,
    font: ctx.bold,
    color: C_LABEL,
  })
  const vFont = opts.monoValue ? ctx.mono : opts.boldValue ? ctx.bold : ctx.font
  const vSize = opts.valueSize ?? 8.5
  const allLines = wrapText(value || '-', vFont, vSize, w - 6)
  // Linhas que cabem na caixa: o excedente vira reticências na última linha.
  const maxLines = Math.max(1, Math.floor((h - 14) / (vSize + 2)))
  const lines = allLines.slice(0, maxLines)
  if (allLines.length > maxLines) {
    lines[maxLines - 1] = truncateText(allLines.slice(maxLines - 1).join(' '), vFont, vSize, w - 6)
  }
  let y = yTop - 8
  for (const line of lines) {
    y -= vSize + 2
    ctx.page.drawText(line, { x: x + 3, y, size: vSize, font: vFont, color: C_TEXT })
  }
}

function drawSectionHeader(ctx: LayoutCtx, yTop: number, title: string): number {
  const h = 13
  ctx.page.drawRectangle({
    x: MARGIN,
    y: yTop - h,
    width: CONTENT_W,
    height: h,
    color: C_HEADER_BG,
    borderColor: C_BORDER,
    borderWidth: 0.7,
  })
  ctx.page.drawText(truncateText(title.toUpperCase(), ctx.bold, 7, CONTENT_W - 8), {
    x: MARGIN + 4,
    y: yTop - 9.5,
    size: 7,
    font: ctx.bold,
    color: C_ACCENT,
  })
  return yTop - h
}

function newPage(ctx: LayoutCtx): void {
  ctx.page = ctx.pdf.addPage([PAGE_W, PAGE_H])
  ctx.pages.push(ctx.page)
  ctx.pageNo += 1
  ctx.y = PAGE_H - MARGIN
}

function ensureSpace(ctx: LayoutCtx, h: number, drawHeader: () => void): void {
  if (ctx.y - h < MARGIN + 34) {
    newPage(ctx)
    drawHeader()
  }
}

export async function generateChaveBarcodePng(chave: string): Promise<Uint8Array | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mod = (await import('bwip-js')) as any
    const bwipjs = mod.default ?? mod
    const bytes = await bwipjs.toBuffer({
      bcid: 'code128',
      text: chave.replace(/\D/g, ''),
      scale: 3,
      height: 14,
      includetext: false,
      backgroundcolor: 'FFFFFF',
      barcolor: '000000',
      paddingwidth: 10,
      paddingheight: 0,
      monochrome: true,
    })
    return new Uint8Array(bytes as Uint8Array)
  } catch {
    return null
  }
}

async function generateQrPng(content: string): Promise<Uint8Array | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mod = (await import('qrcode')) as any
    const toBuffer = (mod.toBuffer ?? mod.default?.toBuffer) as
      ((text: string, opts: Record<string, unknown>) => Promise<Uint8Array>) | undefined
    if (!toBuffer) return null
    const bytes = await toBuffer(content, { margin: 0, width: 240 })
    return new Uint8Array(bytes as Uint8Array)
  } catch {
    return null
  }
}

/** Código de barras com proporção preservada, centrado na caixa. */
async function drawChaveBarcode(
  ctx: LayoutCtx,
  boxX: number,
  yTop: number,
  boxW: number,
  barcodePng: Uint8Array | null,
  chave: string,
): Promise<void> {
  const fallback = () => {
    ctx.page.drawText(truncateText(formatChaveAcesso(chave), ctx.mono, 8, boxW - 8), {
      x: boxX + 4,
      y: yTop - 24,
      size: 8,
      font: ctx.mono,
      color: C_TEXT,
    })
  }
  if (!barcodePng) {
    fallback()
    return
  }
  try {
    const img = await ctx.pdf.embedPng(barcodePng)
    const aspect = img.width / Math.max(1, img.height)
    const h = 26
    const w = Math.min(boxW - 16, h * aspect)
    ctx.page.drawImage(img, {
      x: boxX + (boxW - w) / 2,
      y: yTop - 12 - h,
      width: w,
      height: h,
    })
  } catch {
    fallback()
  }
}

/** Chave em duas linhas de blocos (nunca truncada com reticências). */
function drawChaveTwoLines(ctx: LayoutCtx, x: number, yTop: number, chave: string): void {
  const [line1, line2] = splitChaveLines(chave)
  ctx.page.drawText(line1, { x, y: yTop, size: 7.2, font: ctx.mono, color: C_TEXT })
  if (line2) {
    ctx.page.drawText(line2, { x, y: yTop - 10, size: 7.2, font: ctx.mono, color: C_TEXT })
  }
}

function drawContinuationHeader(
  ctx: LayoutCtx,
  doc: DfeDocument,
  details: ParsedFiscalDetails,
  sigla: string,
): void {
  const h = 30
  ctx.page.drawRectangle({
    x: MARGIN,
    y: ctx.y - h,
    width: CONTENT_W,
    height: h,
    borderColor: C_BORDER,
    borderWidth: 0.7,
  })
  ctx.page.drawText(truncateText(details.emitente.nome, ctx.bold, 8, 220), {
    x: MARGIN + 4,
    y: ctx.y - 12,
    size: 8,
    font: ctx.bold,
    color: C_TEXT,
  })
  ctx.page.drawText(truncateText(formatCnpjCpf(details.emitente.cnpj), ctx.mono, 7, 220), {
    x: MARGIN + 4,
    y: ctx.y - 22,
    size: 7,
    font: ctx.mono,
    color: C_LABEL,
  })
  ctx.page.drawText(sigla, {
    x: MARGIN + 260,
    y: ctx.y - 14,
    size: 11,
    font: ctx.bold,
    color: C_ACCENT,
  })
  ctx.page.drawText(
    `Nº ${details.numeroIde ?? doc.numero ?? '1'}  Série ${details.serieIde ?? doc.serie ?? '1'}  |  Folha ${ctx.pageNo}`,
    { x: MARGIN + CONTENT_W - 150, y: ctx.y - 14, size: 7.5, font: ctx.font, color: C_TEXT },
  )
  ctx.page.drawText(truncateText(doc.chaveAcesso.replace(/\D/g, ''), ctx.mono, 6.5, 200), {
    x: MARGIN + CONTENT_W - 210,
    y: ctx.y - 24,
    size: 6.5,
    font: ctx.mono,
    color: C_LABEL,
  })
  ctx.y -= h + 4
}

function drawFooter(ctx: LayoutCtx, doc: DfeDocument, page: PDFPage = ctx.page): void {
  page.drawText(
    truncateText(
      `Consulta de autenticidade no portal nacional da NF-e: www.nfe.fazenda.gov.br  |  Chave: ${formatChaveAcesso(doc.chaveAcesso)}`,
      ctx.font,
      6.5,
      CONTENT_W,
    ),
    { x: MARGIN, y: 10, size: 6.5, font: ctx.font, color: C_LABEL },
  )
}

// ---------------------------------------------------------------------------
// DANFE NF-e (55) / DANFE NFC-e (65) — MOC Anexo II + NT 2026.010
// ---------------------------------------------------------------------------

async function renderDanfeNFe(
  ctx: LayoutCtx,
  doc: DfeDocument,
  d: ParsedFiscalDetails,
  barcodePng: Uint8Array | null,
  qrPng: Uint8Array | null,
  qrUrlChave: string | null = null,
): Promise<void> {
  const isNfce = doc.modelo === '65'
  const sigla = isNfce ? 'DANFE NFC-e' : 'DANFE'
  const drawHeaderCont = () => drawContinuationHeader(ctx, doc, d, sigla)

  // Cabeçalho: Emitente | DANFE | Código de barras
  const headerH = 82
  const emitW = 252
  const midW = 128
  const barW = CONTENT_W - emitW - midW
  ctx.page.drawRectangle({
    x: MARGIN,
    y: ctx.y - headerH,
    width: emitW,
    height: headerH,
    borderColor: C_BORDER,
    borderWidth: 0.8,
  })
  ctx.page.drawRectangle({
    x: MARGIN + emitW,
    y: ctx.y - headerH,
    width: midW,
    height: headerH,
    borderColor: C_BORDER,
    borderWidth: 0.8,
  })
  ctx.page.drawRectangle({
    x: MARGIN + emitW + midW,
    y: ctx.y - headerH,
    width: barW,
    height: headerH,
    borderColor: C_BORDER,
    borderWidth: 0.8,
  })

  let ey = ctx.y - 10
  ey = drawTextLines(ctx, MARGIN + 4, ey, emitW - 8, d.emitente.nome, {
    size: 10,
    font: ctx.bold,
    maxLines: 2,
  })
  ey = drawTextLines(ctx, MARGIN + 4, ey, emitW - 8, d.emitente.endereco, {
    size: 7.5,
    maxLines: 2,
  })
  ctx.page.drawText(
    truncateText(`CNPJ: ${formatCnpjCpf(d.emitente.cnpj)}`, ctx.mono, 7.5, emitW - 8),
    {
      x: MARGIN + 4,
      y: ey - 10,
      size: 7.5,
      font: ctx.mono,
      color: C_TEXT,
    },
  )
  ey -= 10
  ctx.page.drawText(
    truncateText(
      `IE: ${d.emitente.ie}  IE-ST: ${d.emitente.iest}  CRT: ${d.emitente.crt}`,
      ctx.font,
      7,
      emitW - 8,
    ),
    { x: MARGIN + 4, y: ey - 10, size: 7, font: ctx.font, color: C_TEXT },
  )

  const midX = MARGIN + emitW
  ctx.page.drawText(sigla, {
    x: midX + 6,
    y: ctx.y - 20,
    size: 16,
    font: ctx.bold,
    color: C_ACCENT,
  })
  ctx.page.drawText(
    truncateText(
      isNfce ? 'Documento Auxiliar da NFC-e' : 'Documento Auxiliar da NF-e',
      ctx.font,
      7.5,
      midW - 12,
    ),
    { x: midX + 6, y: ctx.y - 31, size: 7.5, font: ctx.font, color: C_LABEL },
  )
  ctx.page.drawText(d.tpNF === '0' ? 'ENTRADA' : 'SAÍDA', {
    x: midX + 6,
    y: ctx.y - 45,
    size: 10,
    font: ctx.bold,
    color: C_TEXT,
  })
  ctx.page.drawText(`Nº ${d.numeroIde ?? doc.numero ?? '1'}`, {
    x: midX + 6,
    y: ctx.y - 60,
    size: 10,
    font: ctx.bold,
    color: C_TEXT,
  })
  ctx.page.drawText(`Série ${d.serieIde ?? doc.serie ?? '1'}`, {
    x: midX + 6,
    y: ctx.y - 72,
    size: 8,
    font: ctx.font,
    color: C_TEXT,
  })

  const barX = MARGIN + emitW + midW
  await drawChaveBarcode(ctx, barX, ctx.y, barW, barcodePng, doc.chaveAcesso)
  ctx.page.drawText('CHAVE DE ACESSO', {
    x: barX + 8,
    y: ctx.y - 48,
    size: 6,
    font: ctx.bold,
    color: C_LABEL,
  })
  drawChaveTwoLines(ctx, barX + 8, ctx.y - 58, doc.chaveAcesso)
  if (d.protocolo && d.protocolo !== '-') {
    ctx.page.drawText(truncateText(`Protocolo: ${d.protocolo}`, ctx.mono, 6.5, barW - 10), {
      x: barX + 8,
      y: ctx.y - 78,
      size: 6.5,
      font: ctx.mono,
      color: C_LABEL,
    })
  }
  ctx.y -= headerH + 4

  if (!d.isCompleteXml) {
    const bannerH = 20
    ctx.page.drawRectangle({
      x: MARGIN,
      y: ctx.y - bannerH,
      width: CONTENT_W,
      height: bannerH,
      color: rgb(1, 0.97, 0.88),
      borderColor: rgb(0.88, 0.72, 0.25),
      borderWidth: 0.7,
    })
    ctx.page.drawText(
      truncateText(
        'RESUMO DISTRIBUIDO PELA SEFAZ — XML COMPLETO PENDENTE DE COLETA',
        ctx.bold,
        7.5,
        CONTENT_W - 8,
      ),
      { x: MARGIN + 4, y: ctx.y - 13, size: 7.5, font: ctx.bold, color: rgb(0.55, 0.35, 0.02) },
    )
    ctx.y -= bannerH + 4
  }

  // Natureza / CFOP / datas
  const rowH = 24
  ensureSpace(ctx, rowH + 6, drawHeaderCont)
  drawFieldBox(ctx, MARGIN, ctx.y, 250, rowH, 'Natureza da Operação', d.natOp, { boldValue: true })
  drawFieldBox(ctx, MARGIN + 250, ctx.y, 62, rowH, 'CFOP', d.cfopIde ?? doc.cfop ?? '-', {
    boldValue: true,
    monoValue: true,
  })
  drawFieldBox(
    ctx,
    MARGIN + 312,
    ctx.y,
    110,
    rowH,
    'Data de Emissão',
    formatDateTimeBR(d.dhEmiIde ?? doc.dataEmissao),
    { boldValue: true, valueSize: 7.5 },
  )
  drawFieldBox(
    ctx,
    MARGIN + 422,
    ctx.y,
    CONTENT_W - 422,
    rowH,
    'Data Entrada/Saída',
    formatDateTimeBR(d.dhSaiEnt),
    { valueSize: 7.5 },
  )
  ctx.y -= rowH + 4

  // Destinatário — duas linhas fixas (nome/endereço) + CNPJ/IE à direita,
  // sem sobreposição mesmo com razão social/endereço longos.
  ensureSpace(ctx, 13 + 44 + 4, drawHeaderCont)
  ctx.y = drawSectionHeader(ctx, ctx.y, 'Destinatário')
  const destBoxH = 44
  ctx.page.drawRectangle({
    x: MARGIN,
    y: ctx.y - destBoxH,
    width: CONTENT_W,
    height: destBoxH,
    borderColor: C_BORDER,
    borderWidth: 0.7,
  })
  ctx.page.drawText(truncateText(d.destinatario.nome, ctx.bold, 9, CONTENT_W - 228), {
    x: MARGIN + 4,
    y: ctx.y - 14,
    size: 9,
    font: ctx.bold,
    color: C_TEXT,
  })
  ctx.page.drawText(
    truncateText(`CNPJ/CPF: ${formatCnpjCpf(d.destinatario.cnpj)}`, ctx.mono, 7.5, 210),
    {
      x: MARGIN + CONTENT_W - 214,
      y: ctx.y - 14,
      size: 7.5,
      font: ctx.mono,
      color: C_TEXT,
    },
  )
  ctx.page.drawText(truncateText(d.destinatario.endereco, ctx.font, 7.5, CONTENT_W - 228), {
    x: MARGIN + 4,
    y: ctx.y - 28,
    size: 7.5,
    font: ctx.font,
    color: C_TEXT,
  })
  ctx.page.drawText(truncateText(`IE: ${d.destinatario.ie}`, ctx.font, 7.5, 210), {
    x: MARGIN + CONTENT_W - 214,
    y: ctx.y - 28,
    size: 7.5,
    font: ctx.font,
    color: C_TEXT,
  })
  ctx.y -= destBoxH + 4

  // Produtos/Serviços — grade parametrizada: soma das colunas = CONTENT_W.
  ensureSpace(ctx, 13 + 22 + 24 + 4, drawHeaderCont)
  ctx.y = drawSectionHeader(ctx, ctx.y, 'Dados dos Produtos / Serviços')
  const cols = DFE_ITEM_COLS
  const descCol = cols.find((c) => c.key === 'descricao')!
  const drawItemsHeader = () => {
    const thH = 22
    ctx.page.drawRectangle({
      x: MARGIN,
      y: ctx.y - thH,
      width: CONTENT_W,
      height: thH,
      color: C_HEADER_BG,
      borderColor: C_BORDER,
      borderWidth: 0.7,
    })
    let cx = MARGIN
    for (const c of cols) {
      const lines = wrapText(c.label, ctx.bold, 5.5, c.w - 4)
      lines.slice(0, 2).forEach((line, i) => {
        const tw = ctx.bold.widthOfTextAtSize(line, 5.5)
        const tx =
          c.align === 'right'
            ? cx + c.w - 3 - tw
            : c.align === 'center'
              ? cx + (c.w - tw) / 2
              : cx + 2
        ctx.page.drawText(line, {
          x: tx,
          y: ctx.y - 9 - i * 7,
          size: 5.5,
          font: ctx.bold,
          color: C_LABEL,
        })
      })
      cx += c.w
    }
    ctx.y -= thH
  }
  drawItemsHeader()

  const itemsToRender: ParsedItem[] =
    d.itens.length > 0
      ? d.itens
      : [
          {
            nItem: '1',
            codigo: '-',
            descricao: d.isCompleteXml
              ? d.natOp
              : 'Resumo fiscal distribuído pela SEFAZ (aguardando XML completo)',
            ncm: '-',
            cst: '-',
            cfop: doc.cfop ?? '-',
            un: '-',
            qtd: '1',
            vUnit: doc.valorTotal ?? '',
            vTotal: doc.valorTotal ?? '',
            vBC: '',
            vICMS: '',
            pICMS: '-',
            vIPI: '',
            pIpi: null,
            cstPis: null,
            vBCPis: null,
            pPis: null,
            vPis: null,
            cstCofins: null,
            vBCCofins: null,
            pCofins: null,
            vCofins: null,
            vBCST: null,
            pICMSST: null,
            vICMSST: null,
            vFCP: null,
            vICMSDeson: null,
            cstIss: null,
            vBCIss: null,
            pIss: null,
            vIss: null,
            cMunFG: null,
            cListServ: null,
            cClassTrib: null,
            bcIbsCbs: null,
            aliqIbsUf: null,
            vIbsUf: null,
            aliqIbsMun: null,
            vIbsMun: null,
            aliqCbs: null,
            vCbs: null,
            bcIs: null,
            aliqIs: null,
            vIs: null,
          },
        ]

  for (const item of itemsToRender) {
    const hasIbsLine = Boolean(
      item.cClassTrib || item.bcIbsCbs || item.vCbs || item.vIbsUf || item.vIs,
    )
    // Descrição quebra em até 3 linhas; a altura da linha acompanha o texto.
    let descLines = wrapText(item.descricao, ctx.font, 6.8, descCol.w - 5)
    if (descLines.length > 3) {
      const kept = descLines.slice(0, 3)
      kept[2] = truncateText(descLines.slice(2).join(' '), ctx.font, 6.8, descCol.w - 5)
      descLines = kept
    }
    if (descLines.length === 0) descLines = ['-']
    const rowItemH = Math.max(22, descLines.length * 8 + 10) + (hasIbsLine ? 11 : 0)
    ensureSpace(ctx, rowItemH + 4, () => {
      drawHeaderCont()
      drawItemsHeader()
    })
    ctx.page.drawRectangle({
      x: MARGIN,
      y: ctx.y - rowItemH,
      width: CONTENT_W,
      height: rowItemH,
      borderColor: C_BORDER,
      borderWidth: 0.5,
    })
    const valuesByKey: Record<string, string> = {
      codigo: item.codigo,
      descricao: item.descricao,
      ncm: item.ncm,
      cst: item.cst,
      cfop: item.cfop,
      un: item.un,
      qtd: formatQty(item.qtd),
      vUnit: formatMoney(item.vUnit),
      vTotal: formatMoney(item.vTotal),
      vBC: formatMoney(item.vBC),
      vICMS: formatMoney(item.vICMS),
      vIPI: formatMoney(item.vIPI),
      pICMS: formatPercent(item.pICMS),
      pIpi: item.pIpi ? formatPercent(item.pIpi) : '-',
    }
    let cx = MARGIN
    cols.forEach((c) => {
      if (c.key === 'descricao') {
        descLines.forEach((line, i) => {
          ctx.page.drawText(line, {
            x: cx + 2,
            y: ctx.y - 10 - i * 8,
            size: 6.8,
            font: ctx.font,
            color: C_TEXT,
          })
        })
      } else {
        const raw = valuesByKey[c.key] ?? '-'
        // Números nunca são cortados com reticências: a fonte encolhe até caber.
        const baseSize = c.key === 'pICMS' || c.key === 'pIpi' ? 6.4 : 6.8
        const cellSize = fitFontSize(ctx.font, raw, baseSize, c.w - 5)
        const txt = truncateText(raw, ctx.font, cellSize, c.w - 5)
        const tw = ctx.font.widthOfTextAtSize(txt, cellSize)
        const tx =
          c.align === 'right'
            ? cx + c.w - 3 - tw
            : c.align === 'center'
              ? cx + (c.w - tw) / 2
              : cx + 2
        ctx.page.drawText(txt, {
          x: tx,
          y: ctx.y - 10,
          size: cellSize,
          font: ctx.font,
          color: C_TEXT,
        })
      }
      cx += c.w
    })
    if (hasIbsLine) {
      const parts: string[] = []
      if (item.cClassTrib) parts.push(`cClassTrib ${item.cClassTrib}`)
      if (item.bcIbsCbs) parts.push(`BC IBS/CBS ${formatMoney(item.bcIbsCbs)}`)
      if (item.aliqIbsUf || item.vIbsUf)
        parts.push(`IBS UF ${formatPercent(item.aliqIbsUf)} ${formatMoney(item.vIbsUf)}`)
      if (item.aliqIbsMun || item.vIbsMun)
        parts.push(`IBS Mun ${formatPercent(item.aliqIbsMun)} ${formatMoney(item.vIbsMun)}`)
      if (item.aliqCbs || item.vCbs)
        parts.push(`CBS ${formatPercent(item.aliqCbs)} ${formatMoney(item.vCbs)}`)
      if (item.bcIs || item.aliqIs || item.vIs)
        parts.push(
          `IS BC ${formatMoney(item.bcIs)} ${formatPercent(item.aliqIs)} ${formatMoney(item.vIs)}`,
        )
      ctx.page.drawText(truncateText(parts.join('  ·  '), ctx.font, 6.5, CONTENT_W - 8), {
        x: MARGIN + 4,
        y: ctx.y - 10 - descLines.length * 8 - 1,
        size: 6.5,
        font: ctx.font,
        color: C_LABEL,
      })
    }
    ctx.y -= rowItemH
  }
  ctx.y -= 4

  // Totais ICMS/IPI (oficial) — reserva = header + 2 linhas (+ linha UF, se houver)
  ensureSpace(
    ctx,
    13 + 26 + 26 + (d.totais.vICMSUFDest || d.totais.vFCPUFDest || d.totais.vBCFCP ? 26 : 0) + 4,
    drawHeaderCont,
  )
  ctx.y = drawSectionHeader(ctx, ctx.y, 'Cálculo do Imposto')
  const totFields1: Array<[string, string]> = [
    ['Base de Cálculo do ICMS', formatMoney(d.totais.vBC)],
    ['Valor do ICMS', formatMoney(d.totais.vICMS)],
    ['Base de Cálculo do ICMS ST', formatMoney(d.totais.vBCST)],
    ['Valor do ICMS ST', formatMoney(d.totais.vST)],
    ['Valor do FCP', formatMoney(d.totais.vFCP)],
    ['Valor do FCP ST', formatMoney(d.totais.vFCPST)],
    ['Valor Total dos Produtos/Serviços', formatMoney(d.totais.vProd)],
    ['Valor do Frete', formatMoney(d.totais.vFrete)],
  ]
  const totFields2: Array<[string, string]> = [
    ['Valor do Seguro', formatMoney(d.totais.vSeg)],
    ['Desconto', formatMoney(d.totais.vDesc)],
    ['Outras Despesas', formatMoney(d.totais.vOutro)],
    ['Valor do II', formatMoney(d.totais.vII)],
    ['Valor do IPI', formatMoney(d.totais.vIPI)],
    ['Valor do PIS', formatMoney(d.totais.vPIS)],
    ['Valor da COFINS', formatMoney(d.totais.vCOFINS)],
    ['Valor Total da Nota', formatMoney(d.totais.vNF)],
  ]
  const drawTotRow = (fields: Array<[string, string]>) => {
    const wcol = CONTENT_W / fields.length
    fields.forEach(([label, value], idx) => {
      const isTotal = label === 'Valor Total da Nota'
      drawFieldBox(ctx, MARGIN + idx * wcol, ctx.y, wcol, 26, label, value, {
        boldValue: isTotal,
        valueSize: 7.8,
      })
    })
    ctx.y -= 26
  }
  drawTotRow(totFields1)
  drawTotRow(totFields2)
  if (d.totais.vICMSUFDest || d.totais.vFCPUFDest || d.totais.vBCFCP) {
    const wcol = CONTENT_W / 4
    drawFieldBox(
      ctx,
      MARGIN,
      ctx.y,
      wcol,
      26,
      'ICMS UF Destino',
      formatMoney(d.totais.vICMSUFDest || null),
      {},
    )
    drawFieldBox(
      ctx,
      MARGIN + wcol,
      ctx.y,
      wcol,
      26,
      'FCP UF Destino',
      formatMoney(d.totais.vFCPUFDest || null),
      {},
    )
    if (d.totais.vBCFCP) {
      drawFieldBox(
        ctx,
        MARGIN + wcol * 2,
        ctx.y,
        wcol,
        26,
        'Base FCP',
        formatMoney(d.totais.vBCFCP),
        {},
      )
    }
    ctx.y -= 26
  }
  ctx.y -= 4

  // NT 2026.010: bloco Total do IBS/CBS/IS (somente quando presente no XML)
  if (d.totaisIbs) {
    ensureSpace(ctx, 44, drawHeaderCont)
    ctx.y = drawSectionHeader(ctx, ctx.y, 'Total do IBS/CBS/IS')
    const ibsFields: Array<[string, string | null]> = [
      ['Base IBS/CBS', d.totaisIbs.vBCIBSCBS],
      ['Valor da CBS', d.totaisIbs.vCBS],
      ['Valor do IBS UF', d.totaisIbs.vIBSUF],
      ['Valor do IBS Município', d.totaisIbs.vIBSMun],
      ['Valor do Imposto Seletivo', d.totaisIbs.vIS],
      ['IBS Monofásico', d.totaisIbs.vIBSMono],
      ['CBS Monofásica', d.totaisIbs.vCBSMono],
      ['IBS Mono. Retenção', d.totaisIbs.vIBSMonoReten],
      ['CBS Mono. Retenção', d.totaisIbs.vCBSMonoReten],
    ]
    const wcol = CONTENT_W / ibsFields.length
    ibsFields.forEach(([label, value], idx) => {
      drawFieldBox(
        ctx,
        MARGIN + idx * wcol,
        ctx.y,
        wcol,
        26,
        label,
        value ? formatMoney(value) : '-',
        {
          valueSize: 7.8,
        },
      )
    })
    ctx.y -= 30
  }

  // Transportador / Volumes (condicionado ao XML)
  if (d.transp) {
    const t = d.transp
    const freteLabel =
      t.modFrete === '0'
        ? '0-Emitente'
        : t.modFrete === '1'
          ? '1-Destinatário'
          : t.modFrete === '2'
            ? '2-Terceiros'
            : t.modFrete === '3'
              ? '3-Próprio Remetente'
              : t.modFrete === '4'
                ? '4-Próprio Destinatário'
                : t.modFrete === '9'
                  ? '9-Sem Frete'
                  : t.modFrete
    ensureSpace(ctx, 13 + rowH * 3 + 4, drawHeaderCont)
    ctx.y = drawSectionHeader(ctx, ctx.y, 'Transportador / Volumes')
    drawFieldBox(ctx, MARGIN, ctx.y, 170, rowH, 'Frete por Conta', freteLabel, {})
    drawFieldBox(ctx, MARGIN + 170, ctx.y, 190, rowH, 'Nome / Razão Social', t.nome, {
      boldValue: true,
    })
    drawFieldBox(ctx, MARGIN + 360, ctx.y, 100, rowH, 'CNPJ/CPF', t.cnpj, { monoValue: true })
    drawFieldBox(ctx, MARGIN + 460, ctx.y, CONTENT_W - 460, rowH, 'IE', t.ie, {})
    ctx.y -= rowH
    drawFieldBox(ctx, MARGIN, ctx.y, 200, rowH, 'Endereço', t.endereco, {})
    drawFieldBox(ctx, MARGIN + 200, ctx.y, 150, rowH, 'Município / UF', t.munUf, {})
    drawFieldBox(
      ctx,
      MARGIN + 350,
      ctx.y,
      100,
      rowH,
      'Placa / UF Veículo',
      `${t.placa} / ${t.ufVeic}`,
      { monoValue: true },
    )
    drawFieldBox(
      ctx,
      MARGIN + 450,
      ctx.y,
      CONTENT_W - 450,
      rowH,
      'Volumes (qtd/esp/marca/nº)',
      `${t.qVol} ${t.esp} ${t.marca} ${t.nVol}`.trim(),
      {},
    )
    ctx.y -= rowH
    drawFieldBox(ctx, MARGIN, ctx.y, 180, rowH, 'Peso Líquido', t.pesoL, {})
    drawFieldBox(ctx, MARGIN + 180, ctx.y, 180, rowH, 'Peso Bruto', t.pesoB, {})
    ctx.y -= rowH + 4
  }

  // Cobrança (condicionado ao XML)
  if (d.cobr) {
    ensureSpace(ctx, 52, drawHeaderCont)
    ctx.y = drawSectionHeader(ctx, ctx.y, 'Cobrança / Fatura')
    drawFieldBox(ctx, MARGIN, ctx.y, 150, rowH, 'Nº da Fatura', d.cobr.nFat, {})
    drawFieldBox(
      ctx,
      MARGIN + 150,
      ctx.y,
      130,
      rowH,
      'Valor Original',
      formatMoney(d.cobr.vOrig),
      {},
    )
    drawFieldBox(ctx, MARGIN + 280, ctx.y, 130, rowH, 'Desconto', formatMoney(d.cobr.vDesc), {})
    drawFieldBox(
      ctx,
      MARGIN + 410,
      ctx.y,
      CONTENT_W - 410,
      rowH,
      'Valor Líquido',
      formatMoney(d.cobr.vLiq),
      { boldValue: true },
    )
    ctx.y -= rowH
    if (d.cobr.dups.length > 0) {
      const dupText = d.cobr.dups
        .map((dp) => `Nº ${dp.nDup} - Venc. ${formatDateBR(dp.dVenc)} - ${formatMoney(dp.vDup)}`)
        .join('   |   ')
      for (const line of wrapText(dupText, ctx.font, 7.5, CONTENT_W - 8)) {
        ensureSpace(ctx, 16, drawHeaderCont)
        ctx.page.drawText(line, {
          x: MARGIN + 4,
          y: ctx.y - 11,
          size: 7.5,
          font: ctx.font,
          color: C_TEXT,
        })
        ctx.y -= 11
      }
      ctx.y -= 4
    }
    ctx.y -= 2
  }

  // NFC-e: QR Code oficial (infNFeSupl) em caixa própria, com respiro em
  // relação às tabelas acima e abaixo (layout editorial, não "colado").
  if (isNfce) {
    ctx.y -= 10
    const boxH = 104
    ensureSpace(ctx, boxH + 24, drawHeaderCont)
    ctx.y = drawSectionHeader(ctx, ctx.y, 'Consulta NFC-e')
    const boxY = ctx.y - boxH
    ctx.page.drawRectangle({
      x: MARGIN,
      y: boxY,
      width: CONTENT_W,
      height: boxH,
      borderColor: C_BORDER,
      borderWidth: 0.6,
    })
    const ladoQr = 76
    let qrDesenhado = false
    if (qrPng) {
      try {
        const img = await ctx.pdf.embedPng(qrPng)
        ctx.page.drawImage(img, {
          x: MARGIN + 12,
          y: boxY + (boxH - ladoQr) / 2,
          width: ladoQr,
          height: ladoQr,
        })
        qrDesenhado = true
      } catch {
        // QR é best-effort visual; a chave segue impressa no rodapé.
      }
    }
    const textoX = MARGIN + (qrDesenhado ? ladoQr + 26 : 12)
    const larguraTexto = CONTENT_W - (textoX - MARGIN) - 12
    ctx.page.drawText('Escaneie o QR Code para conferir', {
      x: textoX,
      y: ctx.y - 22,
      size: 8,
      font: ctx.bold,
      color: C_TEXT,
    })
    ctx.page.drawText('a autenticidade desta NFC-e.', {
      x: textoX,
      y: ctx.y - 33,
      size: 8,
      font: ctx.bold,
      color: C_TEXT,
    })
    const urlTexto = qrUrlChave ?? (qrDesenhado ? null : 'QR Code não presente no XML desta NFC-e.')
    if (urlTexto) {
      for (const [i, linha] of wrapText(urlTexto, ctx.font, 6.5, larguraTexto)
        .slice(0, 3)
        .entries()) {
        ctx.page.drawText(linha, {
          x: textoX,
          y: ctx.y - 48 - i * 9,
          size: 6.5,
          font: ctx.font,
          color: C_LABEL,
        })
      }
    }
    ctx.page.drawText(
      truncateText(formatChaveAcesso(doc.chaveAcesso), ctx.mono, 6.5, larguraTexto),
      {
        x: textoX,
        y: boxY + 14,
        size: 6.5,
        font: ctx.mono,
        color: C_TEXT,
      },
    )
    ctx.y = boxY - 12
  }

  // Documentos vinculados (CT-e/NF-e referenciados nas infNFe)
  if (d.docsVinculados.length > 0) {
    ensureSpace(ctx, 40, drawHeaderCont)
    ctx.y = drawSectionHeader(ctx, ctx.y, 'Documentos Vinculados')
    const linked = d.docsVinculados.map((ch) => formatChaveAcesso(ch)).join('  ·  ')
    for (const line of wrapText(linked, ctx.mono, 7, CONTENT_W - 8)) {
      ensureSpace(ctx, 16, drawHeaderCont)
      ctx.page.drawText(line, {
        x: MARGIN + 4,
        y: ctx.y - 11,
        size: 7,
        font: ctx.mono,
        color: C_TEXT,
      })
      ctx.y -= 11
    }
    ctx.y -= 4
  }

  // Informações complementares (fluxo com quebra de página)
  if (d.infCpl) {
    ensureSpace(ctx, 40, drawHeaderCont)
    ctx.y = drawSectionHeader(ctx, ctx.y, 'Informações Complementares')
    const lines = wrapText(d.infCpl, ctx.font, 7.5, CONTENT_W - 8)
    for (const line of lines) {
      ensureSpace(ctx, 16, drawHeaderCont)
      ctx.page.drawText(line, {
        x: MARGIN + 4,
        y: ctx.y - 11,
        size: 7.5,
        font: ctx.font,
        color: C_TEXT,
      })
      ctx.y -= 11
    }
    ctx.y -= 4
  }

  // Reservado ao fisco — protocolo de autorização quando presente no XML
  ensureSpace(ctx, 34, drawHeaderCont)
  ctx.y = drawSectionHeader(ctx, ctx.y, 'Reservado ao Fisco')
  ctx.page.drawRectangle({
    x: MARGIN,
    y: ctx.y - 22,
    width: CONTENT_W,
    height: 22,
    borderColor: C_BORDER,
    borderWidth: 0.7,
  })
  if (d.protocolo && d.protocolo !== '-') {
    const fiscoLine = truncateText(
      `Protocolo: ${d.protocolo}   Data: ${formatDateTimeBR(d.dhRecbto)}${d.cStatProt ? `   cStat: ${d.cStatProt}` : ''}${d.xMotivoProt ? ` - ${d.xMotivoProt}` : ''}`,
      ctx.mono,
      6.5,
      CONTENT_W - 8,
    )
    ctx.page.drawText(fiscoLine, {
      x: MARGIN + 4,
      y: ctx.y - 14,
      size: 6.5,
      font: ctx.mono,
      color: C_LABEL,
    })
  }
  ctx.y -= 26
}

// ---------------------------------------------------------------------------
// DACTE (CT-e 57 / CT-e OS 67) e DAMDFE (MDF-e 58) — quadros oficiais
// ---------------------------------------------------------------------------

async function renderGenericDoc(
  ctx: LayoutCtx,
  doc: DfeDocument,
  d: ParsedFiscalDetails,
  barcodePng: Uint8Array | null,
  sigla: string,
  subtitle: string,
): Promise<void> {
  const drawHeaderCont = () => drawContinuationHeader(ctx, doc, d, sigla)
  const headerH = 82
  const emitW = 252
  const midW = 128
  const barW = CONTENT_W - emitW - midW
  ctx.page.drawRectangle({
    x: MARGIN,
    y: ctx.y - headerH,
    width: emitW,
    height: headerH,
    borderColor: C_BORDER,
    borderWidth: 0.8,
  })
  ctx.page.drawRectangle({
    x: MARGIN + emitW,
    y: ctx.y - headerH,
    width: midW,
    height: headerH,
    borderColor: C_BORDER,
    borderWidth: 0.8,
  })
  ctx.page.drawRectangle({
    x: MARGIN + emitW + midW,
    y: ctx.y - headerH,
    width: barW,
    height: headerH,
    borderColor: C_BORDER,
    borderWidth: 0.8,
  })
  let ey = ctx.y - 10
  ey = drawTextLines(ctx, MARGIN + 4, ey, emitW - 8, d.emitente.nome, {
    size: 10,
    font: ctx.bold,
    maxLines: 2,
  })
  ey = drawTextLines(ctx, MARGIN + 4, ey, emitW - 8, d.emitente.endereco, {
    size: 7.5,
    maxLines: 2,
  })
  ctx.page.drawText(
    truncateText(
      `CNPJ: ${formatCnpjCpf(d.emitente.cnpj)}  IE: ${d.emitente.ie}`,
      ctx.mono,
      7.5,
      emitW - 8,
    ),
    {
      x: MARGIN + 4,
      y: ey - 10,
      size: 7.5,
      font: ctx.mono,
      color: C_TEXT,
    },
  )
  const midX = MARGIN + emitW
  ctx.page.drawText(sigla, {
    x: midX + 6,
    y: ctx.y - 20,
    size: 15,
    font: ctx.bold,
    color: C_ACCENT,
  })
  ctx.page.drawText(truncateText(subtitle, ctx.font, 7.5, midW - 12), {
    x: midX + 6,
    y: ctx.y - 31,
    size: 7.5,
    font: ctx.font,
    color: C_LABEL,
  })
  ctx.page.drawText(`Nº ${d.numeroIde ?? doc.numero ?? '1'}`, {
    x: midX + 6,
    y: ctx.y - 52,
    size: 10,
    font: ctx.bold,
    color: C_TEXT,
  })
  ctx.page.drawText(`Série ${d.serieIde ?? doc.serie ?? '1'}`, {
    x: midX + 6,
    y: ctx.y - 64,
    size: 8,
    font: ctx.font,
    color: C_TEXT,
  })
  const barX = MARGIN + emitW + midW
  await drawChaveBarcode(ctx, barX, ctx.y, barW, barcodePng, doc.chaveAcesso)
  ctx.page.drawText('CHAVE DE ACESSO', {
    x: barX + 8,
    y: ctx.y - 48,
    size: 6,
    font: ctx.bold,
    color: C_LABEL,
  })
  drawChaveTwoLines(ctx, barX + 8, ctx.y - 58, doc.chaveAcesso)
  if (d.protocolo && d.protocolo !== '-') {
    ctx.page.drawText(truncateText(`Protocolo: ${d.protocolo}`, ctx.mono, 6.5, barW - 10), {
      x: barX + 8,
      y: ctx.y - 78,
      size: 6.5,
      font: ctx.mono,
      color: C_LABEL,
    })
  }
  ctx.y -= headerH + 4

  const rowH = 24
  const partyBox = (title: string, p: PartyInfo) => {
    ensureSpace(ctx, 13 + 42 + 4, drawHeaderCont)
    ctx.y = drawSectionHeader(ctx, ctx.y, title)
    const boxH = 42
    ctx.page.drawRectangle({
      x: MARGIN,
      y: ctx.y - boxH,
      width: CONTENT_W,
      height: boxH,
      borderColor: C_BORDER,
      borderWidth: 0.7,
    })
    ctx.page.drawText(truncateText(p.nome, ctx.bold, 9, CONTENT_W - 228), {
      x: MARGIN + 4,
      y: ctx.y - 14,
      size: 9,
      font: ctx.bold,
      color: C_TEXT,
    })
    ctx.page.drawText(truncateText(`CNPJ/CPF: ${formatCnpjCpf(p.cnpj)}`, ctx.mono, 7.5, 220), {
      x: MARGIN + CONTENT_W - 224,
      y: ctx.y - 14,
      size: 7.5,
      font: ctx.mono,
      color: C_TEXT,
    })
    ctx.page.drawText(truncateText(p.endereco, ctx.font, 7.5, CONTENT_W - 228), {
      x: MARGIN + 4,
      y: ctx.y - 28,
      size: 7.5,
      font: ctx.font,
      color: C_TEXT,
    })
    ctx.page.drawText(truncateText(`IE: ${p.ie}`, ctx.font, 7.5, 220), {
      x: MARGIN + CONTENT_W - 224,
      y: ctx.y - 28,
      size: 7.5,
      font: ctx.font,
      color: C_TEXT,
    })
    ctx.y -= boxH + 4
  }

  partyBox('Remetente', d.remetente ?? d.emitente)
  partyBox('Destinatário', d.destinatario)
  if (d.expedidor) partyBox('Expedidor', d.expedidor)
  if (d.recebedor) partyBox('Recebedor', d.recebedor)

  // Componentes / itens
  ctx.y = drawSectionHeader(
    ctx,
    ctx.y,
    doc.modelo === '58' ? 'Documentos Vinculados' : 'Componentes do Transporte',
  )
  if (doc.modelo === '58' && d.docsVinculados.length > 0) {
    const text = d.docsVinculados.join('  ·  ')
    ctx.y = drawTextLines(ctx, MARGIN + 4, ctx.y, CONTENT_W - 8, text, { size: 7.5 })
    ctx.y -= 6
  } else {
    const items =
      d.itens.length > 0
        ? d.itens
        : [
            {
              nItem: '1',
              codigo: '-',
              descricao: d.natOp,
              ncm: '-',
              cst: '-',
              cfop: doc.cfop ?? '-',
              un: '-',
              qtd: '1',
              vUnit: doc.valorTotal ?? '',
              vTotal: doc.valorTotal ?? '',
              vBC: '',
              vICMS: '',
              pICMS: '-',
              vIPI: '',
              pIpi: null,
              cClassTrib: null,
              bcIbsCbs: null,
              aliqIbsUf: null,
              vIbsUf: null,
              aliqIbsMun: null,
              vIbsMun: null,
              aliqCbs: null,
              vCbs: null,
              bcIs: null,
              aliqIs: null,
              vIs: null,
            } as ParsedItem,
          ]
    const colNomeW = CONTENT_W - 130
    ctx.page.drawRectangle({
      x: MARGIN,
      y: ctx.y - 14,
      width: CONTENT_W,
      height: 14,
      color: C_HEADER_BG,
      borderColor: C_BORDER,
      borderWidth: 0.7,
    })
    ctx.page.drawText('NOME / DESCRIÇÃO', {
      x: MARGIN + 4,
      y: ctx.y - 10,
      size: 6.5,
      font: ctx.bold,
      color: C_LABEL,
    })
    ctx.page.drawText('VALOR', {
      x: MARGIN + CONTENT_W - 80,
      y: ctx.y - 10,
      size: 6.5,
      font: ctx.bold,
      color: C_LABEL,
    })
    ctx.y -= 14
    for (const item of items) {
      ensureSpace(ctx, 16, drawHeaderCont)
      ctx.page.drawText(truncateText(item.descricao, ctx.font, 7.5, colNomeW - 8), {
        x: MARGIN + 4,
        y: ctx.y - 11,
        size: 7.5,
        font: ctx.font,
        color: C_TEXT,
      })
      const val = formatMoney(item.vTotal)
      ctx.page.drawText(val, {
        x: MARGIN + CONTENT_W - 4 - ctx.font.widthOfTextAtSize(val, 7.5),
        y: ctx.y - 11,
        size: 7.5,
        font: ctx.font,
        color: C_TEXT,
      })
      ctx.y -= 15
    }
    ctx.y -= 2
  }

  // Totais
  ensureSpace(ctx, 60, drawHeaderCont)
  ctx.y = drawSectionHeader(ctx, ctx.y, 'Valores e Impostos')
  const wcol = CONTENT_W / 4
  drawFieldBox(
    ctx,
    MARGIN,
    ctx.y,
    wcol,
    rowH,
    'Valor da Prestação/Carga',
    formatMoney(d.totais.vTPrest || d.totais.vNF),
    { boldValue: true },
  )
  drawFieldBox(ctx, MARGIN + wcol, ctx.y, wcol, rowH, 'Desconto', formatMoney(d.totais.vDesc), {})
  drawFieldBox(
    ctx,
    MARGIN + wcol * 2,
    ctx.y,
    wcol,
    rowH,
    'Valor a Receber',
    formatMoney(d.totais.vRec || d.totais.vNF),
    { boldValue: true },
  )
  drawFieldBox(ctx, MARGIN + wcol * 3, ctx.y, wcol, rowH, 'BC ICMS', formatMoney(d.totais.vBC), {})
  ctx.y -= rowH
  drawFieldBox(ctx, MARGIN, ctx.y, wcol, rowH, 'Valor do ICMS', formatMoney(d.totais.vICMS), {})
  drawFieldBox(
    ctx,
    MARGIN + wcol,
    ctx.y,
    wcol,
    rowH,
    'Total dos Produtos',
    formatMoney(d.totais.vProd),
    {},
  )
  drawFieldBox(
    ctx,
    MARGIN + wcol * 2,
    ctx.y,
    wcol,
    rowH,
    'Valor do Frete',
    formatMoney(d.totais.vFrete),
    {},
  )
  drawFieldBox(
    ctx,
    MARGIN + wcol * 3,
    ctx.y,
    wcol,
    rowH,
    'Outras Despesas',
    formatMoney(d.totais.vOutro),
    {},
  )
  ctx.y -= rowH + 4

  if (d.infCpl) {
    ensureSpace(ctx, 40, drawHeaderCont)
    ctx.y = drawSectionHeader(ctx, ctx.y, 'Informações Complementares')
    const lines = wrapText(d.infCpl, ctx.font, 7.5, CONTENT_W - 8)
    for (const line of lines) {
      ensureSpace(ctx, 16, drawHeaderCont)
      ctx.page.drawText(line, {
        x: MARGIN + 4,
        y: ctx.y - 11,
        size: 7.5,
        font: ctx.font,
        color: C_TEXT,
      })
      ctx.y -= 11
    }
    ctx.y -= 4
  }
  ensureSpace(ctx, 30, drawHeaderCont)
  ctx.y = drawSectionHeader(ctx, ctx.y, 'Reservado ao Fisco')
  ctx.page.drawRectangle({
    x: MARGIN,
    y: ctx.y - 20,
    width: CONTENT_W,
    height: 20,
    borderColor: C_BORDER,
    borderWidth: 0.7,
  })
  ctx.y -= 24
}

/**
 * Extrai o suplemento da NFC-e (`infNFeSupl`): o QR Code OFICIAL e a URL de
 * consulta gravados pela SEFAZ no XML. Nunca inventar a URL do QR: ela carrega
 * a assinatura/CSC do emissor e é obrigatória no DANFE NFC-e.
 */
export function extrairInfNFeSupl(xml: string): {
  qrCode: string | null
  urlChave: string | null
} {
  const bloco = xml.match(/<infNFeSupl\b[\s\S]*?<\/infNFeSupl>/i)?.[0] ?? ''
  const desescapar = (v: string): string =>
    v
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&')
      .trim()
  const qr = bloco.match(/<qrCode[^>]*>([\s\S]*?)<\/qrCode>/i)?.[1]
  const url = bloco.match(/<urlChave[^>]*>([\s\S]*?)<\/urlChave>/i)?.[1]
  const limpar = (v: string): string =>
    desescapar(v.replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, ''))
  return {
    qrCode: qr ? limpar(qr) : null,
    urlChave: url ? limpar(url) : null,
  }
}

export async function generateDfePdf(
  doc: DfeDocument,
  xmlContent?: string | null,
): Promise<Uint8Array> {
  const xml = xmlContent && xmlContent.trim().length > 0 ? xmlContent : reconstructDfeXml(doc)
  const details = parseFiscalDetails(doc, xml)

  const pdf = await PDFDocument.create()
  pdf.setProducer(DFE_PDF_LAYOUT_PRODUCER)
  pdf.setTitle(
    `${doc.modelo === '65' ? 'NFC-e' : doc.modelo === '57' || doc.modelo === '67' ? 'CT-e' : doc.modelo === '58' ? 'MDF-e' : 'NF-e'} ${doc.numero ?? ''}-${doc.serie ?? ''} ${doc.chaveAcesso}`,
  )
  pdf.setCreationDate(new Date())

  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const mono = await pdf.embedFont(StandardFonts.Courier)
  const firstPage = pdf.addPage([PAGE_W, PAGE_H])
  const ctx: LayoutCtx = {
    pdf,
    font,
    bold,
    mono,
    page: firstPage,
    pages: [firstPage],
    y: PAGE_H - MARGIN,
    pageNo: 1,
  }

  const barcodePng = await generateChaveBarcodePng(doc.chaveAcesso).catch(() => null)
  // NFC-e: QR oficial vem do XML (infNFeSupl). Sem ele, melhor não imprimir um
  // QR errado: a seção mostra a chave e explica a ausência.
  const suplNfce = doc.modelo === '65' ? extrairInfNFeSupl(xml) : { qrCode: null, urlChave: null }
  const qrPng = suplNfce.qrCode ? await generateQrPng(suplNfce.qrCode).catch(() => null) : null

  if (doc.modelo === '57' || doc.modelo === '67') {
    await renderGenericDoc(
      ctx,
      doc,
      details,
      barcodePng,
      doc.modelo === '67' ? 'DACTE OS' : 'DACTE',
      'Doc. Auxiliar de CT-e',
    )
  } else if (doc.modelo === '58') {
    await renderGenericDoc(ctx, doc, details, barcodePng, 'DAMDFE', 'Doc. Auxiliar de MDF-e')
  } else {
    await renderDanfeNFe(ctx, doc, details, barcodePng, qrPng, suplNfce.urlChave)
  }

  // Rodapé com a chave em TODAS as páginas (multifolhas inclusas).
  for (const page of ctx.pages) {
    drawFooter(ctx, doc, page)
  }

  return pdf.save()
}
