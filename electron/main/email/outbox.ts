import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { and, eq, inArray, lt } from 'drizzle-orm'
import type { AppSettings, EmailAddress } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { documentFiles, emailOutbox } from '../db/schema'
import { AppError } from '../errors'
import { resolveVerified } from '../files/storage'
import type { VaultService } from '../vault/service'
import { readEmailSecret } from './credentials'
import {
  dueEmailOutbox,
  getDefaultEmailAccount,
  getEmailAccount,
  insertEmailMessage,
  insertEmailOutbox,
  updateEmailAccount,
  updateEmailOutbox,
  type EmailAccountRow,
  type EmailOutboxRow,
} from './repository'
import { describeSmtpError, isSmtpAuthErrorCode } from './smtp-errors'
import { createSmtpTransport } from './transport'
import { createGraphClient, GraphError } from './graph'
import type { EmailAttachmentInput, EmailTransportAdapter, OutgoingEmail } from './types'

const MAX_ATTEMPTS = 5
const BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000]

/** Limite prático de anexo inline no sendMail do Graph (acima disso: upload session). */
const GRAPH_MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024

function emailError(code: string, message: string): AppError {
  return new AppError('UNAVAILABLE', message, message, { code })
}

/** Envia pela API do Microsoft Graph (M365/Outlook.com sem SMTP AUTH). */
async function sendViaGraph(
  accessToken: string,
  message: OutgoingEmail,
): Promise<{ providerMessageId: string }> {
  const client = createGraphClient({ accessToken })
  const attachments = await Promise.all(
    (message.attachments ?? []).map(async (attachment) => {
      const bytes =
        attachment.content ??
        (attachment.path ? await fs.readFile(attachment.path) : Buffer.alloc(0))
      if (bytes.length > GRAPH_MAX_ATTACHMENT_BYTES) {
        throw emailError(
          'file_too_large',
          'O Microsoft Graph aceita anexos de até 3 MB por mensagem. Reduza o documento ou use uma conta SMTP.',
        )
      }
      return {
        filename: attachment.filename,
        contentBytes: bytes.toString('base64'),
        contentType: attachment.contentType,
      }
    }),
  )
  await client.sendMail({
    from: message.from,
    to: message.to,
    cc: message.cc,
    bcc: message.bcc,
    subject: message.subject,
    text: message.text,
    html: message.html,
    attachments,
  })
  // O sendMail do Graph responde 202 sem id: usa o Message-ID gerado.
  return { providerMessageId: message.messageId ?? '' }
}

function parseAddresses(json: string): EmailAddress[] {
  try {
    const parsed: unknown = JSON.parse(json)
    if (!Array.isArray(parsed)) return []
    return (
      parsed
        .filter(
          (item): item is EmailAddress =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as EmailAddress).address === 'string',
        )
        .map((item) => ({
          name:
            typeof item.name === 'string'
              ? item.name
                  .replace(/[\r\n]+/g, ' ')
                  .trim()
                  .slice(0, 120) || null
              : null,
          address: item.address.trim().toLowerCase(),
        }))
        // Revalida no Main: a outbox pode ter sido editada no banco.
        .filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.address))
    )
  } catch {
    return []
  }
}

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function messageIdFor(domain: string, tag: string): string {
  const safeDomain = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain) ? domain : 'aurumbit.local'
  return `<${tag}@${safeDomain}>`
}

function classifyOutboxError(error: unknown): string {
  if (error instanceof AppError) {
    const code = error.details?.code
    if (typeof code === 'string') return code
  }
  if (error instanceof GraphError) {
    // 401/403 do Graph não melhoram com retry: a sessão precisa ser refeita.
    if (error.code === 'graph_auth_failed') return 'oauth_reconnect_required'
    if (error.code === 'graph_rate_limited') return 'graph_rate_limited'
    return 'graph_error'
  }
  return describeSmtpError(error).errorCode
}

export interface EnqueueEmailInput {
  accountId?: string | null
  clientId?: string | null
  deliveryId?: string | null
  documentFileId?: string | null
  kind?: 'document_notice' | 'broadcast' | 'reply' | 'test'
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  body: string
  attachmentName?: string | null
  idempotencyKey: string
  /** Janela de "desfazer" antes do envio real. */
  undoSeconds?: number
  /** `attention` quando falta destinatário/configuração; não tenta enviar. */
  status?: 'queued' | 'attention'
  lastErrorCode?: string | null
}

