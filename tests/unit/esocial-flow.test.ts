// @vitest-environment jsdom
/**
 * Regressão do eSocial (revisão 2). O CTA "Entrar com\u00a0gov.br" usa NBSP;
 * o entry do hub normaliza `\s+` (incidentes #8/#9). Callback em
 * `login.esocial.gov.br/LoginGovBR.aspx?code=`.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { GOVBR_HUB_ENTER_SCRIPT, esocialRecipe, postLoginESocial } from '../../shared/builtins'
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
  const script = buildPostLoginScript(postLoginESocial.selectors, 400, postLoginESocial)
  const result = await (0, eval)(script)
  return result.ok === true
}

beforeEach(() => {
  G.document.body.innerHTML = ''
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

describe('eSocial — receita dedicada', () => {
  it('é válida, tem revisão 2 e reaproveita o entry que normaliza NBSP', () => {
    const recipe = esocialRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.postLogin).toEqual(postLoginESocial)
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    expect(recipe.postLogin.urlExcludes?.length).toBeLessThanOrEqual(5)
    expect(recipe.twoFactorSelectors?.length).toBeGreaterThan(0)
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts).toContain(GOVBR_HUB_ENTER_SCRIPT)
    expect(GOVBR_HUB_ENTER_SCRIPT.includes('\\\\s+')).toBe(false)
    expect(GOVBR_HUB_ENTER_SCRIPT).toContain("replace(/\\s+/g, ' ')")
    expect(scripts.some((script) => script.includes('LoginGovBR\\.aspx\\?code='))).toBe(true)
    expect(
      recipe.steps
        .filter((step) => step.action === 'waitForURL')
        .some((step) => (step.urlIncludes ?? []).includes('login.esocial.gov.br/LoginGovBR.aspx')),
    ).toBe(true)
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = esocialRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('eSocial — entrada', () => {
  it('clica uma vez no CTA com NBSP "Entrar com\u00a0gov.br"', async () => {
    setPath('/login.esocial.gov.br/login.aspx')
    G.document.body.innerHTML = '<button class="entrar">Entrar com\u00a0gov.br</button>'
    let clicked = 0
    ;(G.document.querySelector('.entrar') as any).addEventListener('click', () => {
      clicked += 1
    })
    const result = await evalAsync(GOVBR_HUB_ENTER_SCRIPT)
    expect(result).toContain('govbr-hub: entrar com gov.br')
    expect(clicked).toBe(1)
  })

  it('não clica em ajuda/nuvem', async () => {
    setPath('/login.esocial.gov.br/login.aspx')
    G.document.body.innerHTML = `
      <button class="nuvem">Seu certificado digital em nuvem</button>
      <a href="#">Ajuda</a>
    `
    const clicked: string[] = []
    for (const el of Array.from(G.document.querySelectorAll('button, a')) as any[]) {
      el.addEventListener('click', () => clicked.push(el.className || el.textContent))
    }
    const result = await evalAsync(GOVBR_HUB_ENTER_SCRIPT)
    expect(result).toContain('nenhuma opcao')
    expect(clicked).toEqual([])
  })
})

describe('eSocial — detecção da área logada', () => {
  it('marca o menu logado e nunca login/callback/SSO', async () => {
    const MENU = '<button>Sair</button><a href="/AlterarPerfil.aspx">Alterar perfil</a>'
    expect(await postLoginAt('https://login.esocial.gov.br/portal/', MENU)).toBe(true)
    expect(await postLoginAt('https://login.esocial.gov.br/login.aspx', MENU)).toBe(false)
    expect(await postLoginAt('https://login.esocial.gov.br/LoginGovBR.aspx?code=x', MENU)).toBe(
      false,
    )
    expect(await postLoginAt('https://login.esocial.gov.br/CodigoAcesso.aspx', MENU)).toBe(false)
    expect(await postLoginAt('https://sso.acesso.gov.br/login', MENU)).toBe(false)
  })

  it('atalho por URL não é habilitado', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://login.esocial.gov.br/portal/',
        'https://www.esocial.gov.br/portal/',
        'esocial',
      ),
    ).toBe(false)
  })
})
