import { describe, expect, it } from 'vitest'
import {
  EMAIL_PROVIDER_PRESETS,
  getProviderPreset,
  isEmailAddress,
  normalizeEmailAddress,
} from '../../electron/main/email/providers'

describe('e-mail — presets de provedor', () => {
  it('expõe os conectores nativos exigidos', () => {
    const providers = EMAIL_PROVIDER_PRESETS.map((preset) => preset.provider)
    expect(providers).toContain('zoho')
    expect(providers).toContain('google')
    expect(providers).toContain('microsoft')
    expect(providers).toContain('outlook')
    expect(providers).toContain('generic')
  })

  it('resolve SMTP/IMAP do Zoho e do Google', () => {
    const zoho = getProviderPreset('zoho')
    expect(zoho.smtpHost).toBe('smtp.zoho.com')
    expect(zoho.imapHost).toBe('imap.zoho.com')
    const google = getProviderPreset('google')
    expect(google.smtpHost).toBe('smtp.gmail.com')
    expect(google.imapHost).toBe('imap.gmail.com')
    expect(google.requiresAppPassword).toBe(true)
  })

  it('normaliza e valida endereços', () => {
    expect(normalizeEmailAddress('  David@AurumBit.com.BR ')).toBe('david@aurumbit.com.br')
    expect(isEmailAddress('david@aurumbit.com.br')).toBe(true)
    expect(isEmailAddress('sem-arroba')).toBe(false)
    expect(isEmailAddress('a@b')).toBe(false)
  })
})
