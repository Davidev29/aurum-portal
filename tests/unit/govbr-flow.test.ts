// @vitest-environment jsdom
/**
 * Regressão do fluxo do hub gov.br (revisão 2, 28/11/2026).
 *
 * A SPA "Portal Logado" termina em `servicos.acesso.gov.br/login?code=` —
 * a URL contém `login`, então `urlExcludes: ['login']` travaria a detecção.
 * A prova de sessão é o avatar/logout no DOM, nunca o path.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { GOVBR_ENTRY_SCRIPT, govbrRecipe, postLoginGovBr } from '../../shared/builtins'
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
  const script = buildPostLoginScript(postLoginGovBr.selectors, 400, postLoginGovBr)
  const result = await (0, eval)(script)
  return result.ok === true
}

const AVATAR = '<div class="header-avatar">JS</div>'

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

describe('gov.br — receita dedicada', () => {
  it('é válida, tem revisão 2 e usa marcadores DOM (nunca login solto)', () => {
    const recipe = govbrRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.auth).toBe('certificate')
    expect(recipe.postLogin).toEqual(postLoginGovBr)
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    expect(recipe.postLogin.urlIncludes).toContain('servicos.acesso.gov.br')
    expect(recipe.twoFactorSelectors?.length).toBeGreaterThan(0)
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts).toContain(GOVBR_ENTRY_SCRIPT)
    expect(scripts.some((script) => script.includes('servicos.acesso.gov.br/login?code='))).toBe(
      true,
    )
    expect(scripts.some((script) => script.includes('location.href='))).toBe(false)
    const waits = recipe.steps.filter((step) => step.action === 'waitForURL')
    expect(
      waits.some((step) => (step.urlIncludes ?? []).includes('servicos.acesso.gov.br/login?code=')),
    ).toBe(true)
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = govbrRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('gov.br — detecção da área logada', () => {
  it('marca a área logada pelo avatar', async () => {
    expect(await postLoginAt('https://servicos.acesso.gov.br/home', AVATAR)).toBe(true)
  })

  it('não marca SSO, mTLS nem logout em curso', async () => {
    expect(await postLoginAt('https://sso.acesso.gov.br/login?x=1', AVATAR)).toBe(false)
    expect(await postLoginAt('https://certificado.sso.acesso.gov.br/login', AVATAR)).toBe(false)
    expect(await postLoginAt('https://servicos.acesso.gov.br/front-channel-logout', AVATAR)).toBe(
      false,
    )
  })

  it('atalho por path não vale para gov.br', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://servicos.acesso.gov.br/home',
        'https://sso.acesso.gov.br/login',
        'govbr',
      ),
    ).toBe(false)
  })
})

describe('gov.br — entrada sem regex de URL e sem duplo clique', () => {
  it('clica uma vez em #login-certificate quando visível', async () => {
    setPath('/sso.acesso.gov.br/login?authorization_id=x')
    G.document.body.innerHTML = `
      <button id="login-certificate">Seu certificado digital</button>
      <button id="cloud">Seu certificado digital em nuvem</button>
    `
    const clicked: string[] = []
    ;(G.document.getElementById('login-certificate') as any).addEventListener('click', () =>
      clicked.push('cert'),
    )
    ;(G.document.getElementById('cloud') as any).addEventListener('click', () =>
      clicked.push('nuvem'),
    )
    const result = await evalAsync(GOVBR_ENTRY_SCRIPT)
    expect(result).toContain('clique unico em #login-certificate')
    expect(clicked).toEqual(['cert'])
  })

  it('encerra no callback sem clicar', async () => {
    setPath('/servicos.acesso.gov.br/login?code=abc&state=x')
    G.document.body.innerHTML = '<button id="login-certificate">Certificado</button>'
    let clicked = false
    ;(G.document.getElementById('login-certificate') as any).addEventListener('click', () => {
      clicked = true
    })
    expect(await evalAsync(GOVBR_ENTRY_SCRIPT)).toContain('callback OIDC')
    expect(clicked).toBe(false)
  })

  it('não clica quando o guard da SPA ainda não renderizou o botão', async () => {
    setPath('/sso.acesso.gov.br/login')
    G.document.body.innerHTML = '<button class="entrar">Entrar com gov.br</button>'
    let clicked = false
    ;(G.document.querySelector('.entrar') as any).addEventListener('click', () => {
      clicked = true
    })
    expect(await evalAsync(GOVBR_ENTRY_SCRIPT)).toContain('redireciona sozinha')
    expect(clicked).toBe(false)
  })
})
