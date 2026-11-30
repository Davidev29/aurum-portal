import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { documentTemplates } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import { listDocumentFiles } from '../../electron/main/db/repositories/document-files'
import { createTemplate } from '../../electron/main/db/repositories/document-templates'
import { createDepartment, createObligation } from '../../electron/main/db/repositories/obligations'
import {
  buildLogicalName,
  buildStoredName,
  classifyAttention,
  commitArchive,
  parseCompetenceValue,
  prepareArchive,
  resolveCompetence,
  validateLayout,
  type DocumentAutomationDeps,
} from '../../electron/main/documents/automation'
import { FakeExtractionAdapter } from '../../electron/main/documents/extract-worker-client'
import type { FileAuditEventInput } from '../../electron/main/files/audit'
import type { AnchorHit, AppSettings, DocumentAnchor } from '../../shared/types'

const CPF_A = '52998224725'
const CPF_B = '11144477735'
const SHARED_HASH = 'b'.repeat(64)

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
]

function hit(fieldName: string, value: string, confidence = 95): AnchorHit {
  return {
    fieldName,
    value,
    confidence,
    method: 'region-text',
    bbox: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 },
    strategy: 'region-text',
  }
}

async function setup() {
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
  const clientA = createClient(context.db, { type: 'PF', name: 'Cliente A', document: CPF_A })
  const clientB = createClient(context.db, { type: 'PF', name: 'Cliente B', document: CPF_B })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-automation-'))
  await fs.mkdir(path.join(root, 'staging'), { recursive: true })
  const sourcePath = 'staging\\doc.pdf'
  await fs.writeFile(path.join(root, 'staging', 'doc.pdf'), '%PDF-1.4 conteúdo de teste')

  const template = createTemplate(context.db, {
    name: 'PGDAS',
    regime: 'simples',
    anchors,
    sourceHash: SHARED_HASH,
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
  } as AppSettings
  const audits: FileAuditEventInput[] = []
  const broadcasts: Array<{ channel: string; payload?: unknown }> = []
  const adapter = new FakeExtractionAdapter({
    hash: () => SHARED_HASH,
    hitsByHash: {
      [SHARED_HASH]: [hit('competencia', '11/2026'), hit('protocolo', 'PROTO-123456', 94)],
    },
  })
  const deps: DocumentAutomationDeps = {
    db: context.db,
    adapter,
    getSettings: () => settings,
    resource: () => 'files:root-1:abcdef0123456789',
    audit: (event) => audits.push(event),
    broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
  }
  return {
    ...context,
    root,
    sourcePath,
    template,
    settings,
    audits,
    broadcasts,
    deps,
    obligation,
    clientA,
    clientB,
  }
}

describe('competência canônica e classificação', () => {
  it('reconhece todos os formatos declarados e rejeita mês inválido', () => {
    expect(parseCompetenceValue('11.2026', 2026)).toEqual({ competence: '2026-11', invalid: false })
    expect(parseCompetenceValue('11/2026', 2026).competence).toBe('2026-11')
    expect(parseCompetenceValue('202611', 2026).competence).toBe('2026-11')
    expect(parseCompetenceValue('112026', 2026).competence).toBe('2026-11')
    expect(parseCompetenceValue('nov/2026', 2026).competence).toBe('2026-11')
    expect(parseCompetenceValue('13.2026', 2026)).toMatchObject({ invalid: true })
    expect(parseCompetenceValue('', 2026).competence).toBe(null)
  })

  it('prioriza protocolo > texto > OCR e detecta ambiguidade', () => {
    expect(
      resolveCompetence([
        { value: '11/2026', source: 'text' },
        { value: '12.2025', source: 'protocol' },
        { value: '01/2024', source: 'ocr' },
      ]).competence,
    ).toBe('2025-12')
    expect(
      resolveCompetence([
        { value: '11/2026', source: 'text' },
        { value: '10/2026', source: 'text' },
      ]),
    ).toMatchObject({ errorCode: 'AMBIGUOUS_COMPETENCE' })
    expect(resolveCompetence([{ value: '13/2026', source: 'text' }])).toMatchObject({
      errorCode: 'INVALID_MONTH',
    })
    expect(resolveCompetence([])).toMatchObject({ errorCode: 'MISSING_COMPETENCE' })
  })

  it('classifica 90/91 como elegíveis e 89 como atenção', () => {
    const base = {
      hasTemplate: true,
      layoutValid: true,
      competence: '2026-11',
      protocolo: 'PROTO-123456',
      hasConflictingProtocol: false,
      mandateId: 'mandate-1',
      autoProtocolEnabled: true,
    }
    expect(classifyAttention({ ...base, confidence: 91 })).toMatchObject({
      attentionReason: null,
      autoProtocolEligible: true,
    })
    expect(classifyAttention({ ...base, confidence: 89 })).toMatchObject({
      attentionReason: 'low-confidence',
      autoProtocolEligible: false,
    })
    expect(classifyAttention({ ...base, confidence: 95, hasTemplate: false }).attentionReason).toBe(
      'no-template',
    )
  })

  it('nome final e validação de layout fail-closed', async () => {
    const context = await setup()
    try {
      // Lógico mantém `->`; físico troca só o separador (`>` é ilegal no Windows).
      expect(buildLogicalName('PGDAS DEC', '2026-11', '.pdf')).toBe('PGDAS DEC -> 11.2026.pdf')
      expect(buildStoredName('PGDAS DEC', '2026-11', '.pdf')).toBe('PGDAS DEC - 11.2026.pdf')
      expect(() => validateLayout({ ...context.template, layoutSignature: 'wrong' }, [])).toThrow(
        /layout/i,
      )
      expect(() => validateLayout(context.template, [hit('competencia', '11/2026')])).toThrow(
        /âncora/i,
      )
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })
})

describe('pipeline prepare/commit', () => {
  it('prepare não escreve no destino e devolve diff + warnings', async () => {
    const context = await setup()
    try {
      const prepared = await prepareArchive(context.deps, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: context.template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'PGDAS',
        obligationLabel: 'PGDAS',
        mandateId: 'mandate-1',
        autoProtocolEnabled: true,
      })
      expect(prepared.competence).toBe('2026-11')
      expect(prepared.autoProtocolEligible).toBe(true)
      expect(prepared.attentionReason).toBe(null)
      expect(prepared.targetRelativePath).toContain('PGDAS - 11.2026.pdf')
      expect(prepared.documentType).toBe('PGDAS -> 11.2026.pdf')
      expect(prepared.warnings).toEqual([])
      await expect(fs.stat(path.join(context.root, 'Cliente-A'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      expect(context.audits.at(-1)?.type).toBe('file.extracted')
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })

  it('commit grava com wx, registra arquivo e é idempotente', async () => {
    const context = await setup()
    try {
      const prepared = await prepareArchive(context.deps, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: context.template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'PGDAS',
        obligationLabel: 'PGDAS',
        mandateId: 'mandate-1',
      })
      const file = await commitArchive(context.deps, {
        jobId: prepared.jobId,
        mode: 'direct',
        mandateId: 'mandate-1',
      })
      expect(file.status).toBe('archived')
      expect(file.storedName).toBe('PGDAS - 11.2026.pdf')
      expect(file.documentType).toBe('PGDAS -> 11.2026.pdf')
      expect(await fs.readFile(path.join(context.root, file.relativePath))).toBeInstanceOf(Buffer)
      expect(context.audits.some((event) => event.type === 'file.archived')).toBe(true)

      const again = await commitArchive(context.deps, { jobId: prepared.jobId, mode: 'review' })
      expect(again.id).toBe(file.id)
      expect(listDocumentFiles(context.db, { clientId: context.clientA.id }).items).toHaveLength(1)
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })

  it('colisão de destino recebe sufixo (2) sem sobrescrever', async () => {
    const context = await setup()
    try {
      const input = {
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: context.template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'PGDAS',
        obligationLabel: 'PGDAS',
      }
      const first = await prepareArchive(context.deps, {
        ...input,
        clientId: context.clientA.id,
      })
      const second = await prepareArchive(context.deps, {
        ...input,
        clientId: context.clientB.id,
      })
      await commitArchive(context.deps, { jobId: first.jobId, mode: 'review' })
      const secondFile = await commitArchive(context.deps, { jobId: second.jobId, mode: 'review' })
      expect(secondFile.storedName).toBe('PGDAS - 11.2026 (2).pdf')
      const firstFile = listDocumentFiles(context.db, { clientId: context.clientA.id }).items[0]!
      expect(await fs.readFile(path.join(context.root, firstFile.relativePath), 'utf8')).toContain(
        '%PDF-1.4',
      )
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })

  it('mtime alterado entre prepare e commit gera CONFLICT', async () => {
    const context = await setup()
    try {
      const prepared = await prepareArchive(context.deps, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: context.template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'PGDAS',
      })
      const source = path.join(context.root, 'staging', 'doc.pdf')
      const future = new Date(Date.now() + 60_000)
      await fs.utimes(source, future, future)
      await expect(
        commitArchive(context.deps, { jobId: prepared.jobId, mode: 'review' }),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(fs.stat(path.join(context.root, 'Cliente-A', 'PGDAS'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })

  it('template com assinatura divergente cai em atenção', async () => {
    const context = await setup()
    try {
      context.db
        .update(documentTemplates)
        .set({ layoutSignature: 'divergente' })
        .where(eq(documentTemplates.id, context.template.id))
        .run()
      const prepared = await prepareArchive(context.deps, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: context.template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'PGDAS',
      })
      expect(prepared.attentionReason).toBe('template-mismatch')
      expect(prepared.autoProtocolEligible).toBe(false)
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })

  it('feature flag desligada bloqueia prepare e commit', async () => {
    const context = await setup()
    try {
      context.settings.filesModuleEnabled = false
      await expect(
        prepareArchive(context.deps, {
          clientId: context.clientA.id,
          obligationId: context.obligation.id,
          sourcePath: context.sourcePath,
        }),
      ).rejects.toMatchObject({ code: 'UNAVAILABLE' })
      await expect(
        commitArchive(context.deps, { jobId: 'qualquer', mode: 'review' }),
      ).rejects.toMatchObject({ code: 'UNAVAILABLE' })
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })
})
