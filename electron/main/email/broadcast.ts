/**
 * Motor de comunicados (broadcast) do módulo de comunicação.
 *
 * Fluxo: `draft` → congelar destinatários → aprovação → `running` → lotes.
 * O envio real de e-mail passa pela outbox (`enqueueEmail`); WhatsApp ainda
 * não tem API oficial implementada e é marcado como `skipped_no_channel`
 * com erro `whatsapp_pending` (nada é enviado).
 *
 * As tabelas `broadcasts`/`broadcast_recipients` vivem no schema central
 * (`electron/main/db/schema.ts`, Migration 45).
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq, sql } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import { broadcastRecipients, broadcasts, clients } from '../db/schema'
import { AppError } from '../errors'
import type { VaultService } from '../vault/service'
import { enqueueEmail } from './outbox'
import { isEmailAddress, isWhatsAppNumber } from './providers'

export type BroadcastRow = typeof broadcasts.$inferSelect
export type BroadcastRecipientRow = typeof broadcastRecipients.$inferSelect
export type BroadcastChannel = BroadcastRow['channel']
export type BroadcastStatus = BroadcastRow['status']
export type RecipientProvider = BroadcastRecipientRow['provider']
export type RecipientStatus = BroadcastRecipientRow['status']

const nowIso = (): string => new Date().toISOString()

function requireBroadcast(db: AppDatabase, broadcastId: string): BroadcastRow {
  const row = db.select().from(broadcasts).where(eq(broadcasts.id, broadcastId)).get()
  if (!row) throw new AppError('NOT_FOUND', 'Comunicado não encontrado')
  return row
}

// ---------------------------------------------------------------------------
// Público
// ---------------------------------------------------------------------------

export interface AudiencePreview {
  total: number
  email: number
  whatsapp: number
}

/**
 * Contagens do público: apenas clientes ativos com endereço válido.
 * `total` depende do canal pedido; `email`/`whatsapp` são sempre informados.
 */
export function previewAudience(db: AppDatabase, channel: BroadcastChannel): AudiencePreview {
  const rows = db
    .select({ id: clients.id, email: clients.email, phone: clients.phone })
    .from(clients)
    .where(eq(clients.status, 'active'))
    .all()

  let email = 0
  let whatsapp = 0
  let either = 0
  for (const row of rows) {
    const hasEmail = isEmailAddress(row.email ?? '')
    const hasWhatsapp = isWhatsAppNumber(row.phone ?? '')
    if (hasEmail) email += 1
    if (hasWhatsapp) whatsapp += 1
    if (hasEmail || hasWhatsapp) either += 1
  }

  const total = channel === 'email' ? email : channel === 'whatsapp' ? whatsapp : either
  return { total, email, whatsapp }
}

// ---------------------------------------------------------------------------
// Ciclo de vida
// ---------------------------------------------------------------------------

export interface CreateBroadcastInput {
  title: string
  channel: BroadcastChannel
  body: string
  subject?: string | null
  templateKey?: string | null
  mediaId?: string | null
  scheduledAt?: string | null
  createdBy?: string | null
}

/** Cria o comunicado em `draft`; o público só é congelado depois. */
export function createBroadcast(db: AppDatabase, input: CreateBroadcastInput): BroadcastRow {
  const title = input.title.trim()
  const body = input.body.trim()
  if (!title) throw new AppError('VALIDATION', 'Informe o título do comunicado')
  if (!body) throw new AppError('VALIDATION', 'Informe o conteúdo do comunicado')

  const id = randomUUID()
  const now = nowIso()
  db.insert(broadcasts)
    .values({
      id,
      title,
      channel: input.channel,
      templateKey: input.templateKey ?? null,
      subject: input.subject?.trim() || null,
      body,
      mediaId: input.mediaId ?? null,
      status: 'draft',
      scheduledAt: input.scheduledAt ?? null,
      approvedAt: null,
      approvedBy: null,
      startedAt: null,
      finishedAt: null,
      createdAt: now,
      createdBy: input.createdBy ?? null,
      updatedAt: now,
    })
    .run()
  return requireBroadcast(db, id)
}

