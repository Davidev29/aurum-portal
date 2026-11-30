// @vitest-environment jsdom
/**
 * Regressão do JUcec-CE (revisão 2). O auditor mediu `ok:true` na landing
 * anônima porque `body` estava em `postLogin.selectors`. Agora a prova exige
 * marcador de logout + a rota `/Portal/pages/`.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { jucecCeRecipe, postLoginJucecCe } from '../../shared/builtins'
import { buildPostLoginScript } from '../../electron/main/recipes/core'
import { urlIndicatesAuthenticated } from '../../electron/main/sessions/auth-url'
import { shouldHealBuiltinRecipe } from '../../electron/main/db/seed'
import { recipeDefinitionSchema } from '../../shared/recipe'

/* eslint-disable @typescript-eslint/no-explicit-any */
const G = globalThis as any

function setPath(path: string): void {
  G.history.replaceState({}, '', path)
}

async function postLoginAt(url: string, html: string): Promise<boolean> {
  const parsed = new URL(url)
  setPath(`/${parsed.hostname}${parsed.pathname}${parsed.search}`)
  G.document.body.innerHTML = html
  const script = buildPostLoginScript(postLoginJucecCe.selectors, 400, postLoginJucecCe)
  const result = await (0, eval)(script)
  return result.ok === true
}

const LOGOUT = '<button>Sair</button>'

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

describe('JUcec-CE — receita dedicada', () => {
  it('é válida, tem revisão 2 e não usa body como prova', () => {
    const recipe = jucecCeRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.postLogin).toEqual(postLoginJucecCe)
    expect(recipe.postLogin.selectors).not.toContain('body')
    expect(recipe.postLogin.urlIncludes).toContain('/Portal/pages/')
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts.some((script) => script.includes('loginprovider-brasilcidadao'))).toBe(true)
    expect(scripts.some((script) => script.includes('Seu certificado digital'))).toBe(true)
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = jucecCeRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('JUcec-CE — detecção da área logada', () => {
  it('marca a área logada em /Portal/pages/', async () => {
    expect(
      await postLoginAt(
        'https://portalservicos.jucec.ce.gov.br/Portal/pages/principal.jsf',
        LOGOUT,
      ),
    ).toBe(true)
  })

  it('nunca marca a landing anônima nem o realm do Keycloak', async () => {
    // Landing anônima não tem marcador de logout (era o `body` que casava).
    expect(
      await postLoginAt('https://portalservicos.jucec.ce.gov.br/', '<button>Entrar</button>'),
    ).toBe(false)
    expect(
      await postLoginAt(
        'https://portalservicos.jucec.ce.gov.br/auth/realms/Portal_Servicos/login-actions/authenticate',
        LOGOUT,
      ),
    ).toBe(false)
    expect(await postLoginAt('https://sso.acesso.gov.br/login', LOGOUT)).toBe(false)
  })

  it('atalho por path continua válido apenas para a rota logada', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://portalservicos.jucec.ce.gov.br/Portal/pages/principal.jsf',
        'https://portalservicos.jucec.ce.gov.br/',
        'jucec-ce',
      ),
    ).toBe(true)
    expect(
      urlIndicatesAuthenticated(
        'https://portalservicos.jucec.ce.gov.br/',
        'https://portalservicos.jucec.ce.gov.br/',
        'jucec-ce',
      ),
    ).toBe(false)
  })
})
