/**
 * Tipo de documento que chega pelo ADN Contribuintes / importação.
 *
 * A distribuição nacional entrega, na mesma caixa postal, o documento fiscal
 * (NFSe), eventos (cancelamento/substituição) e outros XML. Só o documento
 * fiscal pode virar uma nota no acervo: evento referencia uma nota e DPS é
 * declaração, nunca nota autorizada. Um único classificador para TODOS os
 * caminhos evita que um evento volte a aparecer como "nota indefinida".
 */
export type NfseDocumentoTipo = 'nfse' | 'evento' | 'dps' | 'desconhecido'

/** Situação da nota-pai que o evento comprova. */
export type NfseEventoSituacao = 'cancelada' | 'substituida'

export interface NfseEventoDetalhe {
  /** Id do evento registrado (`EVT` + chave + tipo + sequência); identidade do documento. */
  idEvento: string | null
  /** Chave NFS-e (50 posições alfanuméricas) referenciada pelo evento. */
  chaveNfse: string | null
  tpEvento: string | null
  sequencia: string | null
  descricao: string | null
  dataEvento: string | null
  /**
   * Situação que o evento aplica à nota-pai. `null` = evento informativo ou
   * desconhecido: nunca inventa cancelamento/substituição.
   */
  situacao: NfseEventoSituacao | null
}

export interface NfseDocumentoClassificado {
  tipo: NfseDocumentoTipo
  /** Nome local do elemento raiz (sem prefixo de namespace). */
  raiz: string
  /** Preenchido quando `tipo === 'evento'`. */
  evento: NfseEventoDetalhe | null
}

/**
 * Códigos tpEvento que alteram a situação da nota (allowlist do Anexo II da
 * NFS-e nacional). NUNCA inferir efeito de xDesc/xMotivo: 101103 (solicitação
 * de análise) e 105105 (cancelamento indeferido) contêm "cancelamento" no
 * texto e NÃO cancelam a nota.
 */
const TP_EVENTO_CANCELAMENTO = new Set(['101101', '105104', '305101'])
const TP_EVENTO_SUBSTITUICAO = new Set(['105102'])

function tag(xml: string, nomes: string[]): string | null {
  for (const nome of nomes) {
    const re = new RegExp(`<(?:[\\w.-]+:)?${nome}\\b[^>]*>([^<]*)<\\/(?:[\\w.-]+:)?${nome}>`, 'i')
    const valor = re.exec(xml)?.[1]?.trim()
    if (valor) return valor
  }
  return null
}

/** Nome local (sem namespace) do elemento raiz, tolerante a prólogo/comentários/prefixo. */
function raizLocal(xml: string): string {
  const limpo = xml
    .replace(/^\uFEFF/, '')
    .replace(/^\s+/, '')
    .replace(/^(?:<\?[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[\s\S]*?>\s*)*/i, '')
  const match = /^<\s*([A-Za-z_][\w.:-]*)/.exec(limpo)
  if (!match) return ''
  const nome = match[1]!
  const local = nome.includes(':') ? nome.slice(nome.indexOf(':') + 1) : nome
  return local.toLowerCase()
}

/**
 * Id do evento registrado: `EVT` + chNFSe(50) + tpEvento(6) + nSeqEvento(3).
 * O Id do PEDIDO (`PRE...`) não é evento registrado e não altera situação.
 */
function lerIdEvento(
  xml: string,
): { id: string; chave: string; tpEvento: string; sequencia: string } | null {
  const match = /<(?:\w+:)?infEvento\b[^>]*\bId\s*=\s*"(EVT[0-9A-Za-z]{59})"/i.exec(xml)
  if (!match) return null
  const id = match[1]!
  const chave = id.slice(3, 53)
  const tpEvento = id.slice(53, 59)
  const sequencia = id.slice(59, 62)
  if (!/^[0-9A-Za-z]{50}$/.test(chave) || !/^\d{6}$/.test(tpEvento)) return null
  return { id, chave, tpEvento, sequencia }
}

function extrairEvento(xml: string): NfseEventoDetalhe {
  const id = lerIdEvento(xml)
  // tpEvento também aparece como nome do elemento específico (e101101).
  const tpDoElemento = /<(?:\w+:)?e(\d{6})\b/i.exec(xml)?.[1] ?? null
  const tpEvento = id?.tpEvento ?? tpDoElemento
  const chNfse = tag(xml, ['chNFSe', 'chaveNFSe'])
  const chaveValida = chNfse && /^[0-9A-Za-z]{50}$/.test(chNfse) ? chNfse : null
  // Cross-check chNFSe × Id: divergência é fail-closed (não aplica em nota errada).
  const chaveNfse = id ? (chaveValida && chaveValida !== id.chave ? null : id.chave) : chaveValida
  // Só um evento REGISTRADO (Id EVT) comprova efeito. O pedido (PRE) e o
  // elemento e<tpEvento> isolado nunca alteram a situação da nota.
  let situacao: NfseEventoSituacao | null = null
  if (id && TP_EVENTO_CANCELAMENTO.has(id.tpEvento)) situacao = 'cancelada'
  else if (id && TP_EVENTO_SUBSTITUICAO.has(id.tpEvento)) situacao = 'substituida'
  return {
    idEvento: id?.id ?? null,
    chaveNfse,
    tpEvento,
    sequencia: id?.sequencia ?? tag(xml, ['nSeqEvento']),
    descricao: tag(xml, ['xDesc', 'descEvento']),
    dataEvento: tag(xml, ['dhEvento', 'dhProc']),
    situacao,
  }
}

/**
 * Classifica o XML recebido sem parse pesado e sem expandir entidades.
 * Whitelist: só raiz NFSe/CompNfse com infNFSe é documento fiscal; evento e
 * DPS são reconhecidos para serem descartados/roteados, nunca persistidos
 * como nota.
 */
export function classificarDocumentoNfseXml(
  xml: string | Buffer | null | undefined,
): NfseDocumentoClassificado {
  const texto = Buffer.isBuffer(xml) ? xml.toString('utf8') : String(xml ?? '')
  const raiz = raizLocal(texto)
  if (!raiz) return { tipo: 'desconhecido', raiz: '', evento: null }

  if (raiz === 'nfse' || raiz === 'compnfse') {
    // Alguns municípios entregam o documento embrulhado (CompNfse). Só é
    // documento fiscal quando o bloco oficial da NFS-e está presente.
    const temInf = /<(?:[\w.-]+:)?inf(?:NFSe|Nfse)\b/i.test(texto)
    return temInf
      ? { tipo: 'nfse', raiz, evento: null }
      : { tipo: 'desconhecido', raiz, evento: null }
  }
  if (
    raiz === 'evento' ||
    raiz === 'eventonfse' ||
    raiz === 'pedregevento' ||
    raiz.startsWith('procevento')
  ) {
    return { tipo: 'evento', raiz, evento: extrairEvento(texto) }
  }
  if (raiz === 'dps' || raiz === 'pedidoregistro' || raiz === 'pedidoregistroevento') {
    return { tipo: 'dps', raiz, evento: null }
  }
  return { tipo: 'desconhecido', raiz, evento: null }
}

/** Atalho: o XML é uma NFS-e (documento fiscal) e pode virar nota. */
export function isDocumentoFiscalNfse(xml: string | Buffer | null | undefined): boolean {
  return classificarDocumentoNfseXml(xml).tipo === 'nfse'
}
