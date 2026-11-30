// @vitest-environment jsdom
/**
 * Regressão do e-CAC "zero tela" (revisão 2).
 *
 * T1 clica no botão-imagem real da interstitial; T2 aguarda a SPA do gov.br e
 * devolve `aguardando-2fa` quando aparece verificação em duas etapas. Toda
 * regex injetada usa String.raw com backslash SIMPLO (incidentes #8/#9/#11).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  ECAC_T1_CLICK_SCRIPT,
  GOVBR_SSO_CERT_CLICK_SCRIPT,
  ecacRecipe,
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
  const recipe = ecacRecipe()
  const script = buildPostLoginScript(recipe.postLogin.selectors, 400, recipe.postLogin)
  const result = await (0, eval)(script)
  return result.ok === true
}

beforeEach(() => {
  G.document.body.innerHTML = ''
  // jsdom não implementa innerText; os scripts injetados leem innerText no
  // browser real, onde ele sempre existe.
  Object.defineProperty(G.document.body, 'innerText', {
    configurable: true,
    get() {
      return this.textContent || ''
    },
  })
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

describe('e-CAC — receita e reconciliação', () => {
  it('é válida, tem revisão 2 e preserva o pós-login deliberado', () => {
    const recipe = ecacRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.service).toBe('ecac')
    // Decisão do incidente #4: body + host + /autenticacao/ permanecem.
    expect(recipe.postLogin.selectors).toContain('body')
    expect(recipe.postLogin.urlIncludes).toContain('cav.receita.fazenda.gov.br')
    expect(recipe.postLogin.urlExcludes).toContain('autenticacao/')
    const scripts = recipe.steps
      .filter((step) => step.action === 'evaluate')
      .map((step) => step.script as string)
    expect(scripts).toContain(ECAC_T1_CLICK_SCRIPT)
    expect(scripts.some((script) => script.includes('Seu certificado digital'))).toBe(true)
  })

  it('nenhum script injetado contém regex com duplo backslash', () => {
    for (const script of [
      ECAC_T1_CLICK_SCRIPT,
      GOVBR_SSO_CERT_CLICK_SCRIPT,
      ...ecacRecipe()
        .steps.filter((step) => step.action === 'evaluate')
        .map((step) => step.script as string),
    ]) {
      expect(script.includes('\\\\')).toBe(false)
    }
    // A regex real do T1 casa "Acesso Gov BR" com espaços arbitrários.
    expect(ECAC_T1_CLICK_SCRIPT).toContain(
      '/acesso gov\\s*br|entrar com gov\\.?br|entrar pelo gov\\.?br/',
    )
  })

  it('cura receita nativa verificada quando a revisão avançou', () => {
    const recipe = ecacRecipe()
    expect(shouldHealBuiltinRecipe({ ...recipe, seedRevision: 1 }, 'verified', recipe)).toBe(true)
    expect(shouldHealBuiltinRecipe(recipe, 'verified', recipe)).toBe(false)
  })
})

describe('e-CAC — T1 (interstitial)', () => {
  it('clica uma única vez no input[type=image] "Acesso Gov BR"', async () => {
    setPath('/cav.receita.fazenda.gov.br/autenticacao/login')
    G.document.body.innerHTML = `
      <form id="frmLoginCert">
        <input type="image" alt="Acesso Gov  BR" />
        <input type="image" alt="Acesso Certificado Digital" />
      </form>
    `
    const clicked: string[] = []
    for (const el of Array.from(G.document.querySelectorAll('input[type=image]')) as any[]) {
      el.addEventListener('click', () => clicked.push(el.getAttribute('alt') || ''))
    }
    const result = await evalAsync(ECAC_T1_CLICK_SCRIPT)
    expect(result).toContain('ecac-t1-click')
    expect(clicked).toEqual(['Acesso Gov  BR'])
  })

  it('não clica quando a sessão já está autenticada', async () => {
    setPath('/cav.receita.fazenda.gov.br/autenticacao/login')
    G.document.body.innerHTML =
      '<span>Alterar perfil de acesso</span><input type="image" alt="Acesso Gov BR" />'
    let clicked = false
    ;(G.document.querySelector('input[type=image]') as any).addEventListener('click', () => {
      clicked = true
    })
    expect(await evalAsync(ECAC_T1_CLICK_SCRIPT)).toBe('ja-autenticado')
    expect(clicked).toBe(false)
  })
})

describe('e-CAC — T2 (SSO gov.br)', () => {
  it('devolve "aguardando-2fa" sem clicar quando aparece verificação em duas etapas', async () => {
    setPath('/sso.acesso.gov.br/login?authorization_id=x')
    G.document.body.innerHTML = `
      <span>Verificação em duas etapas</span>
      <button id="login-certificate">Seu certificado digital</button>
    `
    let clicked = false
    ;(G.document.getElementById('login-certificate') as any).addEventListener('click', () => {
      clicked = true
    })
    expect(await evalAsync(GOVBR_SSO_CERT_CLICK_SCRIPT)).toBe('aguardando-2fa')
    expect(clicked).toBe(false)
  })

  it('casa o host do mTLS com regex de backslash simples', async () => {
    setPath('/certificado.sso.acesso.gov.br/')
    expect(await evalAsync(GOVBR_SSO_CERT_CLICK_SCRIPT)).toBe(
      'mtls-endpoint: certificado.sso.acesso.gov.br',
    )
  })
})

describe('e-CAC — pós-login', () => {
  it('marca a área logada e não a autenticação', async () => {
    expect(
      await postLoginAt('https://cav.receita.fazenda.gov.br/ecac/', '<button>Sair</button>'),
    ).toBe(true)
    expect(
      await postLoginAt(
        'https://cav.receita.fazenda.gov.br/autenticacao/login',
        '<button>Sair</button>',
      ),
    ).toBe(false)
    expect(await postLoginAt('https://sso.acesso.gov.br/login', '<button>Sair</button>')).toBe(
      false,
    )
  })

  it('atalho por path continua restrito ao e-CAC', () => {
    expect(
      urlIndicatesAuthenticated(
        'https://cav.receita.fazenda.gov.br/ecac/',
        'https://cav.receita.fazenda.gov.br/',
        'ecac',
      ),
    ).toBe(true)
    expect(
      urlIndicatesAuthenticated(
        'https://cav.receita.fazenda.gov.br/autenticacao/login',
        'https://cav.receita.fazenda.gov.br/',
        'ecac',
      ),
    ).toBe(false)
  })
})
