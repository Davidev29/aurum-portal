// @vitest-environment jsdom
/**
 * Regressão do Registrato / Meu BC (revisão 2). A landing `/meubc/`
 * redireciona via OAuth2 (`/meubc/rest/oauth2/authorization/govbr`) — não há
 * CTA "Entrar com gov.br", portanto o entry nunca clica.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  REGISTRATO_ENTRY_SCRIPT,
  postLoginRegistrato,
  registratoRecipe,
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
  const script = buildPostLoginScript(postLoginRegistrato.selectors, 400, postLoginRegistrato)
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

describe('Registrato — receita dedicada', () => {
  it('é válida, tem revisão 2 e cobre o redireto OAuth2', () => {
    const recipe = registratoRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.postLogin).toEqual(postLoginRegistrato)
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    expect(recipe.twoFactorSelectors?.length).toBeGreaterThan(0)
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts[0]).toBe(REGISTRATO_ENTRY_SCRIPT)
    expect(scripts.some((script) => script.includes('/rest/oauth2/'))).toBe(true)
    expect(
      recipe.steps
        .filter((step) => step.action === 'waitForURL')
        .some((step) =>
          (step.urlIncludes ?? []).some((u) => u.includes('meubc.bcb.gov.br/meubc/rest/oauth2/')),
        ),
    ).toBe(true)
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = registratoRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('Registrato — entrada sem clique', () => {
  it('não clica em nada na landing anônima', async () => {
    setPath('/meubc.bcb.gov.br/meubc/')
    G.document.body.innerHTML = '<button class="entrar">Entrar com gov.br</button>'
    let clicked = false
    ;(G.document.querySelector('.entrar') as any).addEventListener('click', () => {
      clicked = true
    })
    const result = await evalAsync(REGISTRATO_ENTRY_SCRIPT)
    expect(result).toContain('sem clique')
    expect(clicked).toBe(false)
  })

  it('encerra no redireto OAuth2 e na área já autenticada', async () => {
    setPath('/meubc.bcb.gov.br/meubc/rest/oauth2/authorization/govbr')
    expect(await evalAsync(REGISTRATO_ENTRY_SCRIPT)).toContain('OAuth2/SSO em andamento')
    setPath('/meubc.bcb.gov.br/meubc/')
    G.document.body.innerHTML = '<meubc-home></meubc-home>'
    expect(await evalAsync(REGISTRATO_ENTRY_SCRIPT)).toBe('ja-autenticado')
  })
})

describe('Registrato — detecção da área logada', () => {
  const AREA = '<meubc-home><span>Valores a Receber</span></meubc-home>'

  it('marca meubc-home e não o callback OAuth2', async () => {
    expect(await postLoginAt('https://meubc.bcb.gov.br/meubc/', AREA)).toBe(true)
    expect(
      await postLoginAt('https://meubc.bcb.gov.br/meubc/rest/oauth2/authorization/govbr', AREA),
    ).toBe(false)
    expect(await postLoginAt('https://meubc.bcb.gov.br/wr/rest/start', AREA)).toBe(false)
    expect(await postLoginAt('https://sso.acesso.gov.br/login', AREA)).toBe(false)
  })

  it('atalho por URL não é habilitado', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://meubc.bcb.gov.br/meubc/',
        'https://meubc.bcb.gov.br/meubc/',
        'registrato',
      ),
    ).toBe(false)
  })
})