export function getBroadcast(db: AppDatabase, broadcastId: string): BroadcastRow | null {
  return db.select().from(broadcasts).where(eq(broadcasts.id, broadcastId)).get() ?? null
}

export function listBroadcasts(
  db: AppDatabase,
  filter: { status?: BroadcastStatus } = {},
): BroadcastRow[] {
  return db
    .select()
    .from(broadcasts)
    .where(filter.status ? eq(broadcasts.status, filter.status) : undefined)
    .orderBy(asc(broadcasts.createdAt))
    .all()
}

export function listBroadcastRecipients(
  db: AppDatabase,
  broadcastId: string,
  status?: RecipientStatus,
): BroadcastRecipientRow[] {
  const conditions = [eq(broadcastRecipients.broadcastId, broadcastId)]
  if (status) conditions.push(eq(broadcastRecipients.status, status))
  return db
    .select()
    .from(broadcastRecipients)
    .where(and(...conditions))
    .orderBy(asc(broadcastRecipients.createdAt), asc(broadcastRecipients.id))
    .all()
}

function countRecipients(
  db: AppDatabase,
  broadcastId: string,
): { total: number; skippedNoChannel: number } {
  const rows = db
    .select({ status: broadcastRecipients.status, n: sql<number>`count(*)` })
    .from(broadcastRecipients)
    .where(eq(broadcastRecipients.broadcastId, broadcastId))
    .groupBy(broadcastRecipients.status)
    .all()
  let total = 0
  let skippedNoChannel = 0
  for (const row of rows) {
    total += row.n
    if (row.status === 'skipped_no_channel') skippedNoChannel += row.n
  }
  return { total, skippedNoChannel }
}

export interface FreezeRecipientsResult {
  created: number
  total: number
  skippedNoChannel: number
}

/**
 * Congela o público em `broadcast_recipients`. Idempotente: o índice único
 * (broadcast, cliente, provedor) impede duplicatas. Cliente ativo sem o
 * endereço do canal entra como `skipped_no_channel` (visível, não silêncio).
 */
export function freezeRecipients(db: AppDatabase, broadcastId: string): FreezeRecipientsResult {
  const broadcast = requireBroadcast(db, broadcastId)
  if (broadcast.status === 'completed' || broadcast.status === 'cancelled') {
    throw new AppError('CONFLICT', 'Comunicado encerrado não pode ser congelado')
  }

  const existing = countRecipients(db, broadcastId)
  // Depois da aprovação o snapshot não muda mais; antes dela, completa lacunas.
  if (existing.total > 0 && broadcast.status !== 'draft') {
    return { created: 0, ...existing }
  }

  const providers: RecipientProvider[] =
    broadcast.channel === 'both' ? ['email', 'whatsapp'] : [broadcast.channel]
  const activeClients = db.select().from(clients).where(eq(clients.status, 'active')).all()
  const createdAt = nowIso()
  let created = 0

  db.transaction((tx) => {
    for (const client of activeClients) {
      for (const provider of providers) {
        const hasChannel =
          provider === 'email'
            ? isEmailAddress(client.email ?? '')
            : isWhatsAppNumber(client.phone ?? '')
        const result = tx
          .insert(broadcastRecipients)
          .values({
            id: randomUUID(),
            broadcastId,
            clientId: client.id,
            channelId: null,
            provider,
            status: hasChannel ? 'pending' : 'skipped_no_channel',
            errorCode: hasChannel ? null : provider === 'email' ? 'missing_email' : 'missing_phone',
            sentAt: null,
            createdAt,
          })
          .onConflictDoNothing()
          .run()
        created += result.changes
      }
    }
  })

  return { created, ...countRecipients(db, broadcastId) }
}

