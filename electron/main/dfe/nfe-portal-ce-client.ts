import { DFE_MAX_PORTAL_BYTES, readResponseBytes } from './dfe-http-limits'

/** Superfície mínima de `fetch` usada pelos clientes mTLS (testável). */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/**
 * Consulta de NF-e por chave no portal da SEFAZ-CE usando o certificado da
 * empresa (mTLS), sem navegador e sem captcha.
 *
 * O portal público `consultaNota.jsf` exige captcha; a rota
 * `https://nfe.sefaz.ce.gov.br/pages/consultaChaveAcesso.jsf` é HTTPS e exige
 * certificado de cliente no handshake TLS (verificado: sem certificado o
 * handshake falha). Com o A1 da empresa, o fluxo é um JSF comum:
 *
 *   GET  página  -> form (ViewState + campo da chave)
 *   POST chave   -> resultado (XML embutido ou link de download)
 *   GET  link    -> XML
 *
 * Este módulo não tenta resolver captcha: se a página pedir código impresso,
 * devolve `captcha` e o operador decide. O fetch mTLS é injetado (o mesmo
 * `createMtlsFetch` já usado pelo DF-e).
 */

export interface NfePortalCeConsultaResult {
  status: 'xml' | 'sem-xml' | 'captcha' | 'nao-encontrado' | 'erro'
  detail: string
  /** XML da NF-e/NFeProc quando `status === 'xml'`. */
  xml?: Buffer
  /** HTML final (para calibração/diagnóstico); nunca inclui dados do certificado. */
  html?: string
}

export interface NfePortalCeClientOptions {
  fetchImpl: FetchLike
  baseUrl?: string
  timeoutMs?: number
  maxRedirects?: number
}

export const NFE_PORTAL_CE_URL = 'https://nfe.sefaz.ce.gov.br/pages/consultaChaveAcesso.jsf'

interface FormField {
  name: string
  value: string
  type: string
}

interface ParsedForm {
  action: string
  method: string
  fields: FormField[]
  keyField: string | null
  submit: FormField | null
}

interface ParsedHtml {
  forms: ParsedForm[]
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g
  let match: RegExpExecArray | null
  while ((match = re.exec(tag))) {
    const name = match[1]!.toLowerCase()
    const raw = match[3] ?? match[4] ?? match[5] ?? ''
    attrs[name] = decodeEntities(raw)
  }
  return attrs
}

/**
 * Parser tolerante o suficiente para o JSF do portal: formulários, inputs e
 * botões. Não é um parser HTML geral de propósito (sem dependência nova).
 */
export function parsePortalHtml(html: string): ParsedHtml {
  const forms: ParsedForm[] = []
  const formRe = /<form\b[^>]*>([\s\S]*?)<\/form>/gi
  let formMatch: RegExpExecArray | null
  while ((formMatch = formRe.exec(html))) {
    const openTag = formMatch[0].slice(0, formMatch[0].indexOf('>') + 1)
    const attrs = parseAttributes(openTag)
    const body = formMatch[1] ?? ''
    const fields: FormField[] = []
    let keyField: string | null = null
    let submit: FormField | null = null

    const inputRe = /<input\b[^>]*>/gi
    let inputMatch: RegExpExecArray | null
    while ((inputMatch = inputRe.exec(body))) {
      const input = parseAttributes(inputMatch[0])
      const name = input['name']
      if (!name) continue
      const type = (input['type'] ?? 'text').toLowerCase()
      const field: FormField = { name, value: input['value'] ?? '', type }
      fields.push(field)
      if (!keyField && /chave/i.test(`${name} ${input['id'] ?? ''}`)) keyField = name
      if (!submit && (type === 'submit' || type === 'button')) submit = field
    }
    // <button name="..."> também submete JSF
    const buttonRe = /<button\b([^>]*)>/gi
    let buttonMatch: RegExpExecArray | null
    while ((buttonMatch = buttonRe.exec(body))) {
      const button = parseAttributes(`<button ${buttonMatch[1] ?? ''}>`)
      if (button['name'] && !submit) {
        submit = { name: button['name'], value: button['value'] ?? '', type: 'submit' }
        fields.push(submit)
      }
    }
    if (fields.length === 0) continue
    forms.push({
      action: attrs['action'] ?? '',
      method: (attrs['method'] ?? 'get').toLowerCase(),
      fields,
      keyField,
      submit,
    })
  }
  return { forms }
}

/** Converte o HTML (ISO-8859-1 no portal) em texto sem depender do charset do header. */
export function decodePortalHtml(bytes: Uint8Array, contentType?: string | null): string {
  const charset = /charset=([^;]+)/i
    .exec(contentType ?? '')?.[1]
    ?.trim()
    .toLowerCase()
  if (charset && charset !== 'iso-8859-1' && charset !== 'latin1') {
    try {
      return new TextDecoder(charset).decode(bytes)
    } catch {
      /* cai no latin1 */
    }
  }
  return new TextDecoder('latin1').decode(bytes)
}

