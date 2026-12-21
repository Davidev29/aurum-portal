import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { documentTemplates } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  listDocumentFiles,
  updateDocumentFile,
} from '../../electron/main/db/repositories/document-files'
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
import { sha256Hex } from '../../electron/main/files/storage'
import { buildRecognitionEvidence } from '../../shared/recognition-evidence'
import type { AnchorHit, AppSettings, DocumentAnchor } from '../../shared/types'

const CNPJ_A = '11222333000181'
const CPF_B = '11144477735'
const SHARED_HASH = 'b'.repeat(64)

const anchors: DocumentAnchor[] = [
  {
    page: 1,
    bbox: { x: 0.1, y: 0.05, width: 0.4, height: 0.05 },
    anchorText: 'TIPO',
    fieldName: 'tipo',
    type: 'documentType',
    strategy: 'region-text',
    multiline: false,
    confidence: 'high',
  },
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
  const clientA = createClient(context.db, {
    type: 'PJ',
    name: 'Acme Comercio Ltda',
    document: CNPJ_A,
  })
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
      [SHARED_HASH]: [
        hit('tipo', 'PGDAS'),
        hit('competencia', '11/2026'),
        hit('protocolo', 'PROTO-123456', 94),
        hit('cnpj_cliente', '11.222.333/0001-81'),
      ],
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
    expect(parseCompetenceValue('Competência: Novembro de 2026', 2026).competence).toBe('2026-11')
    expect(parseCompetenceValue('13.2026', 2026)).toMatchObject({ invalid: true })
    expect(parseCompetenceValue('', 2026).competence).toBe(null)
  })

  it('resolve competência pela âncora tipada mesmo com nome técnico campo_N', async () => {
    const context = await setup()
    try {
      const typedAnchors = [
        { ...anchors[0]!, fieldName: 'campo_5', anchorText: undefined },
        anchors[1]!,
      ]
      const template = createTemplate(context.db, {
        name: 'PGDAS campo semântico',
        regime: 'simples',
        anchors: typedAnchors,
        sourceHash: SHARED_HASH,
      })
      const deps: DocumentAutomationDeps = {
        ...context.deps,
        adapter: {
          extract: async ({ anchors: requested }) =>
            requested.map((anchor) =>
              hit(
                anchor.fieldName,
                anchor.type === 'competence'
                  ? 'Competência: Novembro de 2026'
                  : anchor.type === 'partner'
                    ? '11.222.333/0001-81'
                    : 'PROTO-123456',
                90,
              ),
            ),
        },
      }

      const prepared = await prepareArchive(deps, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'PGDAS',
      })

      expect(prepared.competence).toBe('2026-11')
      expect(prepared.attentionReason).not.toBe('missing-competence')
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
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

  it('evidência em revisão bloqueia auto mesmo com média alta', () => {
    const evidence = buildRecognitionEvidence({
      templateId: 't1',
      provas: { 'identity-anchors': 'pass', 'cnpj-client': 'fail' },
      applicable: ['identity-anchors', 'cnpj-client'],
    })
    const result = classifyAttention({
      confidence: 99,
      evidence,
      hasTemplate: true,
      layoutValid: true,
      competence: '2026-11',
      protocolo: 'PROTO-123456',
      hasConflictingProtocol: false,
      mandateId: 'mandate-1',
      autoProtocolEnabled: true,
    })
    expect(result.autoProtocolEligible).toBe(false)
    expect(result.attentionReason).toBe('low-confidence')
    expect(result.evidence?.status).toBe('review')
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
  it('eleva a 100% somente quando CNPJ, razão social, layout e competência são validados', async () => {
    const context = await setup()
    try {
      const verifiedClient = context.clientA
      const strictAnchors: DocumentAnchor[] = [
        {
          ...anchors[0]!,
          fieldName: 'tipo',
          type: 'documentType',
          anchorText: 'CERTIFICADO DE ESCRITURAÇÃO',
        },
        {
          ...anchors[0]!,
          fieldName: 'cnpj',
          type: 'partner',
          anchorText: 'CNPJ',
        },
        {
          ...anchors[0]!,
          fieldName: 'razao_social_cliente',
          type: 'clientName',
          anchorText: 'NOME EMPRESARIAL',
        },
        {
          ...anchors[0]!,
          fieldName: 'competencia',
          type: 'competence',
          anchorText: 'COMPETÊNCIA',
        },
        {
          ...anchors[1]!,
          fieldName: 'protocolo',
          type: 'protocol',
        },
      ]
      const template = createTemplate(context.db, {
        name: 'Certificado de escrituração',
        regime: 'generic',
        anchors: strictAnchors,
        sourceHash: SHARED_HASH,
      })
      const deps: DocumentAutomationDeps = {
        ...context.deps,
        adapter: new FakeExtractionAdapter({
          hash: () => SHARED_HASH,
          hitsByHash: {
            [SHARED_HASH]: [
              hit('tipo', 'CERTIFICADO DE ESCRITURAÇÃO', 80),
              hit('cnpj', '11.222.333/0001-81', 80),
              hit('razao_social_cliente', 'ACME COMÉRCIO LTDA.', 80),
              hit('competencia', '11/2026', 80),
              hit('protocolo', 'PROTO-123456', 80),
            ],
          },
        }),
      }

      const prepared = await prepareArchive(deps, {
        clientId: verifiedClient.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: template.id,
        clientFolder: 'Acme Comercio Ltda',
        obligationFolder: 'CERT-ISS',
        mandateId: 'mandate-1',
        autoProtocolEnabled: true,
      })

      expect(prepared.confidence).toBe(80)
      expect(prepared.evidence).toMatchObject({ nivel: 4, status: 'auto' })
      expect(prepared.autoProtocolEligible).toBe(true)
      expect(prepared.attentionReason).toBeNull()

      const wrongClient = await prepareArchive(deps, {
        clientId: context.clientB.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'CERT-ISS',
        mandateId: 'mandate-1',
        autoProtocolEnabled: true,
        protocolCompetence: '11/2026',
      })
      expect(wrongClient.confidence).toBe(80)
      expect(wrongClient.evidence?.status).toBe('review')
      expect(wrongClient.autoProtocolEligible).toBe(false)
      expect(wrongClient.attentionReason).toBe('template-mismatch')
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })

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

  it('invalida uma prévia duplicada quando o protocolo idêntico é removido', async () => {
    const context = await setup()
    try {
      const previous = createDocumentFile(context.db, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        relativePath: 'Cliente-A\\PGDAS\\anterior.pdf',
        storedName: 'anterior.pdf',
        competence: '2026-11',
        protocolo: 'PROTO-123456',
        sha256: sha256Hex(Buffer.from('%PDF-1.4 conteúdo de teste')),
        protocolStatus: 'registered',
        status: 'archived',
      })
      const input = {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: context.template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'PGDAS',
        obligationLabel: 'PGDAS',
        mandateId: 'mandate-1',
        autoProtocolEnabled: true,
      }

      const duplicatePreview = await prepareArchive(context.deps, input)
      expect(duplicatePreview.attentionReason).toBe('protocol-exists')
      expect(duplicatePreview.autoProtocolEligible).toBe(false)

      updateDocumentFile(context.db, previous.id, { status: 'deleted' })
      const cleanPreview = await prepareArchive(context.deps, input)
      expect(cleanPreview.idempotencyKey).not.toBe(duplicatePreview.idempotencyKey)
      expect(cleanPreview.attentionReason).toBeNull()
      expect(cleanPreview.autoProtocolEligible).toBe(true)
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

  it('commit preserva valor e código de barras da classificação manual', async () => {
    const context = await setup()
    try {
      const prepared = await prepareArchive(context.deps, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        clientFolder: 'Cliente-A',
        obligationFolder: 'PGDAS',
        obligationLabel: 'PGDAS',
        protocolCompetence: '11/2026',
      })
      const file = await commitArchive(context.deps, {
        jobId: prepared.jobId,
        mode: 'review',
        competence: '2026-11',
        manualData: { value: '125,50', barcode: '85800000001 2 25500123456 7 89012345678 9' },
      })
      expect(file.manualData).toEqual({
        value: '125,50',
        barcode: '85800000001 2 25500123456 7 89012345678 9',
      })
      expect(file.attentionReason).toBeNull()
      expect(file.autoProtocolEligible).toBe(false)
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

  it('certificado sem âncora de protocolo é elegível ao direto com mandato (sem falso positivo)', async () => {
    const context = await setup()
    try {
      const certAnchors: DocumentAnchor[] = [
        {
          ...anchors[0]!,
          fieldName: 'tipo_1',
          type: 'documentType',
          anchorText: 'CERTIFICADO',
        },
        {
          ...anchors[0]!,
          fieldName: 'cnpj_cliente',
          type: 'partner',
          anchorText: 'CNPJ',
        },
        {
          ...anchors[0]!,
          fieldName: 'competencia',
          type: 'competence',
          anchorText: 'COMPETÊNCIA',
        },
      ]
      const template = createTemplate(context.db, {
        name: 'Certificado sem protocolo',
        regime: 'generic',
        anchors: certAnchors,
        sourceHash: SHARED_HASH,
      })
      const deps: DocumentAutomationDeps = {
        ...context.deps,
        adapter: new FakeExtractionAdapter({
          hash: () => SHARED_HASH,
          hitsByHash: {
            [SHARED_HASH]: [
              hit('tipo_1', 'CERTIFICADO DE ESCRITURAÇÃO', 100),
              hit('cnpj_cliente', '11.222.333/0001-81', 100),
              hit('competencia', '11/2026', 100),
            ],
          },
        }),
      }
      const withoutMandate = await prepareArchive(deps, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'CERT-ISS',
        autoProtocolEnabled: true,
      })
      // Reconhecido (competência + identidade ok), mas direto indisponível sem mandato.
      expect(withoutMandate.competence).toBe('2026-11')
      expect(withoutMandate.evidence).toMatchObject({ nivel: 4, status: 'verificado' })
      expect(withoutMandate.autoProtocolEligible).toBe(false)
      expect(withoutMandate.attentionReason).toBeNull()

      const withMandate = await prepareArchive(deps, {
        clientId: context.clientA.id,
        obligationId: context.obligation.id,
        sourcePath: context.sourcePath,
        templateId: template.id,
        clientFolder: 'Cliente-A',
        obligationFolder: 'CERT-ISS',
        mandateId: 'mandate-1',
        autoProtocolEnabled: true,
      })
      // Mesmo molde, com mandato, vira verde direto — sem exigir conferência manual.
      expect(withMandate.autoProtocolEligible).toBe(true)
      expect(withMandate.attentionReason).toBeNull()
      expect(withMandate.idempotencyKey).not.toBe(withoutMandate.idempotencyKey)

      // Review + register funcionam mesmo sem mandato (conferência final, não lápis).
      const reviewed = await commitArchive(deps, {
        jobId: withoutMandate.jobId,
        mode: 'review',
      })
      expect(reviewed.status).toBe('archived')
    } finally {
      await fs.rm(context.root, { recursive: true, force: true })
      context.close()
    }
  })
})
