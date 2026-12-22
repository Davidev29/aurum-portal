import { createHash, randomBytes } from 'node:crypto'

/**
 * OAuth2 Authorization Code + PKCE para cliente público de app desktop.
 * Funções puras (sem Electron): o Main usa o redirect loopback e guarda os
 * tokens no cofre; aqui só se monta a URL e se troca/renova o token.
 */

export type OAuthProvider = 'google' | 'microsoft' | 'zoho'

export interface OAuthEndpoints {
  authorizationEndpoint: string
  tokenEndpoint: string
}

export interface OAuthTokens {
  accessToken: string
  /** null quando o provedor não devolve refresh_token (ex.: renovação). */
  refreshToken: string | null
  /** ISO 8601 derivado de expires_in; null quando o provedor não informa. */
  expiresAt: string | null
  scopes: string[]
  /** id_token OIDC (quando concedido): fonte confiável de e-mail verificado. */
  idToken?: string
}

/** Endpoints padrão; Zoho é regional e deve ser sobrescrito via `endpoints`. */
const DEFAULT_ENDPOINTS: Record<OAuthProvider, OAuthEndpoints> = {
  google: {
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
  },
  microsoft: {
    authorizationEndpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenEndpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
  },
  zoho: {
    authorizationEndpoint: 'https://accounts.zoho.com/oauth/v2/auth',
    tokenEndpoint: 'https://accounts.zoho.com/oauth2/token',
  },
}

const DEFAULT_SCOPES: Record<OAuthProvider, string> = {
  google: 'openid email profile https://mail.google.com/',
  // Graph para envio e leitura; openid/profile/email dão o id_token com a
  // identidade da conta no consentimento.
  microsoft: 'openid profile email offline_access Mail.Send Mail.Read',
  zoho: 'ZohoMail.messages.ALL ZohoMail.accounts.READ',
}

export function defaultOAuthEndpoints(provider: OAuthProvider): OAuthEndpoints {
  return { ...DEFAULT_ENDPOINTS[provider] }
}

/** Escopos padrão como lista (resposta do token pode omitir `scope`). */
export function defaultOAuthScopes(provider: OAuthProvider): string[] {
  return DEFAULT_SCOPES[provider].split(' ').filter(Boolean)
}

function base64Url(data: Buffer): string {
  return data.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** S256 do RFC 7636: base64url(sha256(verifier)). */
export function createPkceChallenge(verifier: string): string {
  return base64Url(createHash('sha256').update(verifier).digest())
}

/**
 * Par PKCE novo. 48 bytes aleatórios viram 64 caracteres base64url, dentro do
 * intervalo 43–128 permitido pelo RFC 7636.
 */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(48))
  return { verifier, challenge: createPkceChallenge(verifier) }
}

export interface BuildAuthorizationUrlInput {
  provider: OAuthProvider
  clientId: string
  redirectUri: string
  state: string
  challenge: string
  loginHint?: string
  scope?: string
  /** Ex.: 'consent' para forçar a tela de consentimento e obter refresh_token. */
  prompt?: string
  endpoints?: OAuthEndpoints
}

/** Monta a URL de consentimento (navegador externo, redirect loopback). */
export function buildAuthorizationUrl(input: BuildAuthorizationUrlInput): string {
  const endpoints = input.endpoints ?? DEFAULT_ENDPOINTS[input.provider]
  const url = new URL(endpoints.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', input.clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('state', input.state)
  url.searchParams.set('code_challenge', input.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('scope', input.scope ?? DEFAULT_SCOPES[input.provider])
  if (input.loginHint) url.searchParams.set('login_hint', input.loginHint)
  if (input.prompt) url.searchParams.set('prompt', input.prompt)
  // Sem access_type=offline o Google/Zoho não emitem refresh_token.
  if (input.provider === 'google' || input.provider === 'zoho') {
    url.searchParams.set('access_type', 'offline')
  }
  return url.toString()
}

/** Erro estável do fluxo OAuth; `invalid_grant` sinaliza reconexão da conta. */
export class OAuthError extends Error {
  readonly code: string
  readonly status: number
  readonly description: string | null

  constructor(code: string, status: number, description?: string | null) {
    const clean =
      description
        ?.replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 300) || null
    super(clean ? `OAuth2: ${code} (${clean})` : `OAuth2: ${code}`)
    this.name = 'OAuthError'
    this.code = code
    this.status = status
    this.description = clean
  }
}

export interface ExchangeAuthorizationCodeInput {
  tokenEndpoint: string
  code: string
  verifier: string
  redirectUri: string
  clientId: string
  clientSecret?: string
  fetchImpl?: typeof fetch
}

export interface RefreshAccessTokenInput {
  tokenEndpoint: string
  refreshToken: string
  clientId: string
  clientSecret?: string
  fetchImpl?: typeof fetch
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readString(source: unknown, key: string): string | null {
  const value = asRecord(source)?.[key]
  return typeof value === 'string' ? value : null
}

function readExpiresIn(source: unknown): number | null {
  const value = asRecord(source)?.['expires_in']
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return null
}

function parseScopes(value: string | null): string[] {
  return value ? value.split(/\s+/).filter(Boolean) : []
}

/**
 * POST form-urlencoded no token endpoint e validação estrita da resposta.
 * Nunca loga nem inclui tokens na mensagem de erro.
 */
async function requestToken(
  tokenEndpoint: string,
  params: URLSearchParams,
  fetchImpl: typeof fetch,
): Promise<OAuthTokens> {
  const response = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: params.toString(),
    // Rede travada não pode deixar o IPC pendurado para sempre.
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }

  if (!response.ok) {
    throw new OAuthError(
      readString(data, 'error') ?? `oauth_http_${response.status}`,
      response.status,
      readString(data, 'error_description'),
    )
  }

  const accessToken = readString(data, 'access_token')
  if (!accessToken) {
    throw new OAuthError('invalid_token_response', response.status, 'access_token ausente')
  }
  const tokenType = readString(data, 'token_type')
  if (!tokenType || tokenType.toLowerCase() !== 'bearer') {
    throw new OAuthError(
      'invalid_token_response',
      response.status,
      'token_type diferente de Bearer',
    )
  }
  const expiresIn = readExpiresIn(data)
  return {
    accessToken,
    refreshToken: readString(data, 'refresh_token'),
    expiresAt: expiresIn === null ? null : new Date(Date.now() + expiresIn * 1000).toISOString(),
    scopes: parseScopes(readString(data, 'scope')),
    idToken: readString(data, 'id_token') ?? undefined,
  }
}

/** Troca o authorization code (com o verifier PKCE) por tokens. */
export async function exchangeAuthorizationCode(
  input: ExchangeAuthorizationCodeInput,
): Promise<OAuthTokens> {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    code_verifier: input.verifier,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
  })
  if (input.clientSecret) params.set('client_secret', input.clientSecret)
  return requestToken(input.tokenEndpoint, params, input.fetchImpl ?? fetch)
}

/** Renova o access token; o refresh_token devolvido pode vir ausente. */
export async function refreshAccessToken(input: RefreshAccessTokenInput): Promise<OAuthTokens> {
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: input.clientId,
  })
  if (input.clientSecret) params.set('client_secret', input.clientSecret)
  return requestToken(input.tokenEndpoint, params, input.fetchImpl ?? fetch)
}
