import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import {
  OAuthError,
  buildAuthorizationUrl,
  createPkcePair,
  defaultOAuthEndpoints,
  exchangeAuthorizationCode,
  type OAuthEndpoints,
  type OAuthProvider,
  type OAuthTokens,
} from './oauth'

/**
 * Fluxo OAuth2 de desktop via redirect loopback (RFC 8252): sobe um servidor
 * HTTP local efêmero, abre o navegador no consentimento do provedor e recebe
 * o `code` em http://127.0.0.1:<porta>/oauth/callback. Tokens nunca passam
 * pela UI — quem chama persiste no cofre.
 */

export interface LoopbackAuthResult extends OAuthTokens {
  /** E-mail verificado devolvido pelo id_token/userinfo; ausente se falhar. */
  email?: string
  /** Só true quando o provedor confirmou a identidade do e-mail. */
  emailVerified: boolean
}

/** @deprecated use LoopbackAuthResult */
export type GoogleAuthResult = LoopbackAuthResult

/**
 * Porta fixa preferida do loopback. RFC 8252 aceita qualquer porta, mas uma
 * porta estável permite cadastrar o URI exato em credenciais OAuth do tipo
 * "Aplicativo Web" (Google) ou plataforma "Web" (Entra ID), que exigem
 * correspondência exata. Se a porta estiver ocupada, cai para porta efêmera.
 */
export const OAUTH_LOOPBACK_PORT = 42813

export interface RunLoopbackAuthInput {
  provider: OAuthProvider
  clientId: string
  clientSecret?: string
  loginHint?: string
  timeoutMs?: number
  /** Cancela a espera pelo retorno do navegador (botão Cancelar / fechar). */
  signal?: AbortSignal
  /** Como abrir o navegador; padrão importa `shell` do Electron tardiamente. */
  openExternal?: (url: string) => Promise<void>
  /** Porta fixa preferida; 0/ausente usa porta efêmera. */
  preferredPort?: number
  /**
   * Recebe a URL de consentimento e o redirect_uri loopback efetivo (porta
   * real) assim que o servidor local estiver pronto.
   */
  onAuthorizationUrl?: (url: string, redirectUri: string) => void
  fetchImpl?: typeof fetch
  endpoints?: OAuthEndpoints
  scope?: string
  prompt?: string
}

export type RunGoogleLoopbackAuthInput = Omit<RunLoopbackAuthInput, 'provider'>

const SUCCESS_HTML = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>AurumBit Portal</title></head>
<body style="font-family:Segoe UI,system-ui,sans-serif;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;background:#17171f;color:#f2f2f6">
<div style="text-align:center;max-width:420px;padding:24px">
<h1 style="font-size:20px;margin:0 0 8px">Conta conectada</h1>
<p style="color:#bec0ca;line-height:1.5;margin:0">Volte ao AurumBit Portal — pode fechar esta aba.</p>
</div></body></html>`

const FAILURE_HTML = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>AurumBit Portal</title></head>
<body style="font-family:Segoe UI,system-ui,sans-serif;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;background:#17171f;color:#f2f2f6">
<div style="text-align:center;max-width:420px;padding:24px">
<h1 style="font-size:20px;margin:0 0 8px">Não foi possível conectar</h1>
<p style="color:#bec0ca;line-height:1.5;margin:0">Volte ao AurumBit Portal e tente de novo.</p>
</div></body></html>`

interface VerifiedEmail {
  email?: string
  verified: boolean
}

/**
 * Claims do id_token OIDC (assinado pelo provedor e recebido do token
 * endpoint por TLS). Google sinaliza `email_verified`; Microsoft usa
 * `preferred_username`/`email` como identidade da conta (não há claim de
 * verificação). Zoho fica para o userinfo.
 *
 * A assinatura não é revalidada (o token veio por TLS direto do token
 * endpoint, resposta ao nosso code+verifier), mas claims baratas de conferir
 * (`aud`, `exp`, `iss`) são validadas para não aceitar um token de outro
 * cliente/expirado.
 */
