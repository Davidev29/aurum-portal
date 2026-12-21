import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ZodType } from 'zod'
import {
  IPC,
  archivePreviewSchema,
  jobsCommitSchema,
  templatesCreateSchema,
} from '../../shared/contracts'
import {
  filesListSchema,
  filesSetRootSchema,
  obligationsProtocolSchema,
  templatesUpdateSchema,
} from '../../shared/contracts'
import type { AppSettings } from '../../shared/types'

const electronMocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => ({ ok: true, value: 'preload-ok' })),
  on: vi.fn(),
  removeListener: vi.fn(),
  expose: vi.fn(),
}))

function mockElectron(): void {
  vi.doMock('electron', () => ({
    contextBridge: {
      exposeInMainWorld: (key: string, value: unknown) => electronMocks.expose(key, value),
    },
    ipcRenderer: {
      invoke: electronMocks.invoke,
      on: electronMocks.on,
      removeListener: electronMocks.removeListener,
    },
  }))
}

import {
  assertFilesPathRevealed,
  registerFilesHandlers,
  type FilesHandle,
} from '../../electron/main/files/handlers'
import { createFilesContainer, createRegisterDelivery } from '../../electron/main/files/container'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { createDocumentFile } from '../../electron/main/db/repositories/document-files'
import { applyRevenueDeclaration } from '../../electron/main/db/repositories/client-revenue'
import { createTemplate } from '../../electron/main/db/repositories/document-templates'
import { buildRecognitionEvidence } from '../../shared/recognition-evidence'
import {
  createDepartment,
  createObligation,
  setClientObligationLink,
  updateLink,
} from '../../electron/main/db/repositories/obligations'
import { FakeExtractionAdapter } from '../../electron/main/documents/extract-worker-client'

interface Captured {
  schema: ZodType<unknown> | null
  fn: (input: unknown, event: unknown) => unknown | Promise<unknown>
}

function harness(
  options: {
    enabled?: boolean
    unlocked?: boolean
    rootPath?: string
    revealPath?: (absolutePath: string) => void
  } = {},
) {
  const handlers = new Map<string, Captured>()
  const handle: FilesHandle = (channel, schema, fn) => {
    handlers.set(channel, {
      schema: schema as ZodType<unknown> | null,
      fn: fn as (input: unknown, event: unknown) => unknown | Promise<unknown>,
    })
  }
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
    filesModuleEnabled: options.enabled ?? false,
    filesRoot: {
      path: options.rootPath ?? 'C:\\AurumBit\\files',
      canonicalPath: options.rootPath ?? 'C:\\AurumBit\\files',
      rootId: 'root-1',
      validatedAt: '2026-11-28T00:00:00.000Z',
    },
    filesMaxBytes: 50 * 1024 * 1024,
    filesRobotConcurrency: 5,
    filesDuplicateMode: 'strict',
    autoProtocolEnabledDefault: true,
  } as AppSettings
  const broadcasts: Array<{ channel: string; payload?: unknown }> = []
  const audits: Array<{ type: string }> = []
  const container = createFilesContainer({
    db: context.db,
    getSettings: () => settings,
    adapter: new FakeExtractionAdapter(),
    resource: () => 'files:root-1:abcdef0123456789',
    audit: (event) => audits.push({ type: event.type }),
    registerDelivery: createRegisterDelivery(context.db),
  })
  registerFilesHandlers({
    handle,
    db: context.db,
    getSettings: () => settings,
    container,
    isVaultUnlocked: () => options.unlocked ?? false,
    broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
    pickDirectory: async () => null,
    revealPath: options.revealPath ?? (() => undefined),
    devMandateFallback: () => 'mandate-1',
  })
  return {
    handlers,
    settings,
    broadcasts,
    audits,
    container,
    db: context.db,
    client,
    obligation,
    close: () => context.close(),
    invoke: async (channel: string, input: unknown = {}) => {
      const captured = handlers.get(channel)
      if (!captured) throw new Error(`Canal não registrado: ${channel}`)
      return captured.fn(input, {})
    },
  }
}

