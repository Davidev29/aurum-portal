import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import type { ZodType } from 'zod'
import { IPC } from '../../shared/contracts'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  getDocumentFile,
  updateDocumentFile,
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
import { getCachedPdf, releaseCachedPdf } from '../../electron/main/pdf/pick'
import { buildRecognitionEvidence } from '../../shared/recognition-evidence'
import { listRecentRecognitionLabels } from '../../electron/main/db/repositories/recognition-labels'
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
  root: string
  invoke(channel: string, input?: unknown): unknown | Promise<unknown>
  close(): void
  broadcasts: Array<{ channel: string; payload?: unknown }>
  audits: FileAuditEventInput[]
  settings: AppSettings
}

function harness(): Harness {
  const context = createDatabase(':memory:')
  const root = mkdtempSync(path.join(os.tmpdir(), 'aurumbit-protocol-canonical-'))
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
      path: root,
      canonicalPath: root,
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
    root,
    settings,
    broadcasts,
    audits,
    close: () => {
      context.close()
      rmSync(root, { recursive: true, force: true })
    },
    invoke: async (channel: string, input: unknown = {}) => {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`Canal não registrado: ${channel}`)
      return fn(input, {})
    },
  }
}

let fileSequence = 0

function eligibleFile(h: Harness, sha256 = 'a'.repeat(64)) {
  fileSequence += 1
  const name = `doc-${fileSequence}.pdf`
  // Competência distinta por arquivo evita conflito de protocolo entre os passos.
  const competence = `2026-${String(fileSequence).padStart(2, '0')}`
  const relativePath = `Cliente A\\PGDAS\\${name}`
  const absolutePath = path.join(h.root, ...relativePath.split('\\'))
  mkdirSync(path.dirname(absolutePath), { recursive: true })
  writeFileSync(absolutePath, '%PDF-1.4 protocolo teste')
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
  return createDocumentFile(h.db, {
    clientId: h.clientId,
    obligationId: h.obligationId,
    relativePath,
    storedName: name,
    competence,
    protocolo: 'PROTO-123456',
    confidence: 95,
    sha256,
    autoProtocolEligible: true,
    status: 'archived',
    reviewStatus: 'direct',
    evidenceJson: evidence,
    evidenceStatus: 'present',
    engineVersion: evidence.engineVersion,
  })
}

