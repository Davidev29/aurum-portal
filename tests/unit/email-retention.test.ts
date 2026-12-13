import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createEmailAccount, purgeEmailRetention } from '../../electron/main/email/repository'
import { emailMessages, emailOutbox } from '../../electron/main/db/schema'

describe('e-mail — retenção', () => {
  it('apaga antigos e preserva recentes e pendentes', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const account = createEmailAccount(db, {
        label: 'Escritório',
        provider: 'zoho',
        emailAddress: 'contato@escritorio.com.br',
        authKind: 'app_password',
      })
      const old = '2025-01-01T00:00:00.000Z'
      const recent = '2026-12-01T00:00:00.000Z'
      db.insert(emailMessages)
        .values([
          {
            id: 'm-old',
            accountId: account.id,
            direction: 'in',
            fromJson: '[]',
            toJson: '[]',
            createdAt: old,
          },
          {
            id: 'm-new',
            accountId: account.id,
            direction: 'in',
            fromJson: '[]',
            toJson: '[]',
            createdAt: recent,
          },
        ])
        .run()
      db.insert(emailOutbox)
        .values([
          {
            id: 'o-old-sent',
            toJson: '[]',
            bodyEnc: 'x',
            idempotencyKey: 'a',
            status: 'sent',
            createdAt: old,
            updatedAt: old,
          },
          {
            id: 'o-old-queued',
            toJson: '[]',
            bodyEnc: 'x',
            idempotencyKey: 'b',
            status: 'queued',
            createdAt: old,
            updatedAt: old,
          },
        ])
        .run()

      const result = purgeEmailRetention(db, 30, new Date('2026-12-12T00:00:00.000Z'))
      expect(result.messages).toBe(1)
      expect(result.outbox).toBe(1)
      expect(
        db
          .select()
          .from(emailMessages)
          .all()
          .map((row) => row.id),
      ).toEqual(['m-new'])
      expect(
        db
          .select()
          .from(emailOutbox)
          .all()
          .map((row) => row.id),
      ).toEqual(['o-old-queued'])
    } finally {
      close()
    }
  })
})
