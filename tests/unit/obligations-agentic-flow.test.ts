import BetterSqlite3 from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  getDocumentFile,
} from '../../electron/main/db/repositories/document-files'
import {
  createDepartment,
  createObligation,
  listNotifications,
  setClientObligationLink,
  setDelivery,
  updateLink,
} from '../../electron/main/db/repositories/obligations'
import { generateDueNotifications } from '../../electron/main/notifications/obligations-scheduler'
import { findPendingCanonicalFiles } from '../../electron/main/files/canonical-worker'
import {
  nextProtocolTraceCode,
  recordProtocol,
} from '../../electron/main/db/repositories/protocol-records'
import { registerProtocol } from '../../electron/main/documents/protocol'
import { runCanonicalSweep } from '../../electron/main/files/canonical-worker'
import { MIGRATIONS } from '../../electron/main/db/migrations'
import { buildRecognitionEvidence, evidenceLevel } from '../../shared/recognition-evidence'
import {
  hasOfficialProtocolAnchor,
  isPaymentGuideBarcodeAnchor,
} from '../../shared/document-anchors'
import { recognizeDocument } from '../../src/lib/document-recognition'
import type { AnchorHit, DocumentAnchor, DocumentTemplate } from '../../shared/types'

const CPF = '52998224725'

function base() {
  const context = createDatabase(':memory:')
  const department = createDepartment(context.db, { name: 'Fiscal' })
  const obligation = createObligation(context.db, {
    name: 'DCTF',
    sigla: 'DCTF',
    departmentId: department.id,
    recurrence: 'mensal',
    dueRule: 'dia_fixo',
    diaFixo: 15,
    diaUtil: null,
    mesReferencia: null,
    antecedenciaNotificacaoDias: 7,
  })
  const client = createClient(context.db, { type: 'PF', name: 'Cliente A', document: CPF })
  return { ...context, department, obligation, client }
}

