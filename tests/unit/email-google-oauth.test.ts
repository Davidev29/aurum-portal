import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createEmailContainer } from '../../electron/main/email/container'
import { readEmailSecret } from '../../electron/main/email/credentials'
import { listEmailAccounts } from '../../electron/main/email/repository'
import { VaultService } from '../../electron/main/vault/service'
import { getSettings as readSettings } from '../../electron/main/db/seed'

function setup() {
  const savedEnv = {
    id: process.env.AURUMBIT_GOOGLE_CLIENT_ID,
    secret: process.env.AURUMBIT_GOOGLE_CLIENT_SECRET,
  }
  delete process.env.AURUMBIT_GOOGLE_CLIENT_ID
  delete process.env.AURUMBIT_GOOGLE_CLIENT_SECRET
  const { db, close: closeDb } = createDatabase(':memory:')
  const close = () => {
    closeDb()
    if (savedEnv.id !== undefined) process.env.AURUMBIT_GOOGLE_CLIENT_ID = savedEnv.id
    if (savedEnv.secret !== undefined) process.env.AURUMBIT_GOOGLE_CLIENT_SECRET = savedEnv.secret
  }
  const vault = new VaultService(Buffer.alloc(32, 11))
  const container = createEmailContainer({
    db,
    vault,
    getSettings: () => readSettings(db),
    autoProcess: false,
    googleAuthRunner: async (input) => {
      expect(input.clientId).toBeTruthy()
      return {
        accessToken: 'access-token-google',
        refreshToken: 'refresh-token-google',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        scopes: ['https://mail.google.com/'],
        email: 'Financeiro@Escritorio.com.br',
        emailVerified: true,
      }
    },
  })
  return { db, close, vault, container }
}

describe('e-mail — login Google (OAuth2) no container', () => {
  it('configura client e guarda o segredo só no cofre', () => {
    const { db, close, container } = setup()
    try {
      expect(container.googleOAuthStatus().configured).toBe(false)
      const status = container.setGoogleOAuthConfig({
        clientId: 'client-id-teste',
        clientSecret: 'segredo-do-cliente',
      })
      expect(status).toEqual({
        configured: true,
        clientIdConfigured: true,
        secretConfigured: true,
        clientIdSource: 'settings',
      })
      // O segredo NÃO vai para email_credentials (kind/FK de contas): fica
      // selado na linha própria de settings e não volta para o renderer.
      expect(listEmailAccounts(db)).toHaveLength(0)
      expect(status.configured).toBe(true)
    } finally {
      close()
    }
  })

  it('cria a conta Google com tokens selados e reconexão reaproveita a conta', async () => {
    const { db, close, vault, container } = setup()
    try {
      container.setGoogleOAuthConfig({
        clientId: 'client-id-teste',
        clientSecret: 'segredo-do-cliente',
      })
      const account = await container.startGoogleOAuth({})
      expect(account.provider).toBe('google')
      expect(account.authKind).toBe('oauth2')
      expect(account.emailAddress).toBe('financeiro@escritorio.com.br')
      expect(account.label).toBe('Financeiro')
      expect(readEmailSecret(db, vault, account.id, 'access_token')).toBe('access-token-google')
      expect(readEmailSecret(db, vault, account.id, 'refresh_token')).toBe('refresh-token-google')

      const again = await container.startGoogleOAuth({})
      expect(again.id).toBe(account.id)
      expect(listEmailAccounts(db)).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('sem configuração, o início falha com código orientativo e não abre fluxo', async () => {
    const { close, container } = setup()
    try {
      await expect(container.startGoogleOAuth({})).rejects.toMatchObject({
        message: expect.stringContaining('não está configurado'),
      })
    } finally {
      close()
    }
  })

  it('só o Client ID já habilita o login (cliente Desktop PKCE) e o segredo pode ser removido', () => {
    const { close, container } = setup()
    try {
      // Regressão do "Entrar com Google não faz nada": exigir segredo
      // redirecionava um fluxo PKCE válido para as Configurações.
      const status = container.setGoogleOAuthConfig({ clientId: 'client-id-teste' })
      expect(status).toEqual({
        configured: true,
        clientIdConfigured: true,
        secretConfigured: false,
        clientIdSource: 'settings',
      })
      container.setGoogleOAuthConfig({
        clientId: 'client-id-teste',
        clientSecret: 'segredo-do-cliente',
      })
      expect(container.googleOAuthStatus().secretConfigured).toBe(true)
      // '' apaga o segredo antigo ao trocar/rotacionar o Client ID.
      const cleared = container.setGoogleOAuthConfig({
        clientId: 'client-id-teste',
        clientSecret: '',
      })
      expect(cleared.secretConfigured).toBe(false)
      expect(cleared.configured).toBe(true)
    } finally {
      close()
    }
  })

  it('recusa criar conta quando o Google não confirma o e-mail verificado', async () => {
    const { db, close, container } = setup()
    try {
      container.setGoogleOAuthConfig({ clientId: 'client-id-teste' })
      const unverified = createEmailContainer({
        db,
        vault: new VaultService(Buffer.alloc(32, 11)),
        getSettings: () => readSettings(db),
        autoProcess: false,
        googleAuthRunner: async () => ({
          accessToken: 'token',
          refreshToken: 'refresh',
          expiresAt: null,
          scopes: ['https://mail.google.com/'],
          email: undefined,
          emailVerified: false,
        }),
      })
      await expect(unverified.startGoogleOAuth({})).rejects.toMatchObject({
        message: expect.stringContaining('não confirmou um e-mail verificado'),
      })
      expect(listEmailAccounts(db)).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('recusa quando o consentimento não concedeu o escopo do Gmail', async () => {
    const { db, close, container } = setup()
    try {
      container.setGoogleOAuthConfig({ clientId: 'client-id-teste' })
      const noScope = createEmailContainer({
        db,
        vault: new VaultService(Buffer.alloc(32, 11)),
        getSettings: () => readSettings(db),
        autoProcess: false,
        googleAuthRunner: async () => ({
          accessToken: 'token',
          refreshToken: 'refresh',
          expiresAt: null,
          scopes: ['openid', 'email'],
          email: 'financeiro@escritorio.com.br',
          emailVerified: true,
        }),
      })
      await expect(noScope.startGoogleOAuth({})).rejects.toMatchObject({
        message: expect.stringContaining('acesso ao Gmail'),
      })
      expect(listEmailAccounts(db)).toHaveLength(0)
    } finally {
      close()
    }
  })
})
