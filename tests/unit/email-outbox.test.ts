import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createEmailAccount, getEmailOutbox } from '../../electron/main/email/repository'
import { enqueueEmail, processEmailOutbox } from '../../electron/main/email/outbox'
import { saveEmailSecret } from '../../electron/main/email/credentials'
import { FakeEmailTransport } from '../../electron/main/email/transport'
import { VaultService } from '../../electron/main/vault/service'
import { DEFAULT_SETTINGS } from '../../shared/settings'

function setup() {
  const { db, close } = createDatabase(':memory:')
  const vault = new VaultService(Buffer.alloc(32, 7))
  const account = createEmailAccount(db, {
    label: 'Escritório',
    provider: 'zoho',
    emailAddress: 'contato@escritorio.com.br',
    authKind: 'app_password',
  })
  saveEmailSecret(db, vault, account.id, 'password', 'segredo-de-teste')
  const transport = new FakeEmailTransport()
  return { db, close, vault, account, transport }
}

describe('e-mail — outbox', () => {
  it('envia uma vez, grava a mensagem e é idempotente pela chave', async () => {
    const { db, close, vault, account, transport } = setup()
    try {
      const input = {
        accountId: account.id,
        to: [{ name: null, address: 'cliente@exemplo.com' }],
        subject: 'Documentos disponíveis',
        body: 'Olá! Seguem os documentos.',
        idempotencyKey: 'teste:1',
      }
      const item = enqueueEmail(db, vault, input)
      const again = enqueueEmail(db, vault, input)
      expect(again.id).toBe(item.id)

      const result = await processEmailOutbox({
        db,
        vault,
        getSettings: () => DEFAULT_SETTINGS,
        transportFactory: () => transport,
        now: () => new Date('2026-01-01T12:00:00.000Z'),
      })

      expect(result.sent).toBe(1)
      expect(transport.sent).toHaveLength(1)
      expect(transport.sent[0]?.subject).toBe('Documentos disponíveis')
      expect(getEmailOutbox(db, item.id)?.status).toBe('sent')
    } finally {
      close()
    }
  })

  it('falha de autenticação vai para attention sem reenvio cego', async () => {
    const { db, close, vault, account, transport } = setup()
    try {
      const item = enqueueEmail(db, vault, {
        accountId: account.id,
        to: [{ name: null, address: 'cliente@exemplo.com' }],
        subject: 'Teste',
        body: 'corpo',
        idempotencyKey: 'teste:falha',
      })
      transport.failNext = new Error('535 auth failed')
      const result = await processEmailOutbox({
        db,
        vault,
        getSettings: () => DEFAULT_SETTINGS,
        transportFactory: () => transport,
        now: () => new Date('2026-01-01T12:00:00.000Z'),
      })

      expect(result.failed).toBe(1)
      const row = getEmailOutbox(db, item.id)
      expect(row?.status).toBe('attention')
      expect(row?.lastErrorCode).toBe('smtp_auth_failed')
      expect(row?.attempts).toBe(1)
    } finally {
      close()
    }
  })

  it('respeita a janela de undo antes de enviar', async () => {
    const { db, close, vault, account, transport } = setup()
    try {
      enqueueEmail(db, vault, {
        accountId: account.id,
        to: [{ name: null, address: 'cliente@exemplo.com' }],
        subject: 'Com janela',
        body: 'corpo',
        idempotencyKey: 'teste:undo',
        undoSeconds: 60,
      })
      const result = await processEmailOutbox({
        db,
        vault,
        getSettings: () => DEFAULT_SETTINGS,
        transportFactory: () => transport,
        now: () => new Date('2026-01-01T12:00:00.000Z'),
      })
      expect(result.processed).toBe(0)
      expect(transport.sent).toHaveLength(0)
    } finally {
      close()
    }
  })
})
