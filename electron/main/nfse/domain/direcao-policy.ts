import type { TomadaConsultada } from '../infrastructure/sefin-adapter'
import { classificarDocumentoNfseXml } from './documento-nfse'

/** Direção fiscal de uma NFS-e recebida pela distribuição nacional (ADN). */
export type NfseDirecaoFiscal = 'entrada' | 'saida' | 'indefinida'

function somenteDigitos(value: string | null | undefined): string {
  return String(value ?? '').replace(/\D/g, '')
}

function bloco(xml: string, nomes: string[]): string | null {
  for (const nome of nomes) {
    const re = new RegExp(
      `<(?:[\\w.-]+:)?${nome}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${nome}>`,
      'i',
    )
    const valor = re.exec(xml)?.[1]
    if (valor) return valor
  }
  return null
}

function tag(xml: string | null, nomes: string[]): string | null {
  if (!xml) return null
  for (const nome of nomes) {
    const re = new RegExp(`<(?:[\\w.-]+:)?${nome}\\b[^>]*>([^<]*)<\\/(?:[\\w.-]+:)?${nome}>`, 'i')
    const valor = re.exec(xml)?.[1]?.trim()
    if (valor) return valor
  }
  return null
}

/**
 * O ADN entrega TODOS os documentos em que o contribuinte aparece — como
 * tomador (entrada) OU como emitente (saída). Classificar pelo simples fato
 * de ter vindo da distribuição é errado.
 *
 * Regra (fail-closed): só afirma entrada/saída quando há evidência no XML ou
 * metadado do emitente. Sem evidência, devolve `indefinida` — nunca inventa.
 */
export function classificarDirecao(
  documentoCliente: string | null | undefined,
  tomada: Pick<TomadaConsultada, 'emitenteDocumento' | 'xmlBase64'>,
): NfseDirecaoFiscal {
  const cliente = somenteDigitos(documentoCliente)
  if (!cliente) return 'indefinida'

  let xml = ''
  try {
    if (tomada.xmlBase64) xml = Buffer.from(tomada.xmlBase64, 'base64').toString('utf8')
  } catch {
    xml = ''
  }

  // Evento/DPS/resumo não é NFS-e: não há participação fiscal a inferir.
  // Sem esta guarda o heurístico de CNPJ poderia carimbar direção num evento.
  if (xml && classificarDocumentoNfseXml(xml).tipo !== 'nfse') return 'indefinida'

  const prest = bloco(xml, ['prest', 'prestador', 'emit', 'emitente'])
  const toma = bloco(xml, ['toma', 'tomador', 'tomaServico'])
  const prestDoc = somenteDigitos(tag(prest, ['CNPJ', 'CPF']))
  const tomaDoc = somenteDigitos(tag(toma, ['CNPJ', 'CPF']))

  if (prestDoc && tomaDoc) {
    if (prestDoc === cliente) return 'saida'
    if (tomaDoc === cliente) return 'entrada'
    return 'indefinida'
  }
  if (prestDoc) return prestDoc === cliente ? 'saida' : 'entrada'
  if (tomaDoc) return tomaDoc === cliente ? 'entrada' : 'saida'

  const declarado = somenteDigitos(tomada.emitenteDocumento)
  if (declarado) return declarado === cliente ? 'saida' : 'entrada'

  // Último recurso: o primeiro documento no XML costuma ser o emitente.
  const primeiro = somenteDigitos(tag(xml, ['CNPJ', 'CPF']))
  if (primeiro) return primeiro === cliente ? 'saida' : 'entrada'
  return 'indefinida'
}

/** Rótulo exibido na interface. */
export const DIRECAO_LABEL: Record<NfseDirecaoFiscal, string> = {
  entrada: 'Entrada (tomada)',
  saida: 'Saída (prestada)',
  indefinida: 'Sem direção',
}
