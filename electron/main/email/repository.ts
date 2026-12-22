import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, isNull, like, lt, lte, or, sql } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import {
  emailAccounts,
  emailAttachments,
  emailCredentials,
  emailFolders,
  emailMessages,
  emailOutbox,
  emailSyncRuns,
  emailSyncState,
} from '../db/schema'
import { getProviderPreset, normalizeEmailAddress } from './providers'
import type { EmailAccountInput } from './types'

export type EmailAccountRow = typeof emailAccounts.$inferSelect
export type EmailMessageRow = typeof emailMessages.$inferSelect
export type EmailOutboxRow = typeof emailOutbox.$inferSelect
export type EmailSyncStateRow = typeof emailSyncState.$inferSelect
export type EmailFolderRow = typeof emailFolders.$inferSelect

const nowIso = (): string => new Date().toISOString()

// ---------------------------------------------------------------------------
// Contas
// ---------------------------------------------------------------------------

export function listEmailAccounts(db: AppDatabase): EmailAccountRow[] {
  return db
    .select()
    .from(emailAccounts)
    .orderBy(desc(emailAccounts.isDefault), emailAccounts.label)
    .all()
}

export function getEmailAccount(db: AppDatabase, id: string): EmailAccountRow | null {
  return db.select().from(emailAccounts).where(eq(emailAccounts.id, id)).get() ?? null
}

export function getDefaultEmailAccount(db: AppDatabase): EmailAccountRow | null {
  return db.select().from(emailAccounts).where(eq(emailAccounts.isDefault, true)).get() ?? null
}

