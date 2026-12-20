// @vitest-environment jsdom
/**
 * Hook de captura do Bearer da SPA do SIGA: apenas OBSERVA o header que a
 * prÃ³pria SPA envia em chamadas da mesma origem para /api/v1 e o access_token
 * da resposta do endpoint de token do Keycloak. Nunca cria, renova ou persiste
 * credencial: guarda um Ãºnico JWT vivo em memÃ³ria, nÃ£o-enumerÃ¡vel.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { SIGA_TOKEN_HOOK_SCRIPT } from '../../electron/main/dfe/dfe-siga-sessao-fonte'

interface HookWindow extends Window {
  __pvSigaToken?: string
  __pvSigaTokenHookV2?: boolean
}

const janela = () => window as HookWindow
const instalar = () => (0, eval)(SIGA_TOKEN_HOOK_SCRIPT)

function base64url(valor: unknown): string {
  return btoa(JSON.stringify(valor)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

/** JWT sintÃ©tico (nÃ£o assinado) com exp em segundos. */
function jwt(expSegundos = Math.floor(Date.now() / 1000) + 3600): string {
  return `${base64url({ alg: 'none' })}.${base64url({ exp: expSegundos, azp: 'painelind-frontend' })}.assinatura`
}

function jsdomUrl(): string {
  const { origin } = window.location
  return `${origin}/api/v1/x`
}

const TOKEN_ENDPOINT =
  'https://sso.sefaz.ce.gov.br/auth/realms/sefaz-ad-realm/protocol/openid-connect/token'

beforeEach(() => {
  delete janela().__pvSigaToken
  delete janela().__pvSigaTokenHookV2
})

describe('hook de token da SPA do SIGA', () => {
  it('observa o Authorization de fetch same-origin /api/v1 sem alterar a requisiÃ§Ã£o', async () => {
    const chamadas: Array<{ url: string; auth?: string }> = []
    window.fetch = (async (url: unknown, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined
      chamadas.push({ url: String(url), auth: headers?.Authorization })
      return new Response('ok')
    }) as typeof fetch
    instalar()
    const token = `Bearer ${jwt()}`
    await window.fetch(jsdomUrl(), { headers: { Authorization: token } })
    expect(chamadas[0]).toMatchObject({ auth: token })
    expect(janela().__pvSigaToken).toBe(token)
    // Chamada sem header nÃ£o apaga o token observado.
    await window.fetch(jsdomUrl())
    expect(janela().__pvSigaToken).toBe(token)
  })

  it('captura o Authorization do XHR da SPA', () => {
    instalar()
    const token = `Bearer ${jwt()}`
    const xhr = new XMLHttpRequest()
    xhr.open('GET', jsdomUrl())
    xhr.setRequestHeader('Authorization', token)
    expect(janela().__pvSigaToken).toBe(token)
  })

  it('ignora Authorization de outra origem ou fora de /api/v1', async () => {
    window.fetch = (async () => new Response('ok')) as typeof fetch
    instalar()
    await window.fetch('https://outro.example/api/v1/x', {
      headers: { Authorization: `Bearer ${jwt()}` },
    })
    await window.fetch(`${window.location.origin}/outro/x`, {
      headers: { Authorization: `Bearer ${jwt()}` },
    })
    expect(janela().__pvSigaToken).toBeNull()
  })

  it('captura o access_token da RESPOSTA do endpoint de token do Keycloak', async () => {
    const token = jwt()
    window.fetch = (async () =>
      new Response(JSON.stringify({ access_token: token }), {
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch
    instalar()
    await window.fetch(TOKEN_ENDPOINT, { method: 'POST' })
    // A leitura Ã© de uma CÃ“PIA da resposta, fora do caminho da SPA.
    await new Promise((r) => setTimeout(r, 0))
    expect(janela().__pvSigaToken).toBe(`Bearer ${token}`)
  })

  it('nÃ£o captura resposta de token de outro host', async () => {
    window.fetch = (async () =>
      new Response(JSON.stringify({ access_token: jwt() }))) as typeof fetch
    instalar()
    await window.fetch('https://outro.example/protocol/openid-connect/token', { method: 'POST' })
    await new Promise((r) => setTimeout(r, 0))
    expect(janela().__pvSigaToken).toBeNull()
  })

  it('recusa JWT expirado ou opaco e nunca regride para um token mais velho', async () => {
    window.fetch = (async () => new Response('ok')) as typeof fetch
    instalar()
    const expirado = `Bearer ${jwt(Math.floor(Date.now() / 1000) - 60)}`
    await window.fetch(jsdomUrl(), { headers: { Authorization: expirado } })
    expect(janela().__pvSigaToken).toBeNull()
    await window.fetch(jsdomUrl(), { headers: { Authorization: 'Bearer abc123' } })
    expect(janela().__pvSigaToken).toBeNull()

    const novo = `Bearer ${jwt(Math.floor(Date.now() / 1000) + 7200)}`
    await window.fetch(jsdomUrl(), { headers: { Authorization: novo } })
    expect(janela().__pvSigaToken).toBe(novo)
    const velho = `Bearer ${jwt(Math.floor(Date.now() / 1000) + 3600)}`
    await window.fetch(jsdomUrl(), { headers: { Authorization: velho } })
    expect(janela().__pvSigaToken).toBe(novo)
  })

  it('o slot nÃ£o Ã© enumerÃ¡vel e some na navegaÃ§Ã£o (pagehide)', async () => {
    window.fetch = (async () => new Response('ok')) as typeof fetch
    instalar()
    await window.fetch(jsdomUrl(), { headers: { Authorization: `Bearer ${jwt()}` } })
    expect(janela().__pvSigaToken).toBeTruthy()
    expect(Object.keys(janela())).not.toContain('__pvSigaToken')
    window.dispatchEvent(new Event('pagehide'))
    expect(janela().__pvSigaToken).toBeNull()
  })

  it('instala uma Ãºnica vez (idempotente)', () => {
    instalar()
    const depoisDoPrimeiro = window.fetch
    instalar()
    expect(window.fetch).toBe(depoisDoPrimeiro)
  })
})
