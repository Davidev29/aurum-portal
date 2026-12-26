/**
 * Download de XML pelo Portal DFe da SVRS com certificado digital (mTLS).
 *
 * Páginas (exigem A1 do contribuinte relacionado ao documento):
 * - NF-e:  https://dfe-portal.svrs.rs.gov.br/NFESSL/DownloadXMLDFe
 * - NFC-e: https://dfe-portal.svrs.rs.gov.br/NFCESSL/DownloadXMLDFe
 *
 * O formulário é simples (sistema, OrigemSite, Ambiente, ChaveAcessoDfe) e a
 * resposta traz o XML completo num `var stringJson = { "xml": "..." };`.
 * Diferente da Distribuição de DF-e, este portal ATENDE O EMITENTE: é a via
 * autônoma para o XML das notas próprias. Nunca resolve captcha: se a página
 * pedir, falha fechado.
 */

import { DFE_MAX_PORTAL_BYTES, readResponseText } from './dfe-http-limits'

const BASE = 'https://dfe-portal.svrs.rs.gov.br'

/** Modelos que o Portal DFe da SVRS atende por chave (NF-e, NFC-e, CT-e, MDF-e, CT-e OS). */
export const SVRS_MODELOS = ['55', '65', '57', '58', '67'] as const
export type SvrsModelo = (typeof SVRS_MODELOS)[number]

export const SVRS_DOWNLOAD_XML_URLS: Record<SvrsModelo, string> = {
  '55': `${BASE}/NFESSL/DownloadXMLDFe`,
  '65': `${BASE}/NFCESSL/DownloadXMLDFe`,
  '57': `${BASE}/CTESSL/DownloadXMLDFe`,
  '58': `${BASE}/MDFESSL/DownloadXMLDFe`,
  '67': `${BASE}/CTESSL/DownloadXMLDFe`,
}

/** URL do portal por modelo tipado (sem fallback silencioso). */
export function svrsUrlDoModeloTipada(modelo: SvrsModelo): string {
  return SVRS_DOWNLOAD_XML_URLS[modelo]
}

/**
 * URL do portal por modelo da chave (fallback NF-e).
 * @deprecated use `svrsModeloDaChave` + `svrsUrlDoModeloTipada`; o fallback
 * silencioso mascara modelo inesperado. Mantido para compatibilidade.
 */
export function svrsUrlDoModelo(modelo: string | null | undefined): string {
  const mapa = SVRS_DOWNLOAD_XML_URLS as Record<string, string>
  return mapa[String(modelo ?? '')] ?? SVRS_DOWNLOAD_XML_URLS['55']
}

/** Modelo da chave de acesso quando o portal SVRS o atende; null fora disso. */
export function svrsModeloDaChave(chave: string | null | undefined): SvrsModelo | null {
  const digitos = (chave ?? '').replace(/\D/g, '')
  if (digitos.length !== 44) return null
  const modelo = digitos.slice(20, 22)
  return (SVRS_MODELOS as readonly string[]).includes(modelo) ? (modelo as SvrsModelo) : null
}

export type SvrsDownloadXmlStatus =
  'xml' | 'sem-acesso' | 'nao-encontrado' | 'captcha' | 'bloqueado' | 'erro'

/**
 * Por que o portal não atendeu por excesso de consultas:
 * - `portal`: o portal recusou esta chamada ("múltiplas consultas");
 * - `breaker-processo`: breaker em processo já armado, nenhuma chamada saiu;
 * - `limite-local`: janela local (orçamento durável) esgotada antes de chamar;
 * - `intervalo-minimo`: semáforo local de 61–70 min entre consultas do IP.
 */
export type SvrsBloqueioOrigem = 'portal' | 'breaker-processo' | 'limite-local' | 'intervalo-minimo'

interface SvrsResultBase {
  /** Mensagem do portal (sanitizada, sem chave/CNPJ). */
  mensagem: string | null
  httpStatus: number
}

/**
 * Resultado do download de UMA chave no Portal SVRS. União discriminada:
 * `xml` só existe com XML devolvido e conferido; `bloqueado` só existe com
 * `bloqueadoAte` e a origem do bloqueio — combinações impossíveis não são
 * representáveis, e o chamador é forçado a tratar cada status real.
 */
