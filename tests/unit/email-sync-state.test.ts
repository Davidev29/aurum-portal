import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import {
  createEmailAccount,
  getEmailSyncState,
  upsertEmailSyncState,
} from '../../electron/main/email/repository'

describe('e-mail — estado de sincronização', () => {
  it('um sync IMAP não apaga o cursor deltaLink do Graph', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'microsoft',
        emailAddress: 'contato@escritorio.com.br',
        authKind: 'oauth2',
      })
      upsertEmailSyncState(db, {
        accountId: account.id,
        folder: 'INBOX',
        deltaLink: 'https://graph.microsoft.com/v1.0/me/messages/delta?$deltatoken=abc',
        graphFolderId: 'inbox-graph',
      })
      // Sync IMAP na mesma conta/pasta: não informa cursor do Graph.
      upsertEmailSyncState(db, {
        accountId: account.id,
        folder: 'INBOX',
        uidValidity: 123,
        uidNext: 10,
        lastSyncAt: new Date().toISOString(),
        lastError: null,
      })
      const state = getEmailSyncState(db, account.id, 'INBOX')
      expect(state?.uidNext).toBe(10)
      expect(state?.deltaLink).toContain('deltatoken=abc')
      expect(state?.graphFolderId).toBe('inbox-graph')
    } finally {
      close()
    }
  })

  it('o sync do Graph atualiza o deltaLink quando informado', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'microsoft',
        emailAddress: 'contato@escritorio.com.br',
        authKind: 'oauth2',
      })
      upsertEmailSyncState(db, { accountId: account.id, folder: 'INBOX', deltaLink: 'antigo' })
      upsertEmailSyncState(db, { accountId: account.id, folder: 'INBOX', deltaLink: 'novo' })
      expect(getEmailSyncState(db, account.id, 'INBOX')?.deltaLink).toBe('novo')
    } finally {
      close()
    }
  })
})
