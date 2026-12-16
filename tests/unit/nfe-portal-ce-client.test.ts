import { describe, expect, it, vi } from 'vitest'
import {
  CookieJar,
  decodePortalHtml,
  encontrarDownloadXml,
  extrairXml,
  NfePortalCeClient,
  parsePortalHtml,
} from '../../electron/main/dfe/nfe-portal-ce-client'

const BASE = 'https://portal.test/pages/consultaChaveAcesso.jsf'
const CHAVE = '35260811222333000181550010000000482117391540'

function htmlResponse(html: string, init: ResponseInit = {}): Response {
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=ISO-8859-1', ...(init.headers ?? {}) },
    ...init,
  })
}

function formularioHtml(): string {
  return `<!DOCTYPE html><html><body>
    <form id="menu" action="/pages/menu.jsf" method="post">
      <input type="hidden" name="menu" value="menu" />
      <input type="hidden" name="javax.faces.ViewState" value="vs-menu" />
    </form>
    <form id="frm" action="/pages/consultaChaveAcesso.jsf;jsessionid=abc" method="post">
      <input type="hidden" name="frm" value="frm" />
      <input id="frm:chaveAcesso" name="frm:chaveAcesso" type="text" value="" />
      <input id="frm:btn" name="frm:btn" type="submit" value="Consultar" />
      <input type="hidden" name="javax.faces.ViewState" value="vs-1" />
    </form>
  </body></html>`
}

interface Route {
  method?: string
  urlIncludes: string
  respond: (url: string, init: RequestInit) => Response
}

function routedFetch(routes: Route[]) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const used = new Set<number>()
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url)
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ url: target, init: init ?? {} })
    const index = routes.findIndex(
      (route, i) =>
        !used.has(i) &&
        target.includes(route.urlIncludes) &&
        (!route.method || route.method === method),
    )
    if (index < 0) throw new Error(`rota inesperada: ${method} ${target}`)
    used.add(index)
    return routes[index]!.respond(target, init ?? {})
  }) as unknown as typeof fetch
  return { fetchImpl: impl, calls, impl }
}

describe('portal NF-e Ceará (mTLS, JSF) — parser', () => {
  it('acha o formulário da chave e ignora o menu', () => {
    const parsed = parsePortalHtml(formularioHtml())
    expect(parsed.forms).toHaveLength(2)
    const form = parsed.forms.find((item) => item.keyField)
    expect(form?.keyField).toBe('frm:chaveAcesso')
    expect(form?.submit).toMatchObject({ name: 'frm:btn', type: 'submit' })
    expect(form?.fields.map((f) => f.name)).toContain('javax.faces.ViewState')
  })

  it('decodifica ISO-8859-1 e entidades', () => {
    const bytes = Uint8Array.from([0x4e, 0x46, 0x2d, 0x65, 0x20, 0xe7, 0xe3, 0x6f]) // "NFe ção"
    expect(decodePortalHtml(bytes, 'text/html; charset=ISO-8859-1')).toContain('ção')
    const parsed = parsePortalHtml(
      '<form action="/x?a=1&amp;b=2"><input name="a" value="1&quot;2"/></form>',
    )
    expect(parsed.forms[0]?.action).toBe('/x?a=1&b=2')
    expect(parsed.forms[0]?.fields[0]?.value).toBe('1"2')
  })

  it('extrai XML embutido e encontra link de download', () => {
    const xml = '<nfeProc><NFe><infNFe Id="1"/></NFe></nfeProc>'
    expect(extrairXml(`<html><pre>${xml}</pre></html>`)?.toString()).toBe(xml)
    expect(
      encontrarDownloadXml(
        '<a href="/pages/downloadXml.jsf?id=9" title="Download">Baixar XML</a>',
        'https://nfe.test/pages/resultado.jsf',
      ),
    ).toBe('https://nfe.test/pages/downloadXml.jsf?id=9')
  })

  it('jar acumula, substitui e remove cookie expirado', () => {
    const jar = new CookieJar()
    const host = 'nfe.test'
    jar.absorb(['JSESSIONID=abc; Path=/; HttpOnly', 'OUTRO=1; Path=/'], host)
    expect(jar.header(host)).toContain('JSESSIONID=abc')
    jar.absorb(['JSESSIONID=def; Path=/'], host)
    expect(jar.header(host)).toContain('JSESSIONID=def')
    expect(jar.header(host)).not.toContain('JSESSIONID=abc')
    jar.absorb(['OUTRO=; Expires=Thu, 01 Jan 1970 00:00:00 GMT'], host)
    expect(jar.header(host)).not.toContain('OUTRO=')
  })

  it('jar nunca vaza cookie de sessão para outro host (redirect externo)', () => {
    const jar = new CookieJar()
    jar.absorb(['JSESSIONID=segredo; Path=/'], 'nfe.sefaz.ce.gov.br')
    expect(jar.header('nfe.sefaz.ce.gov.br')).toContain('JSESSIONID=segredo')
    expect(jar.header('malicioso.example')).toBe('')
  })
})

