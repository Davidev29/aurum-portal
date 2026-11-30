import { describe, expect, it } from 'vitest'
import { classifyPortalPhase, phaseMessage, type PortalPhase } from '../../src/lib/session-phase'

const LANDING = 'https://www.gov.br/empresas-e-negocios/login_cidadao'
const SSO = 'https://sso.acesso.gov.br/authorize?client_id=redesim&state=x'
const MTLS = 'https://certificado.sso.acesso.gov.br/login'
const CALLBACK = 'https://www.gov.br/empresas-e-negocios/loginunico_token?code=x&state=y'

describe('fase visual da sessão — cadeia do Redesim', () => {
  it('narra cada salto de URL sem antecipar autenticação', () => {
    expect(classifyPortalPhase(undefined, 'opening')).toBe('opening')
    expect(classifyPortalPhase(LANDING, 'awaiting_login')).toBe('landing')
    expect(classifyPortalPhase(SSO, 'awaiting_login')).toBe('sso')
    expect(classifyPortalPhase(MTLS, 'awaiting_login')).toBe('mtls')
    expect(classifyPortalPhase(CALLBACK, 'awaiting_login')).toBe('callback')
    // A landing autenticada tem a MESMA URL: ainda não é fase de autenticado.
    expect(classifyPortalPhase(LANDING, 'awaiting_login')).toBe('landing')
  })

  it('só sai quando o main confirma authenticated', () => {
    expect(classifyPortalPhase(LANDING, 'authenticated')).toBe('authenticated')
    expect(classifyPortalPhase('', 'authenticated')).toBe('authenticated')
    expect(classifyPortalPhase(SSO, 'manual')).toBe('manual')
    expect(classifyPortalPhase(SSO, 'error')).toBe('error')
  })

  it('trata URLs redigidas/inválidas e portais genéricos sem vazar fase errada', () => {
    expect(classifyPortalPhase('[invalid-url]', 'awaiting_login')).toBe('opening')
    expect(classifyPortalPhase('about:blank', 'opening')).toBe('opening')
    expect(classifyPortalPhase('https://cav.receita.fazenda.gov.br/ecac/', 'awaiting_login')).toBe(
      'confirming',
    )
    expect(classifyPortalPhase('https://www.gov.br/empresas-e-negocios/ajuda')).toBe('confirming')
  })

  it('inclui o cliente e o aviso de não fechar a janela no mTLS', () => {
    expect(phaseMessage('mtls', 'Empresa Exemplo')).toContain('Empresa Exemplo')
    expect(phaseMessage('mtls', 'Empresa Exemplo')).toContain('Não feche esta janela')
    expect(phaseMessage('landing')).not.toContain('undefined')
  })
})

/**
 * Matriz visual dos 12 portais do catálogo (11 de serviço + hub gov.br).
 * Cada linha é uma URL real do fluxo; a URL NUNCA prova autenticação — o
 * status confirmado pelo main continua soberano (teste acima).
 */
const PORTAL_MATRIX: Array<[string, string, PortalPhase]> = [
  ['Redesim — landing', 'https://www.gov.br/empresas-e-negocios/login_cidadao', 'landing'],
  [
    'Redesim — retorno OIDC',
    'https://www.gov.br/empresas-e-negocios/retorno-autenticacao-openid?code=x&state=y',
    'callback',
  ],
  ['e-CAC — entrada', 'https://cav.receita.fazenda.gov.br/', 'landing'],
  ['e-CAC — área autenticada', 'https://cav.receita.fazenda.gov.br/ecac/', 'confirming'],
  [
    'JUCEC — broker Keycloak',
    'https://portalservicos.jucec.ce.gov.br/auth/realms/govbr/protocol/openid-connect/auth?state=x',
    'sso',
  ],
  [
    'JUCEC — área autenticada',
    'https://portalservicos.jucec.ce.gov.br/Portal/pages/principal.jsf',
    'confirming',
  ],
  [
    'Pendências CNPJ — rota SPA',
    'https://servicos.receitafederal.gov.br/servico/pendencias/#/analise-pendencias',
    'landing',
  ],
  ['FGTS — landing', 'https://fgtsdigital.sistema.gov.br/portal/login', 'landing'],
  [
    'FGTS — retorno gov.br',
    'https://fgtsdigital.sistema.gov.br/portal/acessogov?code=abc&state=xyz',
    'callback',
  ],
  ['FGTS — área autenticada', 'https://fgtsdigital.sistema.gov.br/portal/servicos', 'confirming'],
  ['eSocial — SSO', 'https://login.esocial.gov.br/login', 'sso'],
  ['eSocial — callback', 'https://www.esocial.gov.br/portal/logingovbr.aspx?code=abc', 'callback'],
  ['DET — login.aspx', 'https://det.sit.trabalho.gov.br/login.aspx', 'landing'],
  ['DET — callback', 'https://det.sit.trabalho.gov.br/acessogov?code=abc', 'callback'],
  [
    'SIGA SEFAZ-CE — SSO estatal (session_code efêmero)',
    'https://sso.sefaz.ce.gov.br/cb?session_code=ABC&tab_id=T1',
    'mtls',
  ],
  [
    'Simples Nacional',
    'https://www8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx?grp=t&area=1',
    'landing',
  ],
  ['Registrato — landing', 'https://meubc.bcb.gov.br/meubc/', 'landing'],
  ['Registrato — callback', 'https://meubc.bcb.gov.br/rest/oauth2/callback?code=abc', 'callback'],
  ['DTE — rota SPA #/certificado', 'https://portal-dte.sefaz.ce.gov.br/#/certificado', 'mtls'],
  [
    'DTE — callback por query',
    'https://portal-dte.sefaz.ce.gov.br/?code=abc&state=xyz',
    'callback',
  ],
  ['DTE — rota SPA #/integracao', 'https://portal-dte.sefaz.ce.gov.br/#/integracao', 'callback'],
  ['hub gov.br', 'https://sso.acesso.gov.br/login', 'sso'],
  ['login.gov.br', 'https://login.gov.br/autenticar', 'sso'],
]

describe('fase visual — matriz dos portais', () => {
  it.each(PORTAL_MATRIX)('%s → %s', (_name, url, expected) => {
    expect(classifyPortalPhase(url, 'awaiting_login')).toBe(expected)
  })

  it('trata o fragmento como rota SPA (nunca como dado do portal)', () => {
    expect(classifyPortalPhase('https://app.example.gov.br/#/home')).toBe('confirming')
    expect(classifyPortalPhase('https://app.example.gov.br/#/perfis')).toBe('confirming')
    expect(classifyPortalPhase('https://app.example.gov.br/#/login')).toBe('landing')
    expect(classifyPortalPhase('https://app.example.gov.br/#/certificado')).toBe('mtls')
    expect(classifyPortalPhase('https://app.example.gov.br/#/integracao')).toBe('callback')
  })

  it('mantém os hosts âncora: sufixo parecido não vira SSO', () => {
    expect(classifyPortalPhase('https://sso.acesso.gov.br.evil.com/login')).toBe('landing')
    expect(classifyPortalPhase('https://certificado.sso.acesso.gov.br.evil.com/login')).toBe(
      'landing',
    )
  })

  it('nunca devolve authenticated apenas pela URL', () => {
    for (const [, url] of PORTAL_MATRIX) {
      expect(classifyPortalPhase(url)).not.toBe('authenticated')
    }
  })
})
