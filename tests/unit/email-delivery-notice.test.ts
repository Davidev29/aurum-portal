import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDepartment,
  createObligation,
  setClientObligationLink,
} from '../../electron/main/db/repositories/obligations'
import { createRegisterDelivery } from '../../electron/main/files/container'
import { createEmailContainer } from '../../electron/main/email/container'
import { VaultService } from '../../electron/main/vault/service'
import { clients, documentFiles, emailOutbox } from '../../electron/main/db/schema'
import { DEFAULT_SETTINGS } from '../../shared/settings'

function setup(sendToClient: boolean) {
  const { db, close } = createDatabase(':memory:')
  const now = new Date().toISOString()
  const client = createClient(db, {
    type: 'PJ',
    name: 'Empresa X',
    document: '11222333000181',
    email: 'cliente@exemplo.com',
  })
  const department = createDepartment(db, { name: 'Fiscal' })
  const obligation = createObligation(db, {
    name: 'DAS',
    sigla: 'DAS',
    departmentId: department.id,
    recurrence: 'mensal',
    dueRule: 'dia_fixo',
    diaFixo: 20,
    antecedenciaNotificacaoDias: 7,
  })
  setClientObligationLink(db, {
    clientId: client.id,
    obligationId: obligation.id,
    active: true,
    dataInicio: '2026-01-01',
    sendToClient,
  })
  db.insert(documentFiles)
    .values({
      id: 'file-1',
      clientId: client.id,
      obligationId: obligation.id,
      relativePath: 'documentos\\doc.pdf',
      storedName: 'doc.pdf',
      createdAt: now,
      updatedAt: now,
    })
    .run()

  const vault = new VaultService(Buffer.alloc(32, 7))
  const container = createEmailContainer({
    db,
    vault,
    getSettings: () => DEFAULT_SETTINGS,
    autoProcess: false,
  })
  container.createAccount({
    label: 'Escritório',
    provider: 'zoho',
    emailAddress: 'contato@escritorio.com.br',
    authKind: 'app_password',
    password: 'segredo',
  })
  return { db, close, client, obligation, container }
}

describe('e-mail — aviso de documentos na entrega de obrigação', () => {
  it('dispara quando o vínculo cliente↔obrigação tem a flag ligada', () => {
    const { db, close, client, obligation, container } = setup(true)
    try {
      const captured: Array<{ deliveryId: string; documentFileId: string }> = []
      const register = createRegisterDelivery(db, (notice) => {
        captured.push(notice)
        container.enqueueDocumentNotice(notice)
      })

      const delivery = register({
        clientId: client.id,
        obligationId: obligation.id,
        competence: '2026-01',
        fileId: 'file-1',
      })

      expect(captured).toHaveLength(1)
      expect(captured[0]).toMatchObject({
        deliveryId: delivery.id,
        documentFileId: 'file-1',
        obligationId: obligation.id,
      })
      const rows = db.select().from(emailOutbox).all()
      expect(rows).toHaveLength(1)
      expect(rows[0]?.toJson).toContain('cliente@exemplo.com')
      expect(rows[0]?.status).toBe('queued')
    } finally {
      close()
    }
  })

  it('não enfileira nada quando a flag está desligada', () => {
    const { db, close, client, obligation, container } = setup(false)
    try {
      const register = createRegisterDelivery(db, (notice) => {
        container.enqueueDocumentNotice(notice)
      })
      register({
        clientId: client.id,
        obligationId: obligation.id,
        competence: '2026-01',
        fileId: 'file-1',
      })
      expect(db.select().from(emailOutbox).all()).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('registra attention quando o cliente não tem e-mail cadastrado', () => {
    const { db, close, client, obligation, container } = setup(true)
    try {
      db.update(clients).set({ email: null }).where(eq(clients.id, client.id)).run()
      const register = createRegisterDelivery(db, (notice) => {
        container.enqueueDocumentNotice(notice)
      })
      register({
        clientId: client.id,
        obligationId: obligation.id,
        competence: '2026-01',
        fileId: 'file-1',
      })
      const rows = db.select().from(emailOutbox).all()
      expect(rows).toHaveLength(1)
      expect(rows[0]?.status).toBe('attention')
      expect(rows[0]?.lastErrorCode).toBe('client_email_missing')
    } finally {
      close()
    }
  })
})
