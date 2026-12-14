import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { ImapFlow } from 'imapflow'
import { simpleParser, type AddressObject } from 'mailparser'
import type { AppSettings, EmailAddress } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { emailMessages } from '../db/schema'
import type { VaultService } from '../vault/service'
import { logger } from '../logger'
import { canAutoAcceptReply, parseAuthenticationResults, parseReplyIntent } from './consent'
import { readEmailSecret } from './credentials'
import { describeSmtpError, isSmtpAuthErrorCode } from './smtp-errors'
import {
  finishEmailSyncRun,
  getEmailSyncState,
  insertEmailAttachment,
  insertEmailMessage,
  listEmailFolders,
  startEmailSyncRun,
  updateEmailAccount,
  upsertEmailFolder,
  upsertEmailSyncState,
  type EmailAccountRow,
} from './repository'

/** Fronteira mínima com o imapflow: permite um cliente falso nos testes. */
export interface ImapMessageLike {
  uid: number
  source?: Buffer
}

export interface ImapMailboxLike {
  path: string
  delimiter?: string
  specialUse?: string
  flags?: Set<string> | string[]
}

export interface ImapClientLike {
  connect(): Promise<void>
  list(): Promise<ImapMailboxLike[]>
  getMailboxLock(path: string): Promise<{ release(): void }>
  readonly mailbox: { uidValidity?: bigint | number; uidNext?: number; exists?: number } | undefined
  fetch(
    range: string,
    query: { uid: boolean; source: boolean },
    options: { uid: boolean },
  ): AsyncIterable<ImapMessageLike>
  messageFlagsAdd(range: string, flags: string[], options: { uid: boolean }): Promise<boolean>
  logout(): Promise<void>
}

export interface ImapClientConfig {
  host: string
  port: number
  secure: boolean
  user: string
  password?: string
  /** Token OAuth2 válido (AUTH XOAUTH2); tem precedência sobre a senha. */
  accessToken?: string
}

export type ImapClientFactory = (config: ImapClientConfig) => ImapClientLike

/** Único ponto que toca a lib externa; o resto do módulo usa a interface. */
export const createImapClient: ImapClientFactory = (config) =>
  new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // Fail-closed: sem STARTTLS obrigatório a imapflow pode continuar em
    // cleartext quando o servidor remove a capacidade (MITM ativo).
    doSTARTTLS: !config.secure,
    tls: { minVersion: 'TLSv1.2' },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
    auth: config.accessToken
      ? { user: config.user, accessToken: config.accessToken }
      : { user: config.user, pass: config.password },
    logger: false,
  }) as unknown as ImapClientLike

const INITIAL_SYNC_LIMIT = 50

/** Extensões que nunca são gravadas com possibilidade de execução. */
const BLOCKED_ATTACHMENT_EXTENSIONS = new Set([
  '.exe',
  '.com',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.msi',
  '.scr',
  '.pif',
  '.lnk',
  '.iso',
  '.img',
  '.reg',
  '.dll',
  '.cpl',
  '.jar',
  '.html',
  '.htm',
  '.svg',
])

function sanitizeAttachmentFilename(value: string): string {
  let cleaned = ''
  for (const char of value) {
    cleaned += char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '-' : char
  }
  return cleaned.slice(0, 180) || 'anexo'
}

export interface SyncEmailAccountInput {
  db: AppDatabase
  vault: VaultService
  account: EmailAccountRow
  settings: AppSettings
  clientFactory?: ImapClientFactory
  /** Diretório de quarentena dos anexos recebidos (fora do renderer). */
  attachmentDir?: string
  /** Access token OAuth2 válido (contas google/oauth2), resolvido pelo container. */
  accessToken?: string
  now?: () => string
}

export interface SyncEmailAccountResult {
  fetched: number
  stored: number
  errors: number
}

function addressList(object: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  if (!object) return []
  const entries = Array.isArray(object) ? object : [object]
  const result: EmailAddress[] = []
  for (const entry of entries) {
    for (const value of entry.value) {
      if (value.address) result.push({ name: value.name ?? null, address: value.address })
    }
  }
  return result
}

function threadRoot(
  messageId: string | undefined,
  inReplyTo: string | undefined,
  refs: unknown,
): string {
  const list = Array.isArray(refs) ? refs : typeof refs === 'string' ? [refs] : []
  return String(list[0] ?? inReplyTo ?? messageId ?? randomUUID())
}

function snippetOf(text: string | undefined, store: boolean): string | null {
  if (!store || !text) return null
  return text.replace(/\s+/g, ' ').trim().slice(0, 140) || null
}