const ALL_CHANNELS = [
  IPC.files.pickRoot,
  IPC.files.setRoot,
  IPC.files.list,
  IPC.files.reveal,
  IPC.files.rename,
  IPC.files.move,
  IPC.files.delete,
  IPC.files.restore,
  IPC.files.purgePreview,
  IPC.files.purge,
  IPC.files.clientFolders,
  IPC.files.ensureClientFolders,
  IPC.files.attach,
  IPC.files.foldersTree,
  IPC.files.rootPreview,
  IPC.files.explorer.list,
  IPC.files.explorer.createFolder,
  IPC.files.explorer.paste,
  IPC.files.explorer.rename,
  IPC.files.explorer.remove,
  IPC.files.explorer.reveal,
  IPC.files.explorer.read,
  IPC.files.explorer.stat,
  IPC.files.explorer.download,
  IPC.templates.create,
  IPC.templates.list,
  IPC.templates.get,
  IPC.templates.update,
  IPC.templates.replicate,
  IPC.templates.preview,
  IPC.templates.suggestAnchors,
  IPC.templates.extractPreview,
  IPC.recognition.rankTemplates,
  IPC.jobs.submit,
  IPC.jobs.commit,
  IPC.jobs.status,
  IPC.jobs.cancel,
  IPC.jobs.retry,
  IPC.jobs.upload,
  IPC.mandates.get,
  IPC.mandates.upsert,
  IPC.mandates.list,
  IPC.mandates.deactivate,
  IPC.mandates.getAutoProtocol,
  IPC.mandates.setAutoProtocol,
  IPC.obligations.documents,
  IPC.obligations.protocol,
  IPC.obligations.protocolBatch,
  IPC.obligations.reconcile,
  IPC.obligations.reconcileStatus,
]