export function createEmailAccount(db: AppDatabase, input: EmailAccountInput): EmailAccountRow {
  const now = nowIso()
  const id = randomUUID()
  const preset = getProviderPreset(input.provider)
  const total =
    db
      .select({ n: sql<number>`count(*)` })
      .from(emailAccounts)
      .get()?.n ?? 0
  const makeDefault = input.isDefault === true || total === 0
  db.transaction((tx) => {
    if (makeDefault) {
      tx.update(emailAccounts).set({ isDefault: false, updatedAt: now }).run()
    }
    tx.insert(emailAccounts)
      .values({
        id,
        label: input.label,
        provider: input.provider,
        emailAddress: normalizeEmailAddress(input.emailAddress),
        displayName: input.displayName ?? null,
        authKind: input.authKind,
        transport: input.transport ?? 'smtp_imap',
        smtpHost: input.smtpHost ?? preset.smtpHost,
        smtpPort: input.smtpPort ?? preset.smtpPort,
        smtpSecure: input.smtpSecure ?? preset.smtpSecure,
        imapHost: input.imapHost ?? preset.imapHost,
        imapPort: input.imapPort ?? preset.imapPort,
        imapSecure: input.imapSecure ?? preset.imapSecure,
        receiveEnabled: input.receiveEnabled ?? true,
        region: input.region ?? null,
        presetVersion: 1,
        status: 'disconnected',
        isDefault: makeDefault,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  })
  const row = getEmailAccount(db, id)
  if (!row) throw new Error('Conta de e-mail criada sem registro')
  return row
}

export function updateEmailAccount(
  db: AppDatabase,
  id: string,
  patch: Partial<EmailAccountInput> & {
    status?: EmailAccountRow['status']
    lastError?: string | null
    lastSyncAt?: string | null
  },
): EmailAccountRow {
  const current = getEmailAccount(db, id)
  if (!current) throw new Error('Conta de e-mail não encontrada')
  const now = nowIso()
  const set: Partial<typeof emailAccounts.$inferInsert> = { updatedAt: now }
  if (patch.label !== undefined) set.label = patch.label
  if (patch.provider !== undefined) set.provider = patch.provider
  if (patch.emailAddress !== undefined) set.emailAddress = normalizeEmailAddress(patch.emailAddress)
  if (patch.displayName !== undefined) set.displayName = patch.displayName
  if (patch.authKind !== undefined) set.authKind = patch.authKind
  if (patch.transport !== undefined) set.transport = patch.transport
  if (patch.smtpHost !== undefined) set.smtpHost = patch.smtpHost
  if (patch.smtpPort !== undefined) set.smtpPort = patch.smtpPort
  if (patch.smtpSecure !== undefined) set.smtpSecure = patch.smtpSecure
  if (patch.imapHost !== undefined) set.imapHost = patch.imapHost
  if (patch.imapPort !== undefined) set.imapPort = patch.imapPort
  if (patch.imapSecure !== undefined) set.imapSecure = patch.imapSecure
  if (patch.receiveEnabled !== undefined) set.receiveEnabled = patch.receiveEnabled
  if (patch.region !== undefined) set.region = patch.region
  if (patch.status !== undefined) set.status = patch.status
  if (patch.lastError !== undefined) set.lastError = patch.lastError
  db.transaction((tx) => {
    if (patch.isDefault === true) {
      tx.update(emailAccounts).set({ isDefault: false, updatedAt: now }).run()
      set.isDefault = true
    }
    tx.update(emailAccounts).set(set).where(eq(emailAccounts.id, id)).run()
  })
  const row = getEmailAccount(db, id)
  if (!row) throw new Error('Conta de e-mail desapareceu ao atualizar')
  return row
}

export function deleteEmailAccount(db: AppDatabase, id: string): void {
  const account = getEmailAccount(db, id)
  if (!account) return
  db.transaction((tx) => {
    tx.delete(emailAccounts).where(eq(emailAccounts.id, id)).run()
    if (account.isDefault) {
      const next = tx.select().from(emailAccounts).orderBy(emailAccounts.createdAt).get()
      if (next) {
        tx.update(emailAccounts)
          .set({ isDefault: true, updatedAt: nowIso() })
          .where(eq(emailAccounts.id, next.id))
          .run()
      }
    }
  })
}

export function setDefaultEmailAccount(db: AppDatabase, id: string): EmailAccountRow {
  const now = nowIso()
  db.transaction((tx) => {
    tx.update(emailAccounts).set({ isDefault: false, updatedAt: now }).run()
    tx.update(emailAccounts)
      .set({ isDefault: true, updatedAt: now })
      .where(eq(emailAccounts.id, id))
      .run()
  })
  const row = getEmailAccount(db, id)
  if (!row) throw new Error('Conta de e-mail não encontrada')
  return row
}

// ---------------------------------------------------------------------------
// Credenciais (só cifras)
// ---------------------------------------------------------------------------

export function upsertEmailCredential(
  db: AppDatabase,
  input: {
    accountId: string
    kind: 'password' | 'access_token' | 'refresh_token'
    secretEnc: string
    vaultRef: string
    expiresAt?: string | null
  },
): void {
  const now = nowIso()
  db.insert(emailCredentials)
    .values({
      accountId: input.accountId,
      kind: input.kind,
      secretEnc: input.secretEnc,
      vaultRef: input.vaultRef,
      expiresAt: input.expiresAt ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [emailCredentials.accountId, emailCredentials.kind],
      set: {
        secretEnc: input.secretEnc,
        vaultRef: input.vaultRef,
        expiresAt: input.expiresAt ?? null,
        updatedAt: now,
      },
    })
    .run()
}

export function getEmailCredential(
  db: AppDatabase,
  accountId: string,
  kind: 'password' | 'access_token' | 'refresh_token',
): { secretEnc: string; expiresAt: string | null } | null {
  const row = db
    .select({ secretEnc: emailCredentials.secretEnc, expiresAt: emailCredentials.expiresAt })
    .from(emailCredentials)
    .where(and(eq(emailCredentials.accountId, accountId), eq(emailCredentials.kind, kind)))
    .get()
  return row ?? null
}

export function deleteEmailCredentials(db: AppDatabase, accountId: string): void {
  db.delete(emailCredentials).where(eq(emailCredentials.accountId, accountId)).run()
}

/** Apaga só um tipo de segredo; trocar authKind não pode manter credencial morta. */
export function deleteEmailCredential(
  db: AppDatabase,
  accountId: string,
  kind: 'password' | 'access_token' | 'refresh_token',
): void {
  db.delete(emailCredentials)
    .where(and(eq(emailCredentials.accountId, accountId), eq(emailCredentials.kind, kind)))
    .run()
}

// ---------------------------------------------------------------------------
// Mensagens
// ---------------------------------------------------------------------------

/** Retorna true só quando a linha foi realmente inserida (dedupe por índice). */
export function insertEmailMessage(
  db: AppDatabase,
  input: typeof emailMessages.$inferInsert,
): boolean {
  const result = db.insert(emailMessages).values(input).onConflictDoNothing().run()
  return result.changes > 0
}

export interface EmailMessageFilter {
  accountId?: string
  folder?: string
  clientId?: string
  query?: string
  limit?: number
  before?: string
}

export function listEmailMessages(
  db: AppDatabase,
  filter: EmailMessageFilter = {},
): EmailMessageRow[] {
  const conditions = []
  if (filter.accountId) conditions.push(eq(emailMessages.accountId, filter.accountId))
  if (filter.folder) conditions.push(eq(emailMessages.folder, filter.folder))
  if (filter.clientId) conditions.push(eq(emailMessages.clientId, filter.clientId))
  if (filter.query) {
    const term = `%${filter.query.replace(/[%_]/g, '')}%`
    conditions.push(or(like(emailMessages.subject, term), like(emailMessages.snippet, term)))
  }
  if (filter.before) conditions.push(lte(emailMessages.sentAt, filter.before))
  return db
    .select()
    .from(emailMessages)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(emailMessages.sentAt), desc(emailMessages.createdAt))
    .limit(filter.limit ?? 50)
    .all()
}

export function getEmailMessage(db: AppDatabase, id: string): EmailMessageRow | null {
  return db.select().from(emailMessages).where(eq(emailMessages.id, id)).get() ?? null
}

export function insertEmailAttachment(
  db: AppDatabase,
  input: typeof emailAttachments.$inferInsert,
): void {
  db.insert(emailAttachments).values(input).onConflictDoNothing().run()
}

export function findEmailMessageByExternal(
  db: AppDatabase,
  accountId: string,
  messageId: string,
): EmailMessageRow | null {
  return (
    db
      .select()
      .from(emailMessages)
      .where(and(eq(emailMessages.accountId, accountId), eq(emailMessages.messageId, messageId)))
      .get() ?? null
  )
}

// ---------------------------------------------------------------------------
// Outbox
// ---------------------------------------------------------------------------

export function insertEmailOutbox(
  db: AppDatabase,
  input: typeof emailOutbox.$inferInsert,
): EmailOutboxRow {
  db.insert(emailOutbox).values(input).run()
  const row = getEmailOutbox(db, input.id as string)
  if (!row) throw new Error('Item da outbox criado sem registro')
  return row
}

export function getEmailOutbox(db: AppDatabase, id: string): EmailOutboxRow | null {
  return db.select().from(emailOutbox).where(eq(emailOutbox.id, id)).get() ?? null
}

export function listEmailOutbox(
  db: AppDatabase,
  filter: { status?: EmailOutboxRow['status']; limit?: number } = {},
): EmailOutboxRow[] {
  return db
    .select()
    .from(emailOutbox)
    .where(filter.status ? eq(emailOutbox.status, filter.status) : undefined)
    .orderBy(desc(emailOutbox.createdAt))
    .limit(filter.limit ?? 100)
    .all()
}

export function updateEmailOutbox(
  db: AppDatabase,
  id: string,
  patch: Partial<typeof emailOutbox.$inferInsert>,
): EmailOutboxRow {
  db.update(emailOutbox)
    .set({ ...patch, updatedAt: nowIso() })
    .where(eq(emailOutbox.id, id))
    .run()
  const row = getEmailOutbox(db, id)
  if (!row) throw new Error('Item da outbox não encontrado')
  return row
}

export function dueEmailOutbox(db: AppDatabase, now: string, limit = 10): EmailOutboxRow[] {
  return db
    .select()
    .from(emailOutbox)
    .where(
      and(
        inArray(emailOutbox.status, ['queued', 'failed']),
        or(isNull(emailOutbox.nextAttemptAt), lte(emailOutbox.nextAttemptAt, now)),
        or(isNull(emailOutbox.undoUntil), lte(emailOutbox.undoUntil, now)),
      ),
    )
    .orderBy(emailOutbox.createdAt)
    .limit(limit)
    .all()
}

/**
 * Aplica a retenção: apaga mensagens antigas (corpo/anexos por cascata) e itens
 * de outbox já finalizados. Nunca toca em auditoria nem em itens pendentes.
 */
export function purgeEmailRetention(
  db: AppDatabase,
  retentionDays: number,
  now: Date = new Date(),
): { messages: number; outbox: number } {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString()
  const messages = db.delete(emailMessages).where(lt(emailMessages.createdAt, cutoff)).run()
  const outbox = db
    .delete(emailOutbox)
    .where(
      and(
        inArray(emailOutbox.status, ['sent', 'failed', 'attention', 'cancelled']),
        lt(emailOutbox.createdAt, cutoff),
      ),
    )
    .run()
  return { messages: messages.changes, outbox: outbox.changes }
}

export function pendingEmailOutboxCount(db: AppDatabase): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(emailOutbox)
      .where(inArray(emailOutbox.status, ['queued', 'sending', 'failed']))
      .get()?.n ?? 0
  )
}

