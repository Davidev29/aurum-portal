import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { obligationDeliveries } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  getDocumentFile,
  updateDocumentFile,
} from '../../electron/main/db/repositories/document-files'
import { createDepartment, createObligation } from '../../electron/main/db/repositories/obligations'
import { AppError } from '../../electron/main/errors'
import {
  evaluateAutoProtocolGuardrails,
  isOfficialProtocol,
  registerProtocol,
  type ProtocolDeps,
} from '../../electron/main/documents/protocol'
import type { FileAuditEventInput } from '../../electron/main/files/audit'
import { deliveryCompetenceOf } from '../../shared/obligation-delivery'

const CPF = '52998224725'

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
  const client = createClient(context.db, { type: 'PF', name: 'Cliente A', document: CPF })
  const audits: FileAuditEventInput[] = []
  const deliveries: string[] = []
  const deps: ProtocolDeps = {
    db: context.db,
    resource: () => 'files:root-1:abcdef0123456789',
    audit: (event) => audits.push(event),
    registerDelivery: (input) => {
      const id = `delivery-${deliveries.length + 1}`
      const completedAt = '2026-11-28T00:00:00.000Z'
      const dueDate = `${deliveryCompetenceOf(input.competence)}-01`
      // FK real: o id devolvido precisa existir em obligation_deliveries.
      context.db
        .insert(obligationDeliveries)
        .values({
          id,
          clientId: input.clientId,
          obligationId: input.obligationId,
          dueDate,
          completedAt,
          createdAt: completedAt,
          updatedAt: completedAt,
        })
        .run()
      deliveries.push(id)
      return { id, completedAt, dueDate }
    },
  }
  return { ...context, obligation, client, audits, deliveries, deps }
}

describe('guardrails do protocolo direto (D16)', () => {
  it('só 90/91 com todos os guardrails viram elegíveis', () => {
    const base = {
      protocolo: 'PROTO-123456',
      hasConflictingProtocol: false,
      mandateId: 'mandate-1',
      autoProtocolEnabled: true,
    }
    expect(evaluateAutoProtocolGuardrails({ ...base, confidence: 91 }).eligible).toBe(true)
    expect(evaluateAutoProtocolGuardrails({ ...base, confidence: 90 }).eligible).toBe(true)
    expect(evaluateAutoProtocolGuardrails({ ...base, confidence: 89 })).toMatchObject({
      eligible: false,
      attentionReason: 'low-confidence',
    })
  })

  it('nega com códigos estáveis quando falta opt-in, mandato ou há conflito', () => {
    const base = { confidence: 95, protocolo: 'PROTO-123456', hasConflictingProtocol: false }
    expect(
      evaluateAutoProtocolGuardrails({ ...base, mandateId: 'm', autoProtocolEnabled: false }),
    ).toMatchObject({ errorCode: 'AUTO_PROTOCOL_DISABLED' })
    expect(
      evaluateAutoProtocolGuardrails({ ...base, mandateId: null, autoProtocolEnabled: true }),
    ).toMatchObject({ errorCode: 'MANDATE_REQUIRED' })
    expect(
      evaluateAutoProtocolGuardrails({
        ...base,
        mandateId: 'm',
        autoProtocolEnabled: true,
        hasConflictingProtocol: true,
      }),
    ).toMatchObject({ errorCode: 'PROTOCOL_CONFLICT', attentionReason: 'protocol-exists' })
    expect(
      evaluateAutoProtocolGuardrails({
        ...base,
        protocolo: 'sem protocolo',
        mandateId: 'm',
        autoProtocolEnabled: true,
      }),
    ).toMatchObject({ attentionReason: 'protocol-missing' })
  })

  it('protocolo oficial exige identificador alfanumérico com dígitos', () => {
    expect(isOfficialProtocol('PROTO-123456')).toBe(true)
    expect(isOfficialProtocol('abc')).toBe(false)
    expect(isOfficialProtocol('N/A')).toBe(false)
    expect(isOfficialProtocol(null)).toBe(false)
  })
})

describe('decisões de protocolo (D20)', () => {
  function newFile(context: ReturnType<typeof setup>, id: string, protocolo: string | null) {
    return createDocumentFile(context.db, {
      id,
      clientId: context.client.id,
      obligationId: context.obligation.id,
      relativePath: `staging\\${id}.pdf`,
      storedName: `${id}.pdf`,
      competence: '2026-11',
      protocolo,
      protocolStatus: 'none',
      confidence: 95,
      sha256: 'c'.repeat(64),
      status: 'archived',
    })
  }

  it('register sem conflito grava registered + delivery + auditoria', () => {
    const context = setup()
    try {
      const file = newFile(context, 'file-1', 'PROTO-123456')
      const result = registerProtocol(context.deps, {
        fileId: file.id,
        decision: 'register',
        actorId: 'operator-1',
        correlationId: 'job-1',
      })
      expect(result.file.protocolStatus).toBe('registered')
      expect(result.deliveryId).toBe('delivery-1')
      expect(getDocumentFile(context.db, file.id)?.reviewStatus).toBe('confirmed')
      expect(context.audits.at(-1)?.type).toBe('delivery.protocol_recorded')
    } finally {
      context.close()
    }
  })

  it('conflito nunca sobrescreve: register falha; replace/complement/keep são explícitos', () => {
    const context = setup()
    try {
      const old = newFile(context, 'file-old', 'PROTO-111111')
      const incoming = newFile(context, 'file-new', 'PROTO-222222')
      updateDocumentFile(context.db, old.id, { protocolStatus: 'registered' })

      expect(() =>
        registerProtocol(context.deps, { fileId: incoming.id, decision: 'register' }),
      ).toThrow(AppError)
      expect(getDocumentFile(context.db, old.id)?.protocolStatus).toBe('registered')

      const replaced = registerProtocol(context.deps, {
        fileId: incoming.id,
        decision: 'replace',
        actorId: 'operator-1',
      })
      expect(replaced.file.protocolStatus).toBe('registered')
      expect(replaced.file.protocolDecision).toBe('replace')
      expect(getDocumentFile(context.db, old.id)?.protocolStatus).toBe('superseded')

      const third = newFile(context, 'file-third', 'PROTO-333333')
      const complemented = registerProtocol(context.deps, {
        fileId: third.id,
        decision: 'complement',
        actorId: 'operator-1',
      })
      expect(complemented.file.protocolStatus).toBe('complemented')
      expect(complemented.file.parentFileId).toBe(replaced.file.id)
      expect(complemented.deliveryId).toBe(null)

      const fourth = newFile(context, 'file-fourth', 'PROTO-444444')
      const kept = registerProtocol(context.deps, {
        fileId: fourth.id,
        decision: 'keep',
        actorId: 'operator-1',
      })
      expect(kept.file.protocolStatus).toBe('pending')
      expect(kept.file.protocolDecision).toBe('keep')
    } finally {
      context.close()
    }
  })

  it('direct sem guardrails é negado com MANDATE_REQUIRED', () => {
    const context = setup()
    try {
      const file = newFile(context, 'file-direct', 'PROTO-123456')
      expect(() =>
        registerProtocol(context.deps, {
          fileId: file.id,
          decision: 'register',
          enforceGuardrails: true,
          guardrails: { mandateId: null, autoProtocolEnabled: true, hasConflictingProtocol: false },
        }),
      ).toThrow(/elegível/i)
      expect(getDocumentFile(context.db, file.id)?.protocolStatus).toBe('none')
    } finally {
      context.close()
    }
  })
})