describe('portal NF-e Ceará (mTLS, JSF) — consulta completa', () => {
  it('abre o form, posta a chave com cookie/ViewState e baixa o XML', async () => {
    const xml = '<?xml version="1.0"?><nfeProc><NFe><infNFe Id="NFe35260"/></NFe></nfeProc>'
    const { fetchImpl, calls } = routedFetch([
      {
        method: 'GET',
        urlIncludes: 'consultaChaveAcesso.jsf',
        respond: () =>
          htmlResponse(formularioHtml(), {
            headers: { 'set-cookie': 'JSESSIONID=abc; Path=/; HttpOnly' },
          }),
      },
      {
        method: 'POST',
        urlIncludes: 'consultaChaveAcesso.jsf',
        respond: () =>
          new Response(null, { status: 302, headers: { location: '/pages/resultado.jsf' } }),
      },
      {
        method: 'GET',
        urlIncludes: 'resultado.jsf',
        respond: () =>
          htmlResponse('<html><a href="/pages/downloadXml.jsf?id=9">Baixar XML</a></html>'),
      },
      {
        method: 'GET',
        urlIncludes: 'downloadXml.jsf',
        respond: () =>
          new Response(xml, { status: 200, headers: { 'content-type': 'application/xml' } }),
      },
    ])

    const client = new NfePortalCeClient({ fetchImpl, baseUrl: BASE })
    const result = await client.consultarPorChave(CHAVE)
    expect(result.status).toBe('xml')
    expect(result.xml?.toString()).toContain('NFe35260')

    const post = calls.find((call) => (call.init.method ?? 'GET') === 'POST')
    expect(post?.url).toContain('/pages/consultaChaveAcesso.jsf')
    expect(new Headers(post?.init.headers).get('cookie')).toContain('JSESSIONID=abc')
    const body = String(post?.init.body)
    expect(body).toContain(`frm%3AchaveAcesso=${CHAVE}`)
    expect(body).toContain('javax.faces.ViewState=vs-1')
    expect(body).toContain('frm%3Abtn=Consultar')

    // O POST virou GET no redirect e o cookie foi mantido.
    const resultado = calls.find((call) => call.url.includes('resultado.jsf'))
    expect(resultado?.init.method ?? 'GET').toBe('GET')
    expect(new Headers(resultado?.init.headers).get('cookie')).toContain('JSESSIONID=abc')
  })

  it('XML embutido na página de resultado não precisa de segundo download', async () => {
    const xml = '<nfeProc><NFe><infNFe Id="embutido"/></NFe></nfeProc>'
    const { fetchImpl } = routedFetch([
      { method: 'GET', urlIncludes: 'consulta', respond: () => htmlResponse(formularioHtml()) },
      { method: 'POST', urlIncludes: 'consulta', respond: () => htmlResponse(`<pre>${xml}</pre>`) },
    ])
    const result = await new NfePortalCeClient({ fetchImpl, baseUrl: BASE }).consultarPorChave(
      CHAVE,
    )
    expect(result.status).toBe('xml')
    expect(result.xml?.toString()).toContain('embutido')
  })

  it('captcha nunca é resolvido: devolve captcha e para', async () => {
    const { fetchImpl } = routedFetch([
      {
        method: 'GET',
        urlIncludes: 'consulta',
        respond: () =>
          htmlResponse('<form><input name="codigoAcesso"/><img src="/captcha/1"/></form>'),
      },
    ])
    const result = await new NfePortalCeClient({ fetchImpl, baseUrl: BASE }).consultarPorChave(
      CHAVE,
    )
    expect(result.status).toBe('captcha')
  })

  it('mensagem de nota inexistente vira nao-encontrado', async () => {
    const { fetchImpl } = routedFetch([
      { method: 'GET', urlIncludes: 'consulta', respond: () => htmlResponse(formularioHtml()) },
      {
        method: 'POST',
        urlIncludes: 'consulta',
        respond: () =>
          htmlResponse('<div class="rf-msgs">Nota fiscal não encontrada</div>', {
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
      },
    ])
    const result = await new NfePortalCeClient({ fetchImpl, baseUrl: BASE }).consultarPorChave(
      CHAVE,
    )
    expect(result.status).toBe('nao-encontrado')
  })

  it('chave inválida nem toca a rede', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const result = await new NfePortalCeClient({ fetchImpl }).consultarPorChave('123')
    expect(result.status).toBe('erro')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('falha de rede vira erro tipado sem derrubar o processo', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('handshake TLS recusado')
    }) as unknown as typeof fetch
    const result = await new NfePortalCeClient({ fetchImpl, baseUrl: BASE }).consultarPorChave(
      CHAVE,
    )
    expect(result.status).toBe('erro')
    expect(result.detail).toContain('handshake')
  })
})
