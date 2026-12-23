/**
 * Consulta de protocolo da NF-e/NFC-e no ambiente autorizador da SEFAZ-CE
 * (SVRS desde 10/01/2022), autenticada por mTLS com o certificado A1.
 *
 * O serviço `NFeConsultaProtocolo4` NÃO devolve a NF-e completa: retorna
 * `retConsSitNFe` com `cStat`/`xMotivo`/`protNFe` (nProt, digVal, dhRecbto) e
 * eventos. Ele serve para: confirmar a existência da chave, detectar
 * cancelamento e obter o protocolo para compor o `nfeProc` quando o XML
 * original do emitente existir no acervo. Se algum dia o serviço devolver
 * `nfeProc`/`procNFe`, o XML é extraído e ingerido.
 */

import { DFE_MAX_XML_BYTES, readResponseText } from './dfe-http-limits'

export const NFE_CONSULTA_PROTOCOLO_URLS = {
  producao: 'https://nfe.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx',
  homologacao: 'https://nfe-homologacao.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx',
} as const

const SOAP_ACTION = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeConsultaProtocolo4/nfeConsultaNF'

export interface ConsultaProtocoloEvento {
  chaveAcesso: string
  tpEvento: string
  nSeqEvento: string | null
  xml: string
}

export type SituacaoProtocolo =
  'autorizada' | 'cancelada' | 'denegada' | 'inexistente' | 'desconhecida'

export interface ConsultaProtocoloResultado {
  cStat: string
  xMotivo: string
  chNFe: string | null
  nProt: string | null
  dhRecbto: string | null
  digVal: string | null
  /** Nota cancelada (cStat terminal ou evento 110111 no retorno). */
  cancelada: boolean
  /** Nota denegada pela SEFAZ (110/301/302/303). */
  denegada?: boolean
  /** Chave inexistente no autorizador (217). */
  inexistente?: boolean
  /** Veredito normalizado para a projeção de status. */
  situacao?: SituacaoProtocolo
  /** Eventos (cancelamento/CC-e) devolvidos junto da consulta. */
  eventos?: ConsultaProtocoloEvento[]
  /** XML completo do documento, apenas se o serviço devolver nfeProc/procNFe. */
  xml: Buffer | null
}

/** Envelope SOAP 1.2 do `consSitNFe` v4.00 (consulta não é assinada). */
export function buildConsultaProtocoloEnvelope(chave: string, tpAmb: '1' | '2' = '1'): string {
  if (!/^\d{44}$/.test(chave)) throw new Error('Chave de acesso invalida (44 digitos)')
  // Compacto de propósito: a SEFAZ rejeita com 588 caracteres de edição
  // (espaço/quebra de linha) entre as tags da mensagem de dados.
  return `<?xml version="1.0" encoding="UTF-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeConsultaProtocolo4"><consSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>${tpAmb}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${chave}</chNFe></consSitNFe></nfeDadosMsg></soap12:Body></soap12:Envelope>`
}

function tag(xml: string, nome: string): string | null {
  const m = xml.match(
    new RegExp(`<(?:\\w+:)?${nome}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${nome}>`, 'i'),
  )
  return m?.[1]?.trim() ?? null
}

function desescaparXml(texto: string): string {
  return texto
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

const CSTAT_CANCELADA = new Set(['101', '151', '155'])
const CSTAT_DENEGADA = new Set(['110', '301', '302', '303'])
const CSTAT_AUTORIZADA = new Set(['100', '150'])

/** Extrai os `procEventoNFe`/`evento` devolvidos na consulta de situação. */
function extrairEventos(texto: string): ConsultaProtocoloEvento[] {
  const eventos: ConsultaProtocoloEvento[] = []
  const blocos = texto.match(/<(?:\w+:)?procEventoNFe\b[\s\S]*?<\/(?:\w+:)?procEventoNFe>/gi) ?? []
  for (const xml of blocos) {
    const chaveAcesso = tag(xml, 'chNFe') ?? ''
    const tpEvento = tag(xml, 'tpEvento') ?? ''
    if (!/^\d{6}$/.test(tpEvento)) continue
    eventos.push({
      chaveAcesso: chaveAcesso.replace(/\D/g, ''),
      tpEvento,
      nSeqEvento: tag(xml, 'nSeqEvento'),
      xml,
    })
  }
  return eventos
}

/** Parser tolerante do `retConsSitNFe` (nunca lança por campo ausente). */
export function parseConsultaProtocolo(texto: string): ConsultaProtocoloResultado {
  const cStat = tag(texto, 'cStat') ?? ''
  const xMotivo = tag(texto, 'xMotivo') ?? ''
  const chNFe = tag(texto, 'chNFe')
  const infProt = texto.match(/<(?:\w+:)?infProt\b[\s\S]*?<\/(?:\w+:)?infProt>/i)?.[0] ?? ''
  const nProt = tag(infProt, 'nProt')
  const dhRecbto = tag(infProt, 'dhRecbto')
  const digVal = tag(infProt, 'digVal')
  const eventos = extrairEventos(texto)
  const temEventoCancelamento =
    /<(?:\w+:)?tpEvento>\s*11011[12]/.test(texto) ||
    eventos.some((e) => e.tpEvento === '110111' || e.tpEvento === '110112')
  const cancelada = CSTAT_CANCELADA.has(cStat) || temEventoCancelamento
  const denegada = CSTAT_DENEGADA.has(cStat)
  const inexistente = cStat === '217'
  const situacao: SituacaoProtocolo = cancelada
    ? 'cancelada'
    : denegada
      ? 'denegada'
      : inexistente
        ? 'inexistente'
        : CSTAT_AUTORIZADA.has(cStat)
          ? 'autorizada'
          : 'desconhecida'
  const proc =
    texto.match(/<(?:\w+:)?nfeProc\b[\s\S]*?<\/(?:\w+:)?nfeProc>/i)?.[0] ??
    texto.match(/<(?:\w+:)?procNFe\b[\s\S]*?<\/(?:\w+:)?procNFe>/i)?.[0] ??
    null
  const xml = proc ? Buffer.from(desescaparXml(proc), 'utf8') : null
  return {
    cStat,
    xMotivo,
    chNFe,
    nProt,
    dhRecbto,
    digVal,
    cancelada,
    denegada,
    inexistente,
    situacao,
    eventos,
    xml,
  }
}

export async function consultarProtocoloNfe(input: {
  fetchImpl: typeof fetch
  chave: string
  tpAmb?: '1' | '2'
  url?: string
}): Promise<ConsultaProtocoloResultado> {
  const tpAmb = input.tpAmb ?? '1'
  const url =
    input.url ??
    (tpAmb === '1' ? NFE_CONSULTA_PROTOCOLO_URLS.producao : NFE_CONSULTA_PROTOCOLO_URLS.homologacao)
  const res = await input.fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': `application/soap+xml; charset=utf-8; action="${SOAP_ACTION}"`,
      SOAPAction: SOAP_ACTION,
    },
    body: buildConsultaProtocoloEnvelope(input.chave, tpAmb),
  })
  const texto = await readResponseText(res, DFE_MAX_XML_BYTES).catch(() => '')
  if (!res.ok) throw new Error(`HTTP ${res.status} na consulta de protocolo NF-e`)
  return parseConsultaProtocolo(texto)
}
