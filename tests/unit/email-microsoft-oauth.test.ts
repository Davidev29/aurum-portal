import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createEmailContainer } from '../../electron/main/email/container'
import { readEmailSecret, saveEmailSecret } from '../../electron/main/email/credentials'
import {
  createEmailAccount,
  getEmailOutbox,
  listEmailAccounts,
} from '../../electron/main/email/repository'
import { enqueueEmail, processEmailOutbox } from '../../electron/main/email/outbox'
import { VaultService } from '../../electron/main/vault/service'
import { getSettings as readSettings } from '../../electron/main/db/seed'

function setup() {
  const savedEnv = {
    id: process.env.AURUMBIT_MICROSOFT_CLIENT_ID,
    secret: process.env.AURUMBIT_MICROSOFT_CLIENT_SECRET,
  }
  delete process.env.AURUMBIT_MICROSOFT_CLIENT_ID
  delete process.env.AURUMBIT_MICROSOFT_CLIENT_SECRET
  const { db, close: closeDb } = createDatabase(':memory:')
  const close = () => {
    closeDb()
    if (savedEnv.id !== undefined) process.env.AURUMBIT_MICROSOFT_CLIENT_ID = savedEnv.id
    if (savedEnv.secret !== undefined)
      process.env.AURUMBIT_MICROSOFT_CLIENT_SECRET = savedEnv.secret
  }
  const vault = new VaultService(Buffer.alloc(32, 23))
  const container = createEmailContainer({
    db,
    vault,
    getSettings: () => readSettings(db),
    autoProcess: false,
    microsoftAuthRunner: async (input) => {
      expect(input.clientId).toBeTruthy()
      return {
        accessToken: 'graph-access-token',
        refreshToken: 'graph-refresh-token',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        scopes: ['Mail.Read', 'Mail.Send', 'offline_access', 'openid', 'profile', 'email'],
        email: 'Contato@Empresa.com',
        emailVerified: true,
      }
    },
  })
  return { db, close, vault, container }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('e-mail — login Microsoft (OAuth2/Graph) no container', () => {
  it('só o Client ID já configura o login e o segredo pode ser removido', () => {
    const { close, container } = setup()
    try {
      expect(container.microsoftOAuthStatus().configured).toBe(false)
      const status = container.setMicrosoftOAuthConfig({ clientId: 'ms-client-id' })
      expect(status).toEqual({
        configured: true,
        clientIdConfigured: true,
        secretConfigured: false,
        clientIdSource: 'settings',
      })
      container.setMicrosoftOAuthConfig({ clientId: 'ms-client-id', clientSecret: 'segredo' })
      expect(container.microsoftOAuthStatus().secretConfigured).toBe(true)
      expect(
        container.setMicrosoftOAuthConfig({ clientId: 'ms-client-id', clientSecret: '' })
          .secretConfigured,
      ).toBe(false)
    } finally {
      close()
    }
  })

  it('cria conta Microsoft com transporte Graph e tokens selados; reconexão reaproveita', async () => {
    const { db, close, vault, container } = setup()
    try {
      container.setMicrosoftOAuthConfig({ clientId: 'ms-client-id' })
      const account = await container.startMicrosoftOAuth({})
      expect(account.provider).toBe('microsoft')
      expect(account.authKind).toBe('oauth2')
      expect(account.transport).toBe('microsoft_graph')
      expect(account.emailAddress).toBe('contato@empresa.com')
      expect(readEmailSecret(db, vault, account.id, 'access_token')).toBe('graph-access-token')
      expect(readEmailSecret(db, vault, account.id, 'refresh_token')).toBe('graph-refresh-token')

      const again = await container.startMicrosoftOAuth({})
      expect(again.id).toBe(account.id)
      expect(listEmailAccounts(db)).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('recusa consentimento sem Mail.Read/Mail.Send', async () => {
    const { db, close } = setup()
    try {
      const vault = new VaultService(Buffer.alloc(32, 23))
      const container = createEmailContainer({
        db,
        vault,
        getSettings: () => readSettings(db),
        autoProcess: false,
        microsoftAuthRunner: async () => ({
          accessToken: 'token',
          refreshToken: 'refresh',
          expiresAt: null,
          scopes: ['openid', 'email'],
          email: 'contato@empresa.com',
          emailVerified: true,
        }),
      })
      container.setMicrosoftOAuthConfig({ clientId: 'ms-client-id' })
      await expect(container.startMicrosoftOAuth({})).rejects.toMatchObject({
        message: expect.stringContaining('Microsoft Graph'),
      })
      expect(listEmailAccounts(db)).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('testa a conta Graph chamando o delta da INBOX', async () => {
    const { db, close, vault, container } = setup()
    try {
      container.setMicrosoftOAuthConfig({ clientId: 'ms-client-id' })
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'microsoft',
        emailAddress: 'contato@empresa.com',
        authKind: 'oauth2',
        transport: 'microsoft_graph',
      })
      saveEmailSecret(
        db,
        vault,
        account.id,
        'access_token',
        'graph-token',
        new Date(Date.now() + 3_600_000).toISOString(),
      )
      const fetchMock = vi.fn(
        async (_url: string | URL, _init?: RequestInit) =>
          new Response(
            JSON.stringify({
              value: [],
              '@odata.deltaLink':
                'https://graph.microsoft.com/v1.0/me/messages/delta?$deltatoken=1',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      )
      vi.stubGlobal('fetch', fetchMock)
      const result = await container.testAccount(account.id)
      expect(result.ok).toBe(true)
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/me/mailFolders/inbox/messages/delta')
    } finally {
      close()
    }
  })

  it('reconcilia transporte ao trocar OAuth2 por senha e apaga tokens órfãos', () => {
    const { db, close, vault, container } = setup()
    try {
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'microsoft',
        emailAddress: 'contato@empresa.com',
        authKind: 'oauth2',
        transport: 'microsoft_graph',
      })
      saveEmailSecret(db, vault, account.id, 'access_token', 'token-graph')
      saveEmailSecret(db, vault, account.id, 'refresh_token', 'refresh-graph')

      const updated = container.updateAccount({
        id: account.id,
        authKind: 'password',
        password: 'senha-nova',
      })
      expect(updated.transport).toBe('smtp_imap')
      expect(readEmailSecret(db, vault, account.id, 'access_token')).toBeNull()
      expect(readEmailSecret(db, vault, account.id, 'refresh_token')).toBeNull()
      expect(readEmailSecret(db, vault, account.id, 'password')).toBe('senha-nova')
    } finally {
      close()
    }
  })
})

describe('e-mail — outbox envia pelo Microsoft Graph', () => {
  it('usa o sendMail do Graph para conta microsoft_graph', async () => {
    const { db, close, vault } = setup()
    try {
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'microsoft',
        emailAddress: 'contato@empresa.com',
        authKind: 'oauth2',
        transport: 'microsoft_graph',
      })
      const item = enqueueEmail(db, vault, {
        accountId: account.id,
        to: [{ name: null, address: 'cliente@exemplo.com' }],
        subject: 'Documentos',
        body: 'Segue o documento.',
        idempotencyKey: 'graph:1',
      })
      const fetchMock = vi.fn(
        async (_url: string | URL, _init?: RequestInit) => new Response(null, { status: 202 }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const result = await processEmailOutbox({
        db,
        vault,
        getSettings: () => readSettings(db),
        accessTokenForAccount: async () => 'graph-token',
      })
      expect(result.sent).toBe(1)
      expect(getEmailOutbox(db, item.id)?.status).toBe('sent')
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/me/sendMail')
    } finally {
      close()
    }
  })

  it('trata 401 do Graph como reconexão terminal, não como erro SMTP', async () => {
    const { db, close, vault } = setup()
    try {
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'microsoft',
        emailAddress: 'contato@empresa.com',
        authKind: 'oauth2',
        transport: 'microsoft_graph',
      })
      const item = enqueueEmail(db, vault, {
        accountId: account.id,
        to: [{ name: null, address: 'cliente@exemplo.com' }],
        subject: 'Documentos',
        body: 'Segue o documento.',
        idempotencyKey: 'graph:401',
      })
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({ error: { code: 'InvalidAuthenticationToken', message: 'x' } }),
              { status: 401, headers: { 'Content-Type': 'application/json' } },
            ),
        ),
      )
      const result = await processEmailOutbox({
        db,
        vault,
        getSettings: () => readSettings(db),
        accessTokenForAccount: async () => 'token-expirado',
      })
      expect(result.failed).toBe(1)
      const row = getEmailOutbox(db, item.id)
      expect(row?.status).toBe('attention')
      expect(row?.lastErrorCode).toBe('oauth_reconnect_required')
    } finally {
      close()
    }
  })
})