/** Aprova o comunicado; exige ao menos um destinatário elegível (pending). */
export function approveBroadcast(
  db: AppDatabase,
  broadcastId: string,
  actorId: string,
): BroadcastRow {
  const broadcast = requireBroadcast(db, broadcastId)
  if (broadcast.status === 'completed' || broadcast.status === 'cancelled') {
    throw new AppError('CONFLICT', 'Comunicado encerrado não pode ser aprovado')
  }
  if (broadcast.status === 'running' || broadcast.status === 'paused') {
    throw new AppError('CONFLICT', 'Comunicado em execução não pode ser reaprovado')
  }
  const eligible =
    db
      .select({ n: sql<number>`count(*)` })
      .from(broadcastRecipients)
      .where(
        and(
          eq(broadcastRecipients.broadcastId, broadcastId),
          eq(broadcastRecipients.status, 'pending'),
        ),
      )
      .get()?.n ?? 0
  if (eligible === 0) {
    throw new AppError('CONFLICT', 'O comunicado não tem destinatários elegíveis para aprovação')
  }

  const now = nowIso()
  db.update(broadcasts)
    .set({ status: 'pending_approval', approvedAt: now, approvedBy: actorId, updatedAt: now })
    .where(eq(broadcasts.id, broadcastId))
    .run()
  return requireBroadcast(db, broadcastId)
}

/** Inicia (ou retoma) a execução; exige aprovação e público congelado. */
export function startBroadcast(db: AppDatabase, broadcastId: string): BroadcastRow {
  const broadcast = requireBroadcast(db, broadcastId)
  if (broadcast.status === 'running') return broadcast
  if (broadcast.status === 'completed' || broadcast.status === 'cancelled') {
    throw new AppError('CONFLICT', 'Comunicado encerrado não pode ser iniciado')
  }
  if (!broadcast.approvedAt) {
    throw new AppError('CONFLICT', 'O comunicado precisa ser aprovado antes de iniciar')
  }
  if (countRecipients(db, broadcastId).total === 0) {
    throw new AppError('CONFLICT', 'Congele os destinatários antes de iniciar')
  }

  const now = nowIso()
  db.update(broadcasts)
    .set({ status: 'running', startedAt: broadcast.startedAt ?? now, updatedAt: now })
    .where(eq(broadcasts.id, broadcastId))
    .run()
  return requireBroadcast(db, broadcastId)
}

export function pauseBroadcast(db: AppDatabase, broadcastId: string): BroadcastRow {
  const broadcast = requireBroadcast(db, broadcastId)
  if (broadcast.status === 'paused') return broadcast
  if (broadcast.status !== 'running') {
    throw new AppError('CONFLICT', 'Só é possível pausar um comunicado em execução')
  }
  const now = nowIso()
  db.update(broadcasts)
    .set({ status: 'paused', updatedAt: now })
    .where(eq(broadcasts.id, broadcastId))
    .run()
  return requireBroadcast(db, broadcastId)
}

export function cancelBroadcast(db: AppDatabase, broadcastId: string): BroadcastRow {
  const broadcast = requireBroadcast(db, broadcastId)
  if (broadcast.status === 'cancelled') return broadcast
  if (broadcast.status === 'completed') {
    throw new AppError('CONFLICT', 'Comunicado concluído não pode ser cancelado')
  }
  const now = nowIso()
  db.update(broadcasts)
    .set({ status: 'cancelled', finishedAt: now, updatedAt: now })
    .where(eq(broadcasts.id, broadcastId))
    .run()
  return requireBroadcast(db, broadcastId)
}

// ---------------------------------------------------------------------------
// Execução em lotes
// ---------------------------------------------------------------------------

export interface RunBroadcastBatchInput {
  db: AppDatabase
  vault: VaultService
  broadcastId: string
  /** Máximo de destinatários processados nesta chamada (default 25). */
  limit?: number
}

export interface RunBroadcastBatchResult {
  processed: number
  sent: number
  failed: number
  skipped: number
  remaining: number
  completed: boolean
}

function updateRecipient(
  db: AppDatabase,
  recipientId: string,
  patch: Partial<typeof broadcastRecipients.$inferInsert>,
): void {
  db.update(broadcastRecipients).set(patch).where(eq(broadcastRecipients.id, recipientId)).run()
}

