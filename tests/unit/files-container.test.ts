import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase, type DatabaseContext } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  getDocumentFile,
} from '../../electron/main/db/repositories/document-files'
import { createTemplate } from '../../electron/main/db/repositories/document-templates'
import {
  createDepartment,
  createObligation,
  listMonthOverview,
  setClientObligationLink,
  updateLink,
} from '../../electron/main/db/repositories/obligations'
import { commitArchive, prepareArchive } from '../../electron/main/documents/automation'
import { FakeExtractionAdapter } from '../../electron/main/documents/extract-worker-client'
import { registerProtocol } from '../../electron/main/documents/protocol'
import {
  startDocumentWatcher,
  type DocumentWatcherLike,
} from '../../electron/main/documents/watcher'
import { createFilesContainer } from '../../electron/main/files/container'
import type { FileAuditEventInput } from '../../electron/main/files/audit'
import type { AnchorHit, AppSettings, DocumentAnchor } from '../../shared/types'
import { buildRecognitionEvidence } from '../../shared/recognition-evidence'

const CNPJ_A = '11222333000181'
const SHARED_HASH = 'b'.repeat(64)
const COMPETENCE = '2026-11'

const anchors: DocumentAnchor[] = [
  {
    page: 1,
    bbox: { x: 0.1, y: 0.1, width: 0.4, height: 0.05 },
    anchorText: 'COMPETÊNCIA',
    fieldName: 'competencia',
    type: 'competence',
    strategy: 'region-text',
    multiline: true,
    confidence: 'high',
  },
  {
    page: 1,
    bbox: { x: 0.1, y: 0.2, width: 0.4, height: 0.05 },
    anchorText: 'PROTOCOLO',
    fieldName: 'protocolo',
    type: 'protocol',
    strategy: 'label-right',
    multiline: false,
    confidence: 'high',
  },
  {
    page: 1,
    bbox: { x: 0.1, y: 0.3, width: 0.4, height: 0.05 },
    anchorText: 'CNPJ',
    fieldName: 'cnpj_cliente',
    type: 'partner',
    strategy: 'region-text',
    multiline: false,
    confidence: 'high',
  },
  {
    page: 1,
    bbox: { x: 0.1, y: 0.4, width: 0.4, height: 0.05 },
    anchorText: 'TIPO',
    fieldName: 'tipo',
    type: 'documentType',
    strategy: 'region-text',
    multiline: false,
    confidence: 'high',
  },
]

