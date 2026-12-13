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

export interface EmailTransportAdapter {
  send(message: OutgoingEmail): Promise<{ providerMessageId: string }>
  test(): Promise<void>
}

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  user: string
  password: string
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
