import { sign } from 'node:crypto'
import { pfxToPem } from '../nfse/infrastructure/xml-dsig'

/**
 * Cliente HTTP nativo do DT-e + SIGET (SEFAZ-CE), sem navegador.
 *
 * Por que existe: o DT-e autentica por certificado com um NONCE assinado (não
 * é mTLS), e os documentos fiscais ficam no SIGET, aberto em popup. Automatizar
 * isso por DOM é frágil por construção. Aqui replicamos exatamente o que a SPA
 * oficial faz, com HTTP puro:
 *
 *  1. GET  /obterNonce                      (nonce + digestAlgorithm)
 *  2. assinatura do nonce com a chave do PFX (o mesmo signData do Web PKI)
 *  3. POST /autenticarPorCertificadoDigital (multipart) -> token
 *  4. POST /carregarAplicacao               (URL do SIGET + token) -> URL logada
 *  5. SIGET: /SigetPortal/api/... com o header `tokenAcesso`
 *
 * O material do certificado nunca é logado. Erros carregam apenas etapa e status.
 */

export const DTE_API_BASE_URL = 'https://api.sefaz.ce.gov.br/PlataformaDTeSiget'
export const SIGET_PORTAL_BASE_URL = 'http://www2.sefaz.ce.gov.br/SigetPortal'

/** Rótulos e códigos usados pelo formulário oficial de pedido de XML de NF-e. */
export const SIGET_NFE_TIPO_EMITIDAS = 'NF-e Emitidas pelo Contribuinte Solicitante'
export const SIGET_NFE_TIPO_EMITIDAS_CODIGO = 0
export const SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS = 'Saídas (Destinadas a Terceiros)'
export const SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS_CODIGO = 2

export type FetchLike = typeof fetch

export interface DteCertificateMaterial {
  pfx: Buffer
  passphrase: string
}

export interface DteNonce {
  nonce: string
  digestAlgorithm: string
}

export interface DteEmpresa {
  codigo: number | string
  cnpj: string
  nome: string | null
  raw: unknown
}

export interface DteSession {
  token: string
  empresas: DteEmpresa[]
  usuario: unknown
  raw: unknown
}

export interface SigetSession {
  /** URL já autenticada devolvida pela SEFAZ. */
  url: string
  /** Token a enviar no header `tokenAcesso`. */
  token: string
}

export interface SigetPedidoXml {
  idReciboObterNfe: number | string
  icAtendido: string
  [key: string]: unknown
}

export interface SigetNfeFiltro {
  tipoNfe?: string
  tipoOperacao?: string
  dtI: string
  dtF: string
}

export interface SigetNfeLote extends Required<SigetNfeFiltro> {
  tipoNfeCodigo: number
  tipoOperacaoCodigo: number
  quantidadePedido: number
}

export interface SigetNfePedido {
  quantidadePedido: number
  valor: number
  lotes: SigetNfeLote[]
}

export interface DteSigetErrorOptions {
  status?: number
  retryAfterMs?: number
  cause?: unknown
}

/** Erro tipado por ETAPA: o worker decide backoff/intervenção sem raspar texto. */
export class DteSigetError extends Error {
  readonly stage: string
  readonly status?: number
  readonly retryAfterMs?: number

  constructor(stage: string, message: string, options: DteSigetErrorOptions = {}) {
    super(`[${stage}] ${message}`, options.cause ? { cause: options.cause } : undefined)
    this.name = 'DteSigetError'
    this.stage = stage
    this.status = options.status
    this.retryAfterMs = options.retryAfterMs
  }
}

function normalizarDigest(digestAlgorithm: string | null | undefined): string {
  const raw = (digestAlgorithm ?? 'SHA-256').trim().toUpperCase()
  switch (raw) {
    case 'SHA-1':
    case 'SHA1':
      return 'sha1'
    case 'SHA-256':
    case 'SHA256':
      return 'sha256'
    case 'SHA-384':
    case 'SHA384':
      return 'sha384'
    case 'SHA-512':
    case 'SHA512':
      return 'sha512'
    default:
      throw new DteSigetError('certificado', `Algoritmo de digest não suportado: ${raw}`)
  }
}

function certificadoDerBase64(certPem: string): string {
  return certPem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s+/g, '')
}

/**
 * Assina o nonce como o `signData` do Web PKI: hash do algoritmo informado
 * pelo servidor + assinatura PKCS#1 v1.5 (RSA), devolvidos em base64.
 * O certificado vai em DER base64, sem cabeçalho PEM.
 */
