import { and, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../db/database'
import { emailMessages } from '../db/schema'
import type { VaultService } from '../vault/service'
import { createGraphClient } from './graph'
import {
  finishEmailSyncRun,
  getEmailSyncState,
  insertEmailMessage,
  startEmailSyncRun,
  updateEmailAccount,
  upsertEmailSyncState,
  type EmailAccountRow,
} from './repository'

export interface SyncGraphAccountInput {
  db: AppDatabase
  vault: VaultService
  account: EmailAccountRow
  accessToken: string
  /** Gravar prévia em claro (LGPD: default desligado). */
  storeSnippet?: boolean
  fetchImpl?: typeof fetch
  now?: () => string
}

/**
 * Sincroniza a INBOX via Microsoft Graph (delta query): o cursor fica em
 * `email_sync_state.delta_link` e é preservado por syncs IMAP (repository).
 * Anexos são apenas sinalizados (`has_attachments`): o corpo baixado é o
 * texto, cifrado no cofre, e HTML nunca é guardado cru para a UI.
 */
export async function syncGraphAccount(
  input: SyncGraphAccountInput,
): Promise<{ fetched: number; stored: number }> {
  const now = input.now ?? (() => new Date().toISOString())
  const client = createGraphClient({
    accessToken: input.accessToken,
    fetchImpl: input.fetchImpl,
  })
  const state = getEmailSyncState(input.db, input.account.id, 'INBOX')
  const runId = startEmailSyncRun(input.db, input.account.id, 'INBOX')
  let fetched = 0
  let stored = 0

  try {
    const page = await client.listMessages({
      top: 50,
      deltaLink: state?.deltaLink ?? undefined,
    })
    fetched = page.messages.length
    for (const summary of page.messages) {
      const messageId = summary.internetMessageId ?? `graph:${summary.id}`
      const known = input.db
        .select({ id: emailMessages.id })
        .from(emailMessages)
        .where(
          and(
            eq(emailMessages.accountId, input.account.id),
            eq(emailMessages.messageId, messageId),
          ),
        )
        .get()
      if (known) continue

      const detail = await client.getMessage(summary.id)
      const rowId = randomUUID()
      const bodyText = detail.bodyText ?? ''
      const inserted = insertEmailMessage(input.db, {
        id: rowId,
        accountId: input.account.id,
        direction: 'in',
        messageId,
        providerRef: summary.id,
        threadId: summary.conversationId,
        fromJson: JSON.stringify(summary.from ? [summary.from] : []),
        toJson: JSON.stringify(detail.to),
        ccJson: detail.cc.length ? JSON.stringify(detail.cc) : null,
        subject: summary.subject,
        sentAt: summary.receivedDateTime,
        snippet:
          input.storeSnippet && summary.bodyPreview
            ? summary.bodyPreview.replace(/\s+/g, ' ').trim().slice(0, 140)
            : null,
        bodyTextEnc: bodyText
          ? input.vault.sealEmailContent('email_messages', rowId, 'body_text_enc', bodyText)
          : null,
        hasAttachments: summary.hasAttachments,
        folder: 'INBOX',
        seen: summary.isRead,
        createdAt: now(),
      })
      if (inserted) stored += 1
    }

    upsertEmailSyncState(input.db, {
      accountId: input.account.id,
      folder: 'INBOX',
      deltaLink: page.deltaLink ?? state?.deltaLink ?? null,
      lastSyncAt: now(),
      lastError: null,
    })
    updateEmailAccount(input.db, input.account.id, {
      lastSyncAt: now(),
      status: 'connected',
      lastError: null,
    })
    finishEmailSyncRun(input.db, runId, { fetched, stored, errors: 0 })
    return { fetched, stored }
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : String(error)
    upsertEmailSyncState(input.db, {
      accountId: input.account.id,
      folder: 'INBOX',
      lastSyncAt: now(),
      lastError: message,
    })
    updateEmailAccount(input.db, input.account.id, {
      status: 'offline',
      lastError: message,
    })
    finishEmailSyncRun(input.db, runId, {
      fetched,
      stored,
      errors: 1,
      errorCode: 'graph_sync_failed',
      errorMessage: message,
    })
    throw error
  }
}
