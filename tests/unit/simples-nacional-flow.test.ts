// @vitest-environment jsdom
/**
 * Regressão do Simples Nacional (revisão 2). Landing pública `#btEcac` com
 * target="_blank": removemos o target para o watcher da view principal ver a
 * navegação. A sessão final é a do e-CAC (`cav/ecac`), nunca `?grp=`.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  ECAC_T1_CLICK_SCRIPT,
  SIMPLES_NACIONAL_ENTRY_SCRIPT,
  postLoginSimplesNacional,
  simplesNacionalRecipe,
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
  const script = buildPostLoginScript(
    postLoginSimplesNacional.selectors,
    400,
    postLoginSimplesNacional,
  )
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

describe('Simples Nacional — receita dedicada', () => {
  it('é válida, tem revisão 2 e usa as marcadores do e-CAC', () => {
    const recipe = simplesNacionalRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.postLogin).toEqual(postLoginSimplesNacional)
    expect(recipe.postLogin.urlIncludes).toContain('cav.receita.fazenda.gov.br/ecac')
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    expect(recipe.captchaSelectors?.some((s) => s.includes('hcaptcha'))).toBe(true)
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts[0]).toBe(SIMPLES_NACIONAL_ENTRY_SCRIPT)
    expect(scripts.some((script) => script.includes('Acesso Gov BR'))).toBe(true)
    expect(scripts.some((script) => script.includes('Seu certificado digital'))).toBe(true)
    expect(recipe.steps.map((step) => step.action).join(',')).toBe(
      'evaluate,waitForURL,sleep,evaluate,waitForURL,sleep,evaluate,waitForURL',
    )
  })

  it('encerra no e-CAC, nunca em ?grp=', () => {
    const recipe = simplesNacionalRecipe()
    expect(recipe.postLogin.urlIncludes?.some((needle) => needle.includes('grp='))).toBe(false)
    expect(recipe.postLogin.urlExcludes?.some((needle) => needle.includes('grp='))).toBe(false)
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = simplesNacionalRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('Simples Nacional — entrada same-tab', () => {
  it('remove target e clica uma vez em #btEcac', async () => {
    setPath('/www8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx?grp=t&area=1')
    G.document.body.innerHTML =
      '<a id="btEcac" target="_blank" href="https://cav.receita.fazenda.gov.br/">Acessar e-CAC</a>'
    let clicked = 0
    ;(G.document.getElementById('btEcac') as any).addEventListener('click', () => {
      clicked += 1
    })
    const result = await evalAsync(SIMPLES_NACIONAL_ENTRY_SCRIPT)
    expect(result).toContain('clique unico em #btEcac (same-tab)')
    expect(G.document.getElementById('btEcac')?.hasAttribute('target')).toBe(false)
    expect(clicked).toBe(1)
  })

  it('não clica quando já está no e-CAC ou na SSO', async () => {
    G.document.body.innerHTML = '<a id="btEcac" target="_blank">Acessar e-CAC</a>'
    let clicked = false
    ;(G.document.getElementById('btEcac') as any).addEventListener('click', () => {
      clicked = true
    })
    setPath('/cav.receita.fazenda.gov.br/ecac/')
    expect(await evalAsync(SIMPLES_NACIONAL_ENTRY_SCRIPT)).toBe('ja-autenticado')
    setPath('/sso.acesso.gov.br/authorize?x=1')
    expect(await evalAsync(SIMPLES_NACIONAL_ENTRY_SCRIPT)).toContain('ja na SSO')
    expect(clicked).toBe(false)
  })

  it('o T1 do e-CAC exportado não tem duplos backslashes', () => {
    expect(ECAC_T1_CLICK_SCRIPT.includes('\\\\')).toBe(false)
  })
})

describe('Simples Nacional — detecção da sessão e-CAC', () => {
  const AREA = '<span>Alterar perfil de acesso</span><button>Sair</button>'

  it('marca /ecac/ e não landing, autenticação nem SSO', async () => {
    expect(await postLoginAt('https://cav.receita.fazenda.gov.br/ecac/', AREA)).toBe(true)
    expect(await postLoginAt('https://cav.receita.fazenda.gov.br/autenticacao/login', AREA)).toBe(
      false,
    )
    expect(await postLoginAt('https://sso.acesso.gov.br/login', AREA)).toBe(false)
    expect(
      await postLoginAt(
        'https://www8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx?grp=t&area=1',
        AREA,
      ),
    ).toBe(false)
  })

  it('atalho por URL não é habilitado', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://cav.receita.fazenda.gov.br/ecac/',
        'https://www8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx?grp=t&area=1',
        'simples-nacional',
      ),
    ).toBe(false)
  })
})
