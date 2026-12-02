/**
 * Mock HTTPS com mTLS obrigatório — harness de contrato da integração NFS-e (Fase 3).
 *
 * - CA + certificado de servidor + certificado de cliente GERADOS por execução
 *   (node-forge, em memória — nunca commitados, nenhum segredo em disco).
 * - Servidor exige certificado de cliente (`requestCert: true`,
 *   `rejectUnauthorized: true`): sem cert válido o handshake TLS é recusado
 *   antes de qualquer HTTP (o contador de requests prova isso nos testes).
 * - Rotas espelham os paths do `SefinNacionalAdapter`:
 *   POST /SefinNacional/dps, GET /SefinNacional/dps/:id,
 *   GET /SefinNacional/nfse/:chave, POST /SefinNacional/nfse/:chave/eventos.
 * - Respostas configuráveis por (método + path exato | RegExp):
 *   status/body/rawText/delay — para 201/400/500/timeout.
 * - Captura o último request (headers Idempotency-Key/X-Cert-Thumbprint + body)
 *   e se o mTLS foi validado — para asserção nos testes.
 */
import https from 'node:https'
import type { Socket } from 'node:net'
import type { TLSSocket } from 'node:tls'
import forge from 'node-forge'

export interface MtlsTestCredentials {
  caPem: string
  serverKeyPem: string
  serverCertPem: string
  clientKeyPem: string
  clientCertPem: string
}

function randomSerialHex(): string {
  return forge.util.bytesToHex(forge.random.getBytesSync(16))
}

function validityWindow(): { notBefore: Date; notAfter: Date } {
  return {
    notBefore: new Date(Date.now() - 24 * 60 * 60 * 1000),
    notAfter: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  }
}

/**
 * Gera CA + certs de servidor/cliente assinados pela CA, tudo em memória.
 * Chamada uma vez por `startMtlsMockServer()` — nada é persistido.
 */
export function generateMtlsTestCredentials(): MtlsTestCredentials {
  const caKeys = forge.pki.rsa.generateKeyPair(2048)
  const ca = forge.pki.createCertificate()
  ca.publicKey = caKeys.publicKey
  ca.serialNumber = randomSerialHex()
  const caValidity = validityWindow()
  ca.validity.notBefore = caValidity.notBefore
  ca.validity.notAfter = caValidity.notAfter
  const caAttrs = [{ name: 'commonName', value: 'MULTI-GOV NFS-e Test CA' }]
  ca.setSubject(caAttrs)
  ca.setIssuer(caAttrs)
  ca.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'keyUsage', keyCertSign: true, digitalSignature: true, cRLSign: true },
    { name: 'subjectKeyIdentifier' },
  ])
  ca.sign(caKeys.privateKey, forge.md.sha256.create())

  const issue = (
    commonName: string,
    extensions: Array<Record<string, unknown>>,
  ): { keyPem: string; certPem: string } => {
    const keys = forge.pki.rsa.generateKeyPair(2048)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = randomSerialHex()
    const validity = validityWindow()
    cert.validity.notBefore = validity.notBefore
    cert.validity.notAfter = validity.notAfter
    cert.setSubject([{ name: 'commonName', value: commonName }])
    cert.setIssuer(ca.subject.attributes)
    cert.setExtensions([
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'subjectKeyIdentifier' },
      { name: 'authorityKeyIdentifier' },
      ...extensions,
    ])
    cert.sign(caKeys.privateKey, forge.md.sha256.create())
    return {
      keyPem: forge.pki.privateKeyToPem(keys.privateKey),
      certPem: forge.pki.certificateToPem(cert),
    }
  }

  const server = issue('localhost', [
    { name: 'extKeyUsage', serverAuth: true },
    {
      name: 'subjectAltName',
      altNames: [
        { type: 2, value: 'localhost' },
        { type: 7, ip: '127.0.0.1' },
        { type: 7, ip: '::1' },
      ],
    },
  ])
  const client = issue('nfse-test-client', [{ name: 'extKeyUsage', clientAuth: true }])

  return {
    caPem: forge.pki.certificateToPem(ca),
    serverKeyPem: server.keyPem,
    serverCertPem: server.certPem,
    clientKeyPem: client.keyPem,
    clientCertPem: client.certPem,
  }
}

