// @vitest-environment jsdom
/**
 * Regressão ponta a ponta do fluxo robótico do FGTS Digital.
 *
 * Os fixtures reproduzem o DOM medido ao vivo em 28/11/2026:
 *  - `/portal/login`: único CTA "Entrar com GOV.BR";
 *  - `sso.acesso.gov.br/login`: "#login-certificate" + "…em nuvem";
 *  - área logada: header `lib-fgtsd-info-perfil` com "Empregador:"/"Trocar Perfil".
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  FGTS_DIGITAL_ENTRY_SCRIPT,
  GOVBR_SSO_CERT_CLICK_SCRIPT,
  fgtsDigitalRecipe,
  postLoginFgtsDigital,
} from '../../shared/builtins'
import { buildPostLoginScript } from '../../electron/main/recipes/core'
import { urlIndicatesAuthenticated } from '../../electron/main/sessions/auth-url'
import { recipeRevision, shouldHealBuiltinRecipe } from '../../electron/main/db/seed'
import { recipeDefinitionSchema } from '../../shared/recipe'

/* eslint-disable @typescript-eslint/no-explicit-any */
const G = globalThis as any

async function evalAsync(script: string): Promise<any> {
  return (0, eval)(`(async () => { ${script} })()`)
}

function setPath(path: string): void {
  G.history.replaceState({}, '', path)
}

beforeEach(() => {
  G.document.body.innerHTML = ''
  setPath('/')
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
})

describe('FGTS Digital — identificação dos campos do fluxo robótico', () => {
  it('clica somente em "Entrar com GOV.BR" na landing pública', async () => {
    setPath('/fgtsdigital.sistema.gov.br/portal/login')
    G.document.body.innerHTML = `
      <button class="manual">Manual</button>
      <button class="atendimento">Atendimento</button>
      <button class="nuvem">Seu certificado digital em nuvem</button>
      <button class="entrar">Entrar com GOV.BR</button>
    `
    const clicked: string[] = []
    const buttons = Array.from(G.document.querySelectorAll('button')) as any[]
    for (const el of buttons) {
      el.addEventListener('click', () => clicked.push(el.className))
    }
    const result = await evalAsync(FGTS_DIGITAL_ENTRY_SCRIPT)
    expect(result).toContain('fgts: clicado')
    expect(result).toContain('entrar com gov.br')
    expect(clicked).toEqual(['entrar'])
  })

  it('não clica em nenhum CTA quando só existem links de ajuda/nuvem', async () => {
    setPath('/fgtsdigital.sistema.gov.br/portal/login')
    G.document.body.innerHTML = `
      <button>Seu certificado digital em nuvem</button>
      <a href="#">Está com dúvidas e precisa de ajuda?</a>
      <button>Manual</button>
    `
    const clicked: string[] = []
    const candidates = Array.from(G.document.querySelectorAll('button, a')) as any[]
    for (const el of candidates) {
      el.addEventListener('click', () => clicked.push(el.outerHTML))
    }
    expect(await evalAsync(FGTS_DIGITAL_ENTRY_SCRIPT)).toContain('nenhum CTA')
    expect(clicked).toEqual([])
  })

  it('clica em #login-certificate na SSO e nunca em "em nuvem"', async () => {
    setPath('/sso.acesso.gov.br/login?client_id=por-p-fgtsd')
    G.document.body.innerHTML = `
      <input id="accountId" type="tel" placeholder="Digite seu CPF" />
      <button>Continuar</button>
      <button id="login-certificate" type="submit" name="operation" value="login-certificate">
        Seu certificado digital
      </button>
      <button onclick="showModal('modal-certificado-nuvem')">Seu certificado digital em nuvem</button>
    `
    const clicked: string[] = []
    G.document
      .getElementById('login-certificate')
      .addEventListener('click', () => clicked.push('local'))
    const cloud = (Array.from(G.document.querySelectorAll('button')) as any[]).find((el) =>
      (el.textContent || '').includes('em nuvem'),
    )
    cloud.addEventListener('click', () => clicked.push('nuvem'))
    const result = await evalAsync(GOVBR_SSO_CERT_CLICK_SCRIPT)
    expect(result).toContain('clique: Seu certificado digital')
    expect(clicked).toEqual(['local'])
  })
})