const hits: AnchorHit[] = [
  {
    fieldName: 'competencia',
    value: '11/2026',
    confidence: 95,
    method: 'region-text',
    bbox: anchors[0]!.bbox,
    strategy: 'region-text',
  },
  {
    fieldName: 'protocolo',
    value: 'PROTO-123456',
    confidence: 94,
    method: 'label-right',
    bbox: anchors[1]!.bbox,
    strategy: 'label-right',
  },
  {
    fieldName: 'cnpj_cliente',
    value: '11.222.333/0001-81',
    confidence: 95,
    method: 'region-text',
    bbox: anchors[2]!.bbox,
    strategy: 'region-text',
  },
  {
    fieldName: 'tipo',
    value: 'PGDAS',
    confidence: 95,
    method: 'region-text',
    bbox: anchors[3]!.bbox,
    strategy: 'region-text',
  },
]

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function setup(enabled = true) {
  const context: DatabaseContext = createDatabase(':memory:')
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
  const client = createClient(context.db, { type: 'PJ', name: 'Cliente A', document: CNPJ_A })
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

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-container-'))
  await fs.mkdir(path.join(root, 'staging'), { recursive: true })
  await fs.writeFile(path.join(root, 'staging', 'doc.pdf'), '%PDF-1.4 conteudo de teste')
  const template = createTemplate(context.db, {
    name: 'PGDAS',
    regime: 'simples',
    anchors,
    sourceHash: SHARED_HASH,
  })

  const settings = {
    filesModuleEnabled: enabled,
    filesRoot: {
      path: root,
      canonicalPath: root,
      rootId: 'root-1',
      validatedAt: '2026-11-28T00:00:00.000Z',
    },
    filesMaxBytes: 50 * 1024 * 1024,
    autoProtocolEnabledDefault: true,
  } as AppSettings
  const audits: FileAuditEventInput[] = []
  const broadcasts: Array<{ channel: string; payload?: unknown }> = []
  const container = createFilesContainer({
    db: context.db,
    getSettings: () => settings,
    adapter: new FakeExtractionAdapter({
      hash: () => SHARED_HASH,
      hitsByHash: { [SHARED_HASH]: hits },
    }),
    resource: () => 'files:root-1:abcdef0123456789',
    audit: (event) => audits.push(event),
    broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
  })

  cleanups.push(async () => {
    context.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  return {
    context,
    db: context.db,
    client,
    obligation,
    root,
    template,
    settings,
    audits,
    broadcasts,
    container,
  }
}

describe('container de serviços de arquivos', () => {
  it('monta deps e executa prepare → commit com fakes', async () => {
    const s = await setup()
    const prepared = await prepareArchive(s.container.automation, {
      clientId: s.client.id,
      obligationId: s.obligation.id,
      sourcePath: 'staging\\doc.pdf',
      templateId: s.template.id,
      mandateId: 'mandate-1',
    })
    expect(prepared.competence).toBe(COMPETENCE)
    expect(prepared.autoProtocolEligible).toBe(true)
    expect(prepared.attentionReason).toBeNull()

    const file = await commitArchive(s.container.automation, {
      jobId: prepared.jobId,
      mode: 'review',
      mandateId: 'mandate-1',
    })
    expect(file.status).toBe('archived')
    expect(file.relativePath).not.toContain(s.root)
    expect(file.storedName).toContain('11.2026')
    expect(s.audits.map((event) => event.type)).toEqual(
      expect.arrayContaining(['file.extracted', 'file.archived']),
    )
    expect(s.broadcasts.map((event) => event.channel)).toEqual(
      expect.arrayContaining(['files:progress', 'files:changed', 'obligations:documentsChanged']),
    )
  })

  it('registerDelivery grava a baixa no MÊS DE ENTREGA (competência + 1)', async () => {
    const s = await setup()
    const delivery = s.container.registerDelivery({
      clientId: s.client.id,
      obligationId: s.obligation.id,
      competence: COMPETENCE,
      fileId: 'file-1',
    })
    expect(delivery.id).toBeTruthy()
    expect(delivery.completedAt).toBeTruthy()
    expect(delivery.dueDate).toBe('2026-12-15')
    const referenceMonth = listMonthOverview(s.db, COMPETENCE).find(
      (item) => item.clientId === s.client.id && item.obligationId === s.obligation.id,
    )
    // A competência 11/2026 não é baixada: a entrega dela é em 12/2026.
    expect(referenceMonth?.delivered).toBe(false)
    const deliveryMonth = listMonthOverview(s.db, '2026-12').find(
      (item) => item.clientId === s.client.id && item.obligationId === s.obligation.id,
    )
    expect(deliveryMonth?.delivered).toBe(true)
    expect(deliveryMonth?.deliveredAt).toBe(delivery.completedAt)
  })

  it('registerProtocol usa registerDelivery e devolve deliveryId', async () => {
    const s = await setup()
    const evidence = buildRecognitionEvidence({
      templateId: s.template.id,
      provas: {
        'identity-anchors': 'pass',
        'cnpj-client': 'pass',
        'obligation-active': 'pass',
        'competence-parsed': 'pass',
      },
      applicable: ['identity-anchors', 'cnpj-client', 'obligation-active', 'competence-parsed'],
    })
    const stored = createDocumentFile(s.db, {
      clientId: s.client.id,
      obligationId: s.obligation.id,
      templateId: s.template.id,
      relativePath: 'Cliente A\\PGDAS\\PGDAS - 11.2026.pdf',
      storedName: 'PGDAS - 11.2026.pdf',
      competence: COMPETENCE,
      protocolo: 'PROTO-123456',
      confidence: 95,
      autoProtocolEligible: true,
      reviewStatus: 'direct',
      status: 'archived',
      evidenceJson: evidence,
      evidenceStatus: 'present',
      engineVersion: evidence.engineVersion,
    })
    const result = registerProtocol(s.container.protocol, {
      fileId: stored.id,
      decision: 'register',
      enforceGuardrails: true,
      guardrails: {
        hasConflictingProtocol: false,
        mandateId: 'mandate-1',
        autoProtocolEnabled: true,
      },
      mandateId: 'mandate-1',
      actorType: 'system',
    })
    expect(result.deliveryId).toBeTruthy()
    expect(result.file.protocolStatus).toBe('registered')
    expect(getDocumentFile(s.db, stored.id)?.deliveryId).toBe(result.deliveryId)
    expect(s.audits.at(-1)?.type).toBe('delivery.protocol_recorded')
  })

  it('respeita a flag no watcher e torna start/stop idempotente', async () => {
    const disabled = await setup(false)
    let opened = 0
    const factory = (): DocumentWatcherLike => {
      opened += 1
      let closes = 0
      return {
        on: () => undefined,
        close: async () => {
          closes += 1
          expect(closes).toBe(1)
        },
      }
    }
    const stopOff = startDocumentWatcher({ ...disabled.container.watcher, watch: factory })
    expect(opened).toBe(0)
    stopOff()
    stopOff()

    const enabled = await setup(true)
    const stopOn = startDocumentWatcher({ ...enabled.container.watcher, watch: factory })
    expect(opened).toBe(1)
    stopOn()
    stopOn()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(opened).toBe(1)
  })
})
