import { beforeEach, describe, expect, it } from 'vitest'
import {
  baixarXmlSvrs,
  extrairMensagemErro,
  extrairXmlDaResposta,
  resetSvrsBreaker,
  resetSvrsFormCache,
  svrsBloqueadoAte,
  svrsUrlDoModelo,
  SVRS_DOWNLOAD_XML_URLS,
} from '../../electron/main/dfe/svrs-download-xml-client'

const CHAVE = '23261254509552000159550010000055021046403270'
const XML = `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${CHAVE}"><ide><cUF>23</cUF></ide></infNFe></NFe><protNFe><infProt><chNFe>${CHAVE}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`

const FORM = `<html><form action="/NfeSSL/DownloadXmlDfe" autocomplete="off" id="frmDownloadXmlDfe" method="post">
<input id="sistema" name="sistema" type="hidden" value="Nfe" />
<input id="OrigemSite" name="OrigemSite" type="hidden" value="0" />
<input checked="True" id="Ambiente" name="Ambiente" type="radio" value="1" />
<input id="Ambiente" name="Ambiente" type="radio" value="2" />
<input id="ChaveAcessoDfe" name="ChaveAcessoDfe" type="text" value="" />
</form></html>`

function respostaXml(xml = XML): string {
  return `<html><script>var stringJson = ${JSON.stringify({ xml }, null, 2)};</script></html>`
}

function fetchRoteado(postHtml: string, opts: { formHtml?: string; postStatus?: number } = {}) {
  const chamadas: Array<{ url: string; body: string | null }> = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    chamadas.push({ url: u, body: init?.body ? String(init.body) : null })
    if ((init?.method ?? 'GET') === 'GET') {
      return new Response(opts.formHtml ?? FORM, { status: 200 })
    }
    return new Response(postHtml, { status: opts.postStatus ?? 200 })
  }) as unknown as typeof fetch
  return { fetchImpl, chamadas }
}