describe('FGTS Digital — detecção da área logada', () => {
  it('casa o header real do FGTS autenticado', async () => {
    setPath('/fgtsdigital.sistema.gov.br/portal/servicos')
    G.document.body.innerHTML = `
      <lib-fgtsd-info-perfil>
        <span>Empregador: EMPRESA EXEMPLO</span>
        <button class="botao-barra-perfil">Trocar Perfil</button>
      </lib-fgtsd-info-perfil>
    `
    const script = buildPostLoginScript(postLoginFgtsDigital.selectors, 500, postLoginFgtsDigital)
    const result = await (0, eval)(script)
    expect(result.ok).toBe(true)
  })

  it('nunca marca a landing de login como autenticada', async () => {
    setPath('/fgtsdigital.sistema.gov.br/portal/login')
    G.document.body.innerHTML = `
      <lib-fgtsd-info-perfil><span>Empregador: EMPRESA EXEMPLO</span></lib-fgtsd-info-perfil>
    `
    const script = buildPostLoginScript(postLoginFgtsDigital.selectors, 400, postLoginFgtsDigital)
    const result = await (0, eval)(script)
    expect(result.ok).toBe(false)
  })

  it('atalho por URL só vale para e-CAC e JUCEC; FGTS nunca usa', () => {
    const fgts = 'https://fgtsdigital.sistema.gov.br'
    expect(
      urlIndicatesAuthenticated(
        `${fgts}/portal/servicos`,
        `${fgts}/portal/servicos`,
        'fgts-digital',
      ),
    ).toBe(false)
    expect(
      urlIndicatesAuthenticated(`${fgts}/portal/login`, `${fgts}/portal/servicos`, 'fgts-digital'),
    ).toBe(false)
    expect(
      urlIndicatesAuthenticated(
        `${fgts}/portal/acessogov?code=x`,
        `${fgts}/portal/servicos`,
        'fgts-digital',
      ),
    ).toBe(false)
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
    expect(
      urlIndicatesAuthenticated(
        'https://portalservicos.jucec.ce.gov.br/Portal/pages/principal.jsf',
        'https://portalservicos.jucec.ce.gov.br/',
        'jucec-ce',
      ),
    ).toBe(true)
  })
})

describe('FGTS Digital — receita e reconciliação no banco', () => {
  it('receita dedicada é válida, declara 2FA e usa os marcadores do FGTS', () => {
    const recipe = fgtsDigitalRecipe()
    expect(() => recipeDefinitionSchema.parse(recipe)).not.toThrow()
    expect(recipe.seedRevision).toBe(2)
    expect(recipe.twoFactorSelectors?.length).toBeGreaterThan(0)
    expect(recipe.postLogin).toEqual(postLoginFgtsDigital)
    expect(recipe.postLogin.urlExcludes).toContain('/portal/acessogov')
    expect(recipe.postLogin.urlExcludes).toContain('/portal/escolhaPerfil')
    const scripts = recipe.steps
      .filter((s) => s.action === 'evaluate')
      .map((s) => s.script as string)
    expect(scripts).toContain(FGTS_DIGITAL_ENTRY_SCRIPT)
    expect(scripts.some((s) => s.includes('ja no portal (cookies da particao)'))).toBe(true)
  })

  it('cura receita nativa verificada quando a revisão do seed avançou', () => {
    const seed = { ...fgtsDigitalRecipe() }
    const old = { ...seed, seedRevision: 1 }
    expect(recipeRevision(old)).toBe(1)
    expect(recipeRevision(seed)).toBe(2)
    expect(shouldHealBuiltinRecipe(old, 'verified', seed)).toBe(true)
    expect(shouldHealBuiltinRecipe(seed, 'verified', seed)).toBe(false)
    expect(shouldHealBuiltinRecipe(old, 'broken', seed)).toBe(true)
  })
})
