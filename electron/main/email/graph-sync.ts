import { and, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../db/database'
import { emailMessages } from '../db/schema'
import type { VaultService } from '../vault/service'
import { logger } from '../logger'
import { safeErrorForAudit } from '../security/redaction'
import { GraphError, createGraphClient } from './graph'
import {
  finishEmailSyncRun,
  getEmailSyncState,
  insertEmailMessage,
  startEmailSyncRun,
  updateEmailAccount,
  upsertEmailSyncState,
  type EmailAccountRow,
} from './repository'

/** Teto de páginas por execução; o nextLink continua no próximo sync. */
const MAX_PAGES_PER_SYNC = 40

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
    let cursor: { deltaLink?: string; nextLink?: string } = {
      deltaLink: state?.deltaLink ?? undefined,
    }
    let nextDeltaLink: string | null = state?.deltaLink ?? null
    let exhausted = false
    let errors = 0

    // Drena páginas até o deltaLink. O teto evita prender o worker numa caixa
    // gigante; o nextLink fica como cursor para o próximo sync continuar.
    for (let pageCount = 0; pageCount < MAX_PAGES_PER_SYNC && !exhausted; pageCount += 1) {
      let page: Awaited<ReturnType<typeof client.listMessages>>
      try {
        page = await client.listMessages({
          top: 50,
          maxPages: 1,
          deltaLink: cursor.deltaLink,
          nextLink: cursor.nextLink,
        })
      } catch (error) {
        // 410 = cursor delta expirado: recomeça do zero em vez de falhar sempre.
        if (error instanceof GraphError && error.status === 410) {
          cursor = {}
          nextDeltaLink = null
          continue
        }
        throw error
      }
      fetched += page.messages.length
      for (const summary of page.messages) {
        try {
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
        } catch (error) {
          // 404 = mensagem apagada entre a listagem e o detalhe: nada a importar.
          if (error instanceof GraphError && error.status === 404) continue
          // Uma mensagem problemática não pode derrubar a caixa inteira; o delta
          // não avança para ela ser re-tentada no próximo sync.
          errors += 1
          logger.warn('email.graph_message_failed', {
            accountId: input.account.id,
            message: safeErrorForAudit(error).message.slice(0, 200),
          })
        }
      }

      if (page.deltaLink) {
        nextDeltaLink = page.deltaLink
        exhausted = true
      } else if (page.nextLink) {
        cursor = { nextLink: page.nextLink }
      } else {
        exhausted = true
      }
    }
    // Teto de páginas atingido: guarda o nextLink para retomar de onde parou.
    if (!exhausted && cursor.nextLink) nextDeltaLink = cursor.nextLink

    upsertEmailSyncState(input.db, {
      accountId: input.account.id,
      folder: 'INBOX',
      // Com erro o cursor não avança: re-tentar precisa reler as mesmas páginas.
      deltaLink: errors === 0 ? nextDeltaLink : (state?.deltaLink ?? null),
      lastSyncAt: now(),
      lastError: errors > 0 ? 'Algumas mensagens não puderam ser importadas' : null,
    })
    if (errors > 0) {
      updateEmailAccount(input.db, input.account.id, {
        lastSyncAt: now(),
        status: 'offline',
        lastError: 'Algumas mensagens não puderam ser importadas; nova tentativa no próximo sync.',
      })
    } else {
      updateEmailAccount(input.db, input.account.id, {
        lastSyncAt: now(),
        status: 'connected',
        lastError: null,
      })
    }
    finishEmailSyncRun(input.db, runId, { fetched, stored, errors })
    return { fetched, stored }
  } catch (error) {
    const safe = safeErrorForAudit(error)
    const authFailed = error instanceof GraphError && error.code === 'graph_auth_failed'
    const message = authFailed
      ? 'Sessão com a Microsoft expirou ou foi revogada; reconecte a conta.'
      : safe.message.slice(0, 300)
    upsertEmailSyncState(input.db, {
      accountId: input.account.id,
      folder: 'INBOX',
      lastSyncAt: now(),
      lastError: message,
    })
    updateEmailAccount(input.db, input.account.id, {
      status: authFailed ? 'auth_error' : 'offline',
      lastError: message,
    })
    finishEmailSyncRun(input.db, runId, {
      fetched,
      stored,
      errors: 1,
      errorCode: error instanceof GraphError ? error.code : 'graph_sync_failed',
      errorMessage: message,
    })
    throw error
  }
}
