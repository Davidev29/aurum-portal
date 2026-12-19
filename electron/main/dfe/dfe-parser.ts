import { DOMParser } from '@xmldom/xmldom'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import { assertSafeXml } from './dfe-xml-security'

export interface DfeResumo {
  chaveAcesso: string
  modelo: string
  tipo: string
  emitenteCnpj: string | null
  emitenteNome: string | null
  destinatarioCnpj: string | null
  destinatarioNome: string | null
  tomadorCnpj: string | null
  tomadorNome: string | null
  /** Polos do CT-e (57/67) — presentes somente quando o XML os traz. */
  remetenteCnpj?: string | null
  remetenteNome?: string | null
  expedidorCnpj?: string | null
  expedidorNome?: string | null
  recebedorCnpj?: string | null
  recebedorNome?: string | null
  /** CNPJ/CPF do proprietário do veículo (prop) em MDF-e — quando presente. */
  proprietarioCnpj?: string | null
  proprietarioNome?: string | null
  /** Terceiros autorizados ao XML (`<autXML>` repetido) — CT-e/MDF-e. */
  autXmlCnpjs?: string[]
  /** Alias de `autXmlCnpjs`: CNPJ/CPF de `<autXML>` em procNFe/resNFe, quando presente. */
  autorizadosCnpj?: string[]
  cfop: string | null
  numero: string | null
  serie: string | null
  valorTotal: string | null
  dataEmissao: string | null
  tpNF: string | null
  status: string
  raw: Record<string, unknown>
}

const MODELO_TIPO: Record<string, string> = {
  '55': 'NF-e',
  '65': 'NFC-e',
  '57': 'CT-e',
  '67': 'CT-e OS',
  '64': 'GTV-e',
  '58': 'MDF-e',
}

export function modeloFromChave(chave: string): string {
  const digits = chave.replace(/\D/g, '')
  const src = digits.length >= 44 ? digits.slice(0, 44) : chave
  if (src.length >= 22) {
    return src.substring(20, 22)
  }
  return ''
}

export function tipoFromModelo(modelo: string): string {
  return MODELO_TIPO[modelo] ?? 'DF-e'
}

export function serieFromChave(chave: string): string | null {
  const digits = chave.replace(/\D/g, '')
  if (digits.length >= 44) {
    const raw = digits.slice(22, 25)
    const parsed = parseInt(raw, 10)
    return Number.isFinite(parsed) ? String(parsed) : raw
  }
  return null
}

export function numeroFromChave(chave: string): string | null {
  const digits = chave.replace(/\D/g, '')
  if (digits.length >= 44) {
    const raw = digits.slice(25, 34)
    const parsed = parseInt(raw, 10)
    return Number.isFinite(parsed) && parsed > 0 ? String(parsed) : raw
  }
  return null
}

export function emitenteCnpjFromChave(chave: string): string | null {
  const digits = chave.replace(/\D/g, '')
  if (digits.length >= 44) {
    const cnpj = digits.slice(6, 20)
    if (/^\d{14}$/.test(cnpj) && cnpj !== '00000000000000') {
      return cnpj
    }
  }
  return null
}

