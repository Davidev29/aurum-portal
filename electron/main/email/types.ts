import type {
  EmailAddress,
  EmailAuthKind,
  EmailProvider,
  EmailTransport,
} from '../../../shared/types'

/** Entrada interna de criação/edição de conta (sem segredos). */
export interface EmailAccountInput {
  label: string
  provider: EmailProvider
  emailAddress: string
  displayName?: string | null
  authKind: EmailAuthKind
  transport?: EmailTransport
  smtpHost?: string | null
  smtpPort?: number | null
  smtpSecure?: boolean
  imapHost?: string | null
  imapPort?: number | null
  imapSecure?: boolean
  /** false = somente envio: o sync da caixa é pulado. */
  receiveEnabled?: boolean
  region?: string | null
  isDefault?: boolean
}

export interface EmailAttachmentInput {
  filename: string
  /** Caminho absoluto já validado (contenção na raiz de arquivos). */
  path?: string
  content?: Buffer
  contentType?: string
}

export interface OutgoingEmail {
  from: EmailAddress
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  text: string
  html?: string
  messageId: string
  attachments: EmailAttachmentInput[]
}

/** Resultado de teste de conexão (conta salva ou rascunho), com diagnóstico. */
export interface EmailConnectionTestResult {
  ok: boolean
  /** Código estável (smtp_auth_failed, app_password_required, smtp_network…). */
  errorCode?: string
  /** Resumo legível: resposta do servidor quando houver, senão a mensagem do erro. */
  message?: string
  responseCode?: number
  smtpResponse?: string
  command?: string
}

export interface EmailTransportAdapter {
  send(message: OutgoingEmail): Promise<{ providerMessageId: string }>
  test(): Promise<void>
}

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  user: string
  /** Senha/senha de app; omitida quando `accessToken` (XOAUTH2) é usado. */
  password?: string
  /** Token OAuth2 válido para AUTH XOAUTH2 (Google). */
  accessToken?: string
}

export interface DocumentNoticeInput {
  clientId: string
  obligationId: string
  deliveryId: string
  documentFileId: string
  competence: string
  dueDate: string
}

export type ParsedEmailIntent = 'yes' | 'no' | 'opt_out' | 'ambiguous'

export interface EmailAuthResults {
  spf: string | null
  dkim: string | null
  dmarc: string | null
  dmarcFrom: string | null
  dkimDomain: string | null
}

export interface EmailSyncProgress {
  accountId: string
  folder: string
  fetched: number
  stored: number
  error: string | null
}