function emailFromIdToken(
  idToken: string | undefined,
  provider: OAuthProvider,
  clientId: string,
): VerifiedEmail {
  try {
    const payload = (idToken ?? '').split('.')[1] ?? ''
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      email?: unknown
      preferred_username?: unknown
      email_verified?: unknown
      aud?: unknown
      exp?: unknown
      iss?: unknown
    }
    if (typeof claims.aud === 'string' && claims.aud !== clientId) return { verified: false }
    if (typeof claims.exp === 'number' && claims.exp * 1000 <= Date.now()) {
      return { verified: false }
    }
    if (typeof claims.iss === 'string') {
      const issuerOk =
        provider === 'google'
          ? claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com'
          : provider === 'microsoft'
            ? claims.iss.startsWith('https://login.microsoftonline.com/')
            : true
      if (!issuerOk) return { verified: false }
    }
    const email =
      typeof claims.email === 'string'
        ? claims.email
        : typeof claims.preferred_username === 'string'
          ? claims.preferred_username
          : undefined
    if (!email || !email.includes('@')) return { verified: false }
    if (provider === 'google') return { email, verified: claims.email_verified === true }
    if (provider === 'microsoft') return { email, verified: true }
    return { verified: false }
  } catch {
    return { verified: false }
  }
}