describe('fluxo agêntico de obrigações — invariantes de ponta a ponta', () => {
  it('v59 inicializa a sequência de rastreio mesmo em banco sem protocolos antigos', () => {
    const sqlite = new BetterSqlite3(':memory:')
    sqlite.exec('PRAGMA foreign_keys = OFF')
    try {
      for (const migration of [...MIGRATIONS]
        .sort((a, b) => a.version - b.version)
        .filter((item) => item.version <= 59)) {
        sqlite.exec(migration.sql)
      }
      expect(
        sqlite.prepare('SELECT value FROM protocol_trace_sequence WHERE id = 1').get(),
      ).toEqual({ value: 0 })
    } finally {
      sqlite.close()
    }
  })

  it('numeração de rastreio avança a sequência global a cada protocolo novo', () => {
    const db = base()
    try {
      const file = createDocumentFile(db.db, {
        clientId: db.client.id,
        obligationId: db.obligation.id,
        relativePath: 'Cliente A\\DCTF\\doc.pdf',
        storedName: 'doc.pdf',
        competence: '2026-11',
        status: 'archived',
        sha256: 'a'.repeat(64),
      })
      const first = recordProtocol(db.db, {
        fileId: file.id,
        clientId: db.client.id,
        obligationId: db.obligation.id,
        competence: '2026-11',
        relativePath: file.relativePath,
        storedName: file.storedName,
      })
      const next = nextProtocolTraceCode(db.db)
      expect(first.traceCode).toMatch(/^AUR-[A-Z0-9]{6}-\d{3}$/)
      expect(next).toMatch(/-00[12]$/)
    } finally {
      db.close()
    }
  })

  it('worker canônico nunca protocola nem dá baixa em arquivos sem decisão explícita', async () => {
    const db = base()
    try {
      for (const [id, protocolStatus] of [
        ['file-none', 'none'],
        ['file-keep', 'pending'],
      ] as const) {
        const file = createDocumentFile(db.db, {
          id,
          clientId: db.client.id,
          obligationId: db.obligation.id,
          relativePath: `Cliente A\\DCTF\\${id}.pdf`,
          storedName: `${id}.pdf`,
          competence: '2026-11',
          protocolStatus,
          autoProtocolEligible: true,
          status: 'archived',
          sha256: 'b'.repeat(64),
        })
        expect(file.protocolStatus).toBe(protocolStatus)
      }
      expect(findPendingCanonicalFiles(db.db)).toHaveLength(0)
      const deps = {
        db: db.db,
        getSettings: () => ({ filesRoot: null }),
        resource: () => 'files:root-1:abcdef0123456789',
        audit: () => undefined,
      }
      const result = await runCanonicalSweep(deps)
      expect(result.checked).toBe(0)
      expect(getDocumentFile(db.db, 'file-none')?.protocolStatus).toBe('none')
      expect(getDocumentFile(db.db, 'file-keep')?.protocolStatus).toBe('pending')
    } finally {
      db.close()
    }
  })

  it('register recusa segundo PDF da mesma competência mesmo com hash diferente', () => {
    const db = base()
    try {
      const principal = createDocumentFile(db.db, {
        id: 'principal',
        clientId: db.client.id,
        obligationId: db.obligation.id,
        relativePath: 'Cliente A\\DCTF\\1.pdf',
        storedName: '1.pdf',
        competence: '2026-11',
        protocolStatus: 'registered',
        status: 'archived',
        sha256: '1'.repeat(64),
      })
      const incoming = createDocumentFile(db.db, {
        id: 'incoming',
        clientId: db.client.id,
        obligationId: db.obligation.id,
        relativePath: 'Cliente A\\DCTF\\2.pdf',
        storedName: '2.pdf',
        competence: '2026-11',
        protocolStatus: 'none',
        status: 'archived',
        sha256: '2'.repeat(64),
      })
      const deps = {
        db: db.db,
        resource: () => 'files:root-1:abcdef0123456789',
        audit: () => undefined,
        registerDelivery: () => ({
          id: 'delivery-1',
          completedAt: '2026-12-15T00:00:00.000Z',
          dueDate: '2026-12-15',
        }),
      }
      expect(() => registerProtocol(deps, { fileId: incoming.id, decision: 'register' })).toThrow(
        /já existe protocolo/i,
      )
      expect(getDocumentFile(db.db, principal.id)?.protocolStatus).toBe('registered')
      expect(getDocumentFile(db.db, incoming.id)?.protocolStatus).toBe('none')
    } finally {
      db.close()
    }
  })

  it('prova n/a não trava o nível de evidência de moldes sem CNPJ ou competência', () => {
    const nivel = evidenceLevel(
      {
        'identity-anchors': 'pass',
        'cnpj-valid': 'n/a',
        'cnpj-client': 'n/a',
        'client-name': 'n/a',
        'competence-parsed': 'n/a',
        'competence-range': 'n/a',
        'obligation-active': 'pass',
        'protocol-official': 'n/a',
        'no-duplicate': 'pass',
      },
      ['identity-anchors', 'cnpj-client', 'obligation-active', 'no-duplicate'],
    )
    expect(nivel).toBe(4)
    expect(
      buildRecognitionEvidence({
        templateId: 't1',
        provas: { 'identity-anchors': 'pass', 'cnpj-client': 'n/a', 'obligation-active': 'pass' },
        applicable: ['identity-anchors', 'obligation-active'],
      }).status,
    ).toBe('review')
  })

  it('código de barras de guia não exige protocolo oficial', () => {
    const barcode = {
      page: 1,
      bbox: { x: 0, y: 0, width: 0.1, height: 0.05 },
      strategy: 'region-text' as const,
      multiline: false,
      confidence: 'high' as const,
      fieldName: 'codigo_barras',
      type: 'protocol' as const,
    }
    expect(isPaymentGuideBarcodeAnchor(barcode)).toBe(true)
    expect(hasOfficialProtocolAnchor([barcode])).toBe(false)
    expect(hasOfficialProtocolAnchor([{ ...barcode, fieldName: 'protocolo_oficial' }])).toBe(true)
  })

  it('baixa encerra a cobrança do calendário e agendador não notifica ocorrência baixada', () => {
    const db = base()
    try {
      const link = setClientObligationLink(db.db, {
        clientId: db.client.id,
        obligationId: db.obligation.id,
        active: true,
      })
      updateLink(db.db, { id: link.link.id, dataInicio: '2026-03-01' })
      const trigger = new Date(2026, 2, 8, 9, 0, 0)
      expect(generateDueNotifications(db.db, trigger)).toBe(1)
      expect(listNotifications(db.db).unreadCount).toBe(1)
      setDelivery(db.db, {
        clientId: db.client.id,
        obligationId: db.obligation.id,
        dueDate: '2026-03-15',
        delivered: true,
      })
      expect(listNotifications(db.db).notifications).toHaveLength(0)
      expect(generateDueNotifications(db.db, trigger)).toBe(0)
    } finally {
      db.close()
    }
  })

  it('updateLink persiste sendToClient', () => {
    const db = base()
    try {
      const link = setClientObligationLink(db.db, {
        clientId: db.client.id,
        obligationId: db.obligation.id,
        active: true,
      })
      const updated = updateLink(db.db, { id: link.link.id, sendToClient: true })
      expect(updated.sendToClient).toBe(true)
    } finally {
      db.close()
    }
  })
})

