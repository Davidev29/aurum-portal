/**
 * Transporte mTLS (mutual TLS) para o Portal Nacional da NFS-e (SEFIN).
 *
 * Fase 0+2 do plano de integração (`docs/INTEGRACAO_PORTAL_NACIONAL.md` §0):
 * injeta um `fetch` com certificado de cliente (PFX do cofre) no
 * `SefinNacionalAdapter`, que até aqui respondia sempre simulado por falta
 * de `fetchImpl`.
 *
 * Regras de segurança desta unidade:
 * - Só HTTPS, com `rejectUnauthorized: true` e mínimo TLS 1.2.
 * - A passphrase do PFX nunca aparece em log, erro, header ou URL — só é
 *   entregue ao `https.Agent`, por referência única (sem cópias via
 *   concatenação ou template string).
 * - Strings em JS são imutáveis: não há como "zerar" a passphrase com
 *   garantia. Mitigação: referência única, nenhum log, descarte da referência
 *   assim que possível (o script de spike faz isso). Nenhuma cópia é retida
 *   além do próprio `Agent`.
 * - Sem dependências novas: só `node:https` (+ `Response` global) e
 *   `node:crypto` (no adapter/spike, não aqui).
 * - Sem seguimento de redirect: a SEFIN não usa; 3xx chegam ao chamador
 *   como estão (nunca mascarados como sucesso).
 */

import { Agent, request as httpsRequest } from 'node:https'
import type { RequestOptions } from 'node:https'

export interface MtlsTransportOptions {
  /** PFX (PKCS#12) com certificado + chave privada do titular. */
  pfx: Buffer
  /** Senha do PFX. Nunca registrada em log. */
  passphrase: string
  /** Timeout total por requisição em ms (default 15000). */
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 15_000

function toRecordHeaders(
  headers: HeadersInit | undefined,
  fromRequest: Request | null,
): Record<string, string> {
  const out: Record<string, string> = {}
  const apply = (name: string, value: string): void => {
    out[name.toLowerCase()] = value
  }
  if (fromRequest) {
    fromRequest.headers.forEach((value, name) => apply(name, value))
  }
  if (!headers) return out
  if (headers instanceof Headers) {
    headers.forEach((value, name) => apply(name, value))
  } else if (Array.isArray(headers)) {
    for (const [name, value] of headers) apply(name, value)
  } else {
    for (const [name, value] of Object.entries(headers)) apply(name, value)
  }
  return out
}

/** Subconjunto de BodyInit suportado: o adapter só envia string (XML/JSON). */
function toRequestBody(body: BodyInit | null | undefined): string | Buffer | undefined {
  if (body === null || body === undefined) return undefined
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  throw new TypeError('Corpo de requisicao nao suportado pelo transporte mTLS (use string)')
}

interface CollectedResponse {
  status: number
  headers: Record<string, string>
  text: string
}

/**
 * Cria um `fetch` que apresenta o PFX como certificado de cliente (mTLS).
 * Compatível com `SefinNacionalAdapter`: usa `status` + `text()` da resposta.
 */
export function createMtlsFetch(opts: MtlsTransportOptions): typeof fetch {
  if (opts.pfx.length === 0) throw new TypeError('PFX vazio')
  if (opts.passphrase.length === 0) throw new TypeError('Senha do PFX vazia')
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs invalido')

  const agent = new Agent({
    pfx: opts.pfx,
    passphrase: opts.passphrase,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    keepAlive: true,
    // Contenção proposital: a Receita limita a 15 sessões simultâneas por
    // contribuinte — o pool local fica bem abaixo disso.
    maxSockets: 5,
  })

  const mtlsFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const urlText =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(urlText)
    if (url.protocol !== 'https:') {
      throw new TypeError('Transporte mTLS exige HTTPS')
    }
    const fromRequest = input instanceof Request ? input : null
    const method = (init?.method ?? fromRequest?.method ?? 'GET').toUpperCase()
    const headers = toRecordHeaders(init?.headers, fromRequest)
    const rawBody =
      init?.body !== undefined ? init.body : fromRequest ? await fromRequest.text() : undefined
    const body = toRequestBody(rawBody)

    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      ctrl.abort(new Error('Timeout do transporte mTLS'))
    }, timeoutMs)
    // Não segura o processo aberto por causa do timer.
    timer.unref()

    const external = init?.signal ?? fromRequest?.signal ?? null
    if (external) {
      if (external.aborted) {
        ctrl.abort(external.reason)
      } else {
        external.addEventListener('abort', () => ctrl.abort(external.reason), { once: true })
      }
    }

    const requestOptions: RequestOptions = {
      agent,
      method,
      headers,
      signal: ctrl.signal,
    }

    try {
      const collected = await new Promise<CollectedResponse>((resolve, reject) => {
        const req = httpsRequest(url, requestOptions, (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => {
            chunks.push(chunk)
          })
          res.on('end', () => {
            const responseHeaders: Record<string, string> = {}
            for (const [name, value] of Object.entries(res.headers)) {
              if (value === undefined) continue
              responseHeaders[name] = Array.isArray(value) ? value.join(', ') : value
            }
            resolve({
              status: res.statusCode ?? 0,
              headers: responseHeaders,
              text: Buffer.concat(chunks).toString('utf8'),
            })
          })
          res.on('error', (error: Error) => {
            reject(error)
          })
        })
        req.on('error', (error: Error) => {
          reject(error)
        })
        const abortListener = (): void => {
          const reason = ctrl.signal.reason
          req.destroy(reason instanceof Error ? reason : new Error('Requisicao abortada'))
        }
        ctrl.signal.addEventListener('abort', abortListener, { once: true })
        if (body !== undefined) req.write(body)
        req.end()
      })
      // NUNCA inclui pfx/passphrase em erros: `collected` só tem status/headers/texto.
      const status = collected.status >= 100 && collected.status <= 599 ? collected.status : 503
      // 204/205/304 não admitem corpo no construtor de Response.
      const responseBody =
        status === 204 || status === 205 || status === 304 ? null : collected.text
      return new Response(responseBody, { status, headers: collected.headers })
    } finally {
      clearTimeout(timer)
    }
  }

  return mtlsFetch as typeof fetch
}
