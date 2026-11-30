import type { SessionStatus } from '@shared/constants'
import { normalizeHostname, parseHttpUrl } from '@shared/network'

/**
 * Fase VISUAL da sessão, derivada apenas da URL já redigida pelo main
 * (`SessionDetails.url`). Esta classificação nunca decide autenticidade —
 * ela só narra a troca de URL na animação de boot. A confirmação vem de
 * `status === 'authenticated'` + `portalVisible`, calculados no processo main.
 *
 * REGRA DE OURO: host/path/hash são SINAIS DE FASE, nunca de autenticidade.
 * Nenhum regex desta lista pode ser reaproveitado no gate de certificado
 * (`network.ts`, `GOVERNMENT_CERTIFICATE_HOSTS`, `auth-url.ts`) — um portal
 * governamental legítimo pode estar em qualquer um destes caminhos.
 */

export type PortalPhase =
  | 'opening'
  | 'landing'
  | 'sso'
  | 'mtls'
  | 'callback'
  | 'confirming'
  | 'authenticated'
  | 'manual'
  | 'error'

/** Hosts âncora: não casam sufixos parciais (`evil-sso.acesso.gov.br.x`). */
const SSO_HOST = /(^|\.)(sso|contas)\.acesso\.gov\.br$/i
const GOVBR_LOGIN_HOST = /(^|\.)login\.gov\.br$/i
const MTLS_HOST = /(^|\.)certificado\.sso\.acesso\.gov\.br$/i
const SEFAZ_SSO_HOST = /(^|\.)sso\.sefaz\.ce\.gov\.br$/i
const MEUBC_HOST = /(^|\.)meubc\.bcb\.gov\.br$/i
const ESOCIAL_LOGIN_HOST = /(^|\.)login\.esocial\.gov\.br$/i

/** Callbacks visuais — navegação de volta do IdP, não prova de login. */
const REDESIM_CALLBACK =
  /^\/empresas-e-negocios\/(loginunico_token|retorno-autenticacao-openid)(?:\/|$)/i
const ACESSOGOV_CALLBACK = /(^|\/)acessogov(?:\/|$)/i
const ESOCIAL_CALLBACK = /(^|\/)logingovbr\.aspx(?:\/|$)/i
const REGISTRATO_CALLBACK = /\/rest\/oauth2\//i
/** Keycloak/JUCEC é identidade (sso), nunca "confirmando". */
const KEYCLOAK_CALLBACK = /\/auth\/realms\//i
const GENERIC_CALLBACK = /(^|\/)(callback|retorno)(?:\/|$)/i
const OAUTH2_CALLBACK = /\/oauth2\//i
const DTE_INTEGRACAO = /\/integracao\//i
/** DTE: `/?code=` — só a PRESENÇA da chave, nunca seu valor. */
const CODE_QUERY = /(?:^|[?&])code=/i

/** Landings e rotas de retorno da área autenticada. */
const REDESIM_LANDING = /^\/empresas-e-negocios\/login_cidadao(?:\/|$)/i
const SIMPLES_LANDING = /^\/simplesnacional\/servicos\/grupo\.aspx(?:\/|$)/i
const MEUBC_LANDING = /^\/meubc(?:\/|$)/i
const PORTAL_LOGIN = /^\/portal\/login(?:\/|$)/i
const LOGIN_ASPX = /^\/login\.aspx(?:\/|$)/i
const LOGIN_PATH = /(^|\/)(login|logon|signin|autenticacao|autenticação|auth|entrar)(\/|$)/i
const CONFIRMING_PATH = /^\/(ecac|portal\/servicos)(?:\/|$)/i

/** Rotas SPA no fragmento — tratadas como path, nunca como dado do usuário. */
const SPA_MTLS_ROUTE = '/certificado'
const SPA_CALLBACK_ROUTE = '/integracao'
const SPA_CONFIRMING_ROUTES = new Set(['/home', '/perfis'])
const SPA_LANDING_ROUTES = new Set(['/login', '/analise-pendencias'])

export function classifyPortalPhase(url?: string, status?: SessionStatus): PortalPhase {
  // Precedência: o estado confirmado pelo main SEMPRE vence a URL.
  if (status === 'authenticated') return 'authenticated'
  if (status === 'manual') return 'manual'
  if (status === 'error' || status === 'closed') return 'error'
  if (!url || url === 'about:blank' || url === '[invalid-url]') return 'opening'

  const parsed = parseHttpUrl(url)
  if (!parsed) return 'opening'

  const host = normalizeHostname(parsed.hostname)
  const path = (parsed.pathname || '/').toLowerCase()
  const hashPath = (parsed.hash.replace(/^#/, '').split('?')[0] ?? '').toLowerCase()
  const search = parsed.search.toLowerCase()

  // mTLS: endpoints de certificado e a rota SPA #/certificado (DTE).
  if (MTLS_HOST.test(host) || SEFAZ_SSO_HOST.test(host) || hashPath === SPA_MTLS_ROUTE) {
    return 'mtls'
  }

  // Keycloak/JUCEC: o broker de identidade vem ANTES do callback genérico.
  if (KEYCLOAK_CALLBACK.test(path)) return 'sso'
  if (SSO_HOST.test(host) || GOVBR_LOGIN_HOST.test(host) || ESOCIAL_LOGIN_HOST.test(host)) {
    return 'sso'
  }

  if (
    REDESIM_CALLBACK.test(path) ||
    ACESSOGOV_CALLBACK.test(path) ||
    ESOCIAL_CALLBACK.test(path) ||
    REGISTRATO_CALLBACK.test(path) ||
    GENERIC_CALLBACK.test(path) ||
    OAUTH2_CALLBACK.test(path) ||
    DTE_INTEGRACAO.test(path) ||
    hashPath === SPA_CALLBACK_ROUTE ||
    (path === '/' && CODE_QUERY.test(search))
  ) {
    return 'callback'
  }

  if (SPA_LANDING_ROUTES.has(hashPath)) return 'landing'
  if (SPA_CONFIRMING_ROUTES.has(hashPath)) return 'confirming'

  if (
    REDESIM_LANDING.test(path) ||
    SIMPLES_LANDING.test(path) ||
    (MEUBC_HOST.test(host) && MEUBC_LANDING.test(path)) ||
    PORTAL_LOGIN.test(path) ||
    LOGIN_ASPX.test(path) ||
    path === '/' ||
    LOGIN_PATH.test(path)
  ) {
    return 'landing'
  }

  if (CONFIRMING_PATH.test(path) || MEUBC_HOST.test(host)) return 'confirming'
  return 'confirming'
}

export const PORTAL_PHASE_COPY: Record<PortalPhase, string> = {
  opening: 'Abrindo o portal',
  landing: 'Conectando ao gov.br',
  sso: 'Identidade gov.br',
  mtls: 'Lendo seu certificado digital',
  callback: 'Confirmando a identidade no portal',
  confirming: 'Abrindo a área autenticada',
  authenticated: 'Acesso confirmado',
  manual: 'Ação manual necessária',
  error: 'Não foi possível concluir o acesso',
}

/** Texto curto exibido sob o rótulo principal da animação. */
export function phaseMessage(phase: PortalPhase, clientName?: string): string {
  const base = PORTAL_PHASE_COPY[phase]
  const representacao = clientName ? ` em nome de ${clientName}` : ''
  const cuidado = phase === 'mtls' ? ' Não feche esta janela.' : ''
  return `${base}${representacao}${cuidado}`
}