export function assinarNonceComPfx(
  material: DteCertificateMaterial,
  nonce: string,
  digestAlgorithm: string | null | undefined,
): { assinatura: string; certificado: string } {
  if (!nonce) throw new DteSigetError('certificado', 'Nonce vazio')
  const digest = normalizarDigest(digestAlgorithm)
  let pem: { certPem: string; keyPem: string }
  try {
    pem = pfxToPem(material.pfx, material.passphrase)
  } catch (err) {
    // pfxToPem já não expõe senha/material; repassamos só a mensagem.
    throw new DteSigetError('certificado', err instanceof Error ? err.message : 'PFX inválido', {
      cause: err,
    })
  }
  try {
    const assinatura = sign(digest, Buffer.from(nonce, 'utf8'), pem.keyPem).toString('base64')
    return { assinatura, certificado: certificadoDerBase64(pem.certPem) }
  } catch (err) {
    throw new DteSigetError('certificado', 'Falha ao assinar o nonce', { cause: err })
  }
}

/** Competência `AAAA-MM` no intervalo `ddMMyyyyHHmmss` esperado pelo SIGET. */
export function competenciaParaIntervaloSiget(competencia: string): { dtI: string; dtF: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia)) {
    throw new Error('competência inválida (use AAAA-MM)')
  }
  const [ano, mes] = competencia.split('-').map(Number)
  const ultimoDia = new Date(Date.UTC(ano!, mes!, 0)).getUTCDate()
  const dd = (n: number) => String(n).padStart(2, '0')
  return {
    dtI: `01${dd(mes!)}${ano}000000`,
    dtF: `${dd(ultimoDia)}${dd(mes!)}${ano}000000`,
  }
}

/**
 * Payload do `inserir-pedido` para um mês de NF-e emitidas pela empresa.
 * `quantidade` e `valor` vêm de `quantidade-arquivos` e `valor-taxa`.
 */
export function montarPedidoNfeEmitidas(input: {
  competencia: string
  quantidade: number
  valor: number
}): SigetNfePedido {
  const { dtI, dtF } = competenciaParaIntervaloSiget(input.competencia)
  return {
    quantidadePedido: input.quantidade,
    valor: input.valor,
    lotes: [
      {
        tipoNfe: SIGET_NFE_TIPO_EMITIDAS,
        tipoOperacao: SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS,
        tipoNfeCodigo: SIGET_NFE_TIPO_EMITIDAS_CODIGO,
        tipoOperacaoCodigo: SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS_CODIGO,
        dtI,
        dtF,
        quantidadePedido: input.quantidade,
      },
    ],
  }
}

/** `Retry-After` (segundos ou data HTTP) em milissegundos; null se ausente. */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  const raw = (value ?? '').trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) return Number(raw) * 1000
  const dateMs = Date.parse(raw)
  if (!Number.isFinite(dateMs)) return null
  return Math.max(0, dateMs - nowMs)
}

interface DteEnvelope<T> {
  resultado?: T
  excecao?: {
    codigo?: string
    mensagem?: string
    recomendacao?: string
    detalhe?: string
  } | null
}

function mensagemExcecao(excecao: NonNullable<DteEnvelope<unknown>['excecao']>): string {
  return (
    excecao.mensagem ??
    excecao.recomendacao ??
    excecao.detalhe ??
    (excecao.codigo ? `Erro ${excecao.codigo}` : 'Erro do portal')
  )
}

function desembrulharDte<T>(stage: string, body: DteEnvelope<T> | null): T {
  if (body?.excecao) throw new DteSigetError(stage, mensagemExcecao(body.excecao))
  if (body?.resultado === undefined || body?.resultado === null) {
    throw new DteSigetError(stage, 'Resposta do DT-e sem resultado')
  }
  return body.resultado
}

function normalizarEmpresas(raw: unknown): DteEmpresa[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => {
    const obj = (item ?? {}) as Record<string, unknown>
    const codigo = (obj.codigo ?? obj.codigoEmpresa ?? '') as number | string
    const cnpj = String(obj.cnpj ?? obj.cnpjEmpresa ?? '').replace(/\D/g, '')
    const nome = (obj.razaoSocial ?? obj.nome ?? obj.nomeEmpresa ?? null) as string | null
    return { codigo, cnpj, nome, raw: item }
  })
}