/** Enfileira um e-mail (idempotente pela chave). O corpo vai cifrado. */
export function enqueueEmail(
  db: AppDatabase,
  vault: VaultService,
  input: EnqueueEmailInput,
): EmailOutboxRow {
  const existing = db
    .select()
    .from(emailOutbox)
    .where(eq(emailOutbox.idempotencyKey, input.idempotencyKey))
    .get()
  if (existing) return existing

  const id = randomUUID()
  const now = new Date()
  const bodyEnc = vault.sealEmailContent('email_outbox', id, 'body_enc', input.body)
  return insertEmailOutbox(db, {
    id,
    accountId: input.accountId ?? null,
    clientId: input.clientId ?? null,
    deliveryId: input.deliveryId ?? null,
    documentFileId: input.documentFileId ?? null,
    kind: input.kind ?? 'document_notice',
    toJson: JSON.stringify(input.to),
    ccJson: input.cc?.length ? JSON.stringify(input.cc) : null,
    bccJson: input.bcc?.length ? JSON.stringify(input.bcc) : null,
    subject: sanitizeHeader(input.subject),
    bodyEnc,
    attachmentName: input.attachmentName ?? null,
    status: input.status ?? 'queued',
    lastErrorCode: input.lastErrorCode ?? null,
    undoUntil: input.undoSeconds
      ? new Date(now.getTime() + input.undoSeconds * 1000).toISOString()
      : null,
    idempotencyKey: input.idempotencyKey,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  })
}

async function resolveAttachments(
  db: AppDatabase,
  getSettings: () => AppSettings,
  item: EmailOutboxRow,
): Promise<EmailAttachmentInput[]> {
  if (!item.documentFileId) return []
  const file = db
    .select({
      id: documentFiles.id,
      relativePath: documentFiles.relativePath,
      storedName: documentFiles.storedName,
    })
    .from(documentFiles)
    .where(eq(documentFiles.id, item.documentFileId))
    .get()
  const root = getSettings().filesRoot?.path
  if (!file || !root) {
    throw emailError('file_unavailable', 'O documento anexado não está mais disponível.')
  }
  const absolute = await resolveVerified(root, file.relativePath)
  const stat = await fs.stat(absolute).catch(() => null)
  if (!stat) throw emailError('file_unavailable', 'O documento anexado não está mais disponível.')
  const maxBytes = Math.min(48, Math.max(1, getSettings().emailMaxAttachmentMb)) * 1024 * 1024
  if (stat.size > maxBytes) {
    throw emailError('file_too_large', 'O documento é maior que o limite de anexo configurado.')
  }
  return [
    {
      filename: item.attachmentName ?? file.storedName,
      path: absolute,
      contentType: 'application/pdf',
    },
  ]
}

export interface ProcessOutboxDeps {
  db: AppDatabase
  vault: VaultService
  getSettings: () => AppSettings
  transportFactory?: (account: EmailAccountRow, password: string) => EmailTransportAdapter
  /** Token OAuth2 válido para contas google/oauth2 (renovado pelo container). */
  accessTokenForAccount?: (account: EmailAccountRow) => Promise<string>
  broadcast?: (channel: string, payload?: unknown) => void
  now?: () => Date
}

export interface ProcessOutboxResult {
  processed: number
  sent: number
  failed: number
}

/**
 * Processa a outbox persistente: lease por item, envio SMTP, retry com backoff
 * e cópia em `email_messages` (direção out) para auditoria/thread.
 */
