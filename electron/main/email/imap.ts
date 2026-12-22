import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { ImapFlow } from 'imapflow'
import { simpleParser, type AddressObject } from 'mailparser'
import type { AppSettings, EmailAddress, EmailProvider } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { emailMessages } from '../db/schema'
import type { VaultService } from '../vault/service'
import { logger } from '../logger'
import { redactString, safeErrorForAudit } from '../security/redaction'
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
  // o descritor compartilhado cobre os dois formatos. O contexto de provedor
  // não entra aqui: a heurística de região do Zoho é específica do SMTP.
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

/** Orientação acionável por provedor quando o IMAP recusa a credencial. */
function imapAuthMessage(provider?: EmailProvider): string {
  if (provider === 'zoho') {
    return 'O Zoho recusou o recebimento (IMAP) — a senha do envio pode estar correta. No Zoho Mail, ative Configurações → Contas de e-mail → Acesso IMAP e, com verificação em duas etapas, use a senha de aplicativo (não a senha normal). Confira também o datacenter (.com/.eu/.in/.com.au/.jp).'
  }
  if (provider === 'google') {
    return 'O Google recusou o recebimento (IMAP). Use OAuth2 ou uma senha de app (com verificação em duas etapas).'
  }
  if (provider === 'microsoft' || provider === 'outlook') {
    return 'A Microsoft recusou o recebimento (IMAP). O SMTP AUTH/básico pode estar desativado; conecte por OAuth2 (Microsoft Graph).'
  }
  return 'Falha de autenticação no servidor de e-mail'
}

export interface ImapTestInput {
  host: string
  port: number
  secure: boolean
  user: string
  password?: string
  accessToken?: string
  provider?: EmailProvider
  clientFactory?: ImapClientFactory
}

export interface ImapTestResult {
  ok: boolean
  errorCode?: string
  message?: string
  /** Falha no recebimento: a senha do envio pode estar correta. */
  stage?: 'imap'
  responseCode?: number
  smtpResponse?: string
}