export interface DteClientOptions {
  fetchImpl?: FetchLike
  baseUrl?: string
  timeoutMs?: number
}

/** Login nativo no DT-e e abertura da aplicação SIGET. */
export class DteClient {
  private readonly fetchImpl: FetchLike
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(options: DteClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.baseUrl = (options.baseUrl ?? DTE_API_BASE_URL).replace(/\/+$/, '')
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  private async requestJson<T>(
    stage: string,
    path: string,
    init: { method?: 'GET' | 'POST'; body?: BodyInit; headers?: Record<string, string> } = {},
  ): Promise<T> {
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: init.headers,
        body: init.body,
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (err) {
      throw new DteSigetError(stage, 'Falha de rede ao acessar o DT-e', { cause: err })
    }
    const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
    if (response.status === 429) {
      throw new DteSigetError(stage, 'Excesso de requisições no DT-e', {
        status: 429,
        retryAfterMs: retryAfterMs ?? undefined,
      })
    }
    if (!response.ok) {
      throw new DteSigetError(stage, `DT-e respondeu ${response.status}`, {
        status: response.status,
        retryAfterMs: retryAfterMs ?? undefined,
      })
    }
    const text = await response.text()
    if (!text) return null as T
    try {
      return JSON.parse(text) as T
    } catch (err) {
      throw new DteSigetError(stage, 'Resposta do DT-e não é JSON', { cause: err })
    }
  }

  async obterNonce(): Promise<DteNonce> {
    const body = await this.requestJson<DteEnvelope<DteNonce>>('nonce', '/obterNonce')
    const resultado = desembrulharDte('nonce', body)
    if (!resultado?.nonce) throw new DteSigetError('nonce', 'Nonce ausente na resposta')
    return {
      nonce: resultado.nonce,
      digestAlgorithm: resultado.digestAlgorithm ?? 'SHA-256',
    }
  }

  /**
   * Autentica com o certificado. Quando `codigoEmpresa` é informado (empresa
   * escolhida entre as várias do certificado), o segundo passo já entra nela.
   */
  async autenticar(
    material: DteCertificateMaterial,
    options: { codigoEmpresa?: number | string } = {},
  ): Promise<DteSession> {
    const { nonce, digestAlgorithm } = await this.obterNonce()
    const { assinatura, certificado } = assinarNonceComPfx(material, nonce, digestAlgorithm)

    const form = new FormData()
    form.append('nonce', nonce)
    form.append('certificado', certificado)
    form.append('assinatura', assinatura)
    if (options.codigoEmpresa !== undefined) {
      form.append('codigoEmpresa', String(options.codigoEmpresa))
    }

    const body = await this.requestJson<DteEnvelope<Record<string, unknown>>>(
      'autenticacao',
      '/autenticarPorCertificadoDigital',
      { method: 'POST', body: form },
    )
    const resultado = desembrulharDte('autenticacao', body)
    const token = typeof resultado.token === 'string' ? resultado.token : ''
    if (!token) throw new DteSigetError('autenticacao', 'Token ausente na resposta')
    return {
      token,
      empresas: normalizarEmpresas(resultado.empresas),
      usuario: resultado.usuario ?? resultado.usuarios ?? null,
      raw: resultado,
    }
  }

  /** Troca o token do DT-e pela URL autenticada do SIGET. */
  async abrirSiget(token: string, sigetUrl: string = SIGET_PORTAL_BASE_URL): Promise<SigetSession> {
    if (!token) throw new DteSigetError('siget', 'Token vazio')
    const body = await this.requestJson<DteEnvelope<Record<string, unknown>>>(
      'siget',
      '/carregarAplicacao',
      {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: `${sigetUrl}${sigetUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`,
      },
    )
    const resultado = desembrulharDte('siget', body)
    const url = typeof resultado.url === 'string' ? resultado.url : ''
    if (!url) throw new DteSigetError('siget', 'URL do SIGET ausente na resposta')
    let sigetToken = token
    try {
      sigetToken = new URL(url).searchParams.get('token') ?? token
    } catch {
      /* URL relativa: mantém o token do DT-e */
    }
    return { url, token: sigetToken }
  }
}

export interface SigetClientOptions {
  token: string
  baseUrl?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
}

/** API do SIGET usada pela tela "Documentos Fiscais → Pedido de XML". */
export class SigetClient {
  private readonly token: string
  private readonly baseUrl: string
  private readonly fetchImpl: FetchLike
  private readonly timeoutMs: number

