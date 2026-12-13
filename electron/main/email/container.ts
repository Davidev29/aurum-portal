import { createHash } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type {
  AppSettings,
  EmailAccount,
  EmailAddress,
  EmailBroadcast,
  EmailBroadcastProgress,
  EmailMessageDetail,
  EmailMessageSummary,
  EmailOutboxItem,
  EmailSchedule,
  EmailSyncStatus,
} from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { clientObligations, clients, emailAttachments, obligations } from '../db/schema'
import { AppError } from '../errors'
import { logger } from '../logger'
import type { VaultService } from '../vault/service'
import { readEmailSecret, saveEmailSecret } from './credentials'
import { syncEmailAccount } from './imap'
import { cancelEmailOutbox, enqueueEmail, processEmailOutbox, retryEmailOutbox } from './outbox'
import {
  createEmailAccount as createAccountRow,
  deleteEmailAccount,
  deleteEmailCredentials,
  getDefaultEmailAccount,
  getEmailAccount,
  getEmailMessage,
  listEmailAccounts,
  listEmailMessages,
  listEmailOutbox,
  pendingEmailOutboxCount,
  purgeEmailRetention,
  setDefaultEmailAccount,
  updateEmailAccount,
  type EmailAccountRow,
  type EmailMessageFilter,
  type EmailOutboxRow,
} from './repository'
import { createSmtpTransport } from './transport'
import { isEmailAddress } from './providers'
import {
  approveBroadcast as approveBroadcastRow,
  broadcastProgress as broadcastProgressOf,
  cancelBroadcast as cancelBroadcastRow,
  createBroadcast as createBroadcastRow,
  freezeRecipients,
  getBroadcast,
  listBroadcasts,
  pauseBroadcast as pauseBroadcastRow,
  previewAudience,
  runBroadcastBatch,
  startBroadcast as startBroadcastRow,
  type BroadcastProgress,
  type BroadcastRow,
} from './broadcast'
import {
  computeNextRun,
  createSchedule as createScheduleRow,
  deleteSchedule,
  getSchedule,
  listSchedules,
  tickSchedules,
  toggleSchedule as toggleScheduleRow,
  updateSchedule as updateScheduleRow,
  type ScheduleRow,
} from './scheduler'
import type { DocumentNoticeInput } from './types'

export interface EmailContainerInput {
  db: AppDatabase
  vault: VaultService
  getSettings: () => AppSettings
  broadcast?: (channel: string, payload?: unknown) => void
  transportFactory?: Parameters<typeof processEmailOutbox>[0]['transportFactory']
  now?: () => Date
  /** Seam de teste: false impede o processamento em background. */
  autoProcess?: boolean
  /** Quarentena dos anexos recebidos (fora do renderer). */
  attachmentDir?: string
}

export interface CreateEmailAccountInput {
  label: string
  provider: EmailAccount['provider']
  emailAddress: string
  displayName?: string | null
  authKind: EmailAccount['authKind']
  transport?: EmailAccount['transport']
  smtpHost?: string | null
  smtpPort?: number | null
  smtpSecure?: boolean
  imapHost?: string | null
  imapPort?: number | null
  imapSecure?: boolean
  region?: string | null
  isDefault?: boolean
  password?: string
}

export interface SendEmailInput {
  accountId?: string
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  inReplyTo?: string
  documentFileIds?: string[]
}

