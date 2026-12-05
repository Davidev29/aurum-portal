import { describe, expect, it } from 'vitest'
import BetterSqlite3 from 'better-sqlite3'
import { createDatabase } from '../../electron/main/db/database'
import { MIGRATIONS } from '../../electron/main/db/migrations'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createClientContact,
  deleteClientContact,
  listClientContacts,
  updateClientContact,
} from '../../electron/main/db/repositories/client-contacts'

describe('client contacts — CRUD', () => {
  it('cria, lista e atualiza contato com telefone fixo, WhatsApp e e-mail', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Empresa',
        document: '11222333000181',
      })
      const contact = createClientContact(db, client.id, {
        name: 'Maria Silva',
        phoneFixed: '(85) 3333-4444',
        mobile: '(85) 99999-8888',
        email: 'maria@empresa.com.br',
      })
      expect(contact.clientId).toBe(client.id)
      expect(contact.name).toBe('Maria Silva')

      const listed = listClientContacts(db, client.id)
      expect(listed).toHaveLength(1)
      expect(listed[0]?.mobile).toBe('(85) 99999-8888')

      const updated = updateClientContact(db, contact.id, { phoneFixed: '(85) 3333-0000' })
      expect(updated.phoneFixed).toBe('(85) 3333-0000')
      expect(updated.email).toBe('maria@empresa.com.br')

      deleteClientContact(db, contact.id)
      expect(listClientContacts(db, client.id)).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('rejeita contato sem nome e e-mail inválido', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PF',
        name: 'Fulano',
        document: '52998224725',
      })
      expect(() => createClientContact(db, client.id, { name: '  ' })).toThrow()
      expect(() =>
        createClientContact(db, client.id, { name: 'Contato', email: 'invalido' }),
      ).toThrow()
    } finally {
      close()
    }
  })

  it('migração 29 cria tabela client_contacts', () => {
    const sqlite = new BetterSqlite3(':memory:')
    try {
      const v1 = MIGRATIONS.find((m) => m.version === 1)?.sql ?? ''
      const v29 = MIGRATIONS.find((m) => m.version === 29)?.sql ?? ''
      expect(v29).toContain('CREATE TABLE IF NOT EXISTS client_contacts')
      sqlite.exec(v1)
      sqlite.exec(v29)
      const table = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='client_contacts'")
        .get()
      expect(table).toBeTruthy()
    } finally {
      sqlite.close()
    }
  })
})