describe('ordenação do reconhecimento por nível de evidência', () => {
  const BBOX = { x: 0.1, y: 0.1, width: 0.2, height: 0.05 }
  const anchor = (fieldName: string, type: DocumentAnchor['type']): DocumentAnchor => ({
    page: 1,
    bbox: BBOX,
    anchorText: fieldName,
    fieldName,
    type,
    strategy: 'region-text',
    multiline: false,
    confidence: 'high',
  })
  const template = (
    id: string,
    obligationId: string,
    anchors: DocumentAnchor[],
  ): DocumentTemplate =>
    ({
      id,
      name: `Molde ${id}`,
      version: 1,
      serviceId: null,
      obligationId,
      active: true,
      hasVisualSource: false,
      sourceFileName: null,
      anchors,
      layoutSignature: `sig-${id}`,
      regime: 'generic',
      revenueCollectionEnabled: false,
      revenueCollectionSources: [],
      revenueSourceLabel: null,
      createdBy: 'teste',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }) as DocumentTemplate
  const hit = (fieldName: string, value: string, confidence = 95): AnchorHit => ({
    fieldName,
    value,
    confidence,
    method: 'region-text',
    bbox: BBOX,
    strategy: 'region-text',
  })

  it('molde completo vence molde parcial mesmo com confiança de leitura menor', async () => {
    const partial = template('parcial', 'o1', [anchor('tipo_p', 'documentType')])
    const complete = template('completo', 'o1', [
      anchor('tipo_c', 'documentType'),
      anchor('cnpj_c', 'partner'),
      anchor('comp_c', 'competence'),
    ])
    const values: Record<string, string> = {
      tipo_p: 'GUIA',
      tipo_c: 'GUIA',
      cnpj_c: '11.222.333/0001-81',
      comp_c: '11/2026',
    }
    const outcome = await recognizeDocument({
      stagingPath: 'staging\\doc.pdf',
      templates: [partial, complete],
      clients: [{ id: 'c1', name: 'ACME LTDA', document: '11222333000181' }],
      obligations: [{ id: 'o1', active: true }],
      nowYear: 2026,
      extract: async ({ anchors }) => ({
        values: anchors.map((item) => hit(item.fieldName, values[item.anchorText ?? ''] ?? '')),
        confidence: 90,
      }),
    })
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind === 'layout-matched') expect(outcome.best.template.id).toBe('completo')
  })
})
