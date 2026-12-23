import {
  DFE_MAX_HTTP_BYTES,
  DFE_MAX_INFLATE_AGREGADO_BYTES,
  DFE_MAX_XML_BYTES,
  gunzipComLimite,
  readResponseText,
} from './dfe-http-limits'

export interface DfeDocZip {
  nsu: string
  schema: string
  xml: string
}

export interface DistribuicaoResult {
  cStat: string
  xMotivo: string
  ultNsu: string
  maxNsu: string
  /** `NSUMin` da resposta (cStat 730: ultNSU anterior à janela disponível) — recovery igual ao CT-e/MDF-e. */
  nsuMin?: string
  documentos: DfeDocZip[]
  /** XML bruto da resposta SOAP — uso exclusivo em memória/temporário. */
  raw?: string
}

function padNsu(nsu: string): string {
  return nsu.padStart(15, '0')
}

export function buildEnvelope(
  cnpj: string,
  ultNsu: string,
  tpAmb: '1' | '2' = '1',
  cUF?: string | null,
): string {
  // cUFAutor é opcional (NT 2014.002, A04). Só é enviado quando a UF do
  // interessado é conhecida: um código fixo (o antigo 35/SP) descrevia a
  // empresa errada.
  const cUfTag = cUF ? `<cUFAutor>${cUF}</cUFAutor>` : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                 xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                 xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">
  <soap12:Body>
    <nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">
      <nfeDadosMsg>
        <distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
          <tpAmb>${tpAmb}</tpAmb>${cUfTag}
          <CNPJ>${cnpj}</CNPJ>
          <distNSU>
            <ultNSU>${padNsu(ultNsu)}</ultNSU>
          </distNSU>
        </distDFeInt>
      </nfeDadosMsg>
    </nfeDistDFeInteresse>
  </soap12:Body>
</soap12:Envelope>`
}

export async function consultarDistribuicao(
  url: string,
  cnpj: string,
  ultNsu: string,
  fetchImpl: typeof fetch,
  tpAmb: '1' | '2' = '1',
  cUF?: string | null,
): Promise<DistribuicaoResult> {
  const body = buildEnvelope(cnpj, ultNsu, tpAmb, cUF)
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/soap+xml; charset=utf-8',
      SOAPAction: 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse',
    },
    body,
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} na distribuicao DF-e`)
  }
  const text = await readResponseText(res, DFE_MAX_HTTP_BYTES)
  return parseDistribuicaoXml(text, ultNsu)
}

/**
 * Parse do `retDistDFeInt`. `tetoInflado` é o orçamento AGREGADO de bytes
 * descomprimidos da resposta: cada docZip respeita o teto individual no
 * `gunzip`, mas a soma também é limitada (vários docZips não podem inflar sem
 * limite). Ao estourar, os docZips seguintes são ignorados e o lote já lido
 * permanece.
 */