describe('download XML no Portal SVRS por certificado', () => {
  beforeEach(() => {
    resetSvrsFormCache()
    resetSvrsBreaker()
  })

  it('extrai o XML do stringJson mesmo com chaves e aspas escapadas', () => {
    const html = respostaXml()
    expect(extrairXmlDaResposta(html)).toBe(XML)
  })

  it('extrai a mensagem de erro do portal', () => {
    const html = `<h4 class="textoErro">CNPJ base do certificado digital (CNPJ8) informado difere do CNPJ base dos envolvidos (CNPJ8).</h4>`
    expect(extrairMensagemErro(html)).toMatch(/CNPJ base/)
  })

  it('envia o formulário com a chave e devolve o XML', async () => {
    const { fetchImpl, chamadas } = fetchRoteado(respostaXml())
    const res = await baixarXmlSvrs({ fetchImpl, chave: CHAVE })
    expect(res.status).toBe('xml')
    expect(res.xml).toBe(XML)
    expect(chamadas[0]?.url).toBe(SVRS_DOWNLOAD_XML_URLS['55'])
    expect(chamadas[1]?.url).toBe('https://dfe-portal.svrs.rs.gov.br/NfeSSL/DownloadXmlDfe')
    expect(chamadas[1]?.body).toContain(`ChaveAcessoDfe=${CHAVE}`)
    expect(chamadas[1]?.body).toContain('Ambiente=1')
    expect(chamadas[1]?.body).toContain('sistema=Nfe')
    // Radio não marcado não é enviado.
    expect(chamadas[1]?.body).not.toContain('Ambiente=2')
  })

  it('mapeia as páginas por modelo (NF-e, NFC-e, CT-e, MDF-e)', () => {
    expect(svrsUrlDoModelo('55')).toContain('/NFESSL/DownloadXMLDFe')
    expect(svrsUrlDoModelo('65')).toContain('/NFCESSL/DownloadXMLDFe')
    expect(svrsUrlDoModelo('57')).toContain('/CTESSL/DownloadXMLDFe')
    expect(svrsUrlDoModelo('67')).toContain('/CTESSL/DownloadXMLDFe')
    expect(svrsUrlDoModelo('58')).toContain('/MDFESSL/DownloadXMLDFe')
    expect(svrsUrlDoModelo('99')).toContain('/NFESSL/DownloadXMLDFe')
  })

  it('CT-e: usa a página e o action do CT-e lidos do portal', async () => {
    const chaveCte = `${CHAVE.slice(0, 20)}57${CHAVE.slice(22)}`
    const formCte = FORM.replace('/NfeSSL/DownloadXmlDfe', '/CteSSL/DownloadXmlDfe').replace(
      'value="Nfe"',
      'value="Cte"',
    )
    const { fetchImpl, chamadas } = fetchRoteado(respostaXml(XML.replaceAll(CHAVE, chaveCte)), {
      formHtml: formCte,
    })
    const res = await baixarXmlSvrs({ fetchImpl, chave: chaveCte })
    expect(res.status).toBe('xml')
    expect(chamadas[0]?.url).toContain('/CTESSL/DownloadXMLDFe')
    expect(chamadas[1]?.url).toContain('/CteSSL/DownloadXmlDfe')
    expect(chamadas[1]?.body).toContain('sistema=Cte')
  })

  it('MDF-e: usa a página e o action do MDF-e lidos do portal', async () => {
    const chaveMdfe = `${CHAVE.slice(0, 20)}58${CHAVE.slice(22)}`
    const formMdfe = FORM.replace('/NfeSSL/DownloadXmlDfe', '/MdfeSSL/DownloadXmlDfe').replace(
      'value="Nfe"',
      'value="Mdfe"',
    )
    const { fetchImpl, chamadas } = fetchRoteado(respostaXml(XML.replaceAll(CHAVE, chaveMdfe)), {
      formHtml: formMdfe,
    })
    const res = await baixarXmlSvrs({ fetchImpl, chave: chaveMdfe })
    expect(res.status).toBe('xml')
    expect(chamadas[0]?.url).toContain('/MDFESSL/DownloadXMLDFe')
    expect(chamadas[1]?.url).toContain('/MdfeSSL/DownloadXmlDfe')
    expect(chamadas[1]?.body).toContain('sistema=Mdfe')
  })

  it('CNPJ do certificado sem relação com a nota = sem-acesso', async () => {
    const { fetchImpl } = fetchRoteado(
      `<h4 class="textoErro">CNPJ base do certificado digital (CNPJ8) informado difere do CNPJ base dos envolvidos (CNPJ8).</h4>`,
    )
    const res = await baixarXmlSvrs({ fetchImpl, chave: CHAVE })
    expect(res.status).toBe('sem-acesso')
    expect(res.xml).toBeNull()
  })

  it('nota não encontrada é classificada (não é erro genérico)', async () => {
    const { fetchImpl } = fetchRoteado(
      `<h4 class="textoErro">NF-e não encontrada para a chave informada.</h4>`,
    )
    const res = await baixarXmlSvrs({ fetchImpl, chave: CHAVE })
    expect(res.status).toBe('nao-encontrado')
  })

  it('captcha nunca é resolvido: falha fechado', async () => {
    const { fetchImpl } = fetchRoteado(respostaXml(), {
      formHtml: FORM.replace('</form>', '<div class="g-recaptcha"></div></form>'),
    })
    const res = await baixarXmlSvrs({ fetchImpl, chave: CHAVE })
    expect(res.status).toBe('captcha')
  })

  it('menção a grecaptcha.reset() no script não é captcha', async () => {
    const { fetchImpl } = fetchRoteado(respostaXml(), {
      formHtml: `${FORM}<script>grecaptcha.reset();</script>`,
    })
    const res = await baixarXmlSvrs({ fetchImpl, chave: CHAVE })
    expect(res.status).toBe('xml')
  })

  it('excesso de consultas bloqueia e arma o circuit breaker', async () => {
    const { fetchImpl } = fetchRoteado(
      `<h4 class="textoErro">IP não autorizado devido múltiplas consultas</h4>`,
    )
    const res = await baixarXmlSvrs({ fetchImpl, chave: CHAVE })
    expect(res.status).toBe('bloqueado')
    expect(svrsBloqueadoAte()).toBeGreaterThan(Date.now())

    let chamadas = 0
    const fetch2 = (async () => {
      chamadas += 1
      return new Response('')
    }) as unknown as typeof fetch
    const res2 = await baixarXmlSvrs({ fetchImpl: fetch2, chave: CHAVE })
    expect(res2.status).toBe('bloqueado')
    expect(chamadas).toBe(0)
  })

  it('XML de outra chave é recusado', async () => {
    const { fetchImpl } = fetchRoteado(respostaXml(XML.replaceAll(CHAVE, '1'.repeat(44))))
    const res = await baixarXmlSvrs({ fetchImpl, chave: CHAVE })
    expect(res.status).toBe('erro')
    expect(res.xml).toBeNull()
  })

  it('falha HTTP na página vira erro, sem lançar', async () => {
    const fetchImpl = (async () => new Response('erro', { status: 500 })) as unknown as typeof fetch
    const res = await baixarXmlSvrs({ fetchImpl, chave: CHAVE })
    expect(res.status).toBe('erro')
    expect(res.httpStatus).toBe(0)
  })

  it('chave inválida nem faz requisição', async () => {
    let chamadas = 0
    const fetchImpl = (async () => {
      chamadas += 1
      return new Response('')
    }) as unknown as typeof fetch
    const res = await baixarXmlSvrs({ fetchImpl, chave: '123' })
    expect(res.status).toBe('erro')
    expect(chamadas).toBe(0)
  })
})
