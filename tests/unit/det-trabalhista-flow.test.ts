// @vitest-environment jsdom
/**
 * Regressão do DET (revisão 2). SPA Angular: CTA "Entrar com\u00a0gov.br" e
 * retorno em /acessogov → /servicos. Nunca clicar em Login Mock/Contato/
 * Manual/"em nuvem", nunca sintetizar URL.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DET_ENTRY_SCRIPT,
  detTrabalhistaRecipe,
  postLoginDetTrabalhista,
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

async function postLoginAt(url: string, html: string, bodyClass = ''): Promise<boolean> {
  const parsed = new URL(url)
  setPath(`/${parsed.hostname}${parsed.pathname}${parsed.search}`)
  G.document.body.className = bodyClass
  G.document.body.innerHTML = html
  const script = buildPostLoginScript(
    postLoginDetTrabalhista.selectors,
    400,
    postLoginDetTrabalhista,
  )
  const result = await (0, eval)(script)
  return result.ok === true
}

beforeEach(() => {
  G.document.body.innerHTML = ''
  G.document.body.className = ''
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

describe('DET — receita dedicada', () => {
  it('é válida, tem revisão 2 e cobre /acessogov e /servicos', () => {
    const recipe = detTrabalhistaRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.postLogin).toEqual(postLoginDetTrabalhista)
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    expect(recipe.twoFactorSelectors?.length).toBeGreaterThan(0)
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts).toContain(DET_ENTRY_SCRIPT)
    expect(scripts.some((script) => script.includes('location.href='))).toBe(false)
    const waits = recipe.steps.filter((step) => step.action === 'waitForURL')
    expect(
      waits.some((step) => (step.urlIncludes ?? []).some((u) => u.includes('/acessogov'))),
    ).toBe(true)
    expect(
      waits.some((step) => (step.urlIncludes ?? []).some((u) => u.includes('/servicos'))),
    ).toBe(true)
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = detTrabalhistaRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('DET — entrada com clique único', () => {
  it('clica somente no CTA "Entrar com\u00a0gov.br"', async () => {
    setPath('/det.sit.trabalho.gov.br/login?r=%2Fservicos')
    G.document.body.innerHTML = `
      <button class="mock">Login Mock</button>
      <a href="#">Contato</a>
      <a href="#">Manual</a>
      <button class="nuvem">Seu certificado digital em nuvem</button>
      <a class="entrar" href="https://sso.acesso.gov.br/authorize?x=1">Entrar com\u00a0gov.br</a>
    `
    const clicked: string[] = []
    for (const el of Array.from(G.document.querySelectorAll('button, a')) as any[]) {
      el.addEventListener('click', () => clicked.push(el.className || el.textContent))
    }
    const result = await evalAsync(DET_ENTRY_SCRIPT)
    expect(result).toContain('clique unico no CTA entrar com gov.br')
    expect(clicked).toEqual(['entrar'])
  })

  it('não clica na SSO, no callback nem em página sem CTA', async () => {
    G.document.body.innerHTML = '<a class="entrar">Entrar com gov.br</a>'
    let clicked = false
    ;(G.document.querySelector('.entrar') as any).addEventListener('click', () => {
      clicked = true
    })
    setPath('/sso.acesso.gov.br/login?authorization_id=x')
    expect(await evalAsync(DET_ENTRY_SCRIPT)).toContain('ja na SSO')
    setPath('/det.sit.trabalho.gov.br/acessogov?code=x')
    expect(await evalAsync(DET_ENTRY_SCRIPT)).toContain('ja na SSO')
    setPath('/det.sit.trabalho.gov.br/login')
    G.document.body.className = 'nologin'
    G.document.body.innerHTML = '<button>Contato</button>'
    expect(await evalAsync(DET_ENTRY_SCRIPT)).toContain('body.nologin sem CTA')
    expect(clicked).toBe(false)
  })
})

describe('DET — detecção da área logada', () => {
  it('marca o logout dentro de body.nologin e exclui saltos', async () => {
    const LOGOUT = '<br-button class="logout">Sair</br-button>'
    expect(await postLoginAt('https://det.sit.trabalho.gov.br/servicos', LOGOUT, 'nologin')).toBe(
      true,
    )
    expect(
      await postLoginAt('https://det.sit.trabalho.gov.br/acessogov?code=x', LOGOUT, 'nologin'),
    ).toBe(false)
    expect(await postLoginAt('https://sso.acesso.gov.br/authorize?x=1', LOGOUT, 'nologin')).toBe(
      false,
    )
  })

  it('atalho por URL não é habilitado', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://det.sit.trabalho.gov.br/servicos',
        'https://det.sit.trabalho.gov.br/',
        'det-trabalhista',
      ),
    ).toBe(false)
  })
})