export async function processEmailOutbox(deps: ProcessOutboxDeps): Promise<ProcessOutboxResult> {
  const { db, vault, getSettings } = deps
  const now = deps.now ?? (() => new Date())
  // Crash/kill durante o envio: estado desconhecido nunca vira reenvio cego.
  db.update(emailOutbox)
    .set({
      status: 'attention',
      lastErrorCode: 'send_state_unknown',
      updatedAt: now().toISOString(),
    })
    .where(
      and(
        eq(emailOutbox.status, 'sending'),
        lt(emailOutbox.updatedAt, new Date(now().getTime() - 10 * 60_000).toISOString()),
      ),
    )
    .run()

  const due = dueEmailOutbox(db, now().toISOString(), 10)
  const result: ProcessOutboxResult = { processed: 0, sent: 0, failed: 0 }
  /** Contas que já recusaram credencial nesta rodada: não repetir o login. */
  const blockedAccounts = new Set<string>()

  for (const item of due) {
    // Depois da primeira recusa de credencial, os demais itens da mesma conta
    // só repetiriam o login inválido (risco de bloqueio no provedor).
    if (item.accountId && blockedAccounts.has(item.accountId)) {
      updateEmailOutbox(db, item.id, {
        status: 'attention',
        lastErrorCode: 'account_auth_error',
        nextAttemptAt: null,
      })
      deps.broadcast?.('email:outboxChanged', null)
      continue
    }
    // Claim atômico: dois processamentos concorrentes não enviam o mesmo item.
    const claim = db
      .update(emailOutbox)
      .set({ status: 'sending', updatedAt: now().toISOString() })
      .where(and(eq(emailOutbox.id, item.id), inArray(emailOutbox.status, ['queued', 'failed'])))
      .run()
    if (claim.changes === 0) continue
    result.processed += 1
    try {
      const account = item.accountId
        ? getEmailAccount(db, item.accountId)
        : getDefaultEmailAccount(db)
      if (!account) throw emailError('email_not_configured', 'Nenhuma conta de e-mail configurada.')
      const usesGraph =
        account.transport === 'microsoft_graph' ||
        (account.authKind === 'oauth2' &&
          (account.provider === 'microsoft' || account.provider === 'outlook'))
      if (!usesGraph && (!account.smtpHost || !account.smtpPort)) {
        throw emailError('email_not_configured', 'Servidor SMTP não configurado.')
      }
      let password = ''
      let accessToken: string | undefined
      if (account.authKind === 'oauth2') {
        const oauthSupported = account.provider === 'google' || usesGraph
        if (!oauthSupported || !deps.accessTokenForAccount) {
          throw emailError(
            'oauth_not_configured',
            'O login OAuth2 ainda não está conectado para este provedor.',
          )
        }
        try {
          accessToken = await deps.accessTokenForAccount(account)
        } catch (error) {
          const code =
            error instanceof AppError && typeof error.details?.code === 'string'
              ? error.details.code
              : 'oauth_reconnect_required'
          throw emailError(
            code,
            error instanceof Error ? error.message : 'Sessão Google indisponível',
          )
        }
      } else {
        password = readEmailSecret(db, vault, account.id, 'password') ?? ''
        if (!password) throw emailError('smtp_auth_failed', 'Credenciais de e-mail ausentes.')
      }

      const body = vault.openEmailContent('email_outbox', item.id, 'body_enc', item.bodyEnc)
      const attachments = await resolveAttachments(db, getSettings, item)
      const domain = account.emailAddress.split('@')[1] ?? 'aurumbit.local'
      const message: OutgoingEmail = {
        from: { name: account.displayName ?? account.label, address: account.emailAddress },
        to: parseAddresses(item.toJson),
        cc: parseAddresses(item.ccJson ?? ''),
        bcc: parseAddresses(item.bccJson ?? ''),
        subject: item.subject ?? 'Documentos do escritório',
        text: body,
        messageId: messageIdFor(domain, item.id),
        attachments,
      }

      const transport = deps.transportFactory
        ? deps.transportFactory(account, accessToken ?? password)
        : createSmtpTransport({
            host: account.smtpHost ?? '',
            port: account.smtpPort ?? 587,
            secure: account.smtpSecure === true,
            user: account.emailAddress,
            password: accessToken ? undefined : password,
            accessToken,
          })

      const sent = usesGraph
        ? await sendViaGraph(accessToken as string, message)
        : await transport.send(message)
      try {
        const messageRowId = randomUUID()
        insertEmailMessage(db, {
          id: messageRowId,
          accountId: account.id,
          direction: 'out',
          messageId: message.messageId,
          providerRef: sent.providerMessageId,
          threadId: message.messageId,
          fromJson: JSON.stringify([message.from]),
          toJson: item.toJson,
          subject: message.subject,
          sentAt: now().toISOString(),
          snippet: body.replace(/\s+/g, ' ').trim().slice(0, 140),
          bodyTextEnc: vault.sealEmailContent(
            'email_messages',
            messageRowId,
            'body_text_enc',
            body,
          ),
          hasAttachments: attachments.length > 0,
          folder: 'Sent',
          seen: true,
          clientId: item.clientId,
          deliveryId: item.deliveryId,
          createdAt: now().toISOString(),
        })
        updateEmailOutbox(db, item.id, {
          status: 'sent',
          providerMessageId: sent.providerMessageId,
          sentAt: now().toISOString(),
          lastErrorCode: null,
        })
        result.sent += 1
      } catch {
        // O provider aceitou o envio, mas o registro local falhou: nunca
        // reenviar às cegas.
        updateEmailOutbox(db, item.id, {
          status: 'attention',
          lastErrorCode: 'send_state_unknown',
          providerMessageId: sent.providerMessageId,
          sentAt: now().toISOString(),
        })
        result.failed += 1
      }
      deps.broadcast?.('email:outboxChanged', null)
    } catch (error) {
      result.failed += 1
      const code = classifyOutboxError(error)
      const diagnostics = describeSmtpError(error)
      const attempts = item.attempts + 1
      // O servidor pode ter aceitado a mensagem (DATA) e só a resposta se
      // perdeu: reenviar às cegas duplicaria o e-mail para o cliente.
      const ambiguousSend =
        diagnostics.command === 'DATA' && (code === 'smtp_timeout' || code === 'smtp_network')
      // Erros de credencial/configuração não melhoram com retry: insistir
      // apenas gasta backoff e pode bloquear a conta por tentativas repetidas.
      const credentialError =
        isSmtpAuthErrorCode(code) ||
        code === 'oauth_reconnect_required' ||
        code === 'oauth_client_not_configured' ||
        code === 'oauth_scope_missing' ||
        code === 'oauth_not_configured'
      const terminal = attempts >= MAX_ATTEMPTS || credentialError || ambiguousSend
      updateEmailOutbox(db, item.id, {
        status: terminal ? 'attention' : 'failed',
        attempts,
        lastErrorCode: ambiguousSend ? 'send_state_unknown' : code,
        nextAttemptAt: terminal
          ? null
          : new Date(
              now().getTime() +
                (BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)] ?? 30_000),
            ).toISOString(),
      })
      if (credentialError && item.accountId) {
        blockedAccounts.add(item.accountId)
        updateEmailAccount(db, item.accountId, {
          status: 'auth_error',
          lastError:
            'O provedor recusou a credencial ao enviar. Corrija a senha/senha de app ou reconecte a conta.',
        })
      }
      deps.broadcast?.('email:outboxChanged', null)
    }
  }

  return result
}

