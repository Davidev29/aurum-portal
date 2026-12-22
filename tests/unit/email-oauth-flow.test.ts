import { createServer, get } from 'node:http'
import { describe, expect, it } from 'vitest'
import { runGoogleLoopbackAuth, runLoopbackAuth } from '../../electron/main/email/oauth-flow'
import { OAuthError } from '../../electron/main/email/oauth'

function fakeFetch(
  captured: { tokenBody?: string },
  profile: { idToken?: string; userinfoEmailVerified?: boolean } = {},
): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    const target = String(url)
    if (target.includes('/token')) {
      captured.tokenBody = String(init?.body ?? '')
      return new Response(
        JSON.stringify({
          access_token: 'access-token-teste',
          refresh_token: 'refresh-token-teste',
          expires_in: 3599,
          token_type: 'Bearer',
          scope: 'openid email https://mail.google.com/',
          ...(profile.idToken ? { id_token: profile.idToken } : {}),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (target.includes('/userinfo')) {
      return new Response(
        JSON.stringify({
          email: 'Financeiro@Escritorio.com.br',
          email_verified: profile.userinfoEmailVerified ?? true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response('{}', { status: 404 })
  }) as typeof fetch
}

function idTokenWith(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'RS256' })}.${encode(claims)}.assinatura`
}

function redirectWith(authUrl: string, modify: (params: URLSearchParams) => void): Promise<void> {
  const url = new URL(authUrl)
  const redirectUri = url.searchParams.get('redirect_uri') as string
  const state = url.searchParams.get('state') as string
  const callback = new URL(redirectUri)
  const params = new URLSearchParams({ code: 'auth-code-teste', state })
  modify(params)
  callback.search = params.toString()
  return new Promise((resolve) => {
    get(callback.toString(), (response) => {
      response.resume()
      response.on('end', resolve)
    }).on('error', () => resolve())
  })
}

describe('e-mail — fluxo OAuth Google (loopback)', () => {
  it('monta a URL com PKCE+consent, recebe o code e troca por tokens', async () => {
    const captured: { tokenBody?: string } = {}
    let authUrl = ''
    const result = await runGoogleLoopbackAuth({
      clientId: 'client-id-teste',
      clientSecret: 'client-secret-teste',
      loginHint: 'financeiro@escritorio.com.br',
      timeoutMs: 10_000,
      fetchImpl: fakeFetch(captured),
      openExternal: async (url) => {
        authUrl = url
        void redirectWith(url, () => undefined)
      },
    })

    expect(result.accessToken).toBe('access-token-teste')
    expect(result.refreshToken).toBe('refresh-token-teste')
    expect(result.email).toBe('Financeiro@Escritorio.com.br')

    const url = new URL(authUrl)
    expect(url.hostname).toBe('accounts.google.com')
    expect(url.searchParams.get('client_id')).toBe('client-id-teste')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBeTruthy()
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(url.searchParams.get('login_hint')).toBe('financeiro@escritorio.com.br')
    expect(url.searchParams.get('redirect_uri')).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/,
    )

    const tokenParams = new URLSearchParams(captured.tokenBody ?? '')
    expect(tokenParams.get('grant_type')).toBe('authorization_code')
    expect(tokenParams.get('code')).toBe('auth-code-teste')
    expect(tokenParams.get('code_verifier')).toBeTruthy()
    expect(tokenParams.get('client_secret')).toBe('client-secret-teste')
  })

  it('ignora retorno forjado com state divergente e ainda aceita o callback válido', async () => {
    const result = await runGoogleLoopbackAuth({
      clientId: 'client-id-teste',
      timeoutMs: 10_000,
      fetchImpl: fakeFetch({}),
      openExternal: async (url) => {
        // Callback forjado (qualquer processo local alcança o loopback): não
        // pode abortar o login pendente.
        await redirectWith(url, (params) => {
          params.delete('code')
          params.set('error', 'access_denied')
          params.set('state', 'estado-errado')
        })
        await redirectWith(url, () => undefined)
      },
    })
    expect(result.accessToken).toBe('access-token-teste')
    expect(OAuthError).toBeTruthy()
  })

  it('prefere o e-mail verificado do id_token ao userinfo', async () => {
    const result = await runGoogleLoopbackAuth({
      clientId: 'client-id-teste',
      timeoutMs: 10_000,
      fetchImpl: fakeFetch(
        {},
        {
          idToken: idTokenWith({ email: 'verificado@escritorio.com.br', email_verified: true }),
          userinfoEmailVerified: false,
        },
      ),
      openExternal: async (url) => {
        void redirectWith(url, () => undefined)
      },
    })
    expect(result.email).toBe('verificado@escritorio.com.br')
    expect(result.emailVerified).toBe(true)
  })

  it('não devolve e-mail quando o provedor não confirma a verificação', async () => {
    const result = await runGoogleLoopbackAuth({
      clientId: 'client-id-teste',
      timeoutMs: 10_000,
      fetchImpl: fakeFetch({}, { userinfoEmailVerified: false }),
      openExternal: async (url) => {
        void redirectWith(url, () => undefined)
      },
    })
    expect(result.email).toBeUndefined()
    expect(result.emailVerified).toBe(false)
  })

  it('traduz consentimento negado (access_denied) em mensagem orientativa', async () => {
    await expect(
      runGoogleLoopbackAuth({
        clientId: 'client-id-teste',
        timeoutMs: 10_000,
        fetchImpl: fakeFetch({}),
        openExternal: async (url) => {
          void redirectWith(url, (params) => {
            params.delete('code')
            params.set('error', 'access_denied')
          })
        },
      }),
    ).rejects.toMatchObject({
      name: 'OAuthError',
      code: 'access_denied',
      message: expect.stringContaining('cancelou'),
    })
  })

  it('cancela a espera do navegador quando o signal é abortado', async () => {
    const controller = new AbortController()
    await expect(
      runGoogleLoopbackAuth({
        clientId: 'client-id-teste',
        timeoutMs: 10_000,
        fetchImpl: fakeFetch({}),
        signal: controller.signal,
        openExternal: async () => {
          controller.abort()
        },
      }),
    ).rejects.toMatchObject({ name: 'OAuthError', code: 'oauth_cancelled' })
  })

  it('monta a URL da Microsoft com escopos Graph e sem access_type do Google', async () => {
    let authUrl = ''
    await runLoopbackAuth({
      provider: 'microsoft',
      clientId: 'client-id-ms',
      timeoutMs: 10_000,
      fetchImpl: fakeFetch(
        {},
        { idToken: idTokenWith({ preferred_username: 'contato@empresa.com' }) },
      ),
      openExternal: async (url) => {
        authUrl = url
        void redirectWith(url, () => undefined)
      },
    })
    const url = new URL(authUrl)
    expect(url.hostname).toBe('login.microsoftonline.com')
    expect(url.searchParams.get('scope')).toContain('Mail.Send')
    expect(url.searchParams.get('access_type')).toBeNull()
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('usa a porta preferida e publica o redirect_uri real', async () => {
    let published: { url: string; redirectUri: string } | null = null
    await runLoopbackAuth({
      provider: 'google',
      clientId: 'client-id-teste',
      timeoutMs: 10_000,
      fetchImpl: fakeFetch({}),
      onAuthorizationUrl: (url, redirectUri) => {
        published = { url, redirectUri }
      },
      openExternal: async (url) => {
        void redirectWith(url, () => undefined)
      },
    })
    expect(published).not.toBeNull()
    const { url, redirectUri } = published as unknown as { url: string; redirectUri: string }
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/)
    expect(new URL(url).searchParams.get('redirect_uri')).toBe(redirectUri)
  })

  it('cai para porta efêmera quando a porta preferida está ocupada', async () => {
    const blocker = createServer()
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve))
    const address = blocker.address()
    const busyPort = typeof address === 'object' && address ? address.port : 0
    try {
      let redirectUri = ''
      await runLoopbackAuth({
        provider: 'google',
        clientId: 'client-id-teste',
        timeoutMs: 10_000,
        preferredPort: busyPort,
        fetchImpl: fakeFetch({}),
        onAuthorizationUrl: (_url, uri) => {
          redirectUri = uri
        },
        openExternal: async (url) => {
          void redirectWith(url, () => undefined)
        },
      })
      expect(redirectUri).toBeTruthy()
      expect(redirectUri).not.toContain(`:${busyPort}/`)
    } finally {
      blocker.close()
    }
  })

  it('no timeout, orienta sobre redirect_uri_mismatch e o URI usado', async () => {
    await expect(
      runLoopbackAuth({
        provider: 'google',
        clientId: 'client-id-teste',
        timeoutMs: 50,
        fetchImpl: fakeFetch({}),
        openExternal: async () => undefined,
      }),
    ).rejects.toMatchObject({
      name: 'OAuthError',
      code: 'oauth_timeout',
      message: expect.stringContaining('redirect_uri_mismatch'),
    })
  })

  it('traduz erro redirect_uri_mismatch devolvido pelo provedor', async () => {
    await expect(
      runGoogleLoopbackAuth({
        clientId: 'client-id-teste',
        timeoutMs: 10_000,
        fetchImpl: fakeFetch({}),
        openExternal: async (url) => {
          void redirectWith(url, (params) => {
            params.delete('code')
            params.set('error', 'redirect_uri_mismatch')
          })
        },
      }),
    ).rejects.toMatchObject({
      name: 'OAuthError',
      code: 'redirect_uri_mismatch',
      message: expect.stringContaining('Desktop'),
    })
  })

  it('reporta browser_open_failed quando o navegador não abre', async () => {
    await expect(
      runGoogleLoopbackAuth({
        clientId: 'client-id-teste',
        timeoutMs: 10_000,
        fetchImpl: fakeFetch({}),
        openExternal: async () => {
          throw new Error('sem navegador')
        },
      }),
    ).rejects.toMatchObject({ name: 'OAuthError', code: 'browser_open_failed' })
  })
})