async function fetchUserInfoEmail(
  provider: OAuthProvider,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<VerifiedEmail> {
  const endpoint =
    provider === 'google'
      ? 'https://www.googleapis.com/oauth2/v3/userinfo'
      : provider === 'microsoft'
        ? 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName'
        : 'https://accounts.zoho.com/oauth/userinfo'
  try {
    const response = await fetchImpl(endpoint, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) return { verified: false }
    const data = (await response.json()) as {
      email?: unknown
      email_verified?: unknown
      mail?: unknown
      userPrincipalName?: unknown
    }
    const candidate =
      typeof data.email === 'string'
        ? data.email
        : typeof data.mail === 'string'
          ? data.mail
          : typeof data.userPrincipalName === 'string'
            ? data.userPrincipalName
            : undefined
    if (!candidate || !candidate.includes('@')) return { verified: false }
    // Google exige email_verified explícito. Microsoft (UPN) e Zoho devolvem
    // a identidade da conta autenticada, obtida com token válido.
    const verified = provider === 'google' ? data.email_verified === true : true
    return { email: candidate, verified }
  } catch {
    return { verified: false }
  }
}

/** Login OAuth2 completo: navegador → loopback → troca do code → identidade. */
export async function runLoopbackAuth(input: RunLoopbackAuthInput): Promise<LoopbackAuthResult> {
  const timeoutMs = input.timeoutMs ?? 120_000
  const fetchImpl = input.fetchImpl ?? fetch
  const endpoints = input.endpoints ?? defaultOAuthEndpoints(input.provider)
  const { verifier, challenge } = createPkcePair()
  const state = randomBytes(24).toString('hex')

  const waitForCode = (): Promise<{ code: string; redirectUri: string; close: () => void }> =>
    new Promise((resolve, reject) => {
      let settled = false
      /** URI real do loopback; só existe depois que o servidor escuta. */
      let redirectUri: string | null = null
      const server = createServer((req, res) => {
        try {
          // RFC 8252 §8.3: só aceitar retorno no loopback esperado, não em
          // outro host que possa ter sido entregue por rebinding de DNS.
          const host = (req.headers.host ?? '').toLowerCase()
          if (!/^127\.0\.0\.1:\d+$/.test(host)) {
            res.writeHead(400).end()
            return
          }
          const url = new URL(req.url ?? '/', 'http://127.0.0.1')
          if (url.pathname !== '/oauth/callback') {
            res.writeHead(404).end()
            return
          }
          const error = url.searchParams.get('error')
          const code = url.searchParams.get('code')
          const returnedState = url.searchParams.get('state')
          // RFC 6749 §4.1.2.1: o state volta tanto no sucesso quanto no erro.
          // Validar antes de honrar `error` impede que um callback forjado no
          // loopback (qualquer processo local alcança a porta) aborte o login.
          if (returnedState !== state) {
            res.writeHead(400).end()
            return
          }
          if (error) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(FAILURE_HTML)
            const message =
              error === 'access_denied'
                ? 'Você cancelou o acesso no provedor. Nenhuma conta foi criada.'
                : error === 'admin_policy_enforced'
                  ? 'O administrador do Workspace bloqueou este aplicativo. Peça a autorização do Client ID.'
                  : error === 'redirect_uri_mismatch' || error === 'invalid_redirect_uri'
                    ? 'O provedor recusou o URI de retorno. Use uma credencial do tipo "App para computador (Desktop)" ou cadastre exatamente o URI loopback mostrado no aplicativo.'
                    : 'O provedor recusou o consentimento. Confira o tipo de app (Desktop) e os usuários de teste.'
            finish(new OAuthError(error, 400, message))
            return
          }
          if (!code) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(FAILURE_HTML)
            finish(new OAuthError('invalid_state', 400, 'Resposta de retorno inválida'))
            return
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(SUCCESS_HTML)
          finish(null, code)
        } catch {
          res.writeHead(500).end()
        }
      })

      const timer = setTimeout(() => {
        // O caso mais comum de "nada aconteceu" é a página do provedor ter
        // recusado o redirect_uri: o navegador nunca volta ao loopback.
        finish(
          new OAuthError(
            'oauth_timeout',
            408,
            `O login no navegador não retornou em ${Math.round(timeoutMs / 1000)} s. Se o provedor mostrou "redirect_uri_mismatch", a credencial OAuth não aceita ${redirectUri ?? 'o URI loopback'}: no Google use o tipo "App para computador (Desktop)"; em "Aplicativo Web" cadastre exatamente esse URI.`,
          ),
        )
      }, timeoutMs)

      const finish = (error: OAuthError | null, code?: string) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        input.signal?.removeEventListener('abort', onAbort)
        server.close()
        if (error) reject(error)
        else
          resolve({
            code: code as string,
            redirectUri: redirectUri as string,
            close: () => undefined,
          })
      }

      const onAbort = () => finish(new OAuthError('oauth_cancelled', 499, 'Login cancelado'))
      if (input.signal?.aborted) {
        finish(new OAuthError('oauth_cancelled', 499, 'Login cancelado'))
        return
      }
      input.signal?.addEventListener('abort', onAbort, { once: true })

      const listen = (port: number) => {
        server.listen(port, '127.0.0.1', () => {
          const address = server.address()
          const boundPort = address && typeof address === 'object' ? address.port : 0
          redirectUri = `http://127.0.0.1:${boundPort}/oauth/callback`
          const authUrl = buildAuthorizationUrl({
            provider: input.provider,
            clientId: input.clientId,
            redirectUri,
            state,
            challenge,
            loginHint: input.loginHint,
            // Google/Zoho só emitem refresh_token com consentimento explícito.
            prompt:
              input.prompt ??
              (input.provider === 'google' || input.provider === 'zoho' ? 'consent' : undefined),
            scope: input.scope,
            endpoints: input.endpoints,
          })
          input.onAuthorizationUrl?.(authUrl, redirectUri)
          const open = async () => {
            if (input.openExternal) return input.openExternal(authUrl)
            const { shell } = await import('electron')
            await shell.openExternal(authUrl)
          }
          open().catch((error: unknown) =>
            finish(
              new OAuthError(
                'browser_open_failed',
                500,
                `Não foi possível abrir o navegador (${
                  error instanceof Error ? error.message : 'erro desconhecido'
                }). Abra manualmente: ${authUrl}`,
              ),
            ),
          )
        })
      }

      let retriedEphemeral = false
      server.on('error', (error: NodeJS.ErrnoException) => {
        // Porta preferida ocupada: outra porta efêmera também é válida.
        if (error.code === 'EADDRINUSE' && !retriedEphemeral) {
          retriedEphemeral = true
          listen(0)
          return
        }
        finish(new OAuthError('loopback_failed', 500, error.message))
      })
      listen(input.preferredPort ?? 0)
    })

  const { code, redirectUri } = await waitForCode()
  const tokens = await exchangeAuthorizationCode({
    tokenEndpoint: endpoints.tokenEndpoint,
    code,
    verifier,
    redirectUri,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    fetchImpl,
  })
  // id_token é assinado pelo provedor; userinfo é fallback. Nunca aceitar
  // e-mail não verificado para criar/vincular uma conta de escritório.
  const fromIdToken = emailFromIdToken(tokens.idToken, input.provider, input.clientId)
  // No Microsoft o UPN do id_token não é endereço verificado; o /me (mail)
  // manda, com o UPN só como fallback se o userinfo falhar.
  const preferUserInfo = input.provider === 'microsoft' || !fromIdToken.verified
  const fromUserInfo = preferUserInfo
    ? await fetchUserInfoEmail(input.provider, tokens.accessToken, fetchImpl)
    : { verified: false }
  const profile = fromUserInfo.verified ? fromUserInfo : fromIdToken
  return {
    ...tokens,
    email: profile.verified ? profile.email : undefined,
    emailVerified: profile.verified,
  }
}

/** Atalho histórico do Google; equivale a runLoopbackAuth({ provider: 'google' }). */
export async function runGoogleLoopbackAuth(
  input: RunGoogleLoopbackAuthInput,
): Promise<GoogleAuthResult> {
  return runLoopbackAuth({ ...input, provider: 'google' })
}
