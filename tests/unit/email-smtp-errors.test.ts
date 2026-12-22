import { describe, expect, it } from 'vitest'
import { describeSmtpError, isSmtpAuthErrorCode } from '../../electron/main/email/smtp-errors'

function smtpError(props: Record<string, unknown>, message?: string): Error {
  const error = new Error(message ?? 'Falha SMTP')
  Object.assign(error, props)
  return error
}

describe('e-mail — diagnóstico de erros SMTP', () => {
  it('classifica 535 do Google como credencial rejeitada e preserva a resposta', () => {
    const diagnostics = describeSmtpError(
      smtpError(
        {
          code: 'EAUTH',
          responseCode: 535,
          command: 'AUTH PLAIN',
          response: '535-5.7.8 Username and Password not accepted.',
          permanent: true,
        },
        'Invalid login: 535-5.7.8 Username and Password not accepted.',
      ),
    )
    expect(diagnostics.errorCode).toBe('smtp_auth_failed')
    expect(diagnostics.responseCode).toBe(535)
    expect(diagnostics.smtpResponse).toContain('5.7.8')
    expect(diagnostics.command).toBe('AUTH PLAIN')
    expect(isSmtpAuthErrorCode(diagnostics.errorCode)).toBe(true)
  })

  it('usa responseText do imapflow como resposta do servidor', () => {
    const diagnostics = describeSmtpError(
      smtpError({
        authenticationFailed: true,
        responseText: '[AUTHENTICATIONFAILED] Invalid credentials (Failure)',
      }),
    )
    expect(diagnostics.errorCode).toBe('smtp_auth_failed')
    expect(diagnostics.smtpResponse).toContain('AUTHENTICATIONFAILED')
  })

  it('distingue senha de app exigida (534-5.7.9) de senha inválida', () => {
    const diagnostics = describeSmtpError(
      smtpError({
        code: 'EAUTH',
        responseCode: 534,
        response: '534-5.7.9 Application-specific password required.',
      }),
    )
    expect(diagnostics.errorCode).toBe('app_password_required')
  })

  it('distingue SMTP AUTH desativado da Microsoft (535 5.7.139)', () => {
    const diagnostics = describeSmtpError(
      smtpError({
        code: 'EAUTH',
        responseCode: 535,
        response:
          '535 5.7.139 Authentication unsuccessful, the request did not meet the criteria to be authenticated successfully',
      }),
    )
    expect(diagnostics.errorCode).toBe('smtp_auth_disabled')
  })

  it('classifica rede, timeout e TLS pelos códigos estruturais', () => {
    expect(
      describeSmtpError(smtpError({ code: 'ENOTFOUND' }, 'getaddrinfo ENOTFOUND smtp.exemplo.com'))
        .errorCode,
    ).toBe('smtp_network')
    expect(
      describeSmtpError(smtpError({ code: 'ETIMEDOUT' }, 'Connection timed out')).errorCode,
    ).toBe('smtp_timeout')
    expect(
      describeSmtpError(
        smtpError(
          { code: 'ERR_TLS_CERT_ALTNAME_INVALID' },
          'Hostname/IP does not match certificate',
        ),
      ).errorCode,
    ).toBe('smtp_tls_error')
    expect(describeSmtpError(smtpError({ code: 'ESOCKET' }, 'socket hang up')).errorCode).toBe(
      'smtp_network',
    )
  })

  it('marca falta de mecanismo de auth como não suportado (sem culpar a senha)', () => {
    const diagnostics = describeSmtpError(
      smtpError({ code: 'ENOAUTH' }, 'Server does not support authentication'),
    )
    expect(diagnostics.errorCode).toBe('smtp_auth_unsupported')
    expect(isSmtpAuthErrorCode(diagnostics.errorCode)).toBe(true)
  })

  it('mantém compatibilidade com erros legados de mensagem (outbox)', () => {
    expect(describeSmtpError(new Error('535 auth failed')).errorCode).toBe('smtp_auth_failed')
    expect(describeSmtpError(new Error('ECONNREFUSED 127.0.0.1:465')).errorCode).toBe(
      'smtp_network',
    )
    const generic = describeSmtpError(new Error('algo inesperado'))
    expect(generic.errorCode).toBe('smtp_error')
    expect(generic.message).toBe('algo inesperado')
  })

  it('não trata números que contêm 535 como falha de autenticação', () => {
    // Antes o regex casava "535" em qualquer posição e rotulava isto de auth.
    expect(describeSmtpError(new Error('queue id 15354 deferred')).errorCode).toBe('smtp_error')
  })

  it('distingue o bloqueio do Google a apps menos seguros (535 5.7.14)', () => {
    const diagnostics = describeSmtpError(
      smtpError({
        code: 'EAUTH',
        responseCode: 535,
        response: '535-5.7.14 Please log in via your web browser and then try again.',
      }),
    )
    expect(diagnostics.errorCode).toBe('google_less_secure_blocked')
    expect(isSmtpAuthErrorCode(diagnostics.errorCode)).toBe(true)
  })

  it('sinaliza datacenter Zoho provável apenas quando o provedor é Zoho', () => {
    const error = smtpError({
      code: 'EAUTH',
      responseCode: 535,
      response: '535 Authentication Failed',
    })
    expect(describeSmtpError(error, { provider: 'zoho' }).errorCode).toBe('zoho_region_mismatch')
    expect(describeSmtpError(error, { provider: 'generic' }).errorCode).toBe('smtp_auth_failed')
  })
})