function classifyImapError(error: unknown): 'smtp_auth_failed' | 'imap_offline' {
  // imapflow sinaliza credencial rejeitada por propriedade e por mensagem;
  // o descritor compartilhado cobre os dois formatos.
  const record =
    error && typeof error === 'object' ? (error as { authenticationFailed?: unknown }) : null
  if (record?.authenticationFailed === true) return 'smtp_auth_failed'
  const diagnostics = describeSmtpError(error)
  if (isSmtpAuthErrorCode(diagnostics.errorCode)) return 'smtp_auth_failed'
  const message = error instanceof Error ? error.message : String(error)
  // "invalid certificate", "invalid date" etc. não são credencial: restringir
  // o fallback a frases de autenticação para não rotular erro de rede/TLS.
  if (
    /authentication failed|invalid credentials|invalid login|login failed|access denied/i.test(
      message,
    )
  ) {
    return 'smtp_auth_failed'
  }
  return 'imap_offline'
}

/**
 * Sincroniza a INBOX de uma conta: descobre pastas, baixa por UID a partir do
 * cursor e persiste corpo cifrado. Nunca baixa a caixa inteira: o primeiro sync
 * é limitado às últimas 50 mensagens.
 */
export async function syncEmailAccount(
  input: SyncEmailAccountInput,
): Promise<SyncEmailAccountResult> {
  const { db, vault, account, settings } = input
  const now = input.now ?? (() => new Date().toISOString())
  const factory = input.clientFactory ?? createImapClient
  const result: SyncEmailAccountResult = { fetched: 0, stored: 0, errors: 0 }

  const password = input.accessToken
    ? undefined
    : readEmailSecret(db, vault, account.id, 'password')
  if (!password && !input.accessToken) {
    updateEmailAccount(db, account.id, { status: 'auth_error', lastError: 'Credenciais ausentes' })
    throw new Error('Credenciais de e-mail ausentes')
  }
  if (!account.imapHost || !account.imapPort) {
    updateEmailAccount(db, account.id, { status: 'auth_error', lastError: 'IMAP não configurado' })
    throw new Error('Servidor IMAP não configurado')
  }

  const runId = startEmailSyncRun(db, account.id, 'INBOX')
  const startedAt = Date.now()
  // Limite de download por mensagem derivado do limite de anexo configurado.
  const maxMessageBytes = Math.min(48, Math.max(5, settings.emailMaxAttachmentMb)) * 1024 * 1024
  const client = factory({
    host: account.imapHost,
    port: account.imapPort,
    secure: account.imapSecure !== false,
    user: account.emailAddress,
    password: password ?? undefined,
    accessToken: input.accessToken,
  })

  try {
    await client.connect()
    const mailboxes = await client.list()
    for (const box of mailboxes) {
      const flags = box.flags instanceof Set ? Array.from(box.flags) : (box.flags ?? [])
      upsertEmailFolder(db, {
        accountId: account.id,
        name: box.path,
        delimiter: box.delimiter ?? null,
        specialUse: box.specialUse ?? null,
        uidValidity: null,
        isSelectable: !flags.includes('\\Noselect'),
      })
    }
    const inbox = listEmailFolders(db, account.id).find((folder) => folder.name === 'INBOX')
    if (inbox && inbox.isSelectable === false) {
      throw new Error('A pasta INBOX não é selecionável nesta conta')
    }

    const lock = await client.getMailboxLock('INBOX')
    try {
      const mailbox = client.mailbox
      const uidValidity = mailbox?.uidValidity ? Number(mailbox.uidValidity) : null
      const uidNext = mailbox?.uidNext ?? 1
      const state = getEmailSyncState(db, account.id, 'INBOX')
      const validityChanged =
        state?.uidValidity != null && uidValidity != null && state.uidValidity !== uidValidity
      const startUid =
        state?.uidNext && !validityChanged
          ? state.uidNext
          : Math.max(1, uidNext - INITIAL_SYNC_LIMIT)

      let maxUid = startUid - 1
      for await (const item of client.fetch(
        `${startUid}:*`,
        { uid: true, source: true },
        { uid: true },
      )) {
        // IMAP devolve a última mensagem em "N:*" mesmo quando o maior UID < N.
        if (item.uid < startUid) continue
        result.fetched += 1
        if (!item.source || item.source.length > maxMessageBytes) continue
        const parsed = await simpleParser(item.source)
        const id = randomUUID()
        const fromDomain = addressList(parsed.from)[0]?.address.split('@')[1]?.toLowerCase() ?? null
        const authHeader = parsed.headers.get('authentication-results')
        const auth = parseAuthenticationResults(
          typeof authHeader === 'string' || Array.isArray(authHeader)
            ? (authHeader as string | string[])
            : null,
        )
        const intent = parseReplyIntent(parsed.text)
        // Resposta a um e-mail nosso: herda cliente/entrega da mensagem original.
        const original = parsed.inReplyTo
          ? db
              .select({ deliveryId: emailMessages.deliveryId, clientId: emailMessages.clientId })
              .from(emailMessages)
              .where(
                and(
                  eq(emailMessages.accountId, account.id),
                  eq(emailMessages.messageId, parsed.inReplyTo),
                ),
              )
              .get()
          : undefined
        const autoReviewed =
          (intent === 'yes' || intent === 'no' || intent === 'opt_out') &&
          canAutoAcceptReply(auth, fromDomain)
        const referencesJson = parsed.references
          ? JSON.stringify(
              Array.isArray(parsed.references) ? parsed.references : [parsed.references],
            )
          : null
        const inserted = insertEmailMessage(db, {
          id,
          accountId: account.id,
          direction: 'in',
          messageId: parsed.messageId ?? null,
          providerRef: null,
          inReplyTo: parsed.inReplyTo ?? null,
          referencesJson,
          threadId: threadRoot(parsed.messageId, parsed.inReplyTo, parsed.references),
          fromJson: JSON.stringify(addressList(parsed.from)),
          toJson: JSON.stringify(addressList(parsed.to)),
          ccJson: parsed.cc ? JSON.stringify(addressList(parsed.cc)) : null,
          subject: parsed.subject ?? null,
          sentAt: parsed.date ? parsed.date.toISOString() : now(),
          snippet: snippetOf(parsed.text, settings.emailStoreSnippets),
          sizeBytes: item.source.length,
          bodyTextEnc: parsed.text
            ? vault.sealEmailContent('email_messages', id, 'body_text_enc', parsed.text)
            : null,
          bodyHtmlEnc:
            parsed.html && typeof parsed.html === 'string'
              ? vault.sealEmailContent('email_messages', id, 'body_html_enc', parsed.html)
              : null,
          hasAttachments: (parsed.attachments?.length ?? 0) > 0,
          clientId: original?.clientId ?? null,
          deliveryId: original?.deliveryId ?? null,
          parsedIntent: intent,
          reviewedIntent: autoReviewed ? intent : null,
          reviewedBy: autoReviewed ? 'system' : null,
          reviewedAt: autoReviewed ? now() : null,
          authResultsJson: JSON.stringify(auth),
          folder: 'INBOX',
          uid: item.uid,
          seen: false,
          createdAt: now(),
        })
        if (inserted) {
          result.stored += 1
          for (const attachment of parsed.attachments ?? []) {
            const content = attachment.content
            if (!content?.length) continue
            const filename = sanitizeAttachmentFilename(attachment.filename ?? 'anexo')
            const ext = path.extname(filename).toLowerCase()
            const sha256 = createHash('sha256').update(content).digest('hex')
            const blockedReason = BLOCKED_ATTACHMENT_EXTENSIONS.has(ext)
              ? 'dangerous_type'
              : content.length > maxMessageBytes
                ? 'too_large'
                : null
            let storagePath: string | null = null
            if (!blockedReason && input.attachmentDir) {
              const dir = path.join(input.attachmentDir, account.id)
              await fs.mkdir(dir, { recursive: true })
              const target = path.join(dir, `${sha256}${ext}`)
              await fs.writeFile(target, content, { mode: 0o600 })
              storagePath = path.relative(input.attachmentDir, target)
            }
            insertEmailAttachment(db, {
              id: randomUUID(),
              emailId: id,
              filename,
              mime: attachment.contentType ?? 'application/octet-stream',
              sizeBytes: content.length,
              sha256,
              contentId: attachment.cid ?? null,
              storagePath,
              scanStatus: blockedReason ? 'blocked' : 'pending',
              blockedReason,
            })
          }
          if (settings.emailMarkSeenOnServer) {
            await client
              .messageFlagsAdd(String(item.uid), ['\\Seen'], { uid: true })
              .catch(() => undefined)
          }
        }
        if (item.uid > maxUid) maxUid = item.uid
      }

      upsertEmailSyncState(db, {
        accountId: account.id,
        folder: 'INBOX',
        // Nunca apagar uidValidity já conhecido quando o servidor não informar.
        uidValidity: uidValidity ?? state?.uidValidity ?? null,
        uidNext: Math.max(maxUid + 1, startUid),
        lastSyncAt: now(),
        lastError: null,
      })
    } finally {
      lock.release()
    }

    updateEmailAccount(db, account.id, {
      status: 'connected',
      lastError: null,
      lastSyncAt: now(),
    })
  } catch (error) {
    result.errors += 1
    const code = classifyImapError(error)
    updateEmailAccount(db, account.id, {
      status: code === 'smtp_auth_failed' ? 'auth_error' : 'offline',
      // Código estável em vez do banner cru do servidor (pode conter host/usuário).
      lastError:
        code === 'smtp_auth_failed'
          ? 'Falha de autenticação no servidor de e-mail'
          : 'Falha de conexão com o servidor de e-mail',
    })
    logger.warn('email.imap_sync_failed', {
      accountId: account.id,
      code,
      errorCode: describeSmtpError(error).errorCode,
    })
    throw error
  } finally {
    await client.logout().catch(() => undefined)
    finishEmailSyncRun(db, runId, {
      fetched: result.fetched,
      stored: result.stored,
      errors: result.errors,
      latencyMs: Date.now() - startedAt,
    })
  }

  return result
}