describe('contrato IPC do módulo de arquivos (A3)', () => {
  it('registra todos os canais com schema', () => {
    const h = harness()
    for (const channel of ALL_CHANNELS) {
      expect(h.handlers.has(channel), channel).toBe(true)
      if (
        channel !== IPC.files.pickRoot &&
        channel !== IPC.files.purgePreview &&
        channel !== IPC.files.purge &&
        channel !== IPC.files.foldersTree &&
        channel !== IPC.obligations.reconcileStatus
      ) {
        expect(h.handlers.get(channel)?.schema, channel).toBeTruthy()
      }
    }
    h.close()
  })

  it('flag desligada ⇒ UNAVAILABLE em todos os canais', async () => {
    const h = harness({ enabled: false, unlocked: true })
    for (const channel of ALL_CHANNELS) {
      await expect(h.invoke(channel)).rejects.toMatchObject({ code: 'UNAVAILABLE' })
    }
    h.close()
  })

  it('cofre bloqueado ⇒ FORBIDDEN em todos os canais', async () => {
    const h = harness({ enabled: true, unlocked: false })
    for (const channel of ALL_CHANNELS) {
      await expect(h.invoke(channel)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    }
    h.close()
  })

  it('schemas aceitam entradas válidas e rejeitam entradas inseguras', () => {
    expect(filesListSchema.parse({})).toMatchObject({ limit: 100 })
    expect(filesSetRootSchema.parse({ path: 'C:\\Arquivos' })).toEqual({ path: 'C:\\Arquivos' })
    expect(() => filesSetRootSchema.parse({ path: '' })).toThrow()
    expect(jobsCommitSchema.parse({ jobId: 'job-1', mode: 'direct' })).toMatchObject({
      mode: 'direct',
    })
    expect(() => jobsCommitSchema.parse({ jobId: 'job-1', mode: 'auto' })).toThrow()
    expect(() =>
      jobsCommitSchema.parse({ jobId: 'job-1', mode: 'review', competence: '2026-13' }),
    ).toThrow()
    expect(() =>
      templatesCreateSchema.parse({
        name: 'Modelo',
        anchors: [],
        sourceHash: 'a'.repeat(64),
      }),
    ).toThrow()
    expect(() => templatesUpdateSchema.parse({ id: 'tpl-1', anchors: undefined })).toThrow()
    expect(() =>
      obligationsProtocolSchema.parse({ fileId: 'file-1', decision: 'apagar' }),
    ).toThrow()
    expect(() =>
      archivePreviewSchema.parse({
        jobId: 'job-1',
        sourcePath: 'staging\\doc.pdf',
        targetRelativePath: 'Cliente\\Obrigacao\\doc.pdf',
        clientId: 'c1',
        obligationId: 'o1',
        competence: '2026/11',
        documentType: null,
        protocolo: null,
        confidence: 90,
        templateVersion: 1,
        sha256: 'a'.repeat(64),
        warnings: [],
        autoProtocolEligible: false,
        attentionReason: null,
      }),
    ).toThrow()
  })

  it('files:list devolve FileEntry validado, sem caminho absoluto', async () => {
    const h = harness({ enabled: true, unlocked: true })
    createDocumentFile(h.db, {
      clientId: h.client.id,
      obligationId: h.obligation.id,
      relativePath: 'Cliente A\\PGDAS\\doc.pdf',
      storedName: 'doc.pdf',
      competence: '2026-11',
      status: 'archived',
    })
    const result = (await h.invoke(IPC.files.list, {})) as { items: Array<Record<string, unknown>> }
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).not.toHaveProperty('absolutePath')
    expect(JSON.stringify(result.items)).not.toContain('C:\\AurumBit')
    h.close()
  })

  it('obligations:protocol grava baixa via registerDelivery e emite eventos', async () => {
    const h = harness({ enabled: true, unlocked: true })
    const evidence = buildRecognitionEvidence({
      templateId: null,
      provas: {
        'identity-anchors': 'pass',
        'cnpj-client': 'pass',
        'obligation-active': 'pass',
        'competence-parsed': 'pass',
      },
      applicable: ['identity-anchors', 'cnpj-client', 'obligation-active', 'competence-parsed'],
    })
    const file = createDocumentFile(h.db, {
      clientId: h.client.id,
      obligationId: h.obligation.id,
      relativePath: 'Cliente A\\PGDAS\\doc.pdf',
      storedName: 'doc.pdf',
      competence: '2026-11',
      protocolo: 'PROTO-123456',
      confidence: 95,
      autoProtocolEligible: true,
      status: 'archived',
      reviewStatus: 'direct',
      evidenceJson: evidence,
      evidenceStatus: 'present',
      engineVersion: evidence.engineVersion,
    })
    const result = (await h.invoke(IPC.obligations.protocol, {
      fileId: file.id,
      decision: 'register',
    })) as { deliveryId: string; file: { protocolStatus: string } }
    expect(result.deliveryId).toBeTruthy()
    expect(result.file.protocolStatus).toBe('registered')
    expect(h.broadcasts.map((event) => event.channel)).toEqual(
      expect.arrayContaining([IPC.events.obligationsDocumentsChanged, IPC.events.filesChanged]),
    )
    expect(h.audits.map((event) => event.type)).toContain('delivery.protocol_recorded')
    h.close()
  })

  it('revenue:summary consolida o histórico do cliente no período', async () => {
    const h = harness({ enabled: true, unlocked: true })
    applyRevenueDeclaration(h.db, {
      clientId: h.client.id,
      source: 'pgdas',
      sourceLabel: 'PGDAS-D',
      documentSha256: 'f'.repeat(64),
      months: [
        { competence: '2026-01', valueCentavos: 1000 },
        { competence: '2026-02', valueCentavos: 3000 },
        { competence: '2026-03', valueCentavos: 2000 },
      ],
    })
    const result = (await h.invoke(IPC.revenue.summary, {
      clientId: h.client.id,
      from: '2026-01',
      to: '2026-02',
    })) as { months: Array<{ competence: string }>; totalCentavos: number }
    expect(result.months.map((month) => month.competence)).toEqual(['2026-01', '2026-02'])
    expect(result.totalCentavos).toBe(4000)
    h.close()
  })

  it('revenue:protocoledCandidates lista só protocolados de molde com faturamento', async () => {
    const h = harness({ enabled: true, unlocked: true })
    const bbox = { x: 0, y: 0, width: 0.2, height: 0.05 }
    const template = createTemplate(h.db, {
      name: 'PGDAS',
      obligationId: h.obligation.id,
      regime: 'simples',
      anchors: [
        {
          page: 1,
          bbox,
          fieldName: 'tipo',
          type: 'documentType',
          strategy: 'region-text',
          multiline: false,
          confidence: 'high',
        },
        {
          page: 1,
          bbox,
          fieldName: 'faturamento_1',
          type: 'revenue',
          strategy: 'region-text',
          multiline: true,
          confidence: 'high',
        },
      ],
      sourceHash: 'a'.repeat(64),
      revenueCollectionEnabled: true,
      revenueSourceLabel: 'PGDAS-D',
    })
    createDocumentFile(h.db, {
      clientId: h.client.id,
      obligationId: h.obligation.id,
      templateId: template.id,
      relativePath: 'Cliente A\\PGDAS\\PGDAS - 11.2026.pdf',
      storedName: 'PGDAS - 11.2026.pdf',
      competence: '2026-11',
      protocolo: 'PROTO-1',
      protocolStatus: 'registered',
      status: 'archived',
      sha256: 'b'.repeat(64),
    })
    const result = (await h.invoke(IPC.revenue.protocoledCandidates, {
      clientId: h.client.id,
    })) as { candidates: Array<{ fileName: string; templateName: string }> }
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({
      fileName: 'PGDAS - 11.2026.pdf',
      templateName: 'PGDAS',
    })
    h.close()
  })

  it('files:delete quarentena sem unlink; files:reveal só libera caminhos da allowlist', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-ipc-'))
    await fs.mkdir(path.join(root, 'staging'), { recursive: true })
    await fs.writeFile(path.join(root, 'staging', 'doc.pdf'), '%PDF-1.4 teste')
    const h = harness({
      enabled: true,
      unlocked: true,
      rootPath: root,
      revealPath: (absolutePath) => assertFilesPathRevealed(absolutePath),
    })
    try {
      const file = createDocumentFile(h.db, {
        clientId: h.client.id,
        obligationId: h.obligation.id,
        relativePath: 'staging\\doc.pdf',
        storedName: 'doc.pdf',
        status: 'archived',
      })
      expect(await h.invoke(IPC.files.delete, { id: file.id })).toEqual({
        queuedForPurge: true,
      })
      expect(await fs.stat(path.join(root, '.quarantine', 'staging', 'doc.pdf'))).toBeTruthy()
      await expect(fs.stat(path.join(root, 'staging', 'doc.pdf'))).rejects.toThrow()
      expect(await h.invoke(IPC.files.reveal, { id: file.id })).toEqual({ revealed: true })
      expect(() => assertFilesPathRevealed(path.join(root, 'outro.pdf'))).toThrow()
      const restored = (await h.invoke(IPC.files.restore, { id: file.id })) as {
        relativePath: string
        status: string
      }
      expect(restored.relativePath).toBe('staging\\doc.pdf')
      expect(restored.status).toBe('archived')
      expect(await fs.stat(path.join(root, 'staging', 'doc.pdf'))).toBeTruthy()
    } finally {
      h.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('preload expõe todos os canais, eventos e nenhum escape de Node', async () => {
    electronMocks.expose.mockClear()
    vi.resetModules()
    mockElectron()
    await import('../../electron/preload/index')
    const mocks = electronMocks
    const api = mocks.expose.mock.calls[0]?.[1] as Record<string, unknown>
    expect(api).toBeTruthy()
    expect(api.files).toMatchObject({
      pickRoot: expect.any(Function),
      setRoot: expect.any(Function),
      list: expect.any(Function),
      reveal: expect.any(Function),
      rename: expect.any(Function),
      move: expect.any(Function),
      delete: expect.any(Function),
      restore: expect.any(Function),
      purgePreview: expect.any(Function),
      purge: expect.any(Function),
    })
    expect(api.templates).toMatchObject({
      create: expect.any(Function),
      list: expect.any(Function),
      get: expect.any(Function),
      update: expect.any(Function),
      replicate: expect.any(Function),
      preview: expect.any(Function),
      suggestAnchors: expect.any(Function),
      extractPreview: expect.any(Function),
    })
    expect(api.jobs).toMatchObject({
      submit: expect.any(Function),
      commit: expect.any(Function),
      status: expect.any(Function),
      cancel: expect.any(Function),
      retry: expect.any(Function),
      upload: expect.any(Function),
    })
    expect(api.mandates).toMatchObject({
      get: expect.any(Function),
      upsert: expect.any(Function),
      list: expect.any(Function),
      deactivate: expect.any(Function),
      getAutoProtocol: expect.any(Function),
      setAutoProtocol: expect.any(Function),
    })
    const obligations = api.obligations as Record<string, unknown>
    for (const member of [
      'documents',
      'protocol',
      'protocolBatch',
      'reconcile',
      'reconcileStatus',
    ]) {
      expect(obligations[member], member).toEqual(expect.any(Function))
    }
    const events = api.events as Record<string, unknown>
    for (const member of [
      'onFilesChanged',
      'onFilesProgress',
      'onTemplatesChanged',
      'onFilesWatcherDetected',
      'onObligationsDocumentsChanged',
      'onMandatesChanged',
    ]) {
      expect(events[member], member).toEqual(expect.any(Function))
    }
    expect(api).not.toHaveProperty('require')
    expect(api).not.toHaveProperty('fs')
    expect(api).not.toHaveProperty('path')
    expect(api).not.toHaveProperty('process')

    mocks.invoke.mockClear()
    await (api.files as { list: (input: unknown) => Promise<unknown> }).list({ limit: 5 })
    expect(mocks.invoke).toHaveBeenCalledWith(IPC.files.list, { limit: 5 })
    ;(events.onFilesProgress as (cb: (p: unknown) => void) => () => void)(() => undefined)
    expect(mocks.on).toHaveBeenCalledWith(IPC.events.filesProgress, expect.any(Function))
  })
})
