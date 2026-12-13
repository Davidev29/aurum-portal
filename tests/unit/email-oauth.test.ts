import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  OAuthError,
  buildAuthorizationUrl,
  createPkceChallenge,
  createPkcePair,
  exchangeAuthorizationCode,
  refreshAccessToken,
  type BuildAuthorizationUrlInput,
  type OAuthEndpoints,
} from '../../electron/main/email/oauth'

interface RecordedRequest {
  url: string
  init: RequestInit | undefined
}

type Responder = (request: RecordedRequest) => Response | Promise<Response>

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** fetch falso: nenhum teste toca a rede. */
function createFetchMock(responders: Responder[]): {
  fetchImpl: typeof fetch
  requests: RecordedRequest[]
} {
  const requests: RecordedRequest[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const request: RecordedRequest = { url: String(input), init }
    requests.push(request)
    const responder = responders.shift()
    if (!responder) throw new Error(`fetch inesperado: ${request.url}`)
    return responder(request)
  }
  return { fetchImpl, requests }
}

function headerOf(init: RequestInit | undefined, name: string): string | null {
  const headers = init?.headers
  if (!headers) return null
  if (headers instanceof Headers) return headers.get(name)
  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => key?.toLowerCase() === name.toLowerCase())
    return found?.[1] ?? null
  }
  for (const [key, value] of Object.entries(headers as Record<string, string>)) {
    if (key.toLowerCase() === name.toLowerCase()) return value
  }
  return null
}

const endpoints: OAuthEndpoints = {
  authorizationEndpoint: 'https://id.example.test/authorize',
  tokenEndpoint: 'https://id.example.test/token',
}

function authorizationUrl(overrides: Partial<BuildAuthorizationUrlInput> = {}): URL {
  return new URL(
    buildAuthorizationUrl({
      provider: 'google',
      clientId: 'client-1',
      redirectUri: 'http://127.0.0.1:53682/callback',
      state: 'state-1',
      challenge: 'challenge-1',
      endpoints,
      ...overrides,
    }),
  )
}

const baseExchange = {
  tokenEndpoint: endpoints.tokenEndpoint,
  code: 'code-1',
  verifier: 'verifier-1',
  redirectUri: 'http://127.0.0.1:53682/callback',
  clientId: 'client-1',
}