function parseDoc(xml: string): XmlDocument | null {
  // DOCTYPE/ENTITY nunca chegam ao parser (billion laughs).
  if (!assertSafeXml(xml).ok) return null
  try {
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    if (!doc || !doc.documentElement) return null
    if (doc.documentElement.nodeName === 'parsererror') return null
    const errors = doc.getElementsByTagName('parsererror')
    if (errors.length) return null
    return doc
  } catch {
    return null
  }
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

function extractPartyFromBlock(
  doc: XmlDocument,
  blockNames: string[],
): { cnpj: string | null; nome: string | null } {
  for (const bName of blockNames) {
    const blocks = byLocalName(doc, bName)
    for (const block of blocks) {
      const cnpj = getText(block, ['CNPJ', 'CPF'])
      const nome = getText(block, ['xNome', 'xFant'])
      if (cnpj || nome) {
        return { cnpj, nome }
      }
    }
  }
  return { cnpj: null, nome: null }
}

function extractTomador(
  doc: XmlDocument,
  dest: { cnpj: string | null; nome: string | null },
): { cnpj: string | null; nome: string | null } {
  // 1. Bloco explícito <toma4> ou <tomador> com CNPJ/CPF e xNome (CT-e / CT-e OS)
  const toma4 = extractPartyFromBlock(doc, ['toma4', 'tomador', 'tomaTerceiro'])
  if (toma4.cnpj || toma4.nome) {
    return toma4
  }
  // 2. Bloco <toma> que contenha diretamente <CNPJ>/<CPF>/<xNome>
  const tomaDirect = extractPartyFromBlock(doc, ['toma'])
  if (tomaDirect.cnpj || tomaDirect.nome) {
    return tomaDirect
  }
  // 3. Indicador <toma3> ou <toma03> em CT-e: <toma>0|1|2|3</toma>
  const toma3Blocks = [...byLocalName(doc, 'toma3'), ...byLocalName(doc, 'toma03')]
  for (const b of toma3Blocks) {
    const code = getText(b, ['toma'])
    if (code === '0') {
      const rem = extractPartyFromBlock(doc, ['rem'])
      if (rem.cnpj || rem.nome) return rem
    } else if (code === '1') {
      const exped = extractPartyFromBlock(doc, ['exped'])
      if (exped.cnpj || exped.nome) return exped
    } else if (code === '2') {
      const receb = extractPartyFromBlock(doc, ['receb'])
      if (receb.cnpj || receb.nome) return receb
    } else if (code === '3') {
      if (dest.cnpj || dest.nome) return dest
    }
  }
  // 4. Fallback em NF-e/NFC-e/CT-e: destinatário quando presente
  if (dest.cnpj || dest.nome) {
    return dest
  }
  return { cnpj: null, nome: null }
}

function extractChave(doc: XmlDocument): string | null {
  const directTags = ['chNFe', 'chCTe', 'chCTeOS', 'chMDFe', 'chNF', 'chaveAcesso', 'chave']
  for (const tag of directTags) {
    const v = getText(doc, [tag])
    if (v) {
      const d = v.replace(/\D/g, '')
      if (d.length >= 44) return d.slice(0, 44)
      const t = v.trim()
      if (t.length >= 44) return t.slice(0, 44)
    }
  }
  // Id attributes like NFe44digits, CTe44digits, MDFe44digits
  for (const el of allElements(doc)) {
    const id = el.getAttribute('Id') ?? el.getAttribute('id')
    if (id) {
      const m = id.trim().match(/^(?:NFe|CTeOS|CTe|MDFe)(\d{44})$/i)
      if (m && m[1]) return m[1]
    }
  }
  // fallback: any element whose text is exactly 44 digits
  for (const el of allElements(doc)) {
    const t = el.textContent?.trim() ?? ''
    if (/^\d{44}$/.test(t)) return t
  }
  return null
}

const DENEGADO_CODES = new Set(['2'])

const CANCEL_CODES = new Set([
  '3',
  '7',
  '101',
  '102',
  '103',
  '104',
  '110',
  '135',
  '155',
  '301',
  '302',
])

/**
 * Terceiros autorizados ao XML: elementos `<autXML>` repetidos (texto = CNPJ/CPF),
 * buscados SOMENTE dentro do bloco de identificação do documento
 * (`infNFe`/`infCTe`/`infCTeOS`/`infMDFe`) — um `autXML` fora dele não é
 * evidência de vínculo (guarda de atribuição do sync por serviço).
 */
function extractAutXml(doc: XmlDocument): string[] {
  const infBlocks = [
    ...byLocalName(doc, 'infNFe'),
    ...byLocalName(doc, 'infCTe'),
    ...byLocalName(doc, 'infCTeOS'),
    ...byLocalName(doc, 'infMDFe'),
  ]
  // Preferência pelo bloco de identificação (`infNFe`/`infCTe`/… — guarda de
  // atribuição do sync por serviço); se nada aparecer lá, varre o documento
  // (procNFe/resNFe com <autXML> fora do inf* ou resNFe sem bloco inf*).
  const scopes: Array<XmlDocument | XmlElement> = infBlocks.length ? [...infBlocks, doc] : [doc]
  const out: string[] = []
  for (const scope of scopes) {
    for (const block of byLocalName(scope, 'autXML')) {
      const attr = [
        block.getAttribute('CNPJ'),
        block.getAttribute('CPF'),
        block.getAttribute('cnpj'),
        block.getAttribute('cpf'),
      ].find((v) => Boolean(v?.trim()))
      const nested = getText(block, ['CNPJ', 'CPF']) ?? attr
      const val = (nested ?? block.textContent ?? '').replace(/\D/g, '')
      if ((val.length === 14 || val.length === 11) && !out.includes(val)) out.push(val)
    }
    if (out.length) break
  }
  return out
}

function extractCommonFields(doc: XmlDocument, ch: string) {
  const modelo = modeloFromChave(ch)
  const emitBlock = extractPartyFromBlock(doc, ['emit'])
  const destBlock = extractPartyFromBlock(doc, ['dest'])
  const remBlock = extractPartyFromBlock(doc, ['rem'])
  const expedBlock = extractPartyFromBlock(doc, ['exped'])
  const recebBlock = extractPartyFromBlock(doc, ['receb'])
  const propBlock = extractPartyFromBlock(doc, ['prop'])
  const autXmlCnpjs = extractAutXml(doc)

  // Emitente: bloco <emit>, depois a chave (pos. 7–20, sempre o emitente);
  // o primeiro CNPJ/CPF genérico do documento é só o último recurso.
  const emitenteCnpj = emitBlock.cnpj ?? emitenteCnpjFromChave(ch) ?? getText(doc, ['CNPJ', 'CPF'])
  const emitenteNome = emitBlock.nome ?? getText(doc, ['xNome'])
  const destinatarioCnpj = destBlock.cnpj
  const destinatarioNome = destBlock.nome
  const tomador = extractTomador(doc, destBlock)

  const ideBlocks = byLocalName(doc, 'ide')
  const ideRoot = ideBlocks[0] ?? doc
  const numero =
    getText(ideRoot, ['nNF', 'nCT', 'nMDF']) ??
    getText(doc, ['nNF', 'nCT', 'nMDF']) ??
    numeroFromChave(ch)
  const serie = getText(ideRoot, ['serie']) ?? getText(doc, ['serie']) ?? serieFromChave(ch)
  const cfop = getText(doc, ['CFOP'])
  const dhEmi = getText(doc, ['dhEmi', 'dEmi', 'dhEvento', 'dhRecbto'])
  const valor = getText(doc, [
    'vNF',
    'vTPrest',
    'vPrest',
    'vRec',
    'vServ',
    'vCarga',
    'vMerc',
    'vProd',
  ])
  const cSit = getText(doc, ['cSitNFe', 'cSitCTe', 'cSitCTeOS', 'cSitMDFe', 'cSit'])
  const cStat = getText(doc, ['cStat'])
  const natOp = getText(doc, ['natOp'])
  const nProt = getText(doc, ['nProt'])

  return {
    modelo,
    tipo: tipoFromModelo(modelo),
    emitenteCnpj,
    emitenteNome,
    destinatarioCnpj,
    destinatarioNome,
    tomadorCnpj: tomador.cnpj,
    tomadorNome: tomador.nome,
    remetenteCnpj: remBlock.cnpj,
    remetenteNome: remBlock.nome,
    expedidorCnpj: expedBlock.cnpj,
    expedidorNome: expedBlock.nome,
    recebedorCnpj: recebBlock.cnpj,
    recebedorNome: recebBlock.nome,
    proprietarioCnpj: propBlock.cnpj,
    proprietarioNome: propBlock.nome,
    autXmlCnpjs,
    autorizadosCnpj: autXmlCnpjs,
    cfop,
    numero,
    serie,
    valorTotal: valor,
    dataEmissao: dhEmi,
    tpNF: getText(doc, ['tpNF']) ?? null,
    cSit,
    cStat,
    natOp,
    nProt,
  }
}

/** Aplica campos opcionais (polos CT-e/autXML) só quando presentes no XML. */
function withServicoPoles<T extends DfeResumo>(
  res: T,
  fields: ReturnType<typeof extractCommonFields>,
): T {
  if (fields.remetenteCnpj || fields.remetenteNome) {
    res.remetenteCnpj = fields.remetenteCnpj
    res.remetenteNome = fields.remetenteNome
  }
  if (fields.expedidorCnpj || fields.expedidorNome) {
    res.expedidorCnpj = fields.expedidorCnpj
    res.expedidorNome = fields.expedidorNome
  }
  if (fields.recebedorCnpj || fields.recebedorNome) {
    res.recebedorCnpj = fields.recebedorCnpj
    res.recebedorNome = fields.recebedorNome
  }
  if (fields.proprietarioCnpj || fields.proprietarioNome) {
    res.proprietarioCnpj = fields.proprietarioCnpj
    res.proprietarioNome = fields.proprietarioNome
  }
  if (fields.autXmlCnpjs.length) {
    res.autXmlCnpjs = fields.autXmlCnpjs
    res.autorizadosCnpj = fields.autorizadosCnpj
  }
  return res
}

export function parseResNFe(xml: string): DfeResumo | null {
  try {
    const doc = parseDoc(xml)
    if (!doc) return null
    const ch = extractChave(doc)
    if (!ch) return null
    const fields = extractCommonFields(doc, ch)
    let status = 'RESUMO'
    if (fields.cSit && DENEGADO_CODES.has(fields.cSit.trim().toUpperCase())) status = 'DENEGADO'
    else if (fields.cSit && CANCEL_CODES.has(fields.cSit.trim().toUpperCase())) status = 'CANCELADO'
    return withServicoPoles(
      {
        chaveAcesso: ch,
        modelo: fields.modelo,
        tipo: fields.tipo,
        emitenteCnpj: fields.emitenteCnpj,
        emitenteNome: fields.emitenteNome,
        destinatarioCnpj: fields.destinatarioCnpj,
        destinatarioNome: fields.destinatarioNome,
        tomadorCnpj: fields.tomadorCnpj,
        tomadorNome: fields.tomadorNome,
        cfop: fields.cfop,
        numero: fields.numero,
        serie: fields.serie,
        valorTotal: fields.valorTotal,
        dataEmissao: fields.dataEmissao,
        tpNF: fields.tpNF,
        status,
        raw: {
          chNFe: ch,
          cnpj: fields.emitenteCnpj,
          xNome: fields.emitenteNome,
          destinatarioCnpj: fields.destinatarioCnpj,
          destinatarioNome: fields.destinatarioNome,
          tomadorCnpj: fields.tomadorCnpj,
          tomadorNome: fields.tomadorNome,
          ...(fields.remetenteCnpj ? { remetenteCnpj: fields.remetenteCnpj } : {}),
          ...(fields.remetenteNome ? { remetenteNome: fields.remetenteNome } : {}),
          ...(fields.expedidorCnpj ? { expedidorCnpj: fields.expedidorCnpj } : {}),
          ...(fields.expedidorNome ? { expedidorNome: fields.expedidorNome } : {}),
          ...(fields.recebedorCnpj ? { recebedorCnpj: fields.recebedorCnpj } : {}),
          ...(fields.recebedorNome ? { recebedorNome: fields.recebedorNome } : {}),
          ...(fields.proprietarioCnpj ? { proprietarioCnpj: fields.proprietarioCnpj } : {}),
          ...(fields.autXmlCnpjs.length
            ? { autXmlCnpjs: fields.autXmlCnpjs, autorizadosCnpj: fields.autorizadosCnpj }
            : {}),
          cfop: fields.cfop,
          numero: fields.numero,
          serie: fields.serie,
          natOp: fields.natOp,
          nProt: fields.nProt,
          dhEmi: fields.dataEmissao,
          vNF: fields.valorTotal,
          tpNF: fields.tpNF,
          cSit: fields.cSit,
        },
      },
      fields,
    )
  } catch {
    return null
  }
}

export function parseProcNFe(xml: string): DfeResumo | null {
  try {
    const doc = parseDoc(xml)
    if (!doc) return null

    const res = parseResNFe(xml)
    const cStat = getText(doc, ['cStat'])
    const cSit = getText(doc, ['cSitNFe', 'cSitCTe', 'cSitCTeOS', 'cSitMDFe', 'cSit'])

    let canceled = false
    if (res?.status === 'CANCELADO') canceled = true
    if (cStat && CANCEL_CODES.has(cStat.trim())) canceled = true
    if (cSit && CANCEL_CODES.has(cSit.trim().toUpperCase())) canceled = true
    const denegado = DENEGADO_CODES.has((cSit ?? '').trim().toUpperCase())

    if (res) {
      res.status = denegado ? 'DENEGADO' : canceled ? 'CANCELADO' : 'COMPLETO'
      return res
    }

    // fallback when no chave found via resumo path
    const ch = extractChave(doc)
    if (!ch) return null
    const fields = extractCommonFields(doc, ch)
    return withServicoPoles(
      {
        chaveAcesso: ch,
        modelo: fields.modelo,
        tipo: fields.tipo,
        emitenteCnpj: fields.emitenteCnpj,
        emitenteNome: fields.emitenteNome,
        destinatarioCnpj: fields.destinatarioCnpj,
        destinatarioNome: fields.destinatarioNome,
        tomadorCnpj: fields.tomadorCnpj,
        tomadorNome: fields.tomadorNome,
        cfop: fields.cfop,
        numero: fields.numero,
        serie: fields.serie,
        valorTotal: fields.valorTotal,
        dataEmissao: fields.dataEmissao,
        tpNF: fields.tpNF,
        status: canceled ? 'CANCELADO' : 'COMPLETO',
        raw: {
          chNFe: ch,
          cnpj: fields.emitenteCnpj,
          xNome: fields.emitenteNome,
          destinatarioCnpj: fields.destinatarioCnpj,
          destinatarioNome: fields.destinatarioNome,
          tomadorCnpj: fields.tomadorCnpj,
          tomadorNome: fields.tomadorNome,
          ...(fields.autXmlCnpjs.length
            ? { autXmlCnpjs: fields.autXmlCnpjs, autorizadosCnpj: fields.autorizadosCnpj }
            : {}),
          cfop: fields.cfop,
          numero: fields.numero,
          serie: fields.serie,
          natOp: fields.natOp,
          nProt: fields.nProt,
          dhEmi: fields.dataEmissao,
          vNF: fields.valorTotal,
          cStat,
          cSit,
        },
      },
      fields,
    )
  } catch {
    return null
  }
}

/** Parser de CT-e/CT-e OS completos (mesma extração genérica do procNFe). */
export function parseProcCTe(xml: string): DfeResumo | null {
  return parseProcNFe(xml)
}

/** Parser de MDF-e completo (mesma extração genérica do procNFe). */
export function parseProcMDFe(xml: string): DfeResumo | null {
  return parseProcNFe(xml)
}

export interface DfeEventoParseado {
  chaveAcesso: string
  tpEvento: string
  descricao: string | null
  /** Sequencial do evento para o mesmo tipo (dedupe preciso). */
  nSeqEvento: string | null
  /** dhEvento/dhRegEvento/dhProc: ordena eventos do mesmo documento. */
  dataEvento: string | null
}

export function parseEvento(xml: string): DfeEventoParseado | null {
  try {
    const doc = parseDoc(xml)
    if (!doc) return null
    const ch = extractChave(doc)
    const tpEvento = getText(doc, ['tpEvento'])?.trim()
    if (!ch || !tpEvento) return null
    const desc = getText(doc, ['descEvento', 'xEvento', 'xJust', 'motivo', 'xMotivo', 'desc'])
    const nSeqEvento = getText(doc, ['nSeqEvento'])?.trim() ?? null
    const dataEvento = getText(doc, ['dhEvento', 'dhRegEvento', 'dhProc'])?.trim() ?? null
    return { chaveAcesso: ch, tpEvento, descricao: desc, nSeqEvento, dataEvento }
  } catch {
    return null
  }
}
