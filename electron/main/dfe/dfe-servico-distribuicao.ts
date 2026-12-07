import { parseDistribuicaoXml, type DistribuicaoResult } from './dfe-distribuicao-client'

/**
 * Clientes de distribuição DF-e dos Ambientes Nacionais de CT-e e MDF-e.
 *
 * Contratos (NT CT-e 2015.002 / NT MDF-e 2015.002; envelopes validados em
 * produção por coleções públicas de referência):
 * - CT-e: wrapper `cteDistDFeInteresse > cteDadosMsg`, `distDFeInt` v1.00 COM
 *   `cUFAutor`, sem cabeçalho. Operações: distNSU e consNSU.
 * - MDF-e: header SOAP `mdfeCabecMsg` (cUF + versaoDados 1.00), `mdfeDadosMsg`
 *   direto no Body, `distDFeInt` v1.00 SEM `cUFAutor`. Operações: distNSU/consNSU.
 * - `consChCTe`/`consChMDFe` NÃO constam das NTs oficiais — recuperação de
 *   documento usa apenas `consNSU` (NSU já conhecido).
 * - Consumo indevido: CT-e cStat 656; MDF-e cStat 678.
 *
 * O parse de `docZip` (gzip+base64) e de cStat/ultNSU/maxNSU é idêntico ao da
 * NF-e e reutiliza `parseDistribuicaoXml` sem alteração.
 */

export type DfeServicoDistribuicaoId = 'cte' | 'mdfe'

export interface DfeServicoDistribuicao {
  id: DfeServicoDistribuicaoId
  rotulo: string
  urls: { producao: string; homologacao: string }
  metodo: string
  namespaceWsdl: string
  namespaceMsg: string
  versao: string
  /** Códigos de cStat que significam consumo indevido (backoff), por serviço. */
  cstatConsumoIndevido: string[]
  /** Modelos aceitos vindos deste serviço (a fila CT-e mistura 57/67/64). */
  modelosAceitos: string[]
  /** tpEvento de cancelamento distribuído para estes documentos. */
  tpEventoCancelamento: string
}

export const SERVICOS_DISTRIBUICAO: Record<DfeServicoDistribuicaoId, DfeServicoDistribuicao> = {
  cte: {
    id: 'cte',
    rotulo: 'CT-e',
    urls: {
      producao: 'https://www1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx',
      homologacao: 'https://hom1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx',
    },
    metodo: 'cteDistDFeInteresse',
    namespaceWsdl: 'http://www.portalfiscal.inf.br/cte/wsdl/CTeDistribuicaoDFe',
    namespaceMsg: 'http://www.portalfiscal.inf.br/cte',
    versao: '1.00',
    cstatConsumoIndevido: ['656'],
    modelosAceitos: ['57', '67', '64'],
    tpEventoCancelamento: '110111',
  },
  mdfe: {
    id: 'mdfe',
    rotulo: 'MDF-e',
    urls: {
      producao: 'https://mdfe.svrs.rs.gov.br/ws/MDFeDistribuicaoDFe/MDFeDistribuicaoDFe.asmx',
      homologacao:
        'https://mdfe-homologacao.svrs.rs.gov.br/ws/MDFeDistribuicaoDFe/MDFeDistribuicaoDFe.asmx',
    },
    metodo: 'mdfeDistDFeInteresse',
    namespaceWsdl: 'http://www.portalfiscal.inf.br/mdfe/wsdl/MDFeDistribuicaoDFe',
    namespaceMsg: 'http://www.portalfiscal.inf.br/mdfe',
    versao: '1.00',
    cstatConsumoIndevido: ['678', '656'],
    modelosAceitos: ['58'],
    tpEventoCancelamento: '110111',
  },
}

export function servicoDistribuicao(id: DfeServicoDistribuicaoId): DfeServicoDistribuicao {
  return SERVICOS_DISTRIBUICAO[id]
}

export function isCstatConsumoIndevido(servico: DfeServicoDistribuicaoId, cStat: string): boolean {
  return SERVICOS_DISTRIBUICAO[servico].cstatConsumoIndevido.includes(cStat)
}

/** Sigla UF → código IBGE (2 dígitos). Fallback '35' (SP) quando desconhecida. */
const UF_IBGE: Record<string, string> = {
  AC: '12',
  AL: '27',
  AP: '16',
  AM: '13',
  BA: '29',
  CE: '23',
  DF: '53',
  ES: '32',
  GO: '52',
  MA: '21',
  MT: '51',
  MS: '50',
  MG: '31',
  PA: '15',
  PB: '25',
  PR: '41',
  PE: '26',
  PI: '22',
  RJ: '33',
  RN: '24',
  RS: '43',
  RO: '11',
  RR: '14',
  SC: '42',
  SP: '35',
  SE: '28',
  TO: '17',
}