export interface EmailContainer {
  start(): void
  stop(): void
  listAccounts(): EmailAccount[]
  createAccount(input: CreateEmailAccountInput): EmailAccount
  updateAccount(input: Partial<CreateEmailAccountInput> & { id: string }): EmailAccount
  removeAccount(id: string): void
  testAccount(id: string): Promise<{ ok: boolean; errorCode?: string }>
  setDefault(id: string): EmailAccount
  listMessages(filter?: EmailMessageFilter): EmailMessageSummary[]
  getMessage(id: string): EmailMessageDetail
  sendMessage(input: SendEmailInput): EmailOutboxItem
  listOutbox(filter?: { status?: EmailOutboxItem['status']; limit?: number }): EmailOutboxItem[]
  retryOutbox(id: string): EmailOutboxItem
  cancelOutbox(id: string): EmailOutboxItem
  runSyncNow(): Promise<{ accounts: number; stored: number; errors: number }>
  status(): EmailSyncStatus
  previewBroadcastAudience(channel: 'email' | 'whatsapp' | 'both'): {
    total: number
    email: number
    whatsapp: number
  }
  createBroadcast(input: {
    title: string
    channel: 'email' | 'whatsapp' | 'both'
    body: string
    subject?: string | null
    templateKey?: string | null
    scheduledAt?: string | null
  }): EmailBroadcast
  approveBroadcast(id: string): EmailBroadcast
  startBroadcast(id: string): EmailBroadcast
  pauseBroadcast(id: string): EmailBroadcast
  cancelBroadcast(id: string): EmailBroadcast
  listBroadcasts(): EmailBroadcast[]
  broadcastProgress(id: string): EmailBroadcastProgress
  runBroadcastBatch(id: string): EmailBroadcastProgress
  listSchedules(): EmailSchedule[]
  createSchedule(input: {
    name: string
    kind: EmailSchedule['kind']
    payload?: Record<string, unknown>
    recurrence: EmailSchedule['recurrence']
    runAt: string
    weekdays?: number[] | null
    dayOfMonth?: number | null
  }): EmailSchedule
  updateSchedule(input: {
    id: string
    name?: string
    kind?: EmailSchedule['kind']
    payload?: Record<string, unknown>
    recurrence?: EmailSchedule['recurrence']
    runAt?: string
    weekdays?: number[] | null
    dayOfMonth?: number | null
  }): EmailSchedule
  toggleSchedule(input: { id: string; enabled: boolean }): EmailSchedule
  removeSchedule(id: string): void
  runScheduleNow(id: string): void
  enqueueDocumentNotice(input: DocumentNoticeInput): {
    queued: boolean
    reason?: string
    outboxId?: string
  }
}

function toEmailAccount(row: EmailAccountRow): EmailAccount {
  return {
    id: row.id,
    label: row.label,
    provider: row.provider as EmailAccount['provider'],
    emailAddress: row.emailAddress,
    displayName: row.displayName,
    authKind: row.authKind as EmailAccount['authKind'],
    transport: row.transport as EmailAccount['transport'],
    smtpHost: row.smtpHost,
    smtpPort: row.smtpPort,
    smtpSecure: row.smtpSecure === true,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecure: row.imapSecure === true,
    region: row.region,
    status: row.status as EmailAccount['status'],
    isDefault: row.isDefault === true,
    lastSyncAt: row.lastSyncAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function parseAddresses(json: string | null): EmailAddress[] {
  if (!json) return []
  try {
    const parsed: unknown = JSON.parse(json)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is EmailAddress =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as EmailAddress).address === 'string',
      )
      .map((item) => ({ name: item.name ?? null, address: item.address }))
  } catch {
    return []
  }
}

function toMessageSummary(row: ReturnType<typeof getEmailMessage>): EmailMessageSummary {
  if (!row) throw new AppError('NOT_FOUND', 'Mensagem de e-mail não encontrada')
  const from = parseAddresses(row.fromJson)[0]
  return {
    id: row.id,
    accountId: row.accountId,
    direction: row.direction as 'in' | 'out',
    from: from ?? { name: null, address: '' },
    to: parseAddresses(row.toJson),
    subject: row.subject,
    snippet: row.snippet,
    sentAt: row.sentAt,
    seen: row.seen === true,
    hasAttachments: row.hasAttachments === true,
    folder: row.folder,
    clientId: row.clientId,
    deliveryId: row.deliveryId,
  }
}

