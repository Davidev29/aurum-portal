// @vitest-environment jsdom
/**
 * Regressão do fluxo do Redesim (28/11/2026).
 *
 * A SPA Volto retorna para a MESMA URL da landing depois do callback OIDC:
 *   /login_cidadao -> sso.acesso.gov.br -> certificado.sso.acesso.gov.br
 *   -> /loginunico_token?code=&state= -> /login_cidadao (body.is-authenticated)
 *
 * Por isso a URL sozinha nunca prova autenticidade: o marcador do <body> é a
 * prova, e `urlExcludes: ['login']` da receita genérica travava a detecção
 * para sempre (login_cidadao E loginunico_token contêm "login").
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  REDESIM_ENTRY_SCRIPT,
  REDESIM_RETURN_SCRIPT,
  postLoginRedesim,
  redesimRecipe,
} from '../../shared/builtins'
import { buildPostLoginScript } from '../../electron/main/recipes/core'
import { urlIndicatesAuthenticated } from '../../electron/main/sessions/auth-url'
import { recipeDefinitionSchema } from '../../shared/recipe'

/* eslint-disable @typescript-eslint/no-explicit-any */
const G = globalThis as any

function setPath(path: string, bodyClass = ''): void {
  G.history.replaceState({}, '', path)
  G.document.body.className = bodyClass
}

async function evalAsync(script: string): Promise<any> {
  return (0, eval)(`(async () => { ${script} })()`)
}

const LANDING = 'https://www.gov.br/empresas-e-negocios/login_cidadao'
const CALLBACK = 'https://www.gov.br/empresas-e-negocios/loginunico_token?code=x&state=y'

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
  setPath('/empresas-e-negocios/login_cidadao')
})

describe('Redesim — receita dedicada', () => {
  it('é válida, tem revisão própria e usa o marcador da SPA (não URL de landing)', () => {
    const recipe = redesimRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(3)
    expect(recipe.auth).toBe('certificate')
    expect(recipe.postLogin).toEqual(postLoginRedesim)
    expect(recipe.postLogin.selectors).toContain('body.is-authenticated:not(.is-anonymous)')
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts).toContain(REDESIM_ENTRY_SCRIPT)
    expect(scripts).toContain(REDESIM_RETURN_SCRIPT)
    expect(scripts.some((script) => script.includes('is-authenticated'))).toBe(true)
    const waits = recipe.steps.filter((step) => step.action === 'waitForURL')
    expect(waits.some((step) => (step.urlIncludes ?? []).includes('loginunico_token'))).toBe(true)
  })

  it('mantém o fast-path por URL desligado para Redesim (incidente #7)', () => {
    // A landing autenticada tem a MESMA URL da anônima — um matcher de path
    // geraria falso positivo imediato.
    expect(urlIndicatesAuthenticated(LANDING, LANDING, 'redesim')).toBe(false)
    expect(urlIndicatesAuthenticated(CALLBACK, LANDING, 'redesim')).toBe(false)
  })
})

describe('Redesim — identificação da área autenticada', () => {
  async function postLoginAt(url: string, bodyClass: string): Promise<boolean> {
    // jsdom não troca de origem: o host vai para o path (padrão do teste do FGTS).
    const parsed = new URL(url)
    setPath(`/${parsed.hostname}${parsed.pathname}${parsed.search}`, bodyClass)
    const script = buildPostLoginScript(postLoginRedesim.selectors, 400, postLoginRedesim)
    const result = await (0, eval)(script)
    return result.ok === true
  }

  it('marca a landing autenticada (is-authenticated sem is-anonymous)', async () => {
    expect(await postLoginAt(LANDING, 'is-authenticated view-login_cidadao')).toBe(true)
  })

  it('NUNCA marca a landing anônima', async () => {
    expect(await postLoginAt(LANDING, 'is-anonymous public-ui')).toBe(false)
    expect(await postLoginAt(LANDING, '')).toBe(false)
  })

  it('não marca estado transitório com as duas classes', async () => {
    expect(await postLoginAt(LANDING, 'is-authenticated is-anonymous')).toBe(false)
  })

  it('não marca callback OIDC, SSO nem caminho de autenticação', async () => {
    expect(await postLoginAt(CALLBACK, 'is-authenticated')).toBe(false)
    expect(
      await postLoginAt('https://sso.acesso.gov.br/authorize?code=x', 'is-authenticated'),
    ).toBe(false)
    expect(
      await postLoginAt('https://certificado.sso.acesso.gov.br/login', 'is-authenticated'),
    ).toBe(false)
  })
})

describe('Redesim — entrada sem duplo clique', () => {
  it('não clica em CTA genérico quando o botão do bundle ainda não existe', async () => {
    G.document.body.innerHTML = '<button class="entrar">Entrar com gov.br</button>'
    const clicked: string[] = []
    ;(G.document.querySelector('.entrar') as any).addEventListener('click', () =>
      clicked.push('generico'),
    )
    const result = await evalAsync(REDESIM_ENTRY_SCRIPT)
    expect(result).toContain('nao renderizou')
    expect(clicked).toEqual([])
  })

  it('encerra sem clicar quando a SSO já começou', async () => {
    setPath('/sso.acesso.gov.br/authorize?authorization_id=x')
    G.document.body.innerHTML = '<button id="loginunico_btn">Entrar com gov.br</button>'
    let clicked = false
    ;(G.document.getElementById('loginunico_btn') as any).addEventListener('click', () => {
      clicked = true
    })
    expect(await evalAsync(REDESIM_ENTRY_SCRIPT)).toContain('ja na SSO')
    expect(clicked).toBe(false)
  })
})

describe('Redesim — retorno da barra gov.br (incidente "não abre nada")', () => {
  it('não navega quando a view já está na landing do Redesim', async () => {
    setPath('/www.gov.br/empresas-e-negocios/login_cidadao', 'is-authenticated')
    expect(await evalAsync(REDESIM_RETURN_SCRIPT)).toContain('ja no portal')
  })

  it('não navega quando a view saiu do gov.br', async () => {
    setPath('/exemplo.test/qualquer')
    expect(await evalAsync(REDESIM_RETURN_SCRIPT)).toContain('fora do gov.br')
  })

  it('volta à landing depois que a barra gov.br termina em www.gov.br/pt-br', async () => {
    setPath('/www.gov.br/pt-br')
    expect(await evalAsync(REDESIM_RETURN_SCRIPT)).toContain('retorno ao portal')
  })

  it('o clique na SSO encerra cedo após o mTLS da barra gov.br', async () => {
    setPath('/www.gov.br/pt-br')
    const recipe = redesimRecipe()
    const clickScript = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
      .find((script) => script.includes('GOVBR_SSO') || script.includes('mtls-endpoint'))
    expect(clickScript).toBeDefined()
    expect(await evalAsync(clickScript as string)).toContain('pos-SSO da barra gov.br')
  })
})