/** Empacota cert+chave do cliente em PFX (para o transporte de produção, que recebe `{pfx}`). */
export function createClientPfx(
  clientCertPem: string,
  clientKeyPem: string,
  passphrase: string,
): Buffer {
  const cert = forge.pki.certificateFromPem(clientCertPem)
  const key = forge.pki.privateKeyFromPem(clientKeyPem)
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(key, [cert], passphrase)
  return Buffer.from(forge.asn1.toDer(p12Asn1).getBytes(), 'binary')
}

export interface CapturedMtlsRequest {
  seq: number
  method: string
  path: string
  headers: Record<string, string | string[] | undefined>
  body: string
  /** true quando o socket TLS apresentou certificado de cliente válido. */
  mtlsAuthorized: boolean
  peerCommonName: string | null
}

export interface MockRouteBehavior {
  status?: number
  /** Corpo serializado como JSON (Content-Type application/json). */
  body?: unknown
  /** Corpo literal (XML/texto). Prevalece sobre `body` quando definido. */
  rawText?: string
  contentType?: string
  /** Atraso antes de responder — para exercitar timeout/abort. */
  delayMs?: number
}

interface BehaviorRule {
  method: string
  match: string | RegExp
  behavior: MockRouteBehavior
}

export interface MtlsMockServer {
  baseUrl: string
  port: number
  caPem: string
  clientCertPem: string
  clientKeyPem: string
  setBehavior(method: string, match: string | RegExp, behavior: MockRouteBehavior): void
  reset(): void
  requests: CapturedMtlsRequest[]
  lastRequest(): CapturedMtlsRequest | undefined
  requestCount(): number
  url(path?: string): string
  close(): Promise<void>
}

const MAX_BODY_BYTES = 8 * 1024 * 1024

function defaultResponse(
  method: string,
  path: string,
): { status: number; body: unknown; contentType: string } {
  if (method === 'POST' && path === '/SefinNacional/dps') {
    return {
      status: 201,
      body: {
        protocolo: 'MOCK-PROT-000001',
        chaveAcesso: 'MOCK-CHAVE-000001',
        situacao: 'recebido',
      },
      contentType: 'application/json',
    }
  }
  if (method === 'POST' && path.endsWith('/eventos')) {
    return {
      status: 201,
      body: { protocolo: 'MOCK-EVT-000001', situacao: 'registrado' },
      contentType: 'application/json',
    }
  }
  return { status: 200, body: { situacao: 'ok', path }, contentType: 'application/json' }
}

export async function startMtlsMockServer(): Promise<MtlsMockServer> {
  const creds = generateMtlsTestCredentials()
  const rules: BehaviorRule[] = []
  const requests: CapturedMtlsRequest[] = []
  const sockets = new Set<Socket>()
  let seq = 0

  const server = https.createServer(
    {
      key: creds.serverKeyPem,
      cert: creds.serverCertPem,
      ca: creds.caPem,
      requestCert: true,
      rejectUnauthorized: true,
    },
    (req, res) => {
      const chunks: Buffer[] = []
      let tooLarge = false
      req.on('data', (chunk: Buffer) => {
        if (chunks.reduce((n, c) => n + c.length, 0) + chunk.length > MAX_BODY_BYTES) {
          tooLarge = true
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (tooLarge) {
          res.writeHead(413, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ erro: 'corpo excede o limite do mock' }))
          return
        }
        const method = (req.method ?? 'GET').toUpperCase()
        const parsed = new URL(req.url ?? '/', 'https://localhost')
        const path = parsed.pathname
        const socket = req.socket as TLSSocket
        let peerCommonName: string | null = null
        try {
          const peer = socket.getPeerCertificate()
          const subject = (peer as { subject?: { CN?: string } } | null)?.subject
          peerCommonName = subject?.CN ?? null
        } catch {
          peerCommonName = null
        }
        const captured: CapturedMtlsRequest = {
          seq: ++seq,
          method,
          path,
          headers: { ...req.headers },
          body: Buffer.concat(chunks).toString('utf8'),
          mtlsAuthorized: socket.authorized === true,
          peerCommonName,
        }
        requests.push(captured)

        const rule = [...rules]
          .reverse()
          .find(
            (r) =>
              r.method === method &&
              (typeof r.match === 'string' ? r.match === path : r.match.test(path)),
          )
        const behavior = rule?.behavior ?? {}
        const fallback = defaultResponse(method, path)
        const status = behavior.status ?? fallback.status
        const contentType =
          behavior.contentType ??
          (behavior.rawText !== undefined ? 'text/plain' : fallback.contentType)
        const payload =
          behavior.rawText !== undefined
            ? behavior.rawText
            : JSON.stringify(behavior.body !== undefined ? behavior.body : fallback.body)

        const respond = () => {
          res.writeHead(status, { 'Content-Type': contentType })
          res.end(payload)
        }
        if (behavior.delayMs && behavior.delayMs > 0) setTimeout(respond, behavior.delayMs)
        else respond()
      })
    },
  )
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err)
    server.once('error', onError)
    server.listen(0, () => {
      server.off('error', onError)
      resolve()
    })
  })

  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  const baseUrl = `https://localhost:${port}`

  return {
    baseUrl,
    port,
    caPem: creds.caPem,
    clientCertPem: creds.clientCertPem,
    clientKeyPem: creds.clientKeyPem,
    setBehavior(method, match, behavior) {
      rules.push({ method: method.toUpperCase(), match, behavior })
    },
    reset() {
      rules.length = 0
      requests.length = 0
    },
    requests,
    lastRequest() {
      return requests[requests.length - 1]
    },
    requestCount() {
      return requests.length
    },
    url(path = '/') {
      return `${baseUrl}${path}`
    },
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve, reject) => {
        server.close((err: unknown) => {
          if (err) reject(err as Error)
          else resolve()
        })
      })
    },
  }
}