describe('e-mail — OAuth2 PKCE', () => {
  it('gera verifier longo/alfanumérico e challenge S256', () => {
    const pair = createPkcePair()
    expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/)
    expect(pair.challenge).toBe(createHash('sha256').update(pair.verifier).digest('base64url'))
    expect(pair.challenge).toBe(createPkceChallenge(pair.verifier))
    expect(pair.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('não repete o par entre chamadas', () => {
    expect(createPkcePair().verifier).not.toBe(createPkcePair().verifier)
  })

  it('monta a URL de autorização com todos os parâmetros PKCE', () => {
    const url = authorizationUrl()
    expect(`${url.origin}${url.pathname}`).toBe(endpoints.authorizationEndpoint)
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe('client-1')
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:53682/callback')
    expect(url.searchParams.get('state')).toBe('state-1')
    expect(url.searchParams.get('code_challenge')).toBe('challenge-1')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('inclui login_hint e respeita escopo customizado', () => {
    const url = authorizationUrl({ loginHint: 'david@example.com', scope: 'escopo.customizado' })
    expect(url.searchParams.get('login_hint')).toBe('david@example.com')
    expect(url.searchParams.get('scope')).toBe('escopo.customizado')
  })

  it('usa escopo padrão coerente com cada provedor', () => {
    expect(authorizationUrl({ provider: 'google' }).searchParams.get('scope')).toContain(
      'mail.google.com',
    )
    expect(authorizationUrl({ provider: 'microsoft' }).searchParams.get('scope')).toContain(
      'Mail.Send',
    )
    expect(authorizationUrl({ provider: 'zoho' }).searchParams.get('scope')).toContain('ZohoMail')
  })

  it('troca o authorization code por tokens e valida a resposta', async () => {
    const { fetchImpl, requests } = createFetchMock([
      () =>
        jsonResponse({
          access_token: 'access-1',
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'refresh-1',
          scope: 'scope.a scope.b',
        }),
    ])
    const before = Date.now()
    const tokens = await exchangeAuthorizationCode({ ...baseExchange, fetchImpl })

    expect(tokens.accessToken).toBe('access-1')
    expect(tokens.refreshToken).toBe('refresh-1')
    expect(tokens.scopes).toEqual(['scope.a', 'scope.b'])
    const expiresAt = Date.parse(tokens.expiresAt ?? '')
    expect(expiresAt).toBeGreaterThanOrEqual(before + 3_600_000)
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 3_600_000)

    const request = requests[0]!
    expect(request.url).toBe(endpoints.tokenEndpoint)
    expect(request.init?.method).toBe('POST')
    expect(headerOf(request.init, 'content-type')).toBe('application/x-www-form-urlencoded')
    const body = new URLSearchParams(String(request.init?.body))
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('code-1')
    expect(body.get('code_verifier')).toBe('verifier-1')
    expect(body.get('redirect_uri')).toBe(baseExchange.redirectUri)
    expect(body.get('client_id')).toBe('client-1')
    expect(body.get('client_secret')).toBeNull()
  })

  it('envia client_secret quando o cliente é confidencial', async () => {
    const { fetchImpl, requests } = createFetchMock([
      () => jsonResponse({ access_token: 'access-1', token_type: 'Bearer' }),
    ])
    await exchangeAuthorizationCode({ ...baseExchange, clientSecret: 'secret-1', fetchImpl })
    const body = new URLSearchParams(String(requests[0]!.init?.body))
    expect(body.get('client_secret')).toBe('secret-1')
  })

  it('mapeia erro 400 do exchange para OAuthError com o código do provedor', async () => {
    const { fetchImpl } = createFetchMock([
      () => jsonResponse({ error: 'invalid_grant', error_description: 'code expirado' }, 400),
    ])
    const error: unknown = await exchangeAuthorizationCode({ ...baseExchange, fetchImpl }).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(OAuthError)
    expect(error).toMatchObject({ code: 'invalid_grant', status: 400 })
  })

  it('mapeia 401 do exchange para OAuthError', async () => {
    const { fetchImpl } = createFetchMock([
      () => jsonResponse({ error: 'invalid_client', error_description: 'client inválido' }, 401),
    ])
    await expect(exchangeAuthorizationCode({ ...baseExchange, fetchImpl })).rejects.toMatchObject({
      code: 'invalid_client',
      status: 401,
    })
  })

  it('rejeita resposta sem access_token', async () => {
    const { fetchImpl } = createFetchMock([() => jsonResponse({ token_type: 'Bearer' })])
    await expect(exchangeAuthorizationCode({ ...baseExchange, fetchImpl })).rejects.toMatchObject({
      code: 'invalid_token_response',
    })
  })

  it('rejeita token_type diferente de Bearer', async () => {
    const { fetchImpl } = createFetchMock([
      () => jsonResponse({ access_token: 'access-1', token_type: 'MAC' }),
    ])
    await expect(exchangeAuthorizationCode({ ...baseExchange, fetchImpl })).rejects.toMatchObject({
      code: 'invalid_token_response',
    })
  })

  it('renova o token e aceita refresh_token ausente na resposta', async () => {
    const { fetchImpl, requests } = createFetchMock([
      () =>
        jsonResponse({
          access_token: 'access-2',
          token_type: 'bearer',
          expires_in: '900',
          scope: 'scope.x',
        }),
    ])
    const tokens = await refreshAccessToken({
      tokenEndpoint: endpoints.tokenEndpoint,
      refreshToken: 'refresh-1',
      clientId: 'client-1',
      fetchImpl,
    })

    expect(tokens.accessToken).toBe('access-2')
    expect(tokens.refreshToken).toBeNull()
    expect(tokens.scopes).toEqual(['scope.x'])
    expect(tokens.expiresAt).not.toBeNull()
    const body = new URLSearchParams(String(requests[0]!.init?.body))
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('refresh_token')).toBe('refresh-1')
    expect(body.get('client_id')).toBe('client-1')
  })

  it('renovação inválida vira invalid_grant', async () => {
    const { fetchImpl } = createFetchMock([
      () => jsonResponse({ error: 'invalid_grant', error_description: 'refresh revogado' }, 400),
    ])
    await expect(
      refreshAccessToken({
        tokenEndpoint: endpoints.tokenEndpoint,
        refreshToken: 'refresh-1',
        clientId: 'client-1',
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'invalid_grant', status: 400 })
  })
})