function absoluteUrl(base: string, target: string): string {
  try {
    return new URL(target, base).toString()
  } catch {
    return target
  }
}

/**
 * Jar mínimo (JSESSIONID etc.) com redirects manuais para não perder Set-Cookie.
 * Cookies são escopados por HOST: um redirect para outro domínio nunca leva o
 * cookie de sessão do portal (evita vazamento de sessão entre origens).
 */
export class CookieJar {
  private readonly cookies = new Map<string, Map<string, string>>()

  header(host: string): string {
    const scope = this.cookies.get(host.toLowerCase())
    if (!scope) return ''
    return [...scope.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  absorb(setCookie: string[] | null | undefined, host: string): void {
    const key = host.toLowerCase()
    let scope = this.cookies.get(key)
    for (const raw of setCookie ?? []) {
      const [pair] = raw.split(';')
      const eq = pair?.indexOf('=') ?? -1
      if (!pair || eq <= 0) continue
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      if (!name) continue
      scope ??= new Map<string, string>()
      if (!value || /expires=thu, 01 jan 1970/i.test(raw)) scope.delete(name)
      else scope.set(name, value)
    }
    if (scope) {
      if (scope.size > 0) this.cookies.set(key, scope)
      else this.cookies.delete(key)
    }
  }
}

function setCookiesOf(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie()
  const raw = headers.get('set-cookie')
  return raw ? [raw] : []
}

export class NfePortalCeClient {
  private readonly fetchImpl: FetchLike
  private readonly baseUrl: string
  private readonly timeoutMs: number
  private readonly maxRedirects: number
  private readonly jar = new CookieJar()

  constructor(options: NfePortalCeClientOptions) {
    this.fetchImpl = options.fetchImpl
    this.baseUrl = options.baseUrl ?? NFE_PORTAL_CE_URL
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.maxRedirects = options.maxRedirects ?? 5
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    let currentUrl = url
    let method = (init.method ?? 'GET').toUpperCase()
    let body = init.body
    for (let hop = 0; hop <= this.maxRedirects; hop++) {
      const host = new URL(currentUrl).hostname
      const headers = new Headers(init.headers)
      const cookie = this.jar.header(host)
      if (cookie) headers.set('cookie', cookie)
      const response = await this.fetchImpl(currentUrl, {
        ...init,
        method,
        body,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      this.jar.absorb(setCookiesOf(response), host)
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        await response.body?.cancel().catch(() => undefined)
        if (!location) return response
        currentUrl = absoluteUrl(currentUrl, location)
        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && method === 'POST')
        ) {
          method = 'GET'
          body = undefined
        }
        continue
      }
      return response
    }
    throw new Error('redirecionamentos demais no portal da NF-e')
  }

  private async getText(url: string): Promise<{ html: string; finalUrl: string }> {
    const response = await this.request(url)
    if (!response.ok) throw new Error(`portal respondeu ${response.status}`)
    const bytes = await readResponseBytes(response, DFE_MAX_PORTAL_BYTES)
    return {
      html: decodePortalHtml(bytes, response.headers.get('content-type')),
      finalUrl: response.url || url,
    }
  }

  /** GET inicial: descobre o formulário da consulta por chave. */
  async abrirConsulta(): Promise<{ ok: boolean; captcha: boolean; detail: string }> {
    const { html, finalUrl } = await this.getText(this.baseUrl)
    this.lastUrl = finalUrl
    this.lastHtml = html
    if (pedeCaptcha(html)) return { ok: false, captcha: true, detail: 'captcha-na-pagina' }
    const form = escolherFormularioConsulta(parsePortalHtml(html))
    if (!form) return { ok: false, captcha: false, detail: 'formulario-nao-encontrado' }
    this.form = form
    return { ok: true, captcha: false, detail: 'formulario-pronto' }
  }

  private form: ParsedForm | null = null
  private lastUrl = ''
  private lastHtml = ''
  private actionUrl = ''

  /** Envia a chave e devolve o XML (embutido ou baixado). */
  async consultarPorChave(chave: string): Promise<NfePortalCeConsultaResult> {
    if (!/^\d{44}$/.test(chave)) {
      return { status: 'erro', detail: 'chave-invalida' }
    }
    try {
      if (!this.form) {
        const opened = await this.abrirConsulta()
        if (!opened.ok) {
          return {
            status: opened.captcha ? 'captcha' : 'erro',
            detail: opened.detail,
            html: this.lastHtml || undefined,
          }
        }
      }
      const form = this.form!
      this.actionUrl = absoluteUrl(this.lastUrl, form.action || this.lastUrl)
      const body = new URLSearchParams()
      for (const field of form.fields) {
        if (field.type === 'submit' || field.type === 'button' || field.type === 'image') continue
        body.append(field.name, field.value)
      }
      if (!form.keyField) return { status: 'erro', detail: 'campo-da-chave-nao-encontrado' }
      body.set(form.keyField, chave)
      if (form.submit) body.append(form.submit.name, form.submit.value)

      const response = await this.request(this.actionUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      })
      if (!response.ok) return { status: 'erro', detail: `portal respondeu ${response.status}` }
      const bytes = await readResponseBytes(response, DFE_MAX_PORTAL_BYTES)
      const html = decodePortalHtml(bytes, response.headers.get('content-type'))
      const finalUrl = response.url || this.actionUrl
      this.lastHtml = html
      this.lastUrl = finalUrl

      if (pedeCaptcha(html)) return { status: 'captcha', detail: 'captcha-na-consulta', html }

      const embedded = extrairXml(html)
      if (embedded) return { status: 'xml', detail: 'xml-embutido', xml: embedded, html }

      const downloadUrl = encontrarDownloadXml(html, finalUrl)
      if (downloadUrl) {
        const download = await this.request(downloadUrl)
        if (!download.ok)
          return { status: 'erro', detail: `download respondeu ${download.status}`, html }
        const data = await readResponseBytes(download, DFE_MAX_PORTAL_BYTES)
        const text = decodePortalHtml(data, download.headers.get('content-type'))
        const xml = extrairXml(text) ?? (pareceXml(text) ? data : null)
        if (xml) return { status: 'xml', detail: 'xml-baixado', xml: Buffer.from(xml), html }
        return { status: 'sem-xml', detail: 'download-sem-xml', html }
      }

      if (/n[ãa]o\s+(foi\s+)?encontrad|inexistente|sem\s+permiss/i.test(html)) {
        return { status: 'nao-encontrado', detail: 'mensagem-do-portal', html }
      }
      return { status: 'sem-xml', detail: 'sem-xml-na-resposta', html }
    } catch (err) {
      return {
        status: 'erro',
        detail: err instanceof Error ? err.message : String(err),
      }
    }
  }
}

