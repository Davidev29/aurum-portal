import { describe, expect, it } from 'vitest'
import type { ZodType } from 'zod'
import { IPC } from '../../shared/contracts'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  getDocumentFile,
} from '../../electron/main/db/repositories/document-files'
import {
  createDepartment,
  createObligation,
  setClientObligationLink,
  updateLink,
} from '../../electron/main/db/repositories/obligations'
import {
  deactivateMandate,
  getMandate,
  setAutoProtocol,
  upsertMandate,
} from '../../electron/main/db/repositories/document-mandates'
import { FakeExtractionAdapter } from '../../electron/main/documents/extract-worker-client'
import { createFilesContainer, createRegisterDelivery } from '../../electron/main/files/container'
import {
  registerFilesHandlers,
  type FilesHandle,
  type FilesHandlerDeps,
} from '../../electron/main/files/handlers'
import type { FileAuditEventInput } from '../../electron/main/files/audit'
import type { AppSettings } from '../../shared/types'

const CONSENT_AT = '2026-11-01T12:00:00.000Z'

interface Harness extends FilesHandlerDeps {
  clientId: string
  obligationId: string
  invoke(channel: string, input?: unknown): unknown | Promise<unknown>
  close(): void
  broadcasts: Array<{ channel: string; payload?: unknown }>
  audits: FileAuditEventInput[]
  settings: AppSettings
}

function harness(): Harness {
  const context = createDatabase(':memory:')
  const department = createDepartment(context.db, { name: 'Fiscal' })
  const obligation = createObligation(context.db, {
    name: 'PGDAS DEC',
    sigla: 'PGDAS',
    departmentId: department.id,
    recurrence: 'mensal',
    dueRule: 'dia_fixo',
    diaFixo: 15,
    diaUtil: null,
    mesReferencia: null,
    antecedenciaNotificacaoDias: 7,
  })
  const client = createClient(context.db, {
    type: 'PF',
    name: 'Cliente A',
    document: '52998224725',
  })
  const link = setClientObligationLink(context.db, {
    clientId: client.id,
    obligationId: obligation.id,
    active: true,
  })
  updateLink(context.db, {
    id: link.link.id,
    dataInicio: '2026-01-01',
    dataFim: null,
    active: true,
  })
  const settings = {
    filesModuleEnabled: true,
    filesRoot: {
      path: 'C:\\AurumBit\\files',
      canonicalPath: 'C:\\AurumBit\\files',
      rootId: 'root-1',
      validatedAt: '2026-11-28T00:00:00.000Z',
    },
    filesMaxBytes: 50 * 1024 * 1024,
    autoProtocolEnabledDefault: true,
    filesRetentionDays: 90,
    filesMetadataRetentionDays: 1825,
  } as AppSettings
  const broadcasts: Array<{ channel: string; payload?: unknown }> = []
  const audits: FileAuditEventInput[] = []
  const container = createFilesContainer({
    db: context.db,
    getSettings: () => settings,
    adapter: new FakeExtractionAdapter(),
    resource: () => 'files:root-1:abcdef0123456789',
    audit: (event) => audits.push(event),
    registerDelivery: createRegisterDelivery(context.db),
  })
  const handlers = new Map<string, (input: unknown, event: unknown) => unknown | Promise<unknown>>()
  const handle: FilesHandle = (channel, _schema: ZodType<unknown> | null, fn) => {
    handlers.set(channel, fn as (input: unknown, event: unknown) => unknown | Promise<unknown>)
  }
  const deps: FilesHandlerDeps = {
    handle,
    db: context.db,
    getSettings: () => settings,
    container,
    isVaultUnlocked: () => true,
    broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
    pickDirectory: async () => null,
    revealPath: () => undefined,
    // Sem fallback de env var: a tabela é a única fonte.
  }
  registerFilesHandlers(deps)
  return {
    ...deps,
    clientId: client.id,
    obligationId: obligation.id,
    settings,
    broadcasts,
    audits,
    close: () => context.close(),
    invoke: async (channel: string, input: unknown = {}) => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`Canal não registrado: ${channel}`)
      return fn(input, {})
    },
  }
}

let fileSequence = 0

function eligibleFile(h: Harness) {
  fileSequence += 1
  const name = `doc-${fileSequence}.pdf`
  // Competência distinta por arquivo evita conflito de protocolo entre os passos.
  const competence = `2026-${String(fileSequence).padStart(2, '0')}`
  return createDocumentFile(h.db, {
    clientId: h.clientId,
    obligationId: h.obligationId,
    relativePath: `Cliente A\\PGDAS\\${name}`,
    storedName: name,
    competence,
    protocolo: 'PROTO-123456',
    confidence: 95,
    autoProtocolEligible: true,
    status: 'archived',
    reviewStatus: 'direct',
  })
}

