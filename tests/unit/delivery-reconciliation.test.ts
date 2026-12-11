import { describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  updateDocumentFile,
} from '../../electron/main/db/repositories/document-files'
import {
  createDepartment,
  createObligation,
  listMonthOverview,
  setClientObligationLink,
  setDelivery,
  updateLink,
} from '../../electron/main/db/repositories/obligations'
import {
  recordProtocol,
  getProtocolByFile,
} from '../../electron/main/db/repositories/protocol-records'
import { documentFiles, obligationDeliveries } from '../../electron/main/db/schema'
import { reconcileDeliveries } from '../../electron/main/documents/delivery-reconciliation'
import type { FileAuditEventInput } from '../../electron/main/files/audit'

const CPF = '52998224725'

function setup(overrides: { recurrence?: 'mensal' | 'anual'; mesReferencia?: number } = {}) {
  const context = createDatabase(':memory:')
  const department = createDepartment(context.db, { name: 'Fiscal' })
  const obligation = createObligation(context.db, {
    name: 'DCTF',
    sigla: 'DCTF',
    departmentId: department.id,
    recurrence: overrides.recurrence ?? 'mensal',
    dueRule: 'dia_fixo',
    diaFixo: 15,
    diaUtil: null,
    mesReferencia: overrides.mesReferencia ?? null,
    antecedenciaNotificacaoDias: 7,
  })
  const client = createClient(context.db, { type: 'PF', name: 'Cliente A', document: CPF })
  const link = setClientObligationLink(context.db, {
    clientId: client.id,
    obligationId: obligation.id,
    active: true,
  })
  updateLink(context.db, { id: link.link.id, dataInicio: '2026-01-01', dataFim: null })
  const audits: FileAuditEventInput[] = []
  const deps = {
    db: context.db,
    resource: () => 'files:root-1:abcdef0123456789' as const,
    audit: (event: FileAuditEventInput) => audits.push(event),
    now: () => '2026-12-11T10:00:00.000Z',
  }
  const createFile = (id: string, competence = '2026-11') =>
    createDocumentFile(context.db, {
      id,
      clientId: client.id,
      obligationId: obligation.id,
      relativePath: `Cliente A\\DCTF\\${competence}\\doc-${id}.pdf`,
      storedName: `doc-${id}.pdf`,
      competence,
      protocolStatus: 'registered',
      confidence: 95,
      sha256: 'c'.repeat(64),
      status: 'archived',
    })
  const deliveries = () =>
    context.db
      .select()
      .from(obligationDeliveries)
      .where(
        and(
          eq(obligationDeliveries.clientId, client.id),
          eq(obligationDeliveries.obligationId, obligation.id),
        ),
      )
      .all()
  return { ...context, obligation, client, link: link.link, audits, deps, createFile, deliveries }
}