export type SvrsDownloadXmlResult =
  | (SvrsResultBase & { status: 'xml'; xml: string; mensagem: null })
  | (SvrsResultBase & {
      status: 'bloqueado'
      xml: null
      bloqueadoAte: string
      origemBloqueio: SvrsBloqueioOrigem
    })
  | (SvrsResultBase & { status: 'sem-acesso' | 'nao-encontrado' | 'captcha' | 'erro'; xml: null })

interface FormularioSvrs {
  action: string
  campos: Record<string, string>
}

/** Cache curto do formulário por URL: evita um GET por chave no mesmo lote. */
const formularioCache = new Map<string, { form: FormularioSvrs; expiraEm: number }>()
const FORM_TTL_MS = 10 * 60_000

function decodificarEntidades(texto: string): string {
  return texto
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function lerInputs(formTag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of formTag.matchAll(/<input\b([^>]*)>/gi)) {
    const attrs = m[1] ?? ''
    const name = attrs.match(/\bname="([^"]+)"/i)?.[1]
    if (!name) continue
    const tipo = attrs.match(/\btype="([^"]+)"/i)?.[1]?.toLowerCase() ?? 'text'
    // Radio só entra quando marcado (Ambiente=1 por padrão).
    if (tipo === 'radio' && !/\bchecked="(?:true|checked)"/i.test(attrs)) continue
    if (tipo === 'submit' || tipo === 'button') continue
    out[name] = attrs.match(/\bvalue="([^"]*)"/i)?.[1] ?? ''
  }
  return out
}

/**
 * Extrai o `stringJson` da resposta. O JSON é pretty-printed e o XML vem
 * escapado como string; um scanner de string JSON é mais seguro que regex
 * guloso quando o XML contém chaves.
 */
export function extrairXmlDaResposta(html: string): string | null {
  const marcador = html.search(/var\s+stringJson\s*=/)
  if (marcador < 0) return null
  const inicio = html.indexOf('{', marcador)
  if (inicio < 0) return null
  try {
    // Localiza o fim do objeto equilibrando chaves FORA de strings.
    let profundidade = 0
    let emString = false
    let escape = false
    for (let i = inicio; i < html.length; i++) {
      const c = html[i]
      if (emString) {
        if (escape) escape = false
        else if (c === '\\') escape = true
        else if (c === '"') emString = false
        continue
      }
      if (c === '"') emString = true
      else if (c === '{') profundidade += 1
      else if (c === '}') {
        profundidade -= 1
        if (profundidade === 0) {
          const obj = JSON.parse(html.slice(inicio, i + 1)) as { xml?: unknown }
          return typeof obj.xml === 'string' && obj.xml.trim().startsWith('<') ? obj.xml : null
        }
      }
    }
  } catch {
    return null
  }
  return null
}

/**
 * A página tem widget/campo de captcha real (não a menção `grecaptcha.reset()`
 * do script de limpeza). Usado pelo cliente Node e pela captura da sessão
 * manual resolvida pelo operador.
 */
export function svrsPaginaTemCaptcha(html: string): boolean {
  return /class="[^"]*g-recaptcha|id="g-recaptcha"|data-sitekey=|recaptcha\/api\.js|captchaParaValidar"\s+name=/i.test(
    html,
  )
}