export function ufCodigoIbge(uf: string | null | undefined): string {
  const sig = (uf ?? '').trim().toUpperCase()
  return UF_IBGE[sig] ?? '35'
}

function padNsu(nsu: string): string {
  return nsu.padStart(15, '0')
}

export type ConsultaServico = { tipo: 'distNSU'; ultNsu: string } | { tipo: 'consNSU'; nsu: string }

export interface EnvelopeServicoOptions {
  /** Código IBGE da UF (cUFAutor do CT-e / cUF do header MDF-e). Default '35'. */
  cUF?: string
}

export function buildEnvelopeServico(
  servicoId: DfeServicoDistribuicaoId,
  cnpj: string,
  consulta: ConsultaServico,
  tpAmb: '1' | '2' = '1',
  opts: EnvelopeServicoOptions = {},
): string {
  const s = SERVICOS_DISTRIBUICAO[servicoId]
  const cUF = opts.cUF ?? '35'
  const blocoConsulta =
    consulta.tipo === 'distNSU'
      ? `<distNSU><ultNSU>${padNsu(consulta.ultNsu)}</ultNSU></distNSU>`
      : `<consNSU><NSU>${padNsu(consulta.nsu)}</NSU></consNSU>`
  const cUFAutorTag = servicoId === 'cte' ? `<cUFAutor>${cUF}</cUFAutor>` : ''
  const distInt = `<distDFeInt xmlns="${s.namespaceMsg}" versao="${s.versao}"><tpAmb>${tpAmb}</tpAmb>${cUFAutorTag}<CNPJ>${cnpj}</CNPJ>${blocoConsulta}</distDFeInt>`

  if (servicoId === 'mdfe') {
    return `<?xml version="1.0" encoding="UTF-8"?>
<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">
  <soap12:Header>
    <mdfeCabecMsg xmlns="${s.namespaceWsdl}"><cUF>${cUF}</cUF><versaoDados>1.00</versaoDados></mdfeCabecMsg>
  </soap12:Header>
  <soap12:Body>
    <mdfeDadosMsg xmlns="${s.namespaceWsdl}">${distInt}</mdfeDadosMsg>
  </soap12:Body>
</soap12:Envelope>`
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">
  <soap12:Body>
    <cteDistDFeInteresse xmlns="${s.namespaceWsdl}">
      <cteDadosMsg>${distInt}</cteDadosMsg>
    </cteDistDFeInteresse>
  </soap12:Body>
</soap12:Envelope>`
}

export interface DistribuicaoServicoResult extends DistribuicaoResult {
  /** Menor NSU disponível (resposta 730 do MDF-e quando ultNSU é antigo demais). */
  nsuMin?: string
}

function anexarNsuMin(result: DistribuicaoResult): DistribuicaoServicoResult {
  const m = result.raw?.match(/<NSUMin>(\d+)<\/NSUMin>/i)
  return m?.[1] ? { ...result, nsuMin: m[1] } : result
}

async function postServico(
  servicoId: DfeServicoDistribuicaoId,
  url: string,
  body: string,
  fetchImpl: typeof fetch,
): Promise<DistribuicaoServicoResult> {
  const s = SERVICOS_DISTRIBUICAO[servicoId]
  const action = `${s.namespaceWsdl}/${s.metodo}`
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': `application/soap+xml; charset=utf-8; action="${action}"`,
      SOAPAction: action,
    },
    body,
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} na distribuicao ${s.rotulo}`)
  }
  const text = await res.text()
  return anexarNsuMin(parseDistribuicaoXml(text, '000000000000000'))
}

export async function consultarDistribuicaoServico(
  servicoId: DfeServicoDistribuicaoId,
  url: string,
  cnpj: string,
  ultNsu: string,
  fetchImpl: typeof fetch,
  tpAmb: '1' | '2' = '1',
  opts: EnvelopeServicoOptions = {},
): Promise<DistribuicaoServicoResult> {
  const body = buildEnvelopeServico(servicoId, cnpj, { tipo: 'distNSU', ultNsu }, tpAmb, opts)
  return postServico(servicoId, url, body, fetchImpl)
}

export async function consultarNsuServico(
  servicoId: DfeServicoDistribuicaoId,
  url: string,
  cnpj: string,
  nsu: string,
  fetchImpl: typeof fetch,
  tpAmb: '1' | '2' = '1',
  opts: EnvelopeServicoOptions = {},
): Promise<DistribuicaoServicoResult> {
  const body = buildEnvelopeServico(servicoId, cnpj, { tipo: 'consNSU', nsu }, tpAmb, opts)
  return postServico(servicoId, url, body, fetchImpl)
}