// ---------------------------------------------------------------------------
// Pastas / estado de sincronização
// ---------------------------------------------------------------------------

export function upsertEmailFolder(db: AppDatabase, input: typeof emailFolders.$inferInsert): void {
  db.insert(emailFolders)
    .values(input)
    .onConflictDoUpdate({
      target: [emailFolders.accountId, emailFolders.name],
      set: {
        delimiter: input.delimiter ?? null,
        specialUse: input.specialUse ?? null,
        // uidValidity ausente no chamador não pode apagar o valor conhecido.
        uidValidity:
          input.uidValidity !== undefined ? input.uidValidity : sql`${emailFolders.uidValidity}`,
        isSelectable: input.isSelectable ?? true,
      },
    })
    .run()
}

export function listEmailFolders(db: AppDatabase, accountId: string): EmailFolderRow[] {
  return db.select().from(emailFolders).where(eq(emailFolders.accountId, accountId)).all()
}

export function getEmailSyncState(
  db: AppDatabase,
  accountId: string,
  folder: string,
): EmailSyncStateRow | null {
  return (
    db
      .select()
      .from(emailSyncState)
      .where(and(eq(emailSyncState.accountId, accountId), eq(emailSyncState.folder, folder)))
      .get() ?? null
  )
}

export function upsertEmailSyncState(
  db: AppDatabase,
  input: typeof emailSyncState.$inferInsert,
): void {
  db.insert(emailSyncState)
    .values(input)
    .onConflictDoUpdate({
      target: [emailSyncState.accountId, emailSyncState.folder],
      set: {
        uidValidity: input.uidValidity ?? null,
        uidNext: input.uidNext ?? null,
        modseq: input.modseq ?? null,
        // Cursor do Graph não pode ser apagado por um sync IMAP na mesma
        // conta/pasta: quando o chamador não informa, preserva o valor atual.
        deltaLink:
          input.deltaLink !== undefined ? input.deltaLink : sql`${emailSyncState.deltaLink}`,
        deltaExpiresAt:
          input.deltaExpiresAt !== undefined
            ? input.deltaExpiresAt
            : sql`${emailSyncState.deltaExpiresAt}`,
        graphFolderId:
          input.graphFolderId !== undefined
            ? input.graphFolderId
            : sql`${emailSyncState.graphFolderId}`,
        lastSyncAt: input.lastSyncAt ?? null,
        lastError: input.lastError ?? null,
      },
    })
    .run()
}

// ---------------------------------------------------------------------------
// Execuções de sincronização (observabilidade)
// ---------------------------------------------------------------------------

export function startEmailSyncRun(db: AppDatabase, accountId: string, folder: string): string {
  const id = randomUUID()
  db.insert(emailSyncRuns).values({ id, accountId, folder, startedAt: nowIso() }).run()
  return id
}

/** Fecha execuções que ficaram abertas por crash/encerramento abrupto. */
export function closeStaleEmailSyncRuns(db: AppDatabase): number {
  const result = db
    .update(emailSyncRuns)
    .set({
      finishedAt: nowIso(),
      errors: 1,
      errorCode: 'sync_interrupted',
      errorMessage: 'Execução interrompida pelo encerramento do aplicativo',
    })
    .where(isNull(emailSyncRuns.finishedAt))
    .run()
  return result.changes
}

export function finishEmailSyncRun(
  db: AppDatabase,
  id: string,
  patch: {
    fetched?: number
    stored?: number
    errors?: number
    errorCode?: string | null
    errorMessage?: string | null
    latencyMs?: number | null
  },
): void {
  db.update(emailSyncRuns)
    .set({ finishedAt: nowIso(), ...patch })
    .where(eq(emailSyncRuns.id, id))
    .run()
}