function toNodeHeaders(headers: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value
    })
    return out
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key] = value
    return out
  }
  for (const [key, value] of Object.entries(headers)) out[key] = String(value)
  return out
}

export interface MtlsFetchOptions {
  caPem: string
  /** Ausentes de propósito nos testes de handshake recusado. */
  certPem?: string
  keyPem?: string
  timeoutMs?: number
  rejectUnauthorized?: boolean
}

/**
 * `fetch` real sobre HTTPS com certificado de cliente (via `node:https`).
 * É o "transporte mínimo local" dos testes: respeita `signal` (abort do
 * adapter) e `timeoutMs` próprios, sem depender do `mtls-transport` de produção.
 */
export function createMtlsFetchImpl(options: MtlsFetchOptions): typeof fetch {
  const impl = (input: string | URL, init: RequestInit = {}): Promise<Response> =>
    new Promise<Response>((resolve, reject) => {
      let settled = false
      let timer: NodeJS.Timeout | undefined
      const signal = init.signal as AbortSignal | null | undefined
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
        fn()
      }
      const toError = (reason: unknown): Error =>
        reason instanceof Error ? reason : new DOMException('Requisicao abortada', 'AbortError')
      const onAbort = () => {
        req.destroy()
        finish(() => reject(toError(signal?.reason)))
      }

      const target = typeof input === 'string' ? input : input.toString()
      const req = https.request(
        target,
        {
          method: init.method ?? 'GET',
          headers: toNodeHeaders(init.headers),
          ca: options.caPem,
          cert: options.certPem,
          key: options.keyPem,
          rejectUnauthorized: options.rejectUnauthorized ?? true,
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () =>
            finish(() => {
              const text = Buffer.concat(chunks).toString('utf8')
              const responseHeaders = new Headers()
              for (const [key, value] of Object.entries(res.headers)) {
                if (value === undefined) continue
                if (Array.isArray(value)) {
                  for (const v of value) responseHeaders.append(key, v)
                } else {
                  responseHeaders.set(key, value)
                }
              }
              const status = res.statusCode ?? 0
              resolve({
                ok: status >= 200 && status < 300,
                status,
                statusText: res.statusMessage ?? '',
                headers: responseHeaders,
                url: target,
                text: async () => text,
                json: async () => JSON.parse(text),
              } as unknown as Response)
            }),
          )
        },
      )
      req.on('error', (err) => finish(() => reject(err)))
      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      if (options.timeoutMs != null) {
        timer = setTimeout(() => {
          req.destroy()
          finish(() =>
            reject(new DOMException(`timeout de ${options.timeoutMs}ms`, 'TimeoutError')),
          )
        }, options.timeoutMs)
      }
      const body = init.body
      if (body !== undefined && body !== null) {
        if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) {
          req.write(body as string | Uint8Array)
        } else if (body instanceof ArrayBuffer) {
          req.write(Buffer.from(body))
        } else {
          req.write(String(body))
        }
      }
      req.end()
    })
  return impl as unknown as typeof fetch
}
