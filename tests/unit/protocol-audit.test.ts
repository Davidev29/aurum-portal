import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { createDocumentFile } from '../../electron/main/db/repositories/document-files'
import {
  maybeCreateProtocolAudit,
  listPendingProtocolAudits,
} from '../../electron/main/db/repositories/protocol-audits'
import { recordProtocol } from '../../electron/main/db/repositories/protocol-records'
import {
  isProtocolAuditSampled,
  PROTOCOL_AUDIT_RATE_DEFAULT,
  protocolAuditScore,
  weightedAuditPrecision,
} from '../../shared/protocol-audit'

describe('auditoria pós-protocolo', () => {
  it('sorteio determinístico: mesma entrada, mesma decisão; taxa 0/1 é estável', () => {
    const input = { sha256: 'a'.repeat(64), fileId: 'file-1', engineVersion: 'v1' }
    const first = isProtocolAuditSampled({ ...input, rate: 0.5 })
    for (let round = 0; round < 5; round += 1) {
      expect(isProtocolAuditSampled({ ...input, rate: 0.5 })).toBe(first)
    }
    expect(protocolAuditScore(input)).toEqual(protocolAuditScore(input))
    expect(isProtocolAuditSampled({ ...input, rate: 0 })).toBe(false)
    expect(isProtocolAuditSampled({ ...input, rate: 1 })).toBe(true)
    expect(protocolAuditScore({ ...input, engineVersion: 'v2' }).score).not.toBe(
      protocolAuditScore(input).score,
    )
  })

  it('fila grava a taxa usada, o hash e é idempotente por arquivo', () => {
    const context = createDatabase(':memory:')
    try {
      const client = createClient(context.db, {
        type: 'PJ',
        name: 'Acme',
        document: '11222333000181',
      })
      const file = createDocumentFile(context.db, {
        clientId: client.id,
        relativePath: 'Acme\\PGDAS\\doc.pdf',
        storedName: 'doc.pdf',
        status: 'archived',
      })
      const created = maybeCreateProtocolAudit(context.db, {
        fileId: file.id,
        traceCode: 'AUR-ABC234-001',
        engineVersion: 'v1',
        sha256: 'b'.repeat(64),
        rate: 1,
      })
      expect(created).toMatchObject({
        status: 'pending',
        sampleRate: 1,
        engineVersion: 'v1',
        traceCode: 'AUR-ABC234-001',
      })
      expect(created?.sampleHash).toMatch(/^[0-9a-f]{8}$/)
      const again = maybeCreateProtocolAudit(context.db, {
        fileId: file.id,
        engineVersion: 'v1',
        sha256: 'b'.repeat(64),
        rate: 1,
      })
      expect(again?.id).toBe(created?.id)
      expect(PROTOCOL_AUDIT_RATE_DEFAULT).toBeGreaterThan(0)
    } finally {
      context.close()
    }
  })

  it('recordProtocol sorteia no evento de protocolo e guarda a taxa', () => {
    const context = createDatabase(':memory:')
    try {
      const client = createClient(context.db, {
        type: 'PJ',
        name: 'Acme',
        document: '11222333000181',
      })
      const sample = createDocumentFile(context.db, {
        clientId: client.id,
        relativePath: 'Acme\\PGDAS\\sorteado.pdf',
        storedName: 'sorteado.pdf',
        status: 'archived',
      })
      const ignored = createDocumentFile(context.db, {
        clientId: client.id,
        relativePath: 'Acme\\PGDAS\\ignorado.pdf',
        storedName: 'ignorado.pdf',
        status: 'archived',
      })
      const record = recordProtocol(context.db, {
        fileId: sample.id,
        clientId: client.id,
        obligationId: null,
        competence: '2026-11',
        relativePath: 'Acme\\PGDAS\\sorteado.pdf',
        storedName: 'sorteado.pdf',
        sha256: 'd'.repeat(64),
        engineVersion: 'v1',
        auditRate: 1,
      })
      recordProtocol(context.db, {
        fileId: ignored.id,
        clientId: client.id,
        obligationId: null,
        competence: '2026-11',
        relativePath: 'Acme\\PGDAS\\ignorado.pdf',
        storedName: 'ignorado.pdf',
        sha256: 'e'.repeat(64),
        engineVersion: 'v1',
        auditRate: 0,
      })
      const pending = listPendingProtocolAudits(context.db)
      expect(pending).toHaveLength(1)
      expect(pending[0]).toMatchObject({
        fileId: sample.id,
        traceCode: record.traceCode,
        sampleRate: 1,
        engineVersion: 'v1',
        status: 'pending',
      })
    } finally {
      context.close()
    }
  })

  it('estimador IPW usa a taxa registrada em cada linha', () => {
    expect(weightedAuditPrecision([])).toBeNull()
    const estimate = weightedAuditPrecision([
      { sampleRate: 0.1, status: 'accepted' },
      { sampleRate: 0.1, status: 'accepted' },
      { sampleRate: 0.5, status: 'rejected' },
    ])
    // Pesos: 10, 10 e 2 → (10+10)/22 ≈ 0,909
    expect(estimate?.audits).toBe(3)
    expect(estimate?.precision).toBeCloseTo(20 / 22, 5)
  })
})
