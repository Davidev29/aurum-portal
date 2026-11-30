import { parseHttpUrl } from '../../../shared/network'

/**
 * Aliases de sessão (`session_code`, `tab_id`, `request_id`, `auth_session`)
 * aparecem em SSOs estaduais — ex.: `sso.sefaz.ce.gov.br/cb?session_code=…`.
 * O casamento é por nome exato no query: `params.keys()` já devolve só o nome.
 */
const SESSION_ALIASES = 'session[_-]?code|tab[_-]?id|request[_-]?id|auth[_-]?session'
const SENSITIVE_QUERY = new RegExp(
  `^(?:authorization_id|session_id|auth_code|code_verifier|access_token|id_token|refresh_token|id_token_hint|state|code|token|ticket|sid|assertion|samlresponse|session|sessionid|${SESSION_ALIASES}|key|secret|password|senha|cpf|cnpj|email|doc|documento)$`,
  'i',
)
/**
 * OIDC também devolve tokens no fragmento (`#access_token=...`). O delimitador
 * `(^|[_?&]|\b)` — e não `\b` puro — cobre chaves prefixadas por `_`; o
 * prefixo é capturado e preservado na substituição para não alterar a sintaxe
 * do fragmento. `\b` sozinho NÃO casa quando o caractere anterior é `_`.
 */
const SENSITIVE_HASH = new RegExp(
  `(^|[_?&]|\\b)(authorization_id|session_id|auth_code|code_verifier|access_token|id_token|refresh_token|state|code|token|ticket|sid|assertion|samlresponse|${SESSION_ALIASES}|session|key|secret|password|senha|cpf|cnpj)=([^&#]*)`,
  'gi',
)
const SENSITIVE_KEY = new RegExp(
  `pass|senha|secret|token|pfx|p12|private.?key|authorization|cookie|credential|${SESSION_ALIASES}|\\bpin\\b`,
  'i',
)

export function redactUrl(input: string | URL): string {
  try {
    const parsed = typeof input === 'string' ? parseHttpUrl(input) : new URL(input.toString())
    if (!parsed) {
      // Fallback minimo para URLs que parseHttpUrl rejeitou. Se parsearem
      // cruas (ex.: https com credenciais, que recusamos por seguranca),
      // expoem apenas esquema, marcador de credencial e host — nunca o
      // caminho nem a query (podem carregar segredos).
      try {
        const raw = new URL(String(input))
        // Sem host não há como saber onde começa o conteúdo: desiste limpo.
        if (!raw.host) return '[invalid-url]'
        const auth = raw.username || raw.password ? '[REDACTED]@' : ''
        return `${raw.protocol}//${auth}${raw.host}`
      } catch {
        return '[invalid-url]'
      }
    }
    const url = new URL(parsed.toString())
    for (const key of Array.from(url.searchParams.keys())) {
      if (SENSITIVE_QUERY.test(key)) url.searchParams.set(key, '[REDACTED]')
    }
    if (url.username) url.username = '[REDACTED]'
    if (url.password) url.password = '[REDACTED]'
    if (url.hash) {
      url.hash = url.hash.replace(
        SENSITIVE_HASH,
        (_match, prefix: string, key: string) => `${prefix}${key}=[REDACTED]`,
      )
    }
    return url.toString()
  } catch {
    return '[invalid-url]'
  }
}

export function redactString(value: string): string {
  if (/^-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----$/s.test(value)) {
    return '[REDACTED-PEM]'
  }
  // PEM embutido no meio de um texto/erro também sai do log.
  const pem = value.replace(
    /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g,
    '[REDACTED-PEM]',
  )
  if (pem !== value) return pem
  if (value.length > 4096 && /^[A-Za-z0-9+/=\r\n]+$/.test(value)) return '[REDACTED-BLOB]'
  return value
}

export function redactRecord(input: Record<string, unknown>, depth = 0): Record<string, unknown> {
  if (depth > 6) return { truncated: true }
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_KEY.test(key)) {
      result[key] = '[REDACTED]'
      continue
    }
    result[key] = redactValue(value, depth + 1)
  }
  return result
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth > 6) return '[truncated]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    // Defesa em profundidade: `appendAuditEvent` redige por nome de chave;
    // uma URL dentro de `detail`/`message` também precisa ser mascarada.
    if (/^(?:https?:\/\/|[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?\/)\S*$/i.test(value)) {
      return redactString(redactUrl(value))
    }
    return redactString(value)
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1))
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message).slice(0, 1000) }
  }
  if (typeof value === 'object') return redactRecord(value as Record<string, unknown>, depth + 1)
  return String(value)
}

export function emptyToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export function safeErrorForAudit(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message
        .replace(
          new RegExp(
            `(^|[^A-Za-z0-9])(password|senha|pfx|secret|token|${SESSION_ALIASES}|code|state|authorization_id|session_id|assertion)=\\S+`,
            'gi',
          ),
          '$1$2=[REDACTED]',
        )
        .slice(0, 1000),
    }
  }
  return { name: 'Error', message: String(error).slice(0, 1000) }
}
