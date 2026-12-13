import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDatabase, type AppDatabase } from '../../electron/main/db/database'
import { clients, emailOutbox } from '../../electron/main/db/schema'
import {
  approveBroadcast,
  broadcastProgress,
  cancelBroadcast,
  createBroadcast,
  freezeRecipients,
  listBroadcastRecipients,
  pauseBroadcast,
  previewAudience,
  runBroadcastBatch,
  startBroadcast,
} from '../../electron/main/email/broadcast'
import { VaultService } from '../../electron/main/vault/service'

// As tabelas ainda não estão no schema central deste checkout; o DDL espelha
// o plano (§4.7) e é idempotente caso a migration chegue depois.
const BROADCAST_DDL = `
CREATE TABLE IF NOT EXISTS broadcasts (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','email','both')),
  template_key TEXT,
  subject TEXT,
  body TEXT NOT NULL,
  media_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','pending_approval','scheduled','running','paused','completed','cancelled'
  )),
  scheduled_at TEXT,
  approved_at TEXT,
  approved_by TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id TEXT PRIMARY KEY NOT NULL,
  broadcast_id TEXT NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  channel_id TEXT,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp','email')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending','sending','sent','failed','skipped_opted_out','skipped_no_channel','skipped_unverified'
  )),
  message_id TEXT,
  error_code TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS broadcast_recipients_broadcast_idx
  ON broadcast_recipients(broadcast_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS broadcast_recipients_unique
  ON broadcast_recipients(broadcast_id, client_id, provider);
`

function setup() {
  const context = createDatabase(':memory:')
  context.sqlite.exec(BROADCAST_DDL)
  const vault = new VaultService(Buffer.alloc(32, 7))
  return { ...context, vault }
}

let clientSeq = 0

function addClient(
  db: AppDatabase,
  input: { email?: string | null; phone?: string | null; status?: 'active' | 'archived' } = {},
): string {
  clientSeq += 1
  const id = randomUUID()
  const now = '2026-01-01T00:00:00.000Z'
  db.insert(clients)
    .values({
      id,
      type: 'PJ',
      name: `Cliente ${clientSeq}`,
      document: `doc-${clientSeq}-${id.slice(0, 8)}`,
      email: input.email ?? null,
      phone: input.phone ?? null,
      tags: [],
      status: input.status ?? 'active',
      createdAt: now,
      updatedAt: now,
    })
    .run()
  return id
}

function outboxCount(db: AppDatabase): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(emailOutbox)
      .get()?.n ?? 0
  )
}

describe('comunicados — público', () => {
  it('conta só clientes ativos e com endereço válido', () => {
    const { db, close } = setup()
    try {
      addClient(db, { email: 'ativo@exemplo.com' })
      addClient(db, { email: 'sem-arroba', phone: '85 99999-8888' })
      addClient(db, { email: 'arquivado@exemplo.com', phone: '85999997777', status: 'archived' })
      addClient(db, { phone: '1234' })
      addClient(db, {})

      expect(previewAudience(db, 'email')).toEqual({ total: 1, email: 1, whatsapp: 1 })
      expect(previewAudience(db, 'whatsapp')).toEqual({ total: 1, email: 1, whatsapp: 1 })
      // "both" conta a união de quem tem ao menos um canal válido.
      expect(previewAudience(db, 'both')).toEqual({ total: 2, email: 1, whatsapp: 1 })
    } finally {
      close()
    }
  })
})

describe('comunicados — congelamento', () => {
  it('é idempotente e deduplica por (comunicado, cliente, provedor)', () => {
    const { db, close } = setup()
    try {
      addClient(db, { email: 'a@exemplo.com' })
      addClient(db, { email: 'b@exemplo.com' })
      addClient(db, {})
      const broadcast = createBroadcast(db, {
        title: 'Aviso',
        channel: 'email',
        body: 'Conteúdo',
      })

      const first = freezeRecipients(db, broadcast.id)
      expect(first).toEqual({ created: 3, total: 3, skippedNoChannel: 1 })

      const second = freezeRecipients(db, broadcast.id)
      expect(second).toEqual({ created: 0, total: 3, skippedNoChannel: 1 })

      const rows = listBroadcastRecipients(db, broadcast.id)
      expect(rows).toHaveLength(3)
      expect(new Set(rows.map((row) => `${row.clientId}:${row.provider}`)).size).toBe(3)

      const both = createBroadcast(db, {
        title: 'Dois canais',
        channel: 'both',
        body: 'Conteúdo',
      })
      expect(freezeRecipients(db, both.id)).toEqual({
        created: 6,
        total: 6,
        skippedNoChannel: 4,
      })
      expect(freezeRecipients(db, both.id).created).toBe(0)
      expect(listBroadcastRecipients(db, both.id)).toHaveLength(6)
    } finally {
      close()
    }
  })
})

