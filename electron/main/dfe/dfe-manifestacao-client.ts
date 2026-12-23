import { SignedXml } from 'xml-crypto'
import { pfxToPem } from '../nfse/infrastructure/xml-dsig'
import { DFE_MAX_HTTP_BYTES, readResponseText } from './dfe-http-limits'

const RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'
const INCLUSIVE_C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature'
const DIGEST_SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1'

export interface ManifestacaoSigner {
  pfx: Buffer
  passphrase: string
}

/**
 * Assina o `infEvento` (enveloped, RSA-SHA1 + C14N inclusivo — perfil exigido
 * pelo XSD da SEFAZ para o lote de eventos; exclusive C14N é rejeitado com 225).
 */
export function signEventoEnveloped(xml: string, signer: ManifestacaoSigner): string {
  const pem = pfxToPem(signer.pfx, signer.passphrase)
  const idMatch = /<infEvento\b[^>]*\bId="([^"]+)"/.exec(xml)
  const id = idMatch?.[1]
  if (!id) throw new Error('Envelope de evento sem infEvento Id para assinatura')
  const signed = new SignedXml()
  signed.privateKey = pem.keyPem
  signed.publicCert = pem.certPem
  signed.signatureAlgorithm = RSA_SHA1
  signed.canonicalizationAlgorithm = INCLUSIVE_C14N
  signed.addReference({
    xpath: "//*[local-name(.)='infEvento']",
    transforms: [ENVELOPED, INCLUSIVE_C14N],
    digestAlgorithm: DIGEST_SHA1,
    uri: `#${id}`,
  })
  signed.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='infEvento']", action: 'after' },
  })
  const signedXml = signed.getSignedXml()
  if (!signedXml.includes('<Signature') || !signedXml.includes('<SignatureValue')) {
    throw new Error('Assinatura de evento inválida (sem bloco Signature)')
  }
  return signedXml
}

export interface ManifestacaoInput {
  cnpj: string
  chaveAcesso: string
  tpEvento: string // 210210 etc
  tpAmb?: '1' | '2'
  nSeqEvento?: number
}

/** dhEvento no padrão SEFAZ: AAAA-MM-DDThh:mm:ssTZD (offset local, sem ms). */
export function formatDhEvento(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMin)
  const tzd = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${tzd}`
  )
}

export function buildEventoXml(input: ManifestacaoInput): string {
  const tpAmb = input.tpAmb ?? '1'
  const dhEvento = formatDhEvento()
  const nSeq = input.nSeqEvento ?? 1
  // Padrão do Id (TIdEvento): "ID" + tpEvento(6) + chNFe(44) + nSeqEvento(2 dígitos)
  const id = `ID${input.tpEvento}${input.chaveAcesso}${String(nSeq).padStart(2, '0')}`
  const desc =
    input.tpEvento === '210200'
      ? 'Confirmacao da Operacao'
      : input.tpEvento === '210210'
        ? 'Ciencia da Operacao'
        : input.tpEvento === '210220'
          ? 'Desconhecimento da Operacao'
          : 'Operacao nao Realizada'
  // XML compacto sem quebras de linha/indentação para canonicalização C14N determinística
  return `<evento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><infEvento Id="${id}"><cOrgao>91</cOrgao><tpAmb>${tpAmb}</tpAmb><CNPJ>${input.cnpj}</CNPJ><chNFe>${input.chaveAcesso}</chNFe><dhEvento>${dhEvento}</dhEvento><tpEvento>${input.tpEvento}</tpEvento><nSeqEvento>${nSeq}</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>${desc}</descEvento></detEvento></infEvento></evento>`
}

export function wrapEventoSoapEnvelope(eventoXml: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"><envEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><idLote>1</idLote>${eventoXml}</envEvento></nfeDadosMsg></soap12:Body></soap12:Envelope>`
}

export function buildEventoEnvelope(input: ManifestacaoInput): string {
  return wrapEventoSoapEnvelope(buildEventoXml(input))
}

export async function enviarManifestacao(
  url: string,
  input: ManifestacaoInput,
  fetchImpl: typeof fetch,
  signer?: ManifestacaoSigner,
): Promise<{ cStat: string; xMotivo: string }> {
  // IMPORTANTE: Assinar o elemento <evento> isoladamente ANTES de envelopar no SOAP!
  // Se assinar o envelope SOAP completo, o C14N inclusivo propaga xmlns:soap12/xsi/xsd
  // para <infEvento>, e quando o servidor SEFAZ extrai <evento> do SOAP para validar,
  // esses namespaces do SOAP desaparecem e a assinatura falha com cStat 297!
  const eventoXml = buildEventoXml(input)
  const signedEvento =
    signer?.pfx?.length && signer.passphrase ? signEventoEnveloped(eventoXml, signer) : eventoXml
  const body = wrapEventoSoapEnvelope(signedEvento)
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      // SOAP 1.2: a action vai no parâmetro action do Content-Type
      // (o endpoint RecepcaoEvento rejeita sem ela: "valid soap action").
      // AN: método nfeRecepcaoEventoNF, sem o esquema http:// na action.
      'Content-Type':
        'application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEventoNF"',
      SOAPAction: 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEventoNF',
    },
    body,
  })
  if (!res.ok) {
    // Inclui o fault SOAP (sem dados sensíveis) para diagnóstico em log.
    // Leitura com teto em bytes (nunca res.text() sem limite).
    const fault = await readResponseText(res, DFE_MAX_HTTP_BYTES).catch(() => '')
    const detail = fault.replace(/\s+/g, ' ').trim().slice(0, 1200)
    throw new Error(`HTTP ${res.status} na manifestacao DF-e${detail ? `: ${detail}` : ''}`)
  }
  const text = await readResponseText(res, DFE_MAX_HTTP_BYTES)
  // A resposta traz o cStat do LOTE (128 = processado) e o cStat do EVENTO
  // dentro de <infEvento> (135 = registrado e vinculado). Vale o do evento.
  const cStats = [...text.matchAll(/<cStat>([^<]+)<\/cStat>/g)].map((m) => (m[1] ?? '').trim())
  const motivos = [...text.matchAll(/<xMotivo>([^<]+)<\/xMotivo>/g)].map((m) => (m[1] ?? '').trim())
  const lastIndex = cStats.length - 1
  return {
    cStat: lastIndex >= 0 ? (cStats[lastIndex] ?? '') : '',
    xMotivo: lastIndex >= 0 ? (motivos[lastIndex] ?? motivos[0] ?? '') : (motivos[0] ?? ''),
  }
}
