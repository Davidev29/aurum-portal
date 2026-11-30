// @vitest-environment jsdom
/**
 * Regressão do DTE SEFAZ-CE (revisão 2). SPA Angular em hash; a landing tem
 * dois caminhos (WebPKI e gov.br). Só clicamos no `<a>` cujo href começa com
 * `https://sso.acesso.gov.br/authorize?` e cujo texto contém "acesso gov.br".
 * Nunca sintetizamos URL e nunca excluímos `code`/`state` do pós-login.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DTE_SEFAZ_CE_ENTRY_SCRIPT,
  dteSefazCeRecipe,
  postLoginDteSefazCe,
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
  const script = buildPostLoginScript(postLoginDteSefazCe.selectors, 400, postLoginDteSefazCe)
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

describe('DTE SEFAZ-CE — receita dedicada', () => {
  it('é válida, tem revisão 2 e não exclui code/state do pós-login', () => {
    const recipe = dteSefazCeRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.postLogin).toEqual(postLoginDteSefazCe)
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    expect(recipe.postLogin.urlExcludes?.some((s) => s.includes('code'))).toBe(false)
    expect(recipe.postLogin.urlExcludes?.some((s) => s.includes('state'))).toBe(false)
    expect(recipe.twoFactorSelectors?.length).toBeGreaterThan(0)
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts[0]).toBe(DTE_SEFAZ_CE_ENTRY_SCRIPT)
    expect(scripts.some((script) => script.includes('location.href='))).toBe(false)
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = dteSefazCeRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('DTE SEFAZ-CE — entrada pelo gov.br', () => {
  it('clica uma única vez no CTA gov.br e nunca no WebPKI/senha', async () => {
    setPath('/portal-dte.sefaz.ce.gov.br/#/certificado')
    G.document.body.innerHTML = `
      <a class="webpki">Acesso Certificado Digital</a>
      <a class="senha">Acesso por senha</a>
      <a class="govbr" href="https://sso.acesso.gov.br/authorize?response_type=code&amp;state=x">
        Acesso com\u00a0gov.br
      </a>
    `
    const clicked: string[] = []
    for (const el of Array.from(G.document.querySelectorAll('a')) as any[]) {
      el.addEventListener('click', () => clicked.push(el.className))
    }
    const result = await evalAsync(DTE_SEFAZ_CE_ENTRY_SCRIPT)
    expect(result).toContain('clique unico no CTA gov.br')
    expect(clicked).toEqual(['govbr'])
  })

  it('encerra em app-sidebar, SSO e callback sem clicar', async () => {
    G.document.body.innerHTML =
      '<a class="govbr" href="https://sso.acesso.gov.br/authorize?x=1">Acesso gov.br</a>'
    let clicked = false
    ;(G.document.querySelector('.govbr') as any).addEventListener('click', () => {
      clicked = true
    })
    setPath('/portal-dte.sefaz.ce.gov.br/#/index')
    G.document.body.innerHTML = '<app-sidebar></app-sidebar>'
    expect(await evalAsync(DTE_SEFAZ_CE_ENTRY_SCRIPT)).toBe('ja-autenticado')
    setPath('/sso.acesso.gov.br/authorize?x=1')
    G.document.body.innerHTML =
      '<a class="govbr" href="https://sso.acesso.gov.br/authorize?x=1">Acesso gov.br</a>'
    expect(await evalAsync(DTE_SEFAZ_CE_ENTRY_SCRIPT)).toContain('SSO/callback')
    setPath('/portal-dte.sefaz.ce.gov.br/?code=x&state=y')
    expect(await evalAsync(DTE_SEFAZ_CE_ENTRY_SCRIPT)).toContain('SSO/callback')
    expect(clicked).toBe(false)
  })
})

describe('DTE SEFAZ-CE — detecção da área logada', () => {
  it('marca o shell Angular e não a SSO/ integração', async () => {
    const AREA = '<app-sidebar></app-sidebar><app-breadcrumb></app-breadcrumb><button>Sair</button>'
    expect(await postLoginAt('https://portal-dte.sefaz.ce.gov.br/#/index', AREA)).toBe(true)
    expect(await postLoginAt('https://sso.acesso.gov.br/authorize?x=1', AREA)).toBe(false)
    expect(await postLoginAt('https://portal-dte.sefaz.ce.gov.br/integracao/', AREA)).toBe(false)
  })

  it('atalho por URL não é habilitado', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://portal-dte.sefaz.ce.gov.br/#/index',
        'https://portal-dte.sefaz.ce.gov.br/#/certificado',
        'dte-sefaz-ce',
      ),
    ).toBe(false)
  })
})
