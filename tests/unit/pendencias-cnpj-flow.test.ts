// @vitest-environment jsdom
/**
 * Regressão de Pendências CNPJ (revisão 2). Landing pública em /login/ com
 * #frmLogin + hCaptcha; área logada em /servico/pendencias/#/analise-pendencias
 * com #btn-sair e .banner-logado.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  PENDENCIAS_CNPJ_ENTRY_SCRIPT,
  pendenciasCnpjRecipe,
  postLoginPendenciasCnpj,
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
    postLoginPendenciasCnpj.selectors,
    400,
    postLoginPendenciasCnpj,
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

describe('Pendências CNPJ — receita dedicada', () => {
  it('é válida, tem revisão 2 e guardas sem login solto', () => {
    const recipe = pendenciasCnpjRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.postLogin).toEqual(postLoginPendenciasCnpj)
    expect(recipe.postLogin.urlExcludes).not.toContain('login')
    expect(recipe.postLogin.urlIncludes).toContain(
      'servicos.receitafederal.gov.br/servico/pendencias/',
    )
    expect(recipe.captchaSelectors?.some((s) => s.includes('hcaptcha'))).toBe(true)
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts).toContain(PENDENCIAS_CNPJ_ENTRY_SCRIPT)
    expect(scripts.some((script) => script.includes('servicos.receitafederal.gov.br/login/'))).toBe(
      true,
    )
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = pendenciasCnpjRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('Pendências CNPJ — entrada determinística', () => {
  it('clica uma vez no submit "Entrar com GovBR" do #frmLogin', async () => {
    setPath('/servicos.receitafederal.gov.br/login/')
    G.document.body.innerHTML = `
      <form id="frmLogin">
        <button type="button" class="ajuda">Ajuda</button>
        <input type="submit" value="Entrar com GovBR" />
        <input type="submit" value="Entrar com certificado em nuvem" />
      </form>
    `
    const clicked: string[] = []
    for (const el of Array.from(
      G.document.querySelectorAll('input[type=submit], button'),
    ) as any[]) {
      el.addEventListener('click', () =>
        clicked.push(el.getAttribute('value') || el.textContent || ''),
      )
    }
    const result = await evalAsync(PENDENCIAS_CNPJ_ENTRY_SCRIPT)
    expect(result).toContain('clique unico em #frmLogin submit')
    expect(clicked).toEqual(['Entrar com GovBR'])
  })

  it('não clica na SSO, no callback nem na área já autenticada', async () => {
    setPath('/sso.acesso.gov.br/login?authorization_id=x')
    G.document.body.innerHTML =
      '<form id="frmLogin"><input type="submit" value="Entrar com GovBR" /></form>'
    let clicked = false
    ;(G.document.querySelector('input[type=submit]') as any).addEventListener('click', () => {
      clicked = true
    })
    expect(await evalAsync(PENDENCIAS_CNPJ_ENTRY_SCRIPT)).toContain('ja na SSO')
    setPath('/servicos.receitafederal.gov.br/servico/pendencias/#/analise-pendencias')
    expect(await evalAsync(PENDENCIAS_CNPJ_ENTRY_SCRIPT)).toBe('ja-autenticado')
    expect(clicked).toBe(false)
  })
})

describe('Pendências CNPJ — detecção da área logada', () => {
  const AREA =
    '<div class="banner-logado"><button id="btn-sair" title="Encerrar Sessão">Sair</button></div>'

  it('marca a área de análise', async () => {
    expect(
      await postLoginAt(
        'https://servicos.receitafederal.gov.br/servico/pendencias/#/analise-pendencias',
        AREA,
      ),
    ).toBe(true)
  })

  it('não marca landing, SSO nem callbacks', async () => {
    expect(await postLoginAt('https://servicos.receitafederal.gov.br/login/', AREA)).toBe(false)
    expect(await postLoginAt('https://sso.acesso.gov.br/login', AREA)).toBe(false)
    expect(
      await postLoginAt('https://servicos.receitafederal.gov.br/loginunico_token?code=x', AREA),
    ).toBe(false)
  })

  it('atalho por URL não é habilitado', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://servicos.receitafederal.gov.br/servico/pendencias/#/analise-pendencias',
        'https://servicos.receitafederal.gov.br/servico/pendencias/#/analise-pendencias',
        'pendencias-cnpj',
      ),
    ).toBe(false)
  })
})
