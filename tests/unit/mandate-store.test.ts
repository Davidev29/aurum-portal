import BetterSqlite3 from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { MIGRATIONS } from '../../electron/main/db/migrations'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  deactivateMandate,
  getAutoProtocol,
  getMandate,
  isAutoProtocolEnabled,
  listMandates,
  setAutoProtocol,
  upsertMandate,
} from '../../electron/main/db/repositories/document-mandates'
import { createDepartment, createObligation } from '../../electron/main/db/repositories/obligations'
import { MANDATE_ID_MAX } from '../../shared/constants'

const CPF_1 = '52998224725'
const CPF_2 = '11144477735'

function setup() {
  const context = createDatabase(':memory:')
  const department = createDepartment(context.db, { name: 'Fiscal' })
  const obligationA = createObligation(context.db, {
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
  const obligationB = createObligation(context.db, {
    name: 'DCTF',
    sigla: 'DCTF',
    departmentId: department.id,
    recurrence: 'mensal',
    dueRule: 'dia_fixo',
    diaFixo: 20,
    diaUtil: null,
    mesReferencia: null,
    antecedenciaNotificacaoDias: 7,
  })
  const clientA = createClient(context.db, { type: 'PF', name: 'Cliente A', document: CPF_1 })
  const clientB = createClient(context.db, { type: 'PF', name: 'Cliente B', document: CPF_2 })
  return { ...context, obligationA, obligationB, clientA, clientB }
}

describe('migração v13', () => {
  it('não contém ALTER/DROP e aplica sobre v12 sem erro', () => {
    const v13 = MIGRATIONS.find((migration) => migration.version === 13)
    expect(v13).toBeDefined()
    expect(v13!.sql).not.toMatch(/\bALTER\s+TABLE\b/i)
    expect(v13!.sql).not.toMatch(/\bDROP\s+(TABLE|INDEX)\b/i)

    const sqlite = new BetterSqlite3(':memory:')
    try {
      for (const migration of MIGRATIONS.filter((item) => item.version < 13)) {
        sqlite.exec(migration.sql)
      }
      expect(
        sqlite.prepare("SELECT name FROM sqlite_master WHERE name='document_mandates'").get(),
      ).toBeUndefined()
      sqlite.exec(v13!.sql)
      const tables = new Set(
        (
          sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{
            name: string
          }>
        ).map((row) => row.name),
      )
      expect(tables.has('document_mandates')).toBe(true)
      expect(tables.has('document_auto_protocol')).toBe(true)
      const indexes = new Set(
        (
          sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{
            name: string
          }>
        ).map((row) => row.name),
      )
      expect(indexes.has('document_mandates_pair_unique')).toBe(true)
      expect(indexes.has('document_mandates_client_idx')).toBe(true)
    } finally {
      sqlite.close()
    }
  })
})

describe('repositório de mandatos por par cliente/obligação', () => {
  it('upsert é idempotente, listagem filtra e desativação preserva o par', () => {
    const { db, close, clientA, clientB, obligationA, obligationB } = setup()
    try {
      const input = {
        clientId: clientA.id,
        obligationId: obligationA.id,
        mandateId: 'mandate-a-2026',
        finalidade: 'Representação fiscal',
        consentAt: '2026-11-28T12:00:00.000Z',
      }
      const first = upsertMandate(db, input)
      expect(first.active).toBe(true)
      expect(first.mandateId).toBe('mandate-a-2026')
      const second = upsertMandate(db, { ...input, mandateId: 'mandate-a-v2' })
      expect(second.id).toBe(first.id)
      expect(getMandate(db, clientA.id, obligationA.id)?.mandateId).toBe('mandate-a-v2')
      expect(getMandate(db, clientA.id, obligationB.id)).toBeNull()

      upsertMandate(db, {
        clientId: clientB.id,
        obligationId: obligationA.id,
        mandateId: 'mandate-b',
      })
      expect(listMandates(db)).toHaveLength(2)
      expect(listMandates(db, clientA.id)).toHaveLength(1)

      expect(deactivateMandate(db, clientA.id, obligationA.id)?.active).toBe(false)
      expect(getMandate(db, clientA.id, obligationA.id)?.active).toBe(false)
      expect(deactivateMandate(db, 'cliente-inexistente', obligationA.id)).toBeNull()

      const reactivated = upsertMandate(db, input)
      expect(reactivated.id).toBe(first.id)
      expect(reactivated.active).toBe(true)
      expect(reactivated.consentAt).toBe(input.consentAt)
    } finally {
      close()
    }
  })

  it('valida Zod (mandate_id não vazio e dentro do limite)', () => {
    const { db, close, clientA, obligationA } = setup()
    try {
      const base = { clientId: clientA.id, obligationId: obligationA.id }
      expect(() => upsertMandate(db, { ...base, mandateId: '   ' })).toThrow()
      expect(() =>
        upsertMandate(db, { ...base, mandateId: 'x'.repeat(MANDATE_ID_MAX + 1) }),
      ).toThrow()
      expect(() => getMandate(db, '', obligationA.id)).toThrow()
    } finally {
      close()
    }
  })
})

describe('auto-protocol por par cliente/obligação', () => {
  it('persiste o par, é idempotente e usa o fallback global só sem linha', () => {
    const { db, close, clientA, obligationA, obligationB } = setup()
    try {
      expect(isAutoProtocolEnabled(db, clientA.id, obligationA.id, true)).toBe(true)
      expect(isAutoProtocolEnabled(db, clientA.id, obligationA.id, false)).toBe(false)

      const first = setAutoProtocol(db, clientA.id, obligationA.id, false)
      expect(first.enabled).toBe(false)
      expect(getAutoProtocol(db, clientA.id, obligationA.id)?.enabled).toBe(false)
      expect(isAutoProtocolEnabled(db, clientA.id, obligationA.id, true)).toBe(false)

      const toggled = setAutoProtocol(db, clientA.id, obligationA.id, true)
      expect(toggled.enabled).toBe(true)
      expect(getAutoProtocol(db, clientA.id, obligationA.id)?.updatedAt).toBeTruthy()

      // Outro par do mesmo cliente não é afetado.
      expect(getAutoProtocol(db, clientA.id, obligationB.id)).toBeNull()
    } finally {
      close()
    }
  })
})
