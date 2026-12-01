import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  findByDestination,
  getDocumentFile,
  listByClientObligationCompetence,
  listDocumentFiles,
  updateDocumentFile,
  upsertDocumentFile,
} from '../../electron/main/db/repositories/document-files'
import {
  acquireJob,
  cancelJob,
  completeJob,
  createJob,
  failJob,
  getJob,
  listJobs,
  releaseStaleLeases,
  retryJob,
  setJobPreview,
} from '../../electron/main/db/repositories/document-jobs'
import {
  archiveTemplate,
  createTemplate,
  getTemplate,
  linkTemplateToClient,
  listTemplateClientIds,
  listTemplates,
  replicateTemplate,
  updateTemplateVersion,
} from '../../electron/main/db/repositories/document-templates'
import { createDepartment, createObligation } from '../../electron/main/db/repositories/obligations'
import type { DocumentAnchor } from '../../shared/types'

const CPF_1 = '52998224725'
const CPF_2 = '11144477735'

const anchors: DocumentAnchor[] = [
  {
    page: 1,
    bbox: { x: 0.1, y: 0.1, width: 0.3, height: 0.05 },
    anchorText: 'COMPETÊNCIA',
    fieldName: 'competencia',
    type: 'competence',
    strategy: 'label-right',
    multiline: true,
    confidence: 'high',
  },
]

function setup() {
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
  const clientA = createClient(context.db, { type: 'PF', name: 'Cliente A', document: CPF_1 })
  const clientB = createClient(context.db, { type: 'PF', name: 'Cliente B', document: CPF_2 })
  return { ...context, department, obligation, clientA, clientB }
}

