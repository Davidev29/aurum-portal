import { DOMParser } from '@xmldom/xmldom'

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

function parseDoc(xml: string): Document | null {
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

function extractPartyFromBlock(
  doc: Document,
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
  doc: Document,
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

function extractChave(doc: Document): string | null {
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

function extractCommonFields(doc: Document, ch: string) {
  const modelo = modeloFromChave(ch)
  const emitBlock = extractPartyFromBlock(doc, ['emit'])
  const destBlock = extractPartyFromBlock(doc, ['dest'])

  const emitenteCnpj = emitBlock.cnpj ?? getText(doc, ['CNPJ', 'CPF']) ?? emitenteCnpjFromChave(ch)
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
    return {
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
    }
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
    return {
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
    }
  } catch {
    return null
  }
}

export function parseEvento(
  xml: string,
): { chaveAcesso: string; tpEvento: string; descricao: string | null } | null {
  try {
    const doc = parseDoc(xml)
    if (!doc) return null
    const ch = extractChave(doc)
    const tpEvento = getText(doc, ['tpEvento'])
    if (!ch || !tpEvento) return null
    const desc = getText(doc, ['descEvento', 'xEvento', 'xJust', 'motivo', 'xMotivo', 'desc'])
    return { chaveAcesso: ch, tpEvento, descricao: desc }
  } catch {
    return null
  }
}
