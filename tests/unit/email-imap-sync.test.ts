import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import {
  createEmailAccount,
  getEmailAccount,
  getEmailSyncState,
  startEmailSyncRun,
  updateEmailAccount,
  upsertEmailSyncState,
} from '../../electron/main/email/repository'
import { saveEmailSecret } from '../../electron/main/email/credentials'
import { createEmailContainer } from '../../electron/main/email/container'
import { getSettings as readSettings } from '../../electron/main/db/seed'
import {
  syncEmailAccount,
  verifyImapCredentials,
  type ImapClientLike,
  type ImapMailboxLike,
  type ImapMessageLike,
} from '../../electron/main/email/imap'
import { VaultService } from '../../electron/main/vault/service'
import { DEFAULT_SETTINGS } from '../../shared/settings'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { emailAttachments, emailMessages, emailSyncRuns } from '../../electron/main/db/schema'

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

function rawAttachmentEmail(uid: number): Buffer {
  return Buffer.from(
    [
      `From: Cliente <cliente${uid}@exemplo.com>`,
      'To: escritorio@exemplo.com',
      'Subject: Com anexo',
      `Message-ID: <att-${uid}@exemplo.com>`,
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
      '--BOUND--',
      '',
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
  fetchCalls: Array<{ range: string; uid: boolean }> = []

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
  async *fetch(
    range: string,
    _query?: { uid: boolean; source: boolean },
    options?: { uid: boolean },
  ): AsyncIterable<ImapMessageLike> {
    this.fetchCalls.push({ range, uid: options?.uid ?? true })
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

describe('e-mail — teste de credencial IMAP', () => {
  it('aprova quando conecta e lista pastas', async () => {
    const result = await verifyImapCredentials({
      host: 'imap.zoho.com',
      port: 993,
      secure: true,
      user: 'contato@escritorio.com.br',
      password: 'segredo',
      provider: 'zoho',
      clientFactory: () => new FakeImapClient(),
    })
    expect(result).toEqual({ ok: true })
  })

  it('explica o Zoho quando a autenticação IMAP é recusada', async () => {
    const failing = new FakeImapClient()
    failing.connect = async () => {
      const error = new Error('Authentication failed') as Error & {
        authenticationFailed?: boolean
      }
      error.authenticationFailed = true
      throw error
    }
    const result = await verifyImapCredentials({
      host: 'imap.zoho.com',
      port: 993,
      secure: true,
      user: 'contato@escritorio.com.br',
      password: 'segredo',
      provider: 'zoho',
      clientFactory: () => failing,
    })
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe('smtp_auth_failed')
    expect(result.stage).toBe('imap')
    expect(result.message).toContain('Acesso IMAP')
  })

  it('persiste o motivo da falha no histórico e orienta a conta', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const vault = new VaultService(Buffer.alloc(32, 7))
      const account = createEmailAccount(db, {
        label: 'Zoho',
        provider: 'zoho',
        emailAddress: 'contato@escritorio.com.br',
        authKind: 'password',
      })
      saveEmailSecret(db, vault, account.id, 'password', 'segredo')
      const failing = new FakeImapClient()
      failing.connect = async () => {
        throw new Error('Authentication failed')
      }
      await expect(
        syncEmailAccount({
          db,
          vault,
          account,
          settings: DEFAULT_SETTINGS,
          clientFactory: () => failing,
        }),
      ).rejects.toThrow()
      const run = db.select().from(emailSyncRuns).all()[0]
      expect(run?.errors).toBe(1)
      expect(run?.errorCode).toBe('smtp_auth_failed')
      expect(run?.errorMessage).toBeTruthy()
      const after = getEmailAccount(db, account.id)
      expect(after?.status).toBe('auth_error')
      expect(after?.lastError).toContain('Acesso IMAP')
    } finally {
      close()
    }
  })
})

describe('e-mail — guards de sincronização', () => {
  it('primeiro sync importa as últimas mensagens mesmo com UIDNEXT alto e UIDs esparsos', async () => {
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
      client.mailbox = { uidValidity: 1n, uidNext: 1050, exists: 2 }
      client.messages = [
        { uid: 1049, source: rawEmail(1049, 'oi') },
        { uid: 1050, source: rawEmail(1050, 'tchau') },
      ]
      const result = await syncEmailAccount({
        db,
        vault,
        account,
        settings: DEFAULT_SETTINGS,
        clientFactory: () => client,
      })
      expect(result.stored).toBe(2)
      // Janela inicial por sequência (não pela faixa de UID do cursor).
      expect(client.fetchCalls[0]).toEqual({ range: '1:*', uid: false })
      expect(getEmailSyncState(db, account.id, 'INBOX')?.uidNext).toBe(1051)
    } finally {
      close()
    }
  })

  it('reseta o cursor quando o estado está à frente do servidor', async () => {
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
      upsertEmailSyncState(db, {
        accountId: account.id,
        folder: 'INBOX',
        uidValidity: 1,
        uidNext: 1000,
      })
      const client = new FakeImapClient()
      client.mailbox = { uidValidity: 1n, uidNext: 10, exists: 2 }
      client.messages = [
        { uid: 9, source: rawEmail(9, 'a') },
        { uid: 10, source: rawEmail(10, 'b') },
      ]
      const result = await syncEmailAccount({
        db,
        vault,
        account,
        settings: DEFAULT_SETTINGS,
        clientFactory: () => client,
      })
      expect(result.stored).toBe(2)
      expect(client.fetchCalls[0]?.uid).toBe(false)
      expect(getEmailSyncState(db, account.id, 'INBOX')?.uidNext).toBe(11)
    } finally {
      close()
    }
  })

  it('anexo não gravável não derruba a importação da mensagem', async () => {
    const { db, close } = createDatabase(':memory:')
    const blocker = path.join(os.tmpdir(), `email-block-${Date.now()}`)
    await fs.writeFile(blocker, 'x')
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
      client.mailbox = { uidValidity: 2n, uidNext: 2, exists: 1 }
      client.messages = [{ uid: 1, source: rawAttachmentEmail(1) }]
      const result = await syncEmailAccount({
        db,
        vault,
        account,
        settings: DEFAULT_SETTINGS,
        clientFactory: () => client,
        // Um arquivo no lugar da pasta: mkdir do anexo falha com ENOTDIR.
        attachmentDir: blocker,
      })
      expect(result.stored).toBe(1)
      const attachment = db.select().from(emailAttachments).all()[0]
      expect(attachment?.scanStatus).toBe('blocked')
      expect(attachment?.blockedReason).toBe('storage_failed')
    } finally {
      await fs.rm(blocker, { force: true })
      close()
    }
  })

  it('fecha execuções órfãs na inicialização e não sobrepõe syncs simultâneos', async () => {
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
      // Execução aberta = crash anterior: precisa ser fechada no start().
      const orphan = startEmailSyncRun(db, account.id, 'INBOX')

      let connects = 0
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const client = new FakeImapClient()
      client.connect = async () => {
        connects += 1
        await gate
      }
      const container = createEmailContainer({
        db,
        vault,
        getSettings: () => readSettings(db),
        autoProcess: false,
        imapClientFactory: () => client,
      })
      container.start()
      container.stop()

      const first = container.runSyncNow()
      const second = container.runSyncNow()
      release()
      await Promise.all([first, second])
      // Single-flight: a segunda chamada reusa a primeira, não abre outro login.
      expect(connects).toBe(1)

      const run = db
        .select()
        .from(emailSyncRuns)
        .all()
        .find((row) => row.id === orphan)
      expect(run?.finishedAt).toBeTruthy()
      expect(run?.errorCode).toBe('sync_interrupted')
    } finally {
      close()
    }
  })

  it('conta "somente envio" não abre conexão IMAP', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const vault = new VaultService(Buffer.alloc(32, 7))
      const account = createEmailAccount(db, {
        label: 'Zoho',
        provider: 'zoho',
        emailAddress: 'contato@escritorio.com.br',
        authKind: 'password',
        receiveEnabled: false,
      })
      saveEmailSecret(db, vault, account.id, 'password', 'segredo')
      let connects = 0
      const client = new FakeImapClient()
      client.connect = async () => {
        connects += 1
      }
      const container = createEmailContainer({
        db,
        vault,
        getSettings: () => readSettings(db),
        autoProcess: false,
        imapClientFactory: () => client,
      })
      const result = await container.runSyncNow()
      expect(connects).toBe(0)
      expect(result.accounts).toBe(0)
    } finally {
      close()
    }
  })

  it('desligar o recebimento limpa o erro de IMAP e reflete na conta', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const vault = new VaultService(Buffer.alloc(32, 7))
      const container = createEmailContainer({
        db,
        vault,
        getSettings: () => readSettings(db),
        autoProcess: false,
      })
      const account = createEmailAccount(db, {
        label: 'Zoho',
        provider: 'zoho',
        emailAddress: 'contato@escritorio.com.br',
        authKind: 'password',
      })
      saveEmailSecret(db, vault, account.id, 'password', 'segredo')
      updateEmailAccount(db, account.id, {
        status: 'auth_error',
        lastError: 'O Zoho recusou o acesso IMAP.',
      })
      const updated = container.updateAccount({ id: account.id, receiveEnabled: false })
      expect(updated.receiveEnabled).toBe(false)
      expect(updated.status).toBe('disconnected')
      expect(updated.lastError).toBeNull()
    } finally {
      close()
    }
  })
})