describe('comunicados — aprovação e início', () => {
  it('só aprova com destinatário elegível e só inicia aprovado', () => {
    const { db, close } = setup()
    try {
      addClient(db, {})
      const semDestinatarios = createBroadcast(db, {
        title: 'Sem destinatários',
        channel: 'email',
        body: 'Conteúdo',
      })
      freezeRecipients(db, semDestinatarios.id)
      expect(() => approveBroadcast(db, semDestinatarios.id, 'usuario-1')).toThrowError(
        /destinatários elegíveis/,
      )

      addClient(db, { email: 'ok@exemplo.com' })
      const ok = createBroadcast(db, { title: 'Ok', channel: 'email', body: 'Conteúdo' })
      expect(() => startBroadcast(db, ok.id)).toThrowError(/aprovado/)
      freezeRecipients(db, ok.id)

      const approved = approveBroadcast(db, ok.id, 'usuario-1')
      expect(approved.status).toBe('pending_approval')
      expect(approved.approvedBy).toBe('usuario-1')
      expect(approved.approvedAt).toBeTruthy()

      const started = startBroadcast(db, ok.id)
      expect(started.status).toBe('running')
      expect(started.startedAt).toBeTruthy()

      expect(pauseBroadcast(db, ok.id).status).toBe('paused')
      expect(startBroadcast(db, ok.id).status).toBe('running')
      expect(cancelBroadcast(db, ok.id).status).toBe('cancelled')
    } finally {
      close()
    }
  })
})

describe('comunicados — execução em lotes', () => {
  it('enfileira N, marca destinatários e não duplica na segunda execução', () => {
    const { db, close, vault } = setup()
    try {
      addClient(db, { email: 'a@exemplo.com' })
      addClient(db, { email: 'b@exemplo.com' })
      addClient(db, { email: 'c@exemplo.com' })
      const broadcast = createBroadcast(db, {
        title: 'Comunicado',
        channel: 'email',
        subject: 'Assunto do comunicado',
        body: 'Conteúdo',
      })
      freezeRecipients(db, broadcast.id)
      approveBroadcast(db, broadcast.id, 'usuario-1')
      startBroadcast(db, broadcast.id)

      const first = runBroadcastBatch({ db, vault, broadcastId: broadcast.id, limit: 2 })
      expect(first).toEqual({
        processed: 2,
        sent: 2,
        failed: 0,
        skipped: 0,
        remaining: 1,
        completed: false,
      })
      expect(outboxCount(db)).toBe(2)

      const second = runBroadcastBatch({ db, vault, broadcastId: broadcast.id })
      expect(second).toMatchObject({ processed: 1, sent: 1, remaining: 0, completed: true })
      expect(outboxCount(db)).toBe(3)

      const keys = db.select({ key: emailOutbox.idempotencyKey }).from(emailOutbox).all()
      expect(new Set(keys.map((row) => row.key)).size).toBe(3)
      expect(broadcastProgress(db, broadcast.id).sent).toBe(3)
    } finally {
      close()
    }
  })

  it('não envia WhatsApp: marca skipped_no_channel com whatsapp_pending', () => {
    const { db, close, vault } = setup()
    try {
      addClient(db, { phone: '85 99999-8888' })
      const broadcast = createBroadcast(db, {
        title: 'WhatsApp',
        channel: 'whatsapp',
        body: 'Conteúdo',
      })
      freezeRecipients(db, broadcast.id)
      approveBroadcast(db, broadcast.id, 'usuario-1')
      startBroadcast(db, broadcast.id)

      const result = runBroadcastBatch({ db, vault, broadcastId: broadcast.id })
      expect(result).toMatchObject({ processed: 1, sent: 0, skipped: 1, completed: true })
      expect(outboxCount(db)).toBe(0)

      const recipients = listBroadcastRecipients(db, broadcast.id)
      expect(recipients).toHaveLength(1)
      expect(recipients[0]?.status).toBe('skipped_no_channel')
      expect(recipients[0]?.errorCode).toBe('whatsapp_pending')
      expect(recipients[0]?.sentAt).toBeNull()
    } finally {
      close()
    }
  })
})

describe('comunicados — progresso', () => {
  it('bate com os status dos destinatários', () => {
    const { db, close, vault } = setup()
    try {
      addClient(db, { email: 'a@exemplo.com' })
      addClient(db, { email: 'b@exemplo.com' })
      addClient(db, { phone: '85999998888' })
      const broadcast = createBroadcast(db, {
        title: 'Progresso',
        channel: 'both',
        body: 'Conteúdo',
      })
      freezeRecipients(db, broadcast.id)

      let progress = broadcastProgress(db, broadcast.id)
      expect(progress).toMatchObject({ total: 6, pending: 3, sent: 0, failed: 0, skipped: 3 })
      expect(progress.byStatus.skipped_no_channel).toBe(3)

      approveBroadcast(db, broadcast.id, 'usuario-1')
      startBroadcast(db, broadcast.id)
      runBroadcastBatch({ db, vault, broadcastId: broadcast.id, limit: 10 })

      progress = broadcastProgress(db, broadcast.id)
      expect(progress).toMatchObject({ total: 6, pending: 0, sent: 2, failed: 0, skipped: 4 })
      expect(progress.byStatus.skipped_no_channel).toBe(4)
    } finally {
      close()
    }
  })
})
