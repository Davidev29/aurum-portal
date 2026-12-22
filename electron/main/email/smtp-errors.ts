/**
 * Diagnóstico estruturado de falhas SMTP.
 *
 * O nodemailer expõe no erro: `code` (EAUTH, ECONNECTION, ETIMEDOUT…),
 * `responseCode` (número SMTP), `response` (texto cru do servidor),
 * `command` e `originalCode`. Classificar só pela mensagem (regex antiga)
 * colapsava respostas diferentes — senha de app exigida, SMTP AUTH
 * desativado, TLS — todas em "senha inválida", sem diagnóstico possível.
 * Aqui as propriedades estruturadas decidem primeiro; a mensagem é fallback.
 */

export interface SmtpErrorDiagnostics {
  /** Código estável consumido pela UI (ver TEST_ERROR_LABELS no renderer). */
  errorCode: string
  /** Resposta do servidor quando houver; senão a mensagem do erro. */
  message: string
  responseCode?: number
  smtpResponse?: string
  command?: string
  /** Código do nodemailer/Node (EAUTH, ENOTFOUND, ERR_TLS_…), quando presente. */
  nodeCode?: string
  permanent?: boolean
}

export const SMTP_AUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  'smtp_auth_failed',
  'app_password_required',
  'smtp_auth_disabled',
  'smtp_auth_unsupported',
  'google_less_secure_blocked',
  'zoho_region_mismatch',
])

export function isSmtpAuthErrorCode(code: string | undefined): boolean {
  return code !== undefined && SMTP_AUTH_ERROR_CODES.has(code)
}

interface ErrorLike {
  code?: unknown
  originalCode?: unknown
  responseCode?: unknown
  response?: unknown
  responseText?: unknown
  serverResponseCode?: unknown
  command?: unknown
  permanent?: unknown
  message?: unknown
}

function asRecord(error: unknown): ErrorLike {
  return error && typeof error === 'object' ? (error as ErrorLike) : {}
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asResponseCode(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** Provedor selecionado no wizard; permite dicas específicas sem vazar segredo. */
export interface SmtpErrorContext {
  provider?: string
}

export function describeSmtpError(
  error: unknown,
  context: SmtpErrorContext = {},
): SmtpErrorDiagnostics {
  const record = asRecord(error)
  const rawMessage = error instanceof Error ? error.message : String(error ?? '')
  const nodeCode = asString(record.code) ?? asString(record.originalCode)
  const responseCode = asResponseCode(record.responseCode)
  const smtpResponse = asString(record.response) ?? asString(record.responseText)
  const serverResponseCode = asString(record.serverResponseCode)
  const haystack = collapse([smtpResponse ?? '', serverResponseCode ?? '', rawMessage].join(' '))
  const lower = haystack.toLowerCase()

  const message = collapse(smtpResponse ?? rawMessage).slice(0, 300) || 'Falha no teste de conexão'

  const base: SmtpErrorDiagnostics = {
    errorCode: 'smtp_error',
    message,
    responseCode,
    smtpResponse: smtpResponse ? collapse(smtpResponse).slice(0, 300) : undefined,
    command: asString(record.command),
    nodeCode,
    permanent: typeof record.permanent === 'boolean' ? record.permanent : undefined,
  }

  // 1) Servidor exige senha de app (Google 534-5.7.9, Zoho com 2FA etc.).
  if (
    responseCode === 534 ||
    /application-specific password required|app[- ]specific password|senha de app.*necess[aá]ria|app password required/.test(
      lower,
    )
  ) {
    return { ...base, errorCode: 'app_password_required' }
  }

  // 1b) Google Workspace bloqueia "acesso a apps menos seguros": a senha está
  //     correta, mas o SMTP a rejeita por política. A saída é OAuth2, não
  //     outra senha de app (que sequer existe sem 2FA).
  if (
    /5\.7\.14|log in via your web browser|less secure (?:app|access)| acesso a apps menos seguros/.test(
      lower,
    )
  ) {
    return { ...base, errorCode: 'google_less_secure_blocked' }
  }

  // 2) Autenticação básica/SMTP AUTH desativada pelo provedor/administrador
  //    (Microsoft: 535 5.7.139 "Authentication unsuccessful…").
  if (
    /5\.7\.139|smtp auth.*disabled|basic auth.*disabled|authentication.*disabled|auth.*not (?:enabled|allowed)/.test(
      lower,
    )
  ) {
    return { ...base, errorCode: 'smtp_auth_disabled' }
  }

  // 2b) Zoho com senha correta no datacenter errado costuma devolver 535
  //     genérico. Só aplica quando o próprio usuário escolheu Zoho.
  if (
    context.provider === 'zoho' &&
    (responseCode === 535 ||
      /invalid credentials|authentication failed|username and password not accepted/.test(lower))
  ) {
    return { ...base, errorCode: 'zoho_region_mismatch' }
  }

  // 3) Servidor não anunciou mecanismo de auth utilizável (ENOAUTH) ou o
  //    comando AUTH não é suportado.
  if (
    nodeCode === 'ENOAUTH' ||
    /no supported authentication|authentication.*not supported|does not support.*auth|server.*doesn'?t support.*auth/.test(
      lower,
    )
  ) {
    return { ...base, errorCode: 'smtp_auth_unsupported' }
  }

  // 4) Credencial rejeitada: código estruturado do nodemailer ou 535 clássico.
  //    O 535 é casado como número inteiro (limite de palavra), não substring:
  //    "5354" em um ID de mensagem não pode virar erro de autenticação.
  if (
    nodeCode === 'EAUTH' ||
    responseCode === 535 ||
    /invalid login|username and password not accepted|authentication failed|invalid credentials|login.*(?:failed|rejected)|(^|\s)535(\s|:|$)/.test(
      lower,
    )
  ) {
    return { ...base, errorCode: 'smtp_auth_failed' }
  }

  // 5) Falha de TLS/certificado (host/porta trocados costumam cair aqui).
  if (
    (nodeCode !== undefined && /TLS|CERT|EPROTO|SSL/.test(nodeCode)) ||
    /certificate|unable to verify|self[- ]signed|handshake failure|wrong version number|tlsv1|ssl3|err_tls/.test(
      lower,
    )
  ) {
    return { ...base, errorCode: 'smtp_tls_error' }
  }

  // 6) Tempo esgotado (conexão ou socket).
  if (nodeCode === 'ETIMEDOUT' || /timed? ?out|timeout|ETIMEDOUT/.test(lower)) {
    return { ...base, errorCode: 'smtp_timeout' }
  }

  // 7) Rede/DNS/socket.
  if (
    (nodeCode !== undefined &&
      /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ESOCKET|EDNS|ENETUNREACH|EHOSTUNREACH|ECONNECTION/.test(
        nodeCode,
      )) ||
    /enotfound|eai_again|econnrefused|econnreset|getaddrinfo|network|socket|connection.*(?:closed|reset|refused)/.test(
      lower,
    )
  ) {
    return { ...base, errorCode: 'smtp_network' }
  }

  return base
}