export function retryEmailOutbox(db: AppDatabase, id: string): EmailOutboxRow {
  const item = db.select().from(emailOutbox).where(eq(emailOutbox.id, id)).get()
  if (!item) throw new AppError('NOT_FOUND', 'Item da fila não encontrado')
  if (item.status === 'sent' || item.status === 'sending') {
    throw new AppError('CONFLICT', 'Este e-mail está sendo enviado ou já foi enviado')
  }
  return updateEmailOutbox(db, id, {
    status: 'queued',
    // Novo orçamento de tentativas: sem zerar, a primeira falha após o retry
    // manual já encerraria o item como terminal.
    attempts: 0,
    nextAttemptAt: null,
    lastErrorCode: null,
  })
}

export function cancelEmailOutbox(db: AppDatabase, id: string): EmailOutboxRow {
  const item = db.select().from(emailOutbox).where(eq(emailOutbox.id, id)).get()
  if (!item) throw new AppError('NOT_FOUND', 'Item da fila não encontrado')
  // `sending` pode já ter saído: cancelar só o registro daria falsa garantia.
  if (item.status === 'sent' || item.status === 'sending') {
    throw new AppError('CONFLICT', 'Este e-mail já está sendo enviado e não pode ser cancelado')
  }
  return updateEmailOutbox(db, id, { status: 'cancelled' })
}