function pedeCaptcha(html: string): boolean {
  return /captcha|C[óo]digo impresso ao lado/i.test(html)
}

function escolherFormularioConsulta(parsed: ParsedHtml): ParsedForm | null {
  const comChave = parsed.forms.find((form) => form.keyField)
  if (comChave) return comChave
  return (
    parsed.forms.find((form) =>
      form.fields.some((field) =>
        /javax\.faces\.ViewState|jakarta\.faces\.ViewState/i.test(field.name),
      ),
    ) ?? null
  )
}

function pareceXml(text: string): boolean {
  const head = text.slice(0, 400)
  return /<\?xml/i.test(head) || /<nfeProc\b|<NFe\b|<infNFe\b/i.test(head)
}

/** Extrai o primeiro bloco XML relevante do HTML (textarea/pre ou xml cru). */
export function extrairXml(html: string): Buffer | null {
  const nfeProc = /<nfeProc\b[\s\S]*?<\/nfeProc>/i.exec(html)
  if (nfeProc) return Buffer.from(nfeProc[0], 'utf8')
  const nfe = /<NFe\b[\s\S]*?<\/NFe>/i.exec(html)
  if (nfe) return Buffer.from(nfe[0], 'utf8')
  if (pareceXml(html)) return Buffer.from(html, 'utf8')
  return null
}

/** Acha link/botão de download do XML na página de resultado. */
export function encontrarDownloadXml(html: string, baseUrl: string): string | null {
  const anchors = /<a\b[^>]*>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = anchors.exec(html))) {
    const attrs = parseAttributes(match[0].slice(0, match[0].indexOf('>') + 1))
    const href = attrs['href']
    const text = match[1] ?? ''
    const title = `${attrs['title'] ?? ''} ${text}`
    if (!href) continue
    if (
      /xml/i.test(href) ||
      /(baixar|download|visualizar).{0,20}xml|xml.{0,20}(baixar|download)/i.test(title)
    ) {
      return absoluteUrl(baseUrl, decodeEntities(href))
    }
  }
  const inputs = /<input\b[^>]*>/gi
  while ((match = inputs.exec(html))) {
    const attrs = parseAttributes(match[0])
    if (/xml/i.test(attrs['onclick'] ?? '') && attrs['onclick']) {
      const url = /['"]([^'"]+)['"]/.exec(attrs['onclick'])?.[1]
      if (url) return absoluteUrl(baseUrl, url)
    }
  }
  return null
}
