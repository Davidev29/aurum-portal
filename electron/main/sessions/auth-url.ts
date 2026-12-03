import { normalizeHostname } from '../../../shared/network'

/**
 * Atalho de autenticação por URL definitiva (ver docs/estudos/ESTUDO_STORE_ECAC_ZERO_TELA.md §19/§20).
 *
 * Só é seguro para portais cuja área logada tem um caminho estável e conhecido:
 * e-CAC (`/ecac/`) e JUcec-CE (`/Portal/pages/`). Para os demais — em especial
 * o FGTS Digital, cuja URL base já é `/portal/servicos` — qualquer path não-raiz
 * no mesmo host seria considerado "autenticado", inclusive `/portal/login`.
 * Isso revelava a tela de login com o selo de "portal logado" (zero-tela furada).
 */
const AUTHENTICATED_URL_PATHS: Record<string, RegExp> = {
  ecac: /^\/ecac(?:\/|$)/i,
  'jucec-ce': /^\/portal\/pages\//i,
}

/** Segmentos que identificam página de entrada, nunca área autenticada. */
const LOGIN_PATH =
  /(^|\/)(login|logon|signin|sign-in|autenticacao|autenticação|autenticar|auth|sso|entrar)(\/|$)/i

/**
 * True apenas quando a URL é a área autenticada definitiva de um dos portais
 * com atalho habilitado. Nunca usa `body` ou marcadores genéricos: a receita
 * (`postLogin`) continua sendo a fonte de verdade para os demais serviços.
 */
export function urlIndicatesAuthenticated(
  url: string,
  baseUrl: string,
  serviceSlug: string,
): boolean {
  const matcher = AUTHENTICATED_URL_PATHS[serviceSlug]
  if (!matcher) return false
  try {
    const parsed = new URL(url)
    const base = new URL(baseUrl)
    const host = normalizeHostname(parsed.hostname)
    const baseHost = normalizeHostname(base.hostname)
    if (!host || !baseHost || host !== baseHost) return false
    const pathname = (parsed.pathname || '/').toLowerCase()
    if (pathname === '' || pathname === '/') return false
    if (pathname.includes('/auth/realms/')) return false
    if (LOGIN_PATH.test(pathname)) return false
    return matcher.test(pathname)
  } catch {
    return false
  }
}