describe('mandato e auto-protocol integrados ao Main', () => {
  it('jobs.preview carrega os bytes reais do PDF staged e bloqueia caminhos fora do staging', async () => {
    const h = harness()
    const pdf = await PDFDocument.create()
    pdf.addPage([612, 792])
    const bytes = Buffer.from(await pdf.save())
    let previewToken: string | null = null
    try {
      const uploaded = (await h.invoke(IPC.jobs.upload, {
        fileName: 'guia.pdf',
        bytesBase64: bytes.toString('base64'),
      })) as { stagingPath: string }
      const preview = (await h.invoke(IPC.jobs.preview, {
        stagingPath: uploaded.stagingPath,
      })) as { kind: string; picked: { token: string; pageCount: number; fileName: string } }
      previewToken = preview.picked.token

      expect(preview.kind).toBe('pdf')
      expect(preview.picked).toMatchObject({ pageCount: 1, fileName: 'guia.pdf' })
      const cached = await getCachedPdf(preview.picked.token)
      expect(cached.buffer).toEqual(bytes)
      await expect(
        h.invoke(IPC.jobs.preview, { stagingPath: 'Cliente A\\documento.pdf' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' })
      const textUpload = (await h.invoke(IPC.jobs.upload, {
        fileName: 'observacao.txt',
        bytesBase64: Buffer.from('Competência manual: novembro de 2026', 'utf8').toString('base64'),
      })) as { stagingPath: string }
      const textPreview = (await h.invoke(IPC.jobs.preview, {
        stagingPath: textUpload.stagingPath,
      })) as { kind: string; text: string }
      expect(textPreview).toEqual({
        kind: 'text',
        fileName: 'observacao.txt',
        text: 'Competência manual: novembro de 2026',
      })
      const discarded = await h.invoke(IPC.jobs.discard, {
        stagingPath: textUpload.stagingPath,
      })
      expect(discarded).toMatchObject({ discarded: true, archivedFileDeleted: false })
      expect(existsSync(path.join(h.root, ...textUpload.stagingPath.split('\\')))).toBe(false)
      expect(existsSync(path.join(h.root, '.quarantine'))).toBe(false)
    } finally {
      if (previewToken) releaseCachedPdf(previewToken)
      h.close()
    }
  })

  it('só marca duplicidade quando os mesmos bytes já foram protocolados', async () => {
    const h = harness()
    const pair = { clientId: h.clientId, obligationId: h.obligationId }
    upsertMandate(h.db, { ...pair, mandateId: 'MANDATO-1', consentAt: CONSENT_AT })
    try {
      const file = eligibleFile(h, 'c'.repeat(64))
      await h.invoke(IPC.obligations.protocol, { fileId: file.id, decision: 'register' })

      const exact = await h.invoke(IPC.obligations.documents, {
        ...pair,
        competence: file.competence,
        sha256: 'c'.repeat(64),
      })
      const differentBytes = await h.invoke(IPC.obligations.documents, {
        ...pair,
        competence: file.competence,
        sha256: 'd'.repeat(64),
      })
      expect(exact).toMatchObject({ duplicateExists: true })
      expect(differentBytes).toMatchObject({ duplicateExists: false })
    } finally {
      h.close()
    }
  })

  it('descartar da conferência apaga o arquivo sem quarentena nem duplicidade residual', async () => {
    const h = harness()
    const bytes = Buffer.from('%PDF-1.4 documento temporário de conferência')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    try {
      const uploaded = (await h.invoke(IPC.jobs.upload, {
        fileName: 'manual.pdf',
        bytesBase64: bytes.toString('base64'),
      })) as { stagingPath: string }
      const prepared = (await h.invoke(IPC.jobs.submit, {
        kind: 'extract',
        clientId: h.clientId,
        obligationId: h.obligationId,
        sourcePath: uploaded.stagingPath,
        preconfirm: true,
      })) as { jobId: string }
      const archived = (await h.invoke(IPC.jobs.commit, {
        jobId: prepared.jobId,
        mode: 'review',
        competence: '2026-01',
        manualData: { value: '125,50', barcode: null },
      })) as { id: string; relativePath: string }
      const discarded = await h.invoke(IPC.jobs.discard, {
        jobId: prepared.jobId,
        fileId: archived.id,
      })

      expect(discarded).toMatchObject({ discarded: true, archivedFileDeleted: true })
      expect(existsSync(path.join(h.root, ...uploaded.stagingPath.split('\\')))).toBe(false)
      expect(existsSync(path.join(h.root, ...archived.relativePath.split('\\')))).toBe(false)
      expect(existsSync(path.join(h.root, '.quarantine'))).toBe(false)
      expect(
        await h.invoke(IPC.obligations.documents, {
          clientId: h.clientId,
          obligationId: h.obligationId,
          competence: '2026-01',
          sha256,
        }),
      ).toMatchObject({ duplicateExists: false })
    } finally {
      h.close()
    }
  })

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
    })) as {
      deliveryId: string
      file: { protocolStatus: string; relativePath: string; competence: string }
    }
    expect(result.deliveryId).toBeTruthy()
    expect(result.file.protocolStatus).toBe('registered')
    const [year, month] = (result.file.competence ?? '').split('-')
    expect(result.file.relativePath).toBe(
      `Cliente A\\DEPARTAMENTOS\\FISCAL\\PGDAS DEC\\${year}\\${month}.${year}\\PGDAS DEC.pdf`,
    )
    expect(existsSync(path.join(h.root, ...result.file.relativePath.split('\\')))).toBe(true)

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

  it('files.previewDocument abre por id o documento arquivado (olhinho da substituição)', async () => {
    const h = harness()
    let token: string | null = null
    try {
      const file = eligibleFile(h)
      const pdf = await PDFDocument.create()
      pdf.addPage([612, 792])
      writeFileSync(
        path.join(h.root, ...file.relativePath.split('\\')),
        Buffer.from(await pdf.save()),
      )
      const preview = (await h.invoke(IPC.files.previewDocument, { fileId: file.id })) as {
        kind: string
        picked: { token: string; fileName: string }
      }
      token = preview.picked.token
      expect(preview.kind).toBe('pdf')
      expect(preview.picked.fileName).toBe(file.storedName)
    } finally {
      if (token) releaseCachedPdf(token)
      h.close()
    }
  })

  it('substituir um documento específico preserva os demais protocolos da competência', async () => {
    const h = harness()
    const pair = { clientId: h.clientId, obligationId: h.obligationId }
    upsertMandate(h.db, { ...pair, mandateId: 'MANDATO-1', consentAt: CONSENT_AT })
    try {
      const principal = eligibleFile(h, '1'.repeat(64))
      const complemento = eligibleFile(h, '2'.repeat(64))
      const novo = eligibleFile(h, '3'.repeat(64))
      for (const file of [principal, complemento, novo]) {
        updateDocumentFile(h.db, file.id, { competence: '2026-07' })
      }
      await h.invoke(IPC.obligations.protocol, { fileId: principal.id, decision: 'register' })
      await h.invoke(IPC.obligations.protocol, { fileId: complemento.id, decision: 'complement' })

      const before = (await h.invoke(IPC.obligations.documents, {
        ...pair,
        competence: '2026-07',
      })) as {
        protocoled: Array<{
          fileId: string
          fileName: string
          protocoledAt: string | null
          traceCode: string | null
        }>
      }
      expect(before.protocoled.map((entry) => entry.fileId).sort()).toEqual(
        [principal.id, complemento.id].sort(),
      )
      // O painel mostra nome do arquivo e data do protocolo de cada protocolado.
      expect(before.protocoled).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            fileId: principal.id,
            fileName: getDocumentFile(h.db, principal.id)?.storedName,
          }),
        ]),
      )
      expect(before.protocoled.every((entry) => entry.protocoledAt)).toBe(true)
      // Cada documento protocolado carrega um código de rastreio AUR único.
      expect(
        before.protocoled.every((entry) => /^AUR-[A-Z0-9]{6}-\d{3}$/.test(entry.traceCode ?? '')),
      ).toBe(true)
      expect(new Set(before.protocoled.map((entry) => entry.traceCode)).size).toBe(
        before.protocoled.length,
      )

      const replaced = (await h.invoke(IPC.obligations.protocol, {
        fileId: novo.id,
        decision: 'replace',
        targetFileId: complemento.id,
      })) as { replacedFileId?: string; file: { protocolStatus: string } }
      expect(replaced.replacedFileId).toBe(complemento.id)
      expect(replaced.file.protocolStatus).toBe('registered')
      expect(getDocumentFile(h.db, complemento.id)?.protocolStatus).toBe('superseded')
      // O principal da competência continua ativo.
      expect(getDocumentFile(h.db, principal.id)?.protocolStatus).toBe('registered')

      const after = (await h.invoke(IPC.obligations.documents, {
        ...pair,
        competence: '2026-07',
      })) as {
        protocoled: Array<{ fileId: string; fileName: string; protocoledAt: string | null }>
      }
      expect(after.protocoled.map((entry) => entry.fileId).sort()).toEqual(
        [principal.id, novo.id].sort(),
      )
      expect(after.protocoled).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            fileId: novo.id,
            fileName: getDocumentFile(h.db, novo.id)?.storedName,
          }),
        ]),
      )
      expect(after.protocoled.every((entry) => entry.protocoledAt)).toBe(true)

      // Ground truth persistido a cada protocolo (alimenta CaseIndex/calibração).
      const labels = listRecentRecognitionLabels(h.db, 10)
      expect(labels.length).toBeGreaterThanOrEqual(2)
      expect(labels.every((label) => label.decision === 'accepted')).toBe(true)
      expect(labels[0]?.evidenceSnapshotJson).toBeTruthy()
    } finally {
      h.close()
    }
  })

  it('cada protocolo recebe código de rastreio AUR único e imutável', async () => {
    const h = harness()
    const pair = { clientId: h.clientId, obligationId: h.obligationId }
    upsertMandate(h.db, { ...pair, mandateId: 'MANDATO-1', consentAt: CONSENT_AT })
    try {
      const primeiro = eligibleFile(h, '4'.repeat(64))
      const segundo = eligibleFile(h, '5'.repeat(64))
      await h.invoke(IPC.obligations.protocol, { fileId: primeiro.id, decision: 'register' })
      await h.invoke(IPC.obligations.protocol, { fileId: segundo.id, decision: 'register' })

      const registros = (await h.invoke(IPC.files.protocolRecords, { limit: 10 })) as Array<{
        fileId: string
        traceCode: string | null
      }>
      const codigos = registros.map((registro) => registro.traceCode)
      expect(codigos.every((codigo) => /^AUR-[A-Z0-9]{6}-\d{3}$/.test(codigo ?? ''))).toBe(true)
      expect(new Set(codigos).size).toBe(codigos.length)

      // Reabrir a lista ou mover o arquivo não troca o código já emitido.
      const antes = registros.find((registro) => registro.fileId === primeiro.id)?.traceCode
      const novamente = (await h.invoke(IPC.files.protocolRecords, { limit: 10 })) as Array<{
        fileId: string
        traceCode: string | null
      }>
      expect(novamente.find((registro) => registro.fileId === primeiro.id)?.traceCode).toBe(antes)
    } finally {
      h.close()
    }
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
