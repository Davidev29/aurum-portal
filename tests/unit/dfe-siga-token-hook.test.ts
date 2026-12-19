// @vitest-environment jsdom
/**
 * Hook de captura do Bearer da SPA do SIGA: apenas OBSERVA o header que a
 * própria SPA envia em chamadas da mesma origem para /api/v1. Nunca cria,
 * renova ou persiste token.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { SIGA_TOKEN_HOOK_SCRIPT } from '../../electron/main/dfe/dfe-siga-sessao-fonte'

interface HookWindow extends Window {
  __pvSigaToken?: string
  __pvSigaTokenHook?: boolean
}

const janela = () => window as HookWindow
const instalar = () => (0, eval)(SIGA_TOKEN_HOOK_SCRIPT)

function jsdomUrl(): string {
  const { origin } = window.location
  return `${origin}/api/v1/x`
}

beforeEach(() => {
  delete janela().__pvSigaToken
  delete janela().__pvSigaTokenHook
})

describe('hook de token da SPA do SIGA', () => {
  it('observa o Authorization de fetch same-origin /api/v1 sem alterar a requisição', async () => {
    const chamadas: Array<{ url: string; auth?: string }> = []
    window.fetch = (async (url: unknown, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined
      chamadas.push({ url: String(url), auth: headers?.Authorization })
      return new Response('ok')
    }) as typeof fetch
    instalar()
    await window.fetch(jsdomUrl(), { headers: { Authorization: 'Bearer abc123' } })
    expect(chamadas[0]).toMatchObject({ auth: 'Bearer abc123' })
    expect(janela().__pvSigaToken).toBe('Bearer abc123')
    // Chamada sem header não apaga o token observado.
    await window.fetch(jsdomUrl())
    expect(janela().__pvSigaToken).toBe('Bearer abc123')
  })

  it('captura o Authorization do XHR da SPA', () => {
    instalar()
    const xhr = new XMLHttpRequest()
    xhr.open('GET', jsdomUrl())
    xhr.setRequestHeader('Authorization', 'Bearer xyz789')
    expect(janela().__pvSigaToken).toBe('Bearer xyz789')
  })

  it('ignora Authorization de outra origem ou fora de /api/v1', async () => {
    window.fetch = (async () => new Response('ok')) as typeof fetch
    instalar()
    await window.fetch('https://outro.example/api/v1/x', {
      headers: { Authorization: 'Bearer de-outro-host' },
    })
    await window.fetch(`${window.location.origin}/outro/x`, {
      headers: { Authorization: 'Bearer fora-da-api' },
    })
    expect(janela().__pvSigaToken).toBeUndefined()
  })

  it('instala uma única vez (idempotente)', () => {
    instalar()
    const depoisDoPrimeiro = window.fetch
    instalar()
    expect(window.fetch).toBe(depoisDoPrimeiro)
  })
})