/** Testa credencial IMAP de verdade (conectar + listar pastas), sem baixar nada. */
export async function verifyImapCredentials(input: ImapTestInput): Promise<ImapTestResult> {
  const factory = input.clientFactory ?? createImapClient
  const client = factory({
    host: input.host,
    port: input.port,
    secure: input.secure,
    user: input.user,
    password: input.password,
    accessToken: input.accessToken,
  })
  try {
    await client.connect()
    await client.list()
    return { ok: true }
  } catch (error) {
    const code = classifyImapError(error)
    const diagnostics = describeSmtpError(error)
    logger.warn('email.imap_test_failed', {
      provider: input.provider,
      code,
      errorCode: diagnostics.errorCode,
      serverResponse: diagnostics.smtpResponse,
    })
    const hint =
      input.provider === 'zoho' && input.password && /\s/.test(input.password)
        ? ' A senha contém espaços: se for senha de app do Zoho, escolha "Senha de app" no assistente (ela remove os espaços).'
        : ''
    return {
      ok: false,
      errorCode: code,
      message:
        (code === 'smtp_auth_failed'
          ? imapAuthMessage(input.provider)
          : 'Falha de conexão com o servidor IMAP') + hint,
      stage: 'imap',
      responseCode: diagnostics.responseCode,
      smtpResponse: diagnostics.smtpResponse,
    }
  } finally {
    await client.logout().catch(() => undefined)
  }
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
  let runErrorCode: string | null = null
  let runErrorMessage: string | null = null
  // Limite de download por mensagem derivado do limite de anexo configurado.
  const maxMessageBytes = Math.min(48, Math.max(5, settings.emailMaxAttachmentMb)) * 1024 * 1024
  let client: ImapClientLike | null = null

  try {
    // A criação do cliente dentro do try garante que a execução aberta seja
    // fechada no finally mesmo se o factory lançar.
    client = factory({
      host: account.imapHost,
      port: account.imapPort,
      secure: account.imapSecure !== false,
      user: account.emailAddress,
      password: password ?? undefined,
      accessToken: input.accessToken,
    })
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
      // Cursor à frente do servidor (caixa recriada sem UIDVALIDITY confiável)
      // também obriga reset: "N:*" devolveria sempre a última mensagem, com UID
      // menor que N, e o guard de UID faria o sync nunca importar nada.
      const stateAhead = state?.uidNext != null && state.uidNext > uidNext
      const resuming = Boolean(state?.uidNext) && !validityChanged && !stateAhead
      const startUid = resuming ? (state?.uidNext as number) : 1

      if (validityChanged) {
        // Com UIDVALIDITY nova os UIDs recomeçam em 1, mas a chave única
        // (conta, pasta, uid) continua: sem limpar o cache, a mensagem NOVA
        // colidiria com a antiga e seria descartada para sempre. O servidor é
        // a fonte da verdade (o SQLite local é cache).
        db.delete(emailMessages)
          .where(and(eq(emailMessages.accountId, account.id), eq(emailMessages.folder, 'INBOX')))
          .run()
        logger.info('email.imap_uidvalidity_reset', { accountId: account.id })
      }

      let maxUid = 0
      // Primeiro sync (ou reset): últimas N por SEQUÊNCIA, não por faixa de
      // UID. UIDs têm lacunas (mensagens apagadas) e `uidNext - 50` pode ser
      // maior que o maior UID existente, descartando tudo pelo guard de UID.
      const exists = mailbox?.exists ?? 0
      const initialRange = exists > 0 ? `${Math.max(1, exists - INITIAL_SYNC_LIMIT + 1)}:*` : '1:*'
      for await (const item of client.fetch(
        resuming ? `${startUid}:*` : initialRange,
        { uid: true, source: true },
        { uid: resuming },
      )) {
        // Retomada: IMAP devolve a última mensagem em "N:*" mesmo quando o
        // maior UID < N; no primeiro sync a faixa é por sequência.
        if (resuming && item.uid < startUid) continue
        result.fetched += 1
        if (item.uid > maxUid) maxUid = item.uid
        if (!item.source) continue
        if (item.source.length > maxMessageBytes) {
          logger.info('email.message_skipped', {
            accountId: account.id,
            uid: item.uid,
            reason: 'too_large',
          })
          continue
        }
        // Uma mensagem corrompida (MIME inválido, base64 quebrado) não pode
        // derrubar o lote inteiro: conta como erro e segue para a próxima.
        const parsed = await simpleParser(item.source).catch(() => null)
        if (!parsed) {
          result.errors += 1
          logger.warn('email.message_parse_failed', { accountId: account.id, uid: item.uid })
          continue
        }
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
            let storageFailed = false
            if (!blockedReason && input.attachmentDir) {
              try {
                const dir = path.join(input.attachmentDir, account.id)
                await fs.mkdir(dir, { recursive: true })
                const target = path.join(dir, `${sha256}${ext}`)
                await fs.writeFile(target, content, { mode: 0o600 })
                storagePath = path.relative(input.attachmentDir, target)
              } catch (error) {
                // Disco cheio/permissão: registra o anexo como bloqueado em vez
                // de abortar a importação da mensagem inteira.
                storageFailed = true
                logger.warn('email.attachment_store_failed', {
                  accountId: account.id,
                  message:
                    error instanceof Error ? error.message.slice(0, 120) : 'erro desconhecido',
                })
              }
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
              scanStatus: blockedReason || storageFailed ? 'blocked' : 'pending',
              blockedReason: blockedReason ?? (storageFailed ? 'storage_failed' : null),
            })
          }
          if (settings.emailMarkSeenOnServer) {
            await client
              .messageFlagsAdd(String(item.uid), ['\\Seen'], { uid: true })
              .catch(() => undefined)
          }
        }
      }

      upsertEmailSyncState(db, {
        accountId: account.id,
        folder: 'INBOX',
        // Nunca apagar uidValidity já conhecido quando o servidor não informar.
        uidValidity: uidValidity ?? state?.uidValidity ?? null,
        uidNext: Math.max(maxUid + 1, resuming ? startUid : 1),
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
    const provider = account.provider as EmailProvider
    const code = classifyImapError(error)
    const diagnostics = describeSmtpError(error)
    // Observabilidade: a execução guarda o motivo estável e a resposta segura
    // (redigida) para o diagnóstico não morrer no log volátil.
    runErrorCode = diagnostics.errorCode
    // Resposta do servidor (ex.: [AUTHENTICATIONFAILED]) é o que diferencia
    // senha errada de IMAP desabilitado; redigida, sem credencial.
    runErrorMessage = redactString(
      diagnostics.smtpResponse ?? safeErrorForAudit(error).message,
    ).slice(0, 300)
    updateEmailAccount(db, account.id, {
      status: code === 'smtp_auth_failed' ? 'auth_error' : 'offline',
      // Código estável em vez do banner cru do servidor (pode conter host/usuário).
      lastError:
        code === 'smtp_auth_failed'
          ? imapAuthMessage(provider)
          : 'Falha de conexão com o servidor de e-mail',
    })
    logger.warn('email.imap_sync_failed', {
      accountId: account.id,
      code,
      errorCode: diagnostics.errorCode,
      serverResponse: diagnostics.smtpResponse,
    })
    throw error
  } finally {
    await client?.logout().catch(() => undefined)
    finishEmailSyncRun(db, runId, {
      fetched: result.fetched,
      stored: result.stored,
      errors: result.errors,
      latencyMs: Date.now() - startedAt,
      errorCode: runErrorCode,
      errorMessage: runErrorMessage,
    })
  }

  return result
}