/** Mensagem visível de erro do portal. */
export function extrairMensagemErro(html: string): string | null {
  const h4 = html.match(/<h4[^>]*class="[^"]*textoErro[^"]*"[^>]*>([\s\S]*?)<\/h4>/i)?.[1]
  if (h4)
    return decodificarEntidades(
      h4
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
  const span = html.match(/data-valmsg-for="ErroConsulta"[^>]*>([\s\S]*?)<\/span>/i)?.[1]
  if (span) return decodificarEntidades(span.replace(/<[^>]+>/g, ' ').trim()) || null
  return null
}

/** Classifica a mensagem visível do portal no status real da recusa (nunca 'xml'). */
export function classificarMensagemSvrs(
  mensagem: string | null,
): Exclude<SvrsDownloadXmlStatus, 'xml'> {
  const m = (mensagem ?? '').toLowerCase()
  if (/captcha|rob[oô]|recaptcha/.test(m)) return 'captcha'
  if (/m[uú]ltiplas consultas|ip n[aã]o autorizado|excesso de consultas|rate.?limit|429/.test(m))
    return 'bloqueado'
  if (/cnpj base.*difere|permiss|não autorizad|nao autorizad|não relacionad|nao relacionad/.test(m))
    return 'sem-acesso'
  if (
    /não (?:foi )?(?:encontrad|localizad)|nao (?:foi )?(?:encontrad|localizad)|inexistente|não consta|nao consta/.test(
      m,
    )
  )
    return 'nao-encontrado'
  return 'erro'
}

/**
 * Circuit breaker em processo: depois de "IP não autorizado devido múltiplas
 * consultas" nenhuma outra requisição sai até a janela expirar. O bloqueio do
 * job (next_retry_at) é durável; isto protege o resto do lote no mesmo run.
 */
const BLOQUEIO_MIN_MS = 60 * 60_000
const BLOQUEIO_TETO_MS = 6 * 60 * 60_000
let bloqueadoAteMs = 0
let recusasConsecutivas = 0

/** Estado do breaker (testes/observabilidade). */
export function svrsBloqueadoAte(): number {
  return bloqueadoAteMs
}

/** Reinicia o breaker (testes). */
export function resetSvrsBreaker(): void {
  bloqueadoAteMs = 0
  recusasConsecutivas = 0
}

/** Sincroniza o breaker em processo com o lock real gravado no orçamento. */
export function sincronizarBloqueioSvrs(ateMs: string | null): void {
  if (!ateMs) return
  const ms = Date.parse(ateMs)
  if (!Number.isFinite(ms)) return
  if (ms > bloqueadoAteMs) bloqueadoAteMs = ms
}

/** Duração escalada do próximo bloqueio (1h, 2h, 4h, 6h). */
export function duracaoBloqueioSvrs(recusas: number): number {
  return Math.min(BLOQUEIO_MIN_MS * 2 ** Math.max(recusas - 1, 0), BLOQUEIO_TETO_MS)
}

/** Limpa o cache do formulário (testes e troca de sessão). */
export function resetSvrsFormCache(): void {
  formularioCache.clear()
}

/**
 * Toda chamada ao portal tem prazo. Sem isso uma conexão pendurada deixava a
 * lane inteira presa no `inFlight` do worker até reiniciar o app (a fila
 * "nunca andava" sem nenhum erro visível).
 */
const FETCH_TIMEOUT_MS = 60_000

function sinalDeTimeout(ms = FETCH_TIMEOUT_MS): AbortSignal | undefined {
  try {
    return AbortSignal.timeout(ms)
  } catch {
    return undefined
  }
}

async function obterFormulario(
  fetchImpl: typeof fetch,
  url: string,
  agoraMs: number,
): Promise<FormularioSvrs> {
  const hit = formularioCache.get(url)
  if (hit && hit.expiraEm > agoraMs) return hit.form
  const res = await fetchImpl(url, {
    headers: { Accept: 'text/html' },
    signal: sinalDeTimeout(),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} na página de download XML da SVRS`)
  const html = await readResponseText(res, DFE_MAX_PORTAL_BYTES)
  const formHtml = html.match(/<form[^>]*id="frmDownloadXmlDfe"[\s\S]*?<\/form>/i)?.[0] ?? ''
  const formTag = formHtml.match(/<form[^>]*>/i)?.[0] ?? ''
  const action = formTag.match(/\baction="([^"]+)"/i)?.[1]
  if (!action) throw new Error('formulário de download XML da SVRS não encontrado')
  // Captcha real = widget/campo na página, não a menção `grecaptcha.reset()`
  // no script de limpeza do formulário.
  const temCaptcha = svrsPaginaTemCaptcha(html)
  if (temCaptcha) {
    // Captcha é decisão humana: nunca resolver.
    return { action, campos: { __captcha__: '1' } }
  }
  const form: FormularioSvrs = { action, campos: lerInputs(formHtml) }
  formularioCache.set(url, { form, expiraEm: agoraMs + FORM_TTL_MS })
  return form
}

export interface BaixarXmlSvrsInput {
  fetchImpl: typeof fetch
  chave: string
  ambiente?: '1' | '2'
  agoraMs?: number
  /** Override da URL da página (testes). */
  url?: string
}

/**
 * Baixa o XML completo de UMA chave no portal da SVRS.
 * Nunca lança por recusa do portal: devolve status classificado.
 */
export async function baixarXmlSvrs(input: BaixarXmlSvrsInput): Promise<SvrsDownloadXmlResult> {
  const chave = (input.chave ?? '').replace(/\D/g, '')
  if (chave.length !== 44) {
    return { status: 'erro', xml: null, mensagem: 'Chave inválida', httpStatus: 0 }
  }
  const modelo = svrsModeloDaChave(chave)
  if (!modelo) {
    return {
      status: 'erro',
      xml: null,
      mensagem: `Modelo ${chave.slice(20, 22)} não é atendido pelo Portal SVRS.`,
      httpStatus: 0,
    }
  }
  const url = input.url ?? svrsUrlDoModeloTipada(modelo)
  const agoraMs = input.agoraMs ?? Date.now()
  if (bloqueadoAteMs > agoraMs) {
    return {
      status: 'bloqueado',
      xml: null,
      mensagem: 'Portal SVRS temporariamente bloqueado por excesso de consultas.',
      httpStatus: 0,
      bloqueadoAte: new Date(bloqueadoAteMs).toISOString(),
      origemBloqueio: 'breaker-processo',
    }
  }
  let form: FormularioSvrs
  try {
    form = await obterFormulario(input.fetchImpl, url, agoraMs)
  } catch (err) {
    return {
      status: 'erro',
      xml: null,
      mensagem: err instanceof Error ? err.message : String(err),
      httpStatus: 0,
    }
  }
  if (form.campos.__captcha__) {
    recusasConsecutivas = 0
    return {
      status: 'captcha',
      xml: null,
      mensagem: 'A página exige captcha; intervenção humana necessária.',
      httpStatus: 200,
    }
  }
  const body = new URLSearchParams({
    ...form.campos,
    Ambiente: input.ambiente ?? form.campos.Ambiente ?? '1',
    ChaveAcessoDfe: chave,
  })
  let res: Response
  try {
    res = await input.fetchImpl(new URL(form.action, BASE).toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xml',
      },
      body: body.toString(),
      signal: sinalDeTimeout(),
    })
  } catch (err) {
    return {
      status: 'erro',
      xml: null,
      mensagem: err instanceof Error ? err.message : String(err),
      httpStatus: 0,
    }
  }
  const html = await readResponseText(res, DFE_MAX_PORTAL_BYTES)
  const xml = extrairXmlDaResposta(html)
  if (xml && xml.includes(chave)) {
    recusasConsecutivas = 0
    return { status: 'xml', xml, mensagem: null, httpStatus: res.status }
  }
  const mensagem = extrairMensagemErro(html)
  const status: Exclude<SvrsDownloadXmlStatus, 'xml'> = xml
    ? 'erro'
    : res.status === 429 || res.status === 403
      ? 'bloqueado'
      : classificarMensagemSvrs(mensagem)
  if (status === 'bloqueado') {
    recusasConsecutivas += 1
    bloqueadoAteMs = agoraMs + duracaoBloqueioSvrs(recusasConsecutivas)
    return {
      status,
      xml: null,
      mensagem: xml ? 'XML devolvido não corresponde à chave pedida' : mensagem,
      httpStatus: res.status,
      bloqueadoAte: new Date(bloqueadoAteMs).toISOString(),
      origemBloqueio: 'portal',
    }
  }
  if (status === 'sem-acesso' || status === 'nao-encontrado' || status === 'captcha') {
    // A resposta do portal não foi uma recusa: o escalonamento reinicia.
    recusasConsecutivas = 0
  }
  return {
    status,
    xml: null,
    mensagem: xml ? 'XML devolvido não corresponde à chave pedida' : mensagem,
    httpStatus: res.status,
  }
}
