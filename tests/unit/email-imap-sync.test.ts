import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createEmailAccount, getEmailSyncState } from '../../electron/main/email/repository'
import { saveEmailSecret } from '../../electron/main/email/credentials'
import {
  syncEmailAccount,
  type ImapClientLike,
  type ImapMailboxLike,
  type ImapMessageLike,
} from '../../electron/main/email/imap'
import { VaultService } from '../../electron/main/vault/service'
import { DEFAULT_SETTINGS } from '../../shared/settings'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { emailAttachments, emailMessages } from '../../electron/main/db/schema'

function rawEmail(uid: number, body: string): Buffer {
  return Buffer.from(
    [
      `From: Cliente ${uid} <cliente${uid}@exemplo.com>`,
      'To: escritorio@exemplo.com',
      `Subject: Resposta ${uid}`,
      `Message-ID: <msg-${uid}@exemplo.com>`,
      'Date: Wed, 01 Jan 2026 10:00:00 -0300',
      'Content-Type: text/plain; charset=utf-8',
      '',
      body,
    ].join('\r\n'),
    'utf8',
  )
}

class FakeImapClient implements ImapClientLike {
  mailbox = { uidValidity: 1n, uidNext: 3, exists: 2 }
  messages: ImapMessageLike[] = [
    { uid: 1, source: rawEmail(1, 'Sim, pode enviar.') },
    { uid: 2, source: rawEmail(2, 'Obrigado!') },
  ]

  async connect(): Promise<void> {}
  async list(): Promise<ImapMailboxLike[]> {
    return [
      { path: 'INBOX', delimiter: '/', specialUse: '\\Inbox', flags: new Set<string>() },
      {
        path: '[Gmail]/All Mail',
        delimiter: '/',
        specialUse: '\\All',
        flags: new Set<string>(['\\Noselect']),
      },
    ]
  }
  async getMailboxLock(): Promise<{ release(): void }> {
    return { release: () => undefined }
  }
  async *fetch(range: string): AsyncIterable<ImapMessageLike> {
    // Comportamento real do IMAP: "3:*" devolve a última mensagem mesmo com UID < 3.
    if (range.startsWith('3:')) {
      yield { uid: 2, source: rawEmail(2, 'Obrigado!') }
      return
    }
    for (const message of this.messages) yield message
  }
  async messageFlagsAdd(): Promise<boolean> {
    return true
  }
  async logout(): Promise<void> {}
}

describe('e-mail — sincronização IMAP', () => {
  it('importa, cifra e não duplica ao repetir o cursor', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const vault = new VaultService(Buffer.alloc(32, 7))
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'zoho',
        emailAddress: 'contato@escritorio.com.br',
        authKind: 'app_password',
      })
      saveEmailSecret(db, vault, account.id, 'password', 'segredo')
      const client = new FakeImapClient()

      const first = await syncEmailAccount({
        db,
        vault,
        account,
        settings: DEFAULT_SETTINGS,
        clientFactory: () => client,
      })
      expect(first.stored).toBe(2)
      expect(db.select().from(emailMessages).all()).toHaveLength(2)
      expect(getEmailSyncState(db, account.id, 'INBOX')?.uidNext).toBe(3)

      // O fake devolve a mensagem 2 em "3:*"; o guard de UID evita reprocessar.
      const second = await syncEmailAccount({
        db,
        vault,
        account,
        settings: DEFAULT_SETTINGS,
        clientFactory: () => client,
      })
      expect(second.stored).toBe(0)
      expect(db.select().from(emailMessages).all()).toHaveLength(2)
    } finally {
      close()
    }
  })

  it('grava anexos em quarentena e bloqueia tipos perigosos', async () => {
    const { db, close } = createDatabase(':memory:')
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'email-att-'))
    try {
      const raw = Buffer.from(
        [
          'From: Cliente <cliente@exemplo.com>',
          'To: escritorio@exemplo.com',
          'Subject: Com anexos',
          'Message-ID: <att-1@exemplo.com>',
          'Date: Wed, 01 Jan 2026 10:00:00 -0300',
          'MIME-Version: 1.0',
          'Content-Type: multipart/mixed; boundary="BOUND"',
          '',
          '--BOUND',
          'Content-Type: text/plain; charset=utf-8',
          '',
          'Segue anexo.',
          '--BOUND',
          'Content-Type: application/pdf; name="doc.pdf"',
          'Content-Disposition: attachment; filename="doc.pdf"',
          'Content-Transfer-Encoding: base64',
          '',
          'JVBERi0xLjQK',
          '--BOUND',
          'Content-Type: application/octet-stream; name="malware.exe"',
          'Content-Disposition: attachment; filename="malware.exe"',
          'Content-Transfer-Encoding: base64',
          '',
          'TVqQAAMAAAAEAAAA',
          '--BOUND--',
          '',
        ].join('\r\n'),
        'utf8',
      )
      class FakeAttachmentClient implements ImapClientLike {
        mailbox = { uidValidity: 2n, uidNext: 2, exists: 1 }
        async connect(): Promise<void> {}
        async list(): Promise<ImapMailboxLike[]> {
          return [
            { path: 'INBOX', delimiter: '/', specialUse: '\\Inbox', flags: new Set<string>() },
          ]
        }
        async getMailboxLock(): Promise<{ release(): void }> {
          return { release: () => undefined }
        }
        async *fetch(): AsyncIterable<ImapMessageLike> {
          yield { uid: 1, source: raw }
        }
        async messageFlagsAdd(): Promise<boolean> {
          return true
        }
        async logout(): Promise<void> {}
      }

      const vault = new VaultService(Buffer.alloc(32, 7))
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'zoho',
        emailAddress: 'contato@escritorio.com.br',
        authKind: 'app_password',
      })
      saveEmailSecret(db, vault, account.id, 'password', 'segredo')
      await syncEmailAccount({
        db,
        vault,
        account,
        settings: DEFAULT_SETTINGS,
        clientFactory: () => new FakeAttachmentClient(),
        attachmentDir: dir,
      })

      const rows = db.select().from(emailAttachments).all()
      expect(rows).toHaveLength(2)
      const pdf = rows.find((row) => row.filename === 'doc.pdf')
      const exe = rows.find((row) => row.filename === 'malware.exe')
      expect(pdf?.scanStatus).toBe('pending')
      expect(pdf?.storagePath).toBeTruthy()
      await expect(fs.stat(path.join(dir, pdf?.storagePath ?? ''))).resolves.toBeTruthy()
      expect(exe?.scanStatus).toBe('blocked')
      expect(exe?.blockedReason).toBe('dangerous_type')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
      close()
    }
  })
})