describe('reconciliação automática da baixa', () => {
  it('cria a baixa ausente, preenche o vínculo e faz o backfill do registro', () => {
    const s = setup()
    try {
      s.createFile('file-1')
      const report = reconcileDeliveries(s.deps)
      expect(report.checked).toBe(1)
      expect(report.issues.map((issue) => issue.reason).sort()).toEqual([
        'missing-delivery',
        'missing-protocol-record',
      ])
      expect(report.fixed).toBe(2)
      expect(report.needsAttention).toBe(0)

      const delivery = s.deliveries().find((row) => row.dueDate === '2026-12-15')
      expect(delivery).toBeTruthy()
      const monthItem = listMonthOverview(s.db, '2026-12')[0]
      expect(monthItem?.delivered).toBe(true)
      const record = getProtocolByFile(s.db, 'file-1')
      expect(record?.dueDate).toBe('2026-12-15')
      expect(record?.deliveryId).toBe(delivery?.id)
      // Idempotente: a segunda passada não encontra nada para corrigir.
      const again = reconcileDeliveries(s.deps)
      expect(again.fixed).toBe(0)
      expect(again.needsAttention).toBe(0)
      expect(s.audits.every((event) => event.type === 'delivery.reconciled')).toBe(true)
      expect(s.audits.length).toBe(2)
    } finally {
      s.close()
    }
  })

  it('dry-run diagnostica sem gravar nada', () => {
    const s = setup()
    try {
      s.createFile('file-1')
      const report = reconcileDeliveries(s.deps, { dryRun: true })
      expect(report.dryRun).toBe(true)
      expect(report.fixed).toBe(0)
      expect(report.needsAttention).toBe(2)
      expect(s.deliveries()).toHaveLength(0)
      expect(s.audits).toHaveLength(0)
    } finally {
      s.close()
    }
  })

  it('corrige vínculo divergente e registro incompleto sem duplicar a baixa', () => {
    const s = setup()
    try {
      const file = s.createFile('file-1')
      const first = setDelivery(s.db, {
        clientId: s.client.id,
        obligationId: s.obligation.id,
        dueDate: '2026-12-15',
        delivered: true,
      })
      expect(first.delivered).toBe(true)
      recordProtocol(s.db, {
        fileId: file.id,
        clientId: s.client.id,
        obligationId: s.obligation.id,
        competence: '2026-11',
        relativePath: file.relativePath,
        storedName: file.storedName,
      })
      const report = reconcileDeliveries(s.deps)
      expect(report.issues.map((issue) => issue.reason).sort()).toEqual([
        'delivery-link-mismatch',
        'protocol-record-incomplete',
      ])
      expect(report.fixed).toBe(2)
      expect(s.deliveries()).toHaveLength(1)
    } finally {
      s.close()
    }
  })

  it('preserva baixa antiga em mês divergente e aponta o vínculo para a correta', () => {
    const s = setup()
    try {
      const file = s.createFile('file-1')
      setDelivery(s.db, {
        clientId: s.client.id,
        obligationId: s.obligation.id,
        dueDate: '2026-11-15',
        delivered: true,
      })
      const legacyRow = s.deliveries().find((row) => row.dueDate === '2026-11-15')!
      updateDocumentFile(s.db, file.id, { deliveryId: legacyRow.id })

      const report = reconcileDeliveries(s.deps)
      expect(report.issues.map((issue) => issue.reason)).toContain('legacy-delivery-month')
      expect(
        s
          .deliveries()
          .map((row) => row.dueDate)
          .sort(),
      ).toEqual(['2026-11-15', '2026-12-15'])
      // A baixa antiga não é apagada nem alterada.
      const refreshed = s.db
        .select()
        .from(obligationDeliveries)
        .where(eq(obligationDeliveries.id, legacyRow.id))
        .get()
      expect(refreshed?.dueDate).toBe('2026-11-15')
      const newFile = s.db
        .select({ deliveryId: documentFiles.deliveryId })
        .from(documentFiles)
        .where(eq(documentFiles.id, file.id))
        .get()
      expect(newFile?.deliveryId).not.toBe(legacyRow.id)
    } finally {
      s.close()
    }
  })

  it('não mexe em vínculo inativo, competência sem ocorrência ou vencimento fora do vínculo', () => {
    const inactive = setup()
    try {
      inactive.createFile('file-inactive')
      updateLink(inactive.db, { id: inactive.link.id, active: false })
      const report = reconcileDeliveries(inactive.deps)
      expect(report.issues[0]?.reason).toBe('link-missing')
      expect(report.issues[0]?.fixed).toBe(false)
      expect(inactive.deliveries()).toHaveLength(0)
    } finally {
      inactive.close()
    }

    const annual = setup({ recurrence: 'anual', mesReferencia: 12 })
    try {
      annual.createFile('file-annual', '2026-10')
      const report = reconcileDeliveries(annual.deps)
      expect(report.issues[0]?.reason).toBe('competence-unresolved')
      expect(report.issues[0]?.fixed).toBe(false)
    } finally {
      annual.close()
    }

    const lateLink = setup()
    try {
      lateLink.createFile('file-late')
      updateLink(lateLink.db, { id: lateLink.link.id, dataInicio: '2026-12-20' })
      const report = reconcileDeliveries(lateLink.deps)
      expect(report.issues[0]?.reason).toBe('due-before-link')
      expect(report.issues[0]?.fixed).toBe(false)
      expect(lateLink.deliveries()).toHaveLength(0)
    } finally {
      lateLink.close()
    }
  })
})
