export interface ManifestacaoInput {
  cnpj: string
  chaveAcesso: string
  tpEvento: string // 210210 etc
  tpAmb?: '1' | '2'
  nSeqEvento?: number
}

export function buildEventoEnvelope(input: ManifestacaoInput): string {
  const tpAmb = input.tpAmb ?? '1'
  const dhEvento = new Date().toISOString()
  const id = `ID${input.tpEvento}${input.chaveAcesso}`
  const desc =
    input.tpEvento === '210200'
      ? 'Confirmacao da Operacao'
      : input.tpEvento === '210210'
        ? 'Ciencia da Operacao'
        : input.tpEvento === '210220'
          ? 'Desconhecimento da Operacao'
          : 'Operacao nao Realizada'
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                 xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                 xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">
  <soap12:Body>
    <nfeRecepcaoEvento xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">
      <nfeDadosMsg>
        <envEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">
          <idLote>1</idLote>
          <evento versao="1.00">
            <infEvento Id="${id}">
              <cOrgao>91</cOrgao>
              <tpAmb>${tpAmb}</tpAmb>
              <CNPJ>${input.cnpj}</CNPJ>
              <chNFe>${input.chaveAcesso}</chNFe>
              <dhEvento>${dhEvento}</dhEvento>
              <tpEvento>${input.tpEvento}</tpEvento>
              <nSeqEvento>${input.nSeqEvento ?? 1}</nSeqEvento>
              <verEvento>1.00</verEvento>
              <detEvento versao="1.00">
                <descEvento>${desc}</descEvento>
              </detEvento>
            </infEvento>
          </evento>
        </envEvento>
      </nfeDadosMsg>
    </nfeRecepcaoEvento>
  </soap12:Body>
</soap12:Envelope>`
}

export async function enviarManifestacao(
  url: string,
  input: ManifestacaoInput,
  fetchImpl: typeof fetch,
): Promise<{ cStat: string; xMotivo: string }> {
  const body = buildEventoEnvelope(input)
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
    body,
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} na manifestacao DF-e`)
  }
  const text = await res.text()
  const cStatMatch = text.match(/<cStat>([^<]+)<\/cStat>/)
  const xMotivoMatch = text.match(/<xMotivo>([^<]+)<\/xMotivo>/)
  return {
    cStat: cStatMatch?.[1] ?? '',
    xMotivo: xMotivoMatch?.[1] ?? '',
  }
}
