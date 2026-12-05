import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { ClientContact, ClientContactInput } from '../../../../shared/types'
import { clientContactCreateSchema, clientContactUpdateSchema } from '../../../../shared/contracts'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { clientContacts, type ClientContactRow } from '../schema'
import { emptyToNull } from '../../security/redaction'

export function mapClientContact(row: ClientContactRow): ClientContact {
  return {
    id: row.id,
    clientId: row.clientId,
    name: row.name,
    phoneFixed: row.phoneFixed,
    mobile: row.mobile,
    email: row.email,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function listClientContacts(db: AppDatabase, clientId: string): ClientContact[] {
  if (!clientId) throw new AppError('VALIDATION', 'Informe o cliente')
  return db
    .select()
    .from(clientContacts)
    .where(eq(clientContacts.clientId, clientId))
    .all()
    .map(mapClientContact)
}

export function createClientContact(
  db: AppDatabase,
  clientId: string,
  input: ClientContactInput,
): ClientContact {
  const parsed = clientContactCreateSchema.parse({ ...input, clientId })
  const now = new Date().toISOString()
  const row: ClientContactRow = {
    id: randomUUID(),
    clientId,
    name: parsed.name.trim(),
    phoneFixed: emptyToNull(parsed.phoneFixed),
    mobile: emptyToNull(parsed.mobile),
    email: emptyToNull(parsed.email),
    createdAt: now,
    updatedAt: now,
  }
  db.insert(clientContacts).values(row).run()
  return mapClientContact(row)
}

export function updateClientContact(
  db: AppDatabase,
  id: string,
  input: Partial<ClientContactInput>,
): ClientContact {
  const parsed = clientContactUpdateSchema.parse(input)
  const current = db.select().from(clientContacts).where(eq(clientContacts.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Contato não encontrado')
  const now = new Date().toISOString()
  const row: ClientContactRow = {
    ...current,
    name: parsed.name === undefined ? current.name : parsed.name.trim(),
    phoneFixed:
      parsed.phoneFixed === undefined ? current.phoneFixed : emptyToNull(parsed.phoneFixed),
    mobile: parsed.mobile === undefined ? current.mobile : emptyToNull(parsed.mobile),
    email: parsed.email === undefined ? current.email : emptyToNull(parsed.email),
    updatedAt: now,
  }
  db.update(clientContacts).set(row).where(eq(clientContacts.id, id)).run()
  return mapClientContact(row)
}

export function deleteClientContact(db: AppDatabase, id: string): ClientContact {
  const current = db.select().from(clientContacts).where(eq(clientContacts.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Contato não encontrado')
  db.delete(clientContacts).where(eq(clientContacts.id, id)).run()
  return mapClientContact(current)
}