  constructor(options: SigetClientOptions) {
    if (!options.token) throw new DteSigetError('siget', 'Token do SIGET vazio')
    this.token = options.token
    this.baseUrl = (options.baseUrl ?? SIGET_PORTAL_BASE_URL).replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  private async request<T>(
    stage: string,
    path: string,
    options: {
      method?: 'GET' | 'POST'
      query?: Record<string, string | number | undefined>
      body?: unknown
      binary?: boolean
    } = {},
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}/api/${path.replace(/^\/+/, '')}`)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    let response: Response
    try {
      response = await this.fetchImpl(url.toString(), {
        method: options.method ?? 'GET',
        headers: {
          tokenAcesso: this.token,
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (err) {
      throw new DteSigetError(stage, 'Falha de rede ao acessar o SIGET', { cause: err })
    }
    const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
    if (response.status === 429) {
      throw new DteSigetError(stage, 'Excesso de requisições no SIGET', {
        status: 429,
        retryAfterMs: retryAfterMs ?? undefined,
      })
    }
    if (response.status === 401 || response.status === 403) {
      throw new DteSigetError(stage, 'Sessão do SIGET expirada ou não autorizada', {
        status: response.status,
      })
    }
    if (!response.ok) {
      throw new DteSigetError(stage, `SIGET respondeu ${response.status}`, {
        status: response.status,
      })
    }
    if (options.binary) return Buffer.from(await response.arrayBuffer()) as T
    const text = await response.text()
    if (!text) return null as T
    try {
      return JSON.parse(text) as T
    } catch (err) {
      throw new DteSigetError(stage, 'Resposta do SIGET não é JSON', { cause: err })
    }
  }

  /** Pedidos já feitos (situação, idReciboObterNfe, DAE etc.). */
  pedidosFeitos<T = SigetPedidoXml[]>(): Promise<T> {
    return this.request<T>('pedidos-feitos', 'pedido-nfe/pedidos-feitos')
  }

  /** Quantidade de XMLs disponíveis para o filtro (0 = nenhum). */
  quantidadeArquivos(filtro: SigetNfeFiltro): Promise<number> {
    return this.request<number>('quantidade-arquivos', 'pedido-nfe/quantidade-arquivos', {
      query: {
        tipoNfe: filtro.tipoNfe ?? SIGET_NFE_TIPO_EMITIDAS,
        tipoOperacao: filtro.tipoOperacao ?? SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS,
        dtI: filtro.dtI,
        dtF: filtro.dtF,
      },
    })
  }

  /** Valor (R$) do pedido; pode ser 0. NUNCA pagar DAE automaticamente. */
  valorTaxa(quantidade: number): Promise<number> {
    return this.request<number>('valor-taxa', 'pedido-nfe/valor-taxa', {
      query: { quantidade },
    })
  }

  inserirPedido<T = unknown>(pedido: SigetNfePedido): Promise<T> {
    return this.request<T>('inserir-pedido', 'pedido-nfe/inserir-pedido', {
      method: 'POST',
      body: pedido,
    })
  }

  listaPedidos<T = unknown>(): Promise<T> {
    return this.request<T>('lista-pedidos', 'pedido-nfe/lista-pedidos')
  }

  pedidoLotes<T = unknown>(id: number | string): Promise<T> {
    return this.request<T>('pedido-lotes', 'pedido-nfe/pedido-lotes', { query: { id } })
  }

  cancelarPedido<T = unknown>(idRecibo: number | string): Promise<T> {
    return this.request<T>('cancelar-pedido', 'pedido-nfe/cancelar-pedido', {
      query: { idRecibo },
    })
  }

  /** ZIP com os XMLs do pedido (download-servlet). */
  baixarXml(idReciboObterNfe: number | string): Promise<Buffer> {
    return this.request<Buffer>('download-xml', 'download-servlet', {
      query: { 'token-acesso': this.token, download: 'getArquivosXml', id: idReciboObterNfe },
      binary: true,
    })
  }

  baixarXmlPorLote(idReciboObterNfe: number | string, lote: number | string): Promise<Buffer> {
    return this.request<Buffer>('download-xml', 'download-servlet', {
      query: {
        'token-acesso': this.token,
        download: 'getArquivosXmlPorLote',
        id: idReciboObterNfe,
        lote,
      },
      binary: true,
    })
  }
}
