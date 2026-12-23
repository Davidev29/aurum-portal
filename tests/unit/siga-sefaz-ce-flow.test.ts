// @vitest-environment jsdom
/**
 * Regressão do SIGA SEFAZ-CE (revisão 3). Broker da SEFAZ, não gov.br:
 * só `#social-certificado-digital`, nunca `#kc-login`, nunca `#social-gov.br`
 * e nunca URL montada com `session_code`.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT,
  postLoginSigaSefazCe,
  sigaSefazCeRecipe,
} from '../../shared/builtins'
import { buildPostLoginScript } from '../../electron/main/recipes/core'
import { urlIndicatesAuthenticated } from '../../electron/main/sessions/auth-url'
import { shouldHealBuiltinRecipe } from '../../electron/main/db/seed'
import { recipeDefinitionSchema } from '../../shared/recipe'

/* eslint-disable @typescript-eslint/no-explicit-any */
const G = globalThis as any

function setPath(path: string): void {
  G.history.replaceState({}, '', path)
}

async function evalAsync(script: string): Promise<any> {
  return (0, eval)(`(async () => { ${script} })()`)
}

async function postLoginAt(url: string, html: string): Promise<boolean> {
  const parsed = new URL(url)
  setPath(`/${parsed.hostname}${parsed.pathname}${parsed.search}`)
  G.document.body.innerHTML = html
  const script = buildPostLoginScript(postLoginSigaSefazCe.selectors, 400, postLoginSigaSefazCe)
  const result = await (0, eval)(script)
  return result.ok === true
}

beforeEach(() => {
  G.document.body.innerHTML = ''
  delete (G.window as any).__pvSigaCertClicked
  G.Element.prototype.getBoundingClientRect = () => ({
    width: 200,
    height: 48,
    top: 0,
    left: 0,
    right: 200,
    bottom: 48,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
  setPath('/')
})

describe('SIGA SEFAZ-CE — receita dedicada', () => {
  it('é válida, tem revisão 3 e NÃO reusa o script gov.br', () => {
    const recipe = sigaSefazCeRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(3)
    expect(recipe.postLogin).toEqual(postLoginSigaSefazCe)
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    expect(recipe.postLogin.urlExcludes?.length).toBeLessThanOrEqual(5)
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts).toEqual([SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT, SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT])
    expect(scripts.some((script) => script.includes('Seu certificado digital'))).toBe(false)
    expect(scripts.some((script) => script.includes('session_code='))).toBe(false)
    const waits = recipe.steps.filter((step) => step.action === 'waitForURL')
    expect(
      waits.some((step) =>
        (step.urlIncludes ?? []).some((u) =>
          u.includes('sso.sefaz.ce.gov.br/auth/realms/sefaz-ad-realm/protocol/openid-connect/auth'),
        ),
      ),
    ).toBe(true)
  })

  it('cura receita nativa verificada quando a revisão avançou (revisão 2 → 3)', () => {
    const recipe = sigaSefazCeRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 2 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('SIGA SEFAZ-CE — clique no broker', () => {
  it('clica uma única vez em #social-certificado-digital', async () => {
    setPath(
      '/sso.sefaz.ce.gov.br/auth/realms/sefaz-ad-realm/protocol/openid-connect/auth?client_id=siga',
    )
    G.document.body.innerHTML = `
      <button id="kc-login">Entrar</button>
      <button id="social-gov.br">Gov.br</button>
      <button id="social-certificado-digital">Certificado digital</button>
    `
    const clicked: string[] = []
    for (const el of Array.from(G.document.querySelectorAll('button')) as any[]) {
      el.addEventListener('click', () => clicked.push(el.id))
    }
    const first = await evalAsync(SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT)
    expect(first).toContain('clique unico em #social-certificado-digital')
    const second = await evalAsync(SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT)
    expect(second).toContain('clique unico ja realizado')
    expect(clicked).toEqual(['social-certificado-digital'])
  })

  it('dispensa aviso modal (OK) da SPA do SIGA antes da seleção de contribuinte', async () => {
    setPath('/siga.sefaz.ce.gov.br/ui/#state=abc')
    G.document.body.innerHTML = '<div class="p-dialog"><button class="p-button">OK</button></div>'
    let clicado = false
    ;(G.document.querySelector('button') as any).addEventListener('click', () => {
      clicado = true
    })
    const retorno = await evalAsync(SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT)
    expect(retorno).toContain('aviso dispensado')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(clicado).toBe(true)
  })

  it('na SPA do SIGA sem aviso não lança (estado transitório)', async () => {
    setPath('/siga.sefaz.ce.gov.br/ui/#state=abc')
    G.document.body.innerHTML = ''
    expect(await evalAsync(SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT)).toContain('aguardando a SPA do SIGA')
  })

  it('encerra em callback, broker e área autenticada sem clicar', async () => {
    G.document.body.innerHTML =
      '<button id="social-certificado-digital">Certificado digital</button>'
    let clicked = false
    ;(G.document.getElementById('social-certificado-digital') as any).addEventListener(
      'click',
      () => {
        clicked = true
      },
    )
    setPath('/siga.sefaz.ce.gov.br/ui/?code=x&state=y')
    expect(await evalAsync(SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT)).toContain('callback')
    setPath('/sso.sefaz.ce.gov.br/auth/realms/sefaz-ad-realm/broker/certificado-digital/login')
    expect(await evalAsync(SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT)).toContain('broker ja iniciado')
    setPath('/siga.sefaz.ce.gov.br/ui/selecao-contribuinte')
    G.document.body.innerHTML = '<img src="avatar.png" />'
    expect(await evalAsync(SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT)).toBe('ja-autenticado')
    expect(clicked).toBe(false)
  })
})

describe('SIGA SEFAZ-CE — detecção da área logada', () => {
  it('marca avatar/seleção e exclui SSO, callback e broker', async () => {
    const AREA = '<img src="avatar.png" /><button>Logout</button>'
    expect(await postLoginAt('https://siga.sefaz.ce.gov.br/ui/selecao-contribuinte', AREA)).toBe(
      true,
    )
    expect(await postLoginAt('https://siga.sefaz.ce.gov.br/ui/?code=x', AREA)).toBe(false)
    expect(
      await postLoginAt(
        'https://sso.sefaz.ce.gov.br/auth/realms/sefaz-ad-realm/protocol/openid-connect/auth',
        AREA,
      ),
    ).toBe(false)
    expect(
      await postLoginAt(
        'https://sso.sefaz.ce.gov.br/auth/realms/sefaz-ad-realm/broker/certificado-digital/login?session_code=x',
        AREA,
      ),
    ).toBe(false)
  })

  it('atalho por URL não é habilitado', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://siga.sefaz.ce.gov.br/ui/selecao-contribuinte',
        'https://siga.sefaz.ce.gov.br/ui/',
        'siga-sefaz-ce',
      ),
    ).toBe(false)
  })
})