describe('mandato e auto-protocol integrados ao Main', () => {
  it('mandato ativo permite protocolo direto; inativo ⇒ MANDATE_REQUIRED', async () => {
    const h = harness()
    const pair = {
      clientId: h.clientId,
      obligationId: h.obligationId,
    }
    upsertMandate(h.db, {
      ...pair,
      mandateId: 'MANDATO-1',
      finalidade: 'Autorização de baixa',
      consentAt: CONSENT_AT,
    })
    expect(h.container.mandateIdFor(pair.clientId, pair.obligationId)).toBe('MANDATO-1')

    let file = eligibleFile(h)
    const result = (await h.invoke(IPC.obligations.protocol, {
      fileId: file.id,
      decision: 'register',
    })) as { deliveryId: string; file: { protocolStatus: string } }
    expect(result.deliveryId).toBeTruthy()
    expect(result.file.protocolStatus).toBe('registered')

    deactivateMandate(h.db, pair.clientId, pair.obligationId)
    expect(h.container.mandateIdFor(pair.clientId, pair.obligationId)).toBeNull()
    file = eligibleFile(h)
    await expect(
      h.invoke(IPC.obligations.protocol, { fileId: file.id, decision: 'register' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      details: { code: 'MANDATE_REQUIRED' },
    })
    expect(getDocumentFile(h.db, file.id)?.protocolStatus).toBe('none')
    h.close()
  })

  it('auto-protocol por par sobrescreve o default global nos dois sentidos', async () => {
    const h = harness()
    const pair = { clientId: h.clientId, obligationId: h.obligationId }
    upsertMandate(h.db, { ...pair, mandateId: 'MANDATO-1', consentAt: CONSENT_AT })

    // Sem linha por par, o default global governa (registro explícito ⇒ confirmed).
    h.settings.autoProtocolEnabledDefault = false
    expect(h.container.autoProtocolEnabledFor(pair.clientId, pair.obligationId)).toBe(false)
    let file = eligibleFile(h)
    let result = (await h.invoke(IPC.obligations.protocol, {
      fileId: file.id,
      decision: 'register',
    })) as { file: { reviewStatus: string } }
    expect(result.file.reviewStatus).toBe('confirmed')

    // Linha do par ligada sobrescreve o default: protocolo direto (system).
    setAutoProtocol(h.db, pair.clientId, pair.obligationId, true)
    expect(h.container.autoProtocolEnabledFor(pair.clientId, pair.obligationId)).toBe(true)
    file = eligibleFile(h)
    result = (await h.invoke(IPC.obligations.protocol, {
      fileId: file.id,
      decision: 'register',
    })) as { file: { reviewStatus: string } }
    expect(result.file.reviewStatus).toBe('direct')

    // Linha do par desligada também sobrescreve um default global ligado.
    h.settings.autoProtocolEnabledDefault = true
    setAutoProtocol(h.db, pair.clientId, pair.obligationId, false)
    expect(h.container.autoProtocolEnabledFor(pair.clientId, pair.obligationId)).toBe(false)
    file = eligibleFile(h)
    result = (await h.invoke(IPC.obligations.protocol, {
      fileId: file.id,
      decision: 'register',
    })) as { file: { reviewStatus: string } }
    expect(result.file.reviewStatus).toBe('confirmed')
    h.close()
  })

  it('canais mandates:* persistem, auditam e emitem mandatesChanged', async () => {
    const h = harness()
    const pair = { clientId: h.clientId, obligationId: h.obligationId }
    const created = (await h.invoke(IPC.mandates.upsert, {
      ...pair,
      mandateId: 'MANDATO-2',
      consentAt: CONSENT_AT,
    })) as { id: string; active: boolean; mandateId: string }
    expect(created).toMatchObject({ active: true, mandateId: 'MANDATO-2' })
    expect(getMandate(h.db, pair.clientId, pair.obligationId)?.active).toBe(true)
    expect(h.audits.map((event) => event.type)).toContain('mandate.created')
    expect(h.broadcasts.map((event) => event.channel)).toContain(IPC.events.mandatesChanged)

    expect(await h.invoke(IPC.mandates.get, pair)).toMatchObject({ mandateId: 'MANDATO-2' })
    expect(await h.invoke(IPC.mandates.list, {})).toHaveLength(1)
    await h.invoke(IPC.mandates.setAutoProtocol, { ...pair, enabled: true })
    expect(await h.invoke(IPC.mandates.getAutoProtocol, pair)).toMatchObject({ enabled: true })
    expect(h.audits.map((event) => event.type)).toContain('autoProtocol.updated')
    await h.invoke(IPC.mandates.deactivate, pair)
    expect(await h.invoke(IPC.mandates.get, pair)).toMatchObject({ active: false })
    h.close()
  })
})