describe('repositório de templates', () => {
  it('cria v1 e revalida as âncoras com Zod', () => {
    const { db, close } = setup()
    try {
      const template = createTemplate(db, {
        name: 'PGDAS',
        regime: 'simples',
        anchors,
        sourceHash: 'a'.repeat(64),
      })
      expect(template.version).toBe(1)
      expect(template.active).toBe(true)
      expect(template.hasVisualSource).toBe(false)
      expect(template.anchors).toHaveLength(1)
      expect(template.layoutSignature).toMatch(/^[a-f0-9]{64}$/)
      expect(getTemplate(db, template.id)?.name).toBe('PGDAS')
      expect(() =>
        createTemplate(db, {
          name: 'Inválido',
          anchors: [{ ...anchors[0]!, page: 0 }],
          sourceHash: 'a'.repeat(64),
        }),
      ).toThrow()
    } finally {
      close()
    }
  })

  it('edição atualiza o mesmo molde, sem criar uma linha duplicada', () => {
    const { db, close } = setup()
    try {
      const first = createTemplate(db, {
        name: 'PGDAS',
        anchors,
        sourceHash: 'a'.repeat(64),
      })
      const second = updateTemplateVersion(db, {
        id: first.id,
        anchors: [{ ...anchors[0]!, anchorText: 'PERÍODO' }],
      })
      expect(second.version).toBe(2)
      expect(second.id).toBe(first.id)
      expect(getTemplate(db, first.id)?.version).toBe(2)
      expect(second.layoutSignature).not.toBe(first.layoutSignature)
      expect(listTemplates(db)).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('arquiva uma parametrização sem apagá-la de referências históricas', () => {
    const { db, close } = setup()
    try {
      const template = createTemplate(
        db,
        {
          name: 'ISS Fortaleza',
          anchors,
          sourceHash: 'a'.repeat(64),
        },
        {
          visualSourcePath: '.robot-templates\\template-source\\source.pdf',
          visualSourceName: 'iss-fortaleza.pdf',
        },
      )
      expect(template.hasVisualSource).toBe(true)
      const result = archiveTemplate(db, template.id)
      expect(result.template.active).toBe(false)
      expect(result.visualSourcePath).toBe('.robot-templates\\template-source\\source.pdf')
      expect(getTemplate(db, template.id)?.active).toBe(false)
      expect(listTemplates(db)).toHaveLength(0)
      const replacement = createTemplate(db, {
        name: 'ISS Fortaleza',
        anchors,
        sourceHash: 'b'.repeat(64),
      })
      expect(replacement.id).not.toBe(template.id)
      expect(replacement.version).toBe(1)
      expect(listTemplates(db)).toEqual([replacement])
    } finally {
      close()
    }
  })

  it('replicação é idempotente e falha parcial não aborta o lote (F-04)', () => {
    const { db, close, clientA, clientB } = setup()
    try {
      const template = createTemplate(db, {
        name: 'PGDAS',
        anchors,
        sourceHash: 'a'.repeat(64),
      })
      const first = replicateTemplate(db, template.id, [
        clientA.id,
        clientB.id,
        'cliente-inexistente',
      ])
      expect(first).toEqual({ created: 2, skipped: 1 })
      const second = replicateTemplate(db, template.id, [clientA.id, clientB.id])
      expect(second).toEqual({ created: 0, skipped: 2 })
      expect(listTemplateClientIds(db, template.id)).toHaveLength(2)
      expect(listTemplates(db, clientA.id)).toHaveLength(1)
      expect(linkTemplateToClient(db, template.id, clientA.id).created).toBe(false)
    } finally {
      close()
    }
  })
})

describe('repositório de arquivos', () => {
  it('insert/upsert idempotente e conflito de destino', () => {
    const { db, close, clientA, obligation } = setup()
    try {
      const input = {
        clientId: clientA.id,
        obligationId: obligation.id,
        relativePath: 'Cliente A\\PGDAS DEC\\PGDAS DEC -> 10.2026.pdf',
        storedName: 'PGDAS DEC -> 10.2026.pdf',
        competence: '2026-10',
        sha256: 'b'.repeat(64),
        confidence: 92,
      }
      const file = createDocumentFile(db, input)
      expect(file.status).toBe('staged')
      expect(() => createDocumentFile(db, input)).toThrow()
      expect(findByDestination(db, input)?.id).toBe(file.id)
      expect(upsertDocumentFile(db, { ...input, confidence: 80 }).id).toBe(file.id)
      expect(getDocumentFile(db, file.id)?.confidence).toBe(80)
      expect(updateDocumentFile(db, file.id, { status: 'archived' }).status).toBe('archived')
    } finally {
      close()
    }
  })

  it('query do painel usa cliente/obrigação/competência e não expõe absoluto', () => {
    const { db, close, clientA, clientB, obligation } = setup()
    try {
      for (const [client, competence] of [
        [clientA, '2026-10'],
        [clientA, '2026-11'],
        [clientB, '2026-10'],
      ] as const) {
        createDocumentFile(db, {
          clientId: client.id,
          obligationId: obligation.id,
          relativePath: `${client.name}\\PGDAS DEC\\arquivo.pdf`,
          storedName: `arquivo-${competence}.pdf`,
          competence,
          confidence: 91,
        })
      }
      const items = listByClientObligationCompetence(db, {
        clientId: clientA.id,
        obligationId: obligation.id,
        competence: '2026-10',
      })
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({ clientId: clientA.id, competence: '2026-10' })
      expect(JSON.stringify(items)).not.toContain('C:\\')
      expect(listDocumentFiles(db, { clientId: clientA.id, limit: 1 }).items).toHaveLength(1)
    } finally {
      close()
    }
  })
})

describe('fila persistente com lease (D6)', () => {
  it('idempotência por chave, lease exclusivo, retry e cancelamento', () => {
    const { db, close, clientA, obligation } = setup()
    try {
      const input = {
        idempotencyKey: 'sha|root|template|client|obligation|2026-10',
        kind: 'extract' as const,
        clientId: clientA.id,
        obligationId: obligation.id,
        sourcePath: 'staging\\arquivo.pdf',
      }
      const job = createJob(db, input)
      expect(createJob(db, input).id).toBe(job.id)
      expect(listJobs(db, { status: 'queued' })).toHaveLength(1)

      const acquired = acquireJob(db, job.id, { leaseMs: 60_000, now: '2026-11-28T12:00:00.000Z' })
      expect(acquired?.status).toBe('running')
      expect(acquired?.attempts).toBe(1)
      expect(acquireJob(db, job.id, { leaseMs: 60_000 })).toBeNull()

      expect(() => retryJob(db, job.id)).toThrow()
      expect(failJob(db, job.id, 'WORKER_TIMEOUT').status).toBe('failed')
      expect(retryJob(db, job.id).status).toBe('queued')

      expect(
        setJobPreview(db, job.id, {
          jobId: job.id,
          sourcePath: 'staging\\arquivo.pdf',
          targetRelativePath: 'Cliente A\\PGDAS DEC\\arquivo.pdf',
          clientId: clientA.id,
          obligationId: obligation.id,
          competence: '2026-10',
          documentType: 'PGDAS DEC',
          protocolo: null,
          confidence: 95,
          templateVersion: 1,
          sha256: 'c'.repeat(64),
          warnings: [],
          autoProtocolEligible: true,
          attentionReason: null,
        }).preview?.confidence,
      ).toBe(95)

      // `now` explícito: sem ele o lease usa o relógio real e o teste passa a
      // depender da data de execução (o release abaixo é 2026-11-29).
      expect(
        acquireJob(db, job.id, { leaseMs: 1000, now: '2026-11-28T00:00:00.000Z' })?.status,
      ).toBe('running')
      expect(releaseStaleLeases(db, '2026-11-29T00:00:00.000Z')).toBe(1)
      expect(getJob(db, job.id)?.status).toBe('queued')
      expect(completeJob(db, job.id).status).toBe('done')
    } finally {
      close()
    }
  })

  it('falhas repetidas viram dead e cancelamento é observável', () => {
    const { db, close, clientA } = setup()
    try {
      const job = createJob(db, {
        idempotencyKey: 'k-dead',
        kind: 'archive',
        clientId: clientA.id,
        sourcePath: 'staging\\x.pdf',
      })
      failJob(db, job.id, 'INVALID_PDF', { dead: true })
      expect(getJob(db, job.id)?.status).toBe('dead')
      expect(() => cancelJob(db, job.id)).toThrow()
      const another = createJob(db, {
        idempotencyKey: 'k-cancel',
        kind: 'replicate',
        sourcePath: 'staging\\y.pdf',
      })
      expect(cancelJob(db, another.id).lastErrorCode).toBe('CANCELLED')
    } finally {
      close()
    }
  })
})