export function parseDistribuicaoXml(
  text: string,
  ultNsuFallback: string,
  tetoInflado: number = DFE_MAX_INFLATE_AGREGADO_BYTES,
): DistribuicaoResult {
  const cStatMatch = text.match(/<(?:\w+:)?cStat>([^<]+)<\/(?:\w+:)?cStat>/)
  const xMotivoMatch = text.match(/<(?:\w+:)?xMotivo>([^<]+)<\/(?:\w+:)?xMotivo>/)
  const ultNsuMatch = text.match(/<(?:\w+:)?ultNSU>([^<]+)<\/(?:\w+:)?ultNSU>/)
  const maxNsuMatch = text.match(/<(?:\w+:)?maxNSU>([^<]+)<\/(?:\w+:)?maxNSU>/)
  const nsuMinMatch = text.match(/<(?:\w+:)?NSUMin>([^<]+)<\/(?:\w+:)?NSUMin>/i)
  const cStat = cStatMatch?.[1]?.trim() ?? ''
  const xMotivo = xMotivoMatch?.[1]?.trim() ?? ''
  const ult = ultNsuMatch?.[1]?.trim() ?? ultNsuFallback
  const max = maxNsuMatch?.[1]?.trim() ?? ultNsuFallback

  const documentos: DfeDocZip[] = []
  let totalInflado = 0
  const docRegex = /<(?:\w+:)?docZip\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?docZip>/gi
  let m: RegExpExecArray | null
  while ((m = docRegex.exec(text)) !== null) {
    const attrs = m[1] ?? ''
    const nsuAttr = attrs.match(/\bNSU="([^"]+)"/i)
    const schemaAttr = attrs.match(/\bschema="([^"]+)"/i)
    const nsu = nsuAttr?.[1] ?? ''
    const schema = schemaAttr?.[1] ?? ''
    const rawContent = (m[2] ?? '').trim()
    let xml = ''
    if (rawContent.startsWith('<')) {
      xml = rawContent
    } else {
      const b64 = rawContent.replace(/\s+/g, '')
      try {
        const buf = Buffer.from(b64, 'base64')
        // Teto no inflate: gzip bomb de poucos KB não pode expandir sem limite.
        const descompactado = gunzipComLimite(buf, DFE_MAX_XML_BYTES).toString('utf8')
        xml = descompactado.trim().startsWith('<') ? descompactado : ''
      } catch {
        try {
          // Lote antigo/plain: só aceita se for XML de verdade (base64
          // corrompido decodifica para lixo binário).
          const plano = Buffer.from(b64, 'base64').toString('utf8')
          xml = plano.trim().startsWith('<') ? plano : ''
        } catch {
          xml = ''
        }
      }
    }
    if (xml) {
      totalInflado += Buffer.byteLength(xml, 'utf8')
      if (totalInflado > tetoInflado) break
    }
    documentos.push({ nsu, schema, xml })
  }

  return {
    cStat,
    xMotivo,
    ultNsu: ult,
    maxNsu: max,
    ...(nsuMinMatch?.[1] ? { nsuMin: nsuMinMatch[1].trim() } : {}),
    documentos,
    raw: text,
  }
}

/** Envelope de consulta por chave de acesso (consChNFe) — NT 2014.002, §3.7. */
export function buildEnvelopeConsChNFe(
  cnpj: string,
  chaveAcesso: string,
  tpAmb: '1' | '2' = '1',
  cUF?: string | null,
): string {
  const cUfTag = cUF ? `<cUFAutor>${cUF}</cUFAutor>` : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                 xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                 xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">
  <soap12:Body>
    <nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">
      <nfeDadosMsg>
        <distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
          <tpAmb>${tpAmb}</tpAmb>${cUfTag}
          <CNPJ>${cnpj}</CNPJ>
          <consChNFe>
            <chNFe>${chaveAcesso}</chNFe>
          </consChNFe>
        </distDFeInt>
      </nfeDadosMsg>
    </nfeDistDFeInteresse>
  </soap12:Body>
</soap12:Envelope>`
}

/**
 * Consulta um documento pela chave (retorna o lote com o XML, preferencialmente
 * o completo `procNFe`/`procCTe`/`procMDFe` para notas autorizadas).
 */
export async function consultarPorChave(
  url: string,
  cnpj: string,
  chaveAcesso: string,
  fetchImpl: typeof fetch,
  tpAmb: '1' | '2' = '1',
  cUF?: string | null,
): Promise<DistribuicaoResult> {
  const body = buildEnvelopeConsChNFe(cnpj, chaveAcesso, tpAmb, cUF)
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/soap+xml; charset=utf-8',
      SOAPAction: 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse',
    },
    body,
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} na consulta por chave DF-e`)
  }
  const text = await readResponseText(res, DFE_MAX_HTTP_BYTES)
  return parseDistribuicaoXml(text, '000000000000000')
}