function toOutboxItem(row: EmailOutboxRow): EmailOutboxItem {
  return {
    id: row.id,
    accountId: row.accountId,
    clientId: row.clientId,
    deliveryId: row.deliveryId,
    kind: row.kind as EmailOutboxItem['kind'],
    to: parseAddresses(row.toJson),
    subject: row.subject,
    status: row.status as EmailOutboxItem['status'],
    attempts: row.attempts,
    lastErrorCode: row.lastErrorCode,
    providerMessageId: row.providerMessageId,
    sentAt: row.sentAt,
    createdAt: row.createdAt,
  }
}

/** Converte HTML de e-mail em texto puro (defesa em profundidade: sem XSS). */
function htmlToText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function sanitizeAttachmentName(value: string): string {
  let cleaned = ''
  for (const char of value) {
    // charCode evita regex de caracteres de controle (no-control-regex).
    cleaned += char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '-' : char
  }
  return cleaned.slice(0, 120) || 'documentos.pdf'
}

function classifyTestError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/auth|535|invalid login|username and password/i.test(message)) return 'smtp_auth_failed'
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|socket/i.test(message)) return 'smtp_network'
  return 'smtp_error'
}

function toBroadcast(row: BroadcastRow): EmailBroadcast {
  return {
    id: row.id,
    title: row.title,
    channel: row.channel,
    subject: row.subject,
    status: row.status,
    scheduledAt: row.scheduledAt,
    approvedAt: row.approvedAt,
    approvedBy: row.approvedBy,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toBroadcastProgress(progress: BroadcastProgress): EmailBroadcastProgress {
  return {
    total: progress.total,
    pending: progress.pending,
    sent: progress.sent,
    failed: progress.failed,
    skipped: progress.skipped,
  }
}

function weekdaysFromDb(json: string | null): number[] | null {
  if (!json) return null
  try {
    const parsed: unknown = JSON.parse(json)
    if (!Array.isArray(parsed)) return null
    const days = parsed.filter(
      (day): day is number => Number.isInteger(day) && day >= 0 && day <= 6,
    )
    // O banco usa 0=domingo (Date.getDay); a UI usa 1=segunda..7=domingo.
    return days.length ? days.map((day) => (day === 0 ? 7 : day)) : null
  } catch {
    return null
  }
}

function weekdaysToDb(days: number[] | null | undefined): string | null {
  if (!days?.length) return null
  const normalized = [...new Set(days.map((day) => day % 7))].sort((a, b) => a - b)
  return JSON.stringify(normalized)
}

function toSchedule(row: ScheduleRow): EmailSchedule {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    recurrence: row.recurrence,
    runAt: new Date(row.runAt).toTimeString().slice(0, 5),
    timezone: row.timezone,
    weekdays: weekdaysFromDb(row.weekdaysJson),
    dayOfMonth: row.dayOfMonth,
    nextRunAt: row.nextRunAt,
    lastRunAt: row.lastRunAt,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** Converte "HH:MM" no anchor completo que o agendador usa. */
function anchorRunAt(runAt: string, from: Date = new Date()): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(runAt.trim())
  const hour = Math.min(23, Math.max(0, Number(match?.[1] ?? 9)))
  const minute = Math.min(59, Math.max(0, Number(match?.[2] ?? 0)))
  const anchor = new Date(from)
  anchor.setHours(hour, minute, 0, 0)
  return anchor.toISOString()
}

/** Container do módulo de e-mail: serviço, worker e mapeamentos para o IPC. */
export function createEmailContainer(input: EmailContainerInput): EmailContainer {
  const { db, vault, getSettings } = input
  const now = input.now ?? (() => new Date())
  const autoProcess = input.autoProcess !== false
  let timer: ReturnType<typeof setInterval> | null = null
  let startup: ReturnType<typeof setTimeout> | null = null
  let running = false
  let lastRunAt: string | null = null
  let lastError: string | null = null
  let lastSyncAt = 0
  let lastPurgeAt = 0

  const processOutbox = async (): Promise<void> => {
    if (!getSettings().emailModuleEnabled) return
    try {
      await processEmailOutbox({
        db,
        vault,
        getSettings,
        transportFactory: input.transportFactory,
        broadcast: input.broadcast,
        now: input.now,
      })
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      logger.warn('email.outbox_failed', { message: lastError })
    }
  }

  const syncAll = async (): Promise<{ accounts: number; stored: number; errors: number }> => {
    const settings = getSettings()
    const result = { accounts: 0, stored: 0, errors: 0 }
    if (!settings.emailModuleEnabled) return result
    for (const account of listEmailAccounts(db)) {
      if (account.status === 'disabled') continue
      result.accounts += 1
      try {
        const synced = await syncEmailAccount({
          db,
          vault,
          account,
          settings,
          attachmentDir: input.attachmentDir,
          now: () => now().toISOString(),
        })
        result.stored += synced.stored
      } catch (error) {
        result.errors += 1
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    if (result.accounts > 0) lastRunAt = now().toISOString()
    if (result.stored > 0) input.broadcast?.('email:changed', null)
    return result
  }

  const runScheduleAction = async (schedule: ScheduleRow): Promise<void> => {
    let payload: { broadcastId?: string } = {}
    try {
      payload = JSON.parse(schedule.payloadJson) as { broadcastId?: string }
    } catch {
      payload = {}
    }
    if (schedule.kind === 'broadcast' && payload.broadcastId) {
      const broadcast = getBroadcast(db, payload.broadcastId)
      if (broadcast?.status === 'running') {
        runBroadcastBatch({ db, vault, broadcastId: payload.broadcastId })
        if (autoProcess) await processOutbox()
      }
    }
  }

  const tick = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      await processOutbox()
      const settings = getSettings()
      if (!settings.emailModuleEnabled) return
      if (Date.now() - lastPurgeAt > 86_400_000) {
        lastPurgeAt = Date.now()
        try {
          purgeEmailRetention(db, settings.emailRetentionDays)
        } catch (error) {
          logger.warn('email.retention_failed', {
            message: error instanceof Error ? error.message : String(error),
          })
        }
      }
      await tickSchedules({ db, now: now(), run: runScheduleAction }).catch((error: unknown) => {
        logger.warn('email.schedule_tick_failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      })
      if (Date.now() - lastSyncAt < settings.emailSyncPollMinutes * 60_000) return
      lastSyncAt = Date.now()
      await syncAll()
    } finally {
      running = false
    }
  }

  const container: EmailContainer = {
    start() {
      if (timer) return
      startup = setTimeout(() => void tick(), 15_000)
      timer = setInterval(() => void tick(), 60_000)
    },
    stop() {
      if (startup) clearTimeout(startup)
      if (timer) clearInterval(timer)
      startup = null
      timer = null
    },
    listAccounts() {
      return listEmailAccounts(db).map(toEmailAccount)
    },
    createAccount(createInput) {
      const row = createAccountRow(db, createInput)
      if (createInput.password) {
        saveEmailSecret(db, vault, row.id, 'password', createInput.password)
      }
      input.broadcast?.('email:changed', null)
      return toEmailAccount(row)
    },
    updateAccount(updateInput) {
      const { id, password, ...patch } = updateInput
      const before = getEmailAccount(db, id)
      const hostChanged =
        before !== null &&
        ((patch.smtpHost !== undefined && patch.smtpHost !== before.smtpHost) ||
          (patch.smtpPort !== undefined && patch.smtpPort !== before.smtpPort) ||
          (patch.imapHost !== undefined && patch.imapHost !== before.imapHost) ||
          (patch.imapPort !== undefined && patch.imapPort !== before.imapPort) ||
          (patch.emailAddress !== undefined &&
            patch.emailAddress.toLowerCase() !== before.emailAddress))
      const row = updateEmailAccount(db, id, patch)
      if (password) {
        saveEmailSecret(db, vault, id, 'password', password)
      } else if (hostChanged) {
        // Trocar servidor sem redigitar a senha desviaria o segredo guardado.
        deleteEmailCredentials(db, id)
        updateEmailAccount(db, id, { status: 'disconnected', lastError: null })
      }
      input.broadcast?.('email:changed', null)
      return toEmailAccount(getEmailAccount(db, id) ?? row)
    },
    removeAccount(id) {
      deleteEmailAccount(db, id)
      input.broadcast?.('email:changed', null)
    },
    async testAccount(id) {
      const account = getEmailAccount(db, id)
      if (!account) throw new AppError('NOT_FOUND', 'Conta de e-mail não encontrada')
      if (account.transport === 'microsoft_graph') {
        return { ok: false, errorCode: 'graph_not_configured' }
      }
      if (account.authKind === 'oauth2') {
        return { ok: false, errorCode: 'oauth_not_configured' }
      }
      const password = readEmailSecret(db, vault, id, 'password')
      if (!password) {
        updateEmailAccount(db, id, { status: 'auth_error', lastError: 'Credenciais ausentes' })
        return { ok: false, errorCode: 'smtp_auth_failed' }
      }
      if (!account.smtpHost || !account.smtpPort) {
        return { ok: false, errorCode: 'email_not_configured' }
      }
      try {
        const transport = createSmtpTransport({
          host: account.smtpHost,
          port: account.smtpPort,
          secure: account.smtpSecure === true,
          user: account.emailAddress,
          password,
        })
        await transport.test()
        updateEmailAccount(db, id, { status: 'connected', lastError: null })
        input.broadcast?.('email:changed', null)
        return { ok: true }
      } catch (error) {
        const errorCode = classifyTestError(error)
        updateEmailAccount(db, id, {
          status: errorCode === 'smtp_auth_failed' ? 'auth_error' : 'offline',
          lastError: error instanceof Error ? error.message.slice(0, 300) : String(error),
        })
        input.broadcast?.('email:changed', null)
        return { ok: false, errorCode }
      }
    },
    setDefault(id) {
      const row = setDefaultEmailAccount(db, id)
      input.broadcast?.('email:changed', null)
      return toEmailAccount(row)
    },
    listMessages(filter = {}) {
      return listEmailMessages(db, filter).map((row) => toMessageSummary(row))
    },
    getMessage(id) {
      const row = getEmailMessage(db, id)
      if (!row) throw new AppError('NOT_FOUND', 'Mensagem de e-mail não encontrada')
      const summary = toMessageSummary(row)
      const attachments = db
        .select()
        .from(emailAttachments)
        .where(eq(emailAttachments.emailId, id))
        .all()
        .map((attachment) => ({
          id: attachment.id,
          filename: attachment.filename,
          mime: attachment.mime,
          sizeBytes: attachment.sizeBytes,
          scanStatus: attachment.scanStatus as 'pending' | 'clean' | 'blocked',
        }))
      const text = row.bodyTextEnc
        ? vault.openEmailContent('email_messages', id, 'body_text_enc', row.bodyTextEnc)
        : null
      const rawHtml = row.bodyHtmlEnc
        ? vault.openEmailContent('email_messages', id, 'body_html_enc', row.bodyHtmlEnc)
        : null
      return {
        ...summary,
        cc: parseAddresses(row.ccJson),
        // HTML de e-mail é dado não confiável: por ora só texto puro. A
        // renderização rica exige sanitizador dedicado na UI.
        bodyText: text ?? (rawHtml ? htmlToText(rawHtml) : null),
        bodyHtml: null,
        attachments,
      }
    },
    sendMessage(sendInput) {
      const account = sendInput.accountId
        ? getEmailAccount(db, sendInput.accountId)
        : getDefaultEmailAccount(db)
      if (!account) {
        throw new AppError('UNAVAILABLE', 'Nenhuma conta de e-mail configurada', undefined, {
          code: 'email_not_configured',
        })
      }
      const row = enqueueEmail(db, vault, {
        accountId: account.id,
        to: sendInput.to.map((address) => ({ name: null, address })),
        cc: sendInput.cc?.map((address) => ({ name: null, address })),
        bcc: sendInput.bcc?.map((address) => ({ name: null, address })),
        subject: sendInput.subject,
        body: sendInput.body,
        kind: 'reply',
        documentFileId: sendInput.documentFileIds?.[0] ?? null,
        idempotencyKey: `reply:${account.id}:${createHash('sha256')
          .update(
            `${sendInput.subject}\n${sendInput.body}\n${sendInput.documentFileIds?.[0] ?? ''}`,
          )
          .digest('hex')
          .slice(0, 16)}:${now().toISOString().slice(0, 16)}`,
        undoSeconds: 8,
      })
      if (autoProcess) void processOutbox()
      return toOutboxItem(row)
    },
    listOutbox(filter) {
      return listEmailOutbox(db, filter).map(toOutboxItem)
    },
    retryOutbox(id) {
      const row = retryEmailOutbox(db, id)
      void processOutbox()
      return toOutboxItem(row)
    },
    cancelOutbox(id) {
      return toOutboxItem(cancelEmailOutbox(db, id))
    },
    runSyncNow() {
      return syncAll()
    },
    status() {
      return {
        running,
        lastRunAt,
        lastError,
        pendingOutbox: pendingEmailOutboxCount(db),
      }
    },
    previewBroadcastAudience(channel) {
      return previewAudience(db, channel)
    },
    createBroadcast(broadcastInput) {
      const row = createBroadcastRow(db, broadcastInput)
      freezeRecipients(db, row.id)
      input.broadcast?.('email:changed', null)
      return toBroadcast(getBroadcast(db, row.id) ?? row)
    },
    approveBroadcast(id) {
      const row = approveBroadcastRow(db, id, 'operator')
      input.broadcast?.('email:changed', null)
      return toBroadcast(row)
    },
    startBroadcast(id) {
      const row = startBroadcastRow(db, id)
      input.broadcast?.('email:changed', null)
      return toBroadcast(row)
    },
    pauseBroadcast(id) {
      const row = pauseBroadcastRow(db, id)
      input.broadcast?.('email:changed', null)
      return toBroadcast(row)
    },
    cancelBroadcast(id) {
      const row = cancelBroadcastRow(db, id)
      input.broadcast?.('email:changed', null)
      return toBroadcast(row)
    },
    listBroadcasts() {
      return listBroadcasts(db).map(toBroadcast)
    },
    broadcastProgress(id) {
      return toBroadcastProgress(broadcastProgressOf(db, id))
    },
    runBroadcastBatch(id) {
      runBroadcastBatch({ db, vault, broadcastId: id })
      if (autoProcess) void processOutbox()
      input.broadcast?.('email:changed', null)
      return toBroadcastProgress(broadcastProgressOf(db, id))
    },
    listSchedules() {
      return listSchedules(db).map(toSchedule)
    },
    createSchedule(scheduleInput) {
      const row = createScheduleRow(db, {
        name: scheduleInput.name,
        kind: scheduleInput.kind,
        payloadJson: JSON.stringify(scheduleInput.payload ?? {}),
        recurrence: scheduleInput.recurrence,
        runAt: anchorRunAt(scheduleInput.runAt),
        weekdaysJson: weekdaysToDb(scheduleInput.weekdays),
        dayOfMonth: scheduleInput.dayOfMonth ?? null,
      })
      input.broadcast?.('email:changed', null)
      return toSchedule(row)
    },
    updateSchedule(scheduleInput) {
      const { id, payload, weekdays, runAt, ...rest } = scheduleInput
      const patch: Parameters<typeof updateScheduleRow>[2] = { ...rest }
      if (payload !== undefined) patch.payloadJson = JSON.stringify(payload)
      if (weekdays !== undefined) patch.weekdaysJson = weekdaysToDb(weekdays)
      if (runAt !== undefined) patch.runAt = anchorRunAt(runAt)
      const row = updateScheduleRow(db, id, patch)
      input.broadcast?.('email:changed', null)
      return toSchedule(row)
    },
    toggleSchedule(toggleInput) {
      const row = toggleScheduleRow(db, toggleInput.id, toggleInput.enabled)
      input.broadcast?.('email:changed', null)
      return toSchedule(row)
    },
    removeSchedule(id) {
      deleteSchedule(db, id)
      input.broadcast?.('email:changed', null)
    },
    runScheduleNow(id) {
      const schedule = getSchedule(db, id)
      if (!schedule) throw new AppError('NOT_FOUND', 'Rotina não encontrada')
      void runScheduleAction(schedule).finally(() => {
        updateScheduleRow(db, id, {
          nextRunAt: computeNextRun(schedule, new Date())?.toISOString() ?? null,
        })
        input.broadcast?.('email:changed', null)
      })
    },
    enqueueDocumentNotice(notice) {
      const link = db
        .select({ sendToClient: clientObligations.sendToClient })
        .from(clientObligations)
        .where(
          and(
            eq(clientObligations.clientId, notice.clientId),
            eq(clientObligations.obligationId, notice.obligationId),
            eq(clientObligations.active, true),
          ),
        )
        .get()
      // O vínculo é a fonte da flag; sem vínculo ativo o envio não acontece.
      if (!link?.sendToClient) return { queued: false, reason: 'flag_off' }

      const client = db
        .select({ name: clients.name, email: clients.email })
        .from(clients)
        .where(eq(clients.id, notice.clientId))
        .get()
      // Só o e-mail do cadastro do cliente: o primeiro contato da lista pode
      // ser outra pessoa e receberia documentos sigilosos.
      const recipient = (client?.email ?? '').trim()
      const hasRecipient = isEmailAddress(recipient)
      const obligation = db
        .select({ name: obligations.name, sigla: obligations.sigla })
        .from(obligations)
        .where(eq(obligations.id, notice.obligationId))
        .get()
      const obligationName = obligation?.name || obligation?.sigla || 'sua obrigação'
      const clientName = client?.name ?? 'cliente'

      const settings = getSettings()
      const officeName = settings.office.tradeName || settings.office.legalName || 'Escritório'
      const subject = `Documentos disponíveis - ${obligationName} (${notice.competence})`
      const body = [
        `Olá, ${clientName}!`,
        '',
        `O escritório protocolou ${obligationName} referente a ${notice.competence} e os documentos estão anexos neste e-mail.`,
        '',
        'Se você não esperava este e-mail, responda esta mensagem para falarmos.',
        '',
        `Atenciosamente,`,
        officeName,
      ].join('\n')

      const attachmentName = sanitizeAttachmentName(`${obligationName}-${notice.competence}.pdf`)
      const row = enqueueEmail(db, vault, {
        clientId: notice.clientId,
        deliveryId: notice.deliveryId,
        documentFileId: notice.documentFileId,
        kind: 'document_notice',
        to: hasRecipient ? [{ name: clientName, address: recipient }] : [],
        subject,
        body,
        attachmentName,
        idempotencyKey: `document_notice:${notice.deliveryId}:${notice.documentFileId}`,
        status: hasRecipient ? 'queued' : 'attention',
        lastErrorCode: hasRecipient ? null : 'client_email_missing',
      })
      if (autoProcess) void processOutbox()
      input.broadcast?.('email:outboxChanged', null)
      return {
        queued: hasRecipient,
        reason: hasRecipient ? undefined : 'client_email_missing',
        outboxId: row.id,
      }
    },
  }

  return container
}