/**
 * Processa até `limit` destinatários pendentes. E-mail vai para a outbox via
 * `enqueueEmail` (idempotente por destinatário); WhatsApp não é enviado nesta
 * fase e vira `skipped_no_channel` com `whatsapp_pending`.
 */
export function runBroadcastBatch(input: RunBroadcastBatchInput): RunBroadcastBatchResult {
  const { db, vault, broadcastId } = input
  const broadcast = requireBroadcast(db, broadcastId)
  if (broadcast.status !== 'running') {
    throw new AppError('CONFLICT', 'O comunicado precisa estar em execução')
  }
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100)
  const pending = db
    .select()
    .from(broadcastRecipients)
    .where(
      and(
        eq(broadcastRecipients.broadcastId, broadcastId),
        eq(broadcastRecipients.status, 'pending'),
      ),
    )
    .orderBy(asc(broadcastRecipients.createdAt), asc(broadcastRecipients.id))
    .limit(limit)
    .all()

  const result: RunBroadcastBatchResult = {
    processed: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    remaining: 0,
    completed: false,
  }

  for (const recipient of pending) {
    result.processed += 1

    if (recipient.provider === 'whatsapp') {
      // Sem API oficial não há envio; o destinatário fica visível como pulado.
      updateRecipient(db, recipient.id, {
        status: 'skipped_no_channel',
        errorCode: 'whatsapp_pending',
      })
      result.skipped += 1
      continue
    }

    const client = db.select().from(clients).where(eq(clients.id, recipient.clientId)).get()
    const address = (client?.email ?? '').trim()
    if (!client || client.status !== 'active' || !isEmailAddress(address)) {
      updateRecipient(db, recipient.id, {
        status: 'skipped_no_channel',
        errorCode: !client
          ? 'client_missing'
          : client.status !== 'active'
            ? 'client_inactive'
            : 'missing_email',
      })
      result.skipped += 1
      continue
    }

    try {
      enqueueEmail(db, vault, {
        clientId: recipient.clientId,
        kind: 'broadcast',
        to: [{ name: client.name, address }],
        subject: broadcast.subject?.trim() || broadcast.title,
        body: broadcast.body,
        idempotencyKey: `broadcast:${broadcastId}:${recipient.id}`,
      })
      updateRecipient(db, recipient.id, {
        status: 'sent',
        errorCode: null,
        sentAt: nowIso(),
      })
      result.sent += 1
    } catch {
      updateRecipient(db, recipient.id, { status: 'failed', errorCode: 'enqueue_failed' })
      result.failed += 1
    }
  }

  const progress = broadcastProgress(db, broadcastId)
  result.remaining = progress.pending
  if (progress.pending === 0) {
    const now = nowIso()
    db.update(broadcasts)
      .set({ status: 'completed', finishedAt: now, updatedAt: now })
      .where(and(eq(broadcasts.id, broadcastId), eq(broadcasts.status, 'running')))
      .run()
    result.completed = true
  }
  return result
}

export interface BroadcastProgress {
  total: number
  pending: number
  sending: number
  sent: number
  failed: number
  skipped: number
  byStatus: Record<RecipientStatus, number>
}

/** Contagens por status dos destinatários de um comunicado. */
export function broadcastProgress(db: AppDatabase, broadcastId: string): BroadcastProgress {
  const byStatus: Record<RecipientStatus, number> = {
    pending: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    skipped_opted_out: 0,
    skipped_no_channel: 0,
    skipped_unverified: 0,
  }
  const rows = db
    .select({ status: broadcastRecipients.status, n: sql<number>`count(*)` })
    .from(broadcastRecipients)
    .where(eq(broadcastRecipients.broadcastId, broadcastId))
    .groupBy(broadcastRecipients.status)
    .all()

  let total = 0
  for (const row of rows) {
    byStatus[row.status] = row.n
    total += row.n
  }
  const skipped =
    byStatus.skipped_opted_out + byStatus.skipped_no_channel + byStatus.skipped_unverified
  return {
    total,
    pending: byStatus.pending,
    sending: byStatus.sending,
    sent: byStatus.sent,
    failed: byStatus.failed,
    skipped,
    byStatus,
  }
}
