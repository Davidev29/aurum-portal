import type { EmailProvider, EmailProviderPreset } from '../../../shared/types'

/**
 * Catálogo versionado de presets. Hosts/portas são referência dos provedores e
 * devem ser revalidados no E0; o usuário sempre pode editar em "Avançado".
 * `presetVersion` fica gravado na conta para detectar mudança de preset.
 */
export const EMAIL_PRESET_VERSION = 1

export const EMAIL_PROVIDER_PRESETS: readonly EmailProviderPreset[] = [
  {
    provider: 'zoho',
    label: 'Zoho Mail',
    smtpHost: 'smtp.zoho.com',
    smtpPort: 465,
    smtpSecure: true,
    imapHost: 'imap.zoho.com',
    imapPort: 993,
    imapSecure: true,
    authKinds: ['app_password', 'password', 'oauth2'],
    requiresAppPassword: true,
    helpUrl: null,
  },
  {
    provider: 'google',
    label: 'Google (Gmail/Workspace)',
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    smtpSecure: true,
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    imapSecure: true,
    authKinds: ['app_password', 'oauth2'],
    requiresAppPassword: true,
    helpUrl: null,
  },
  {
    provider: 'microsoft',
    label: 'Microsoft 365',
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
    smtpSecure: false,
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    imapSecure: true,
    authKinds: ['oauth2', 'password', 'app_password'],
    requiresAppPassword: false,
    helpUrl: null,
  },
  {
    provider: 'outlook',
    label: 'Outlook.com',
    smtpHost: 'smtp-mail.outlook.com',
    smtpPort: 587,
    smtpSecure: false,
    imapHost: 'imap-mail.outlook.com',
    imapPort: 993,
    imapSecure: true,
    authKinds: ['oauth2', 'app_password'],
    requiresAppPassword: true,
    helpUrl: null,
  },
  {
    provider: 'generic',
    label: 'Outro (SMTP/IMAP)',
    smtpHost: '',
    smtpPort: 587,
    smtpSecure: false,
    imapHost: '',
    imapPort: 993,
    imapSecure: true,
    authKinds: ['password', 'app_password', 'oauth2'],
    requiresAppPassword: false,
    helpUrl: null,
  },
]

export function getProviderPreset(provider: EmailProvider): EmailProviderPreset {
  const preset = EMAIL_PROVIDER_PRESETS.find((item) => item.provider === provider)
  if (!preset) throw new Error(`Preset de e-mail desconhecido: ${provider}`)
  return preset
}

export function normalizeEmailAddress(value: string): string {
  return value.trim().toLowerCase()
}

export function isEmailAddress(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmailAddress(value))
}

/** Só dígitos e tamanho plausível de E.164 (mesmo formato do WhatsApp oficial). */
export function isWhatsAppNumber(value: string): boolean {
  const digits = value.replace(/\D+/g, '')
  return digits.length >= 10 && digits.length <= 15
}

export function domainOf(email: string): string {
  const at = normalizeEmailAddress(email).lastIndexOf('@')
  return at >= 0 ? normalizeEmailAddress(email).slice(at + 1) : ''
}
