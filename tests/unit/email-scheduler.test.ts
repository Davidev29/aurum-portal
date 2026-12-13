import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDatabase, type AppDatabase } from '../../electron/main/db/database'
import { auditEvents, communicationSchedules } from '../../electron/main/db/schema'
import {
  computeNextRun,
  createSchedule,
  deleteSchedule,
  getSchedule,
  tickSchedules,
  toggleSchedule,
  updateSchedule,
} from '../../electron/main/email/scheduler'

// A tabela já vem da Migration 45; o DDL abaixo é idempotente e mantido como
// documentação do contrato para testes isolados.
const SCHEDULE_DDL = `
CREATE TABLE IF NOT EXISTS communication_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('broadcast','delivery_notice','delivery_documents')),
  payload_json TEXT NOT NULL,
  recurrence TEXT NOT NULL CHECK (recurrence IN ('once','daily','weekly','monthly')),
  run_at TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'America/Fortaleza',
  weekdays_json TEXT,
  day_of_month INTEGER,
  next_run_at TEXT,
  last_run_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS communication_schedules_next_idx
  ON communication_schedules(enabled, next_run_at);
`

function setup() {
  const context = createDatabase(':memory:')
  context.sqlite.exec(SCHEDULE_DDL)
  return context
}

function insertSchedule(
  db: AppDatabase,
  overrides: Partial<typeof communicationSchedules.$inferInsert> = {},
): string {
  const id = randomUUID()
  const now = '2026-01-01T00:00:00.000Z'
  db.insert(communicationSchedules)
    .values({
      id,
      name: 'Rotina',
      kind: 'broadcast',
      payloadJson: '{}',
      recurrence: 'daily',
      runAt: '2026-03-10T09:00:00-03:00',
      timezone: 'America/Fortaleza',
      weekdaysJson: null,
      dayOfMonth: null,
      nextRunAt: null,
      lastRunAt: null,
      enabled: true,
      createdAt: now,
      createdBy: null,
      updatedAt: now,
      ...overrides,
    })
    .run()
  return id
}

describe('agendador — recorrência', () => {
  it('diária mantém o horário local', () => {
    const schedule = {
      recurrence: 'daily' as const,
      runAt: '2026-03-10T09:00:00-03:00',
      timezone: 'America/Fortaleza',
    }
    expect(computeNextRun(schedule, new Date('2026-03-10T10:00:00Z'))?.toISOString()).toBe(
      '2026-03-10T12:00:00.000Z',
    )
    expect(computeNextRun(schedule, new Date('2026-03-10T13:00:00Z'))?.toISOString()).toBe(
      '2026-03-11T12:00:00.000Z',
    )
  })

  it('semanal respeita a lista de dias', () => {
    const schedule = {
      recurrence: 'weekly' as const,
      runAt: '2026-03-10T09:00:00-03:00',
      timezone: 'America/Fortaleza',
      weekdaysJson: '[1,3]', // segunda e quarta
    }
    // 2026-03-10 é terça-feira → próxima é quarta, 2026-03-11.
    expect(computeNextRun(schedule, new Date('2026-03-10T12:00:00Z'))?.toISOString()).toBe(
      '2026-03-11T12:00:00.000Z',
    )
    // De quarta após o horário → segunda, 2026-03-16.
    expect(computeNextRun(schedule, new Date('2026-03-11T13:00:00Z'))?.toISOString()).toBe(
      '2026-03-16T12:00:00.000Z',
    )
  })

  it('mensal no dia 31 usa o último dia do mês curto', () => {
    const schedule = {
      recurrence: 'monthly' as const,
      runAt: '2026-01-31T09:00:00-03:00',
      timezone: 'America/Fortaleza',
      dayOfMonth: 31,
    }
    expect(computeNextRun(schedule, new Date('2026-02-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-02-28T12:00:00.000Z',
    )
    expect(computeNextRun(schedule, new Date('2026-02-28T13:00:00Z'))?.toISOString()).toBe(
      '2026-03-31T12:00:00.000Z',
    )
  })

  it('once devolve a data só se ainda estiver no futuro', () => {
    const schedule = { recurrence: 'once' as const, runAt: '2026-05-01T12:00:00Z' }
    expect(computeNextRun(schedule, new Date('2026-04-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-05-01T12:00:00.000Z',
    )
    expect(computeNextRun(schedule, new Date('2026-06-01T00:00:00Z'))).toBeNull()
  })
})

describe('agendador — tick', () => {
  it('executa no catch-up de até 2 h e recalcula o próximo horário', async () => {
    const { db, close } = setup()
    try {
      const now = new Date('2026-03-10T15:00:00Z')
      const id = insertSchedule(db, { nextRunAt: '2026-03-10T13:00:00Z' }) // exatamente 2 h
      const calls: string[] = []

      const result = await tickSchedules({
        db,
        now,
        run: (schedule) => {
          calls.push(schedule.id)
        },
      })

      expect(calls).toEqual([id])
      expect(result).toMatchObject({ due: 1, ran: 1, failed: 0, missed: 0 })
      const updated = getSchedule(db, id)
      expect(updated?.lastRunAt).toBe(now.toISOString())
      expect(updated?.nextRunAt).toBe('2026-03-11T12:00:00.000Z')
    } finally {
      close()
    }
  })

  it('acima de 2 h registra a perda e salta sem executar', async () => {
    const { db, close } = setup()
    try {
      const now = new Date('2026-03-10T15:00:00Z')
      const id = insertSchedule(db, { nextRunAt: '2026-03-10T12:59:00Z' }) // 2 h 01 min
      const calls: string[] = []

      const result = await tickSchedules({
        db,
        now,
        run: (schedule) => {
          calls.push(schedule.id)
        },
      })

      expect(calls).toHaveLength(0)
      expect(result).toMatchObject({ due: 1, ran: 0, missed: 1 })
      expect(result.missedIds).toEqual([id])

      const updated = getSchedule(db, id)
      expect(updated?.lastRunAt).toBeNull()
      expect(updated?.nextRunAt).toBe('2026-03-11T12:00:00.000Z')

      const audit = db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.type, 'communication.schedule_missed'))
        .all()
      expect(audit).toHaveLength(1)
      expect(audit[0]?.entityId).toBe(id)
    } finally {
      close()
    }
  })

  it('ignora rotinas desabilitadas ou com horário futuro', async () => {
    const { db, close } = setup()
    try {
      const now = new Date('2026-03-10T15:00:00Z')
      insertSchedule(db, { nextRunAt: '2026-03-10T14:00:00Z', enabled: false })
      insertSchedule(db, { nextRunAt: '2026-03-10T16:00:00Z' })

      const result = await tickSchedules({ db, now, run: () => undefined })
      expect(result).toMatchObject({ due: 0, ran: 0, missed: 0 })
    } finally {
      close()
    }
  })

  it('erro em run conta como falha e avança o horário sem repetir a cada minuto', async () => {
    const { db, close } = setup()
    try {
      const now = new Date('2026-03-10T15:00:00Z')
      const id = insertSchedule(db, { nextRunAt: '2026-03-10T14:59:00Z' })

      const result = await tickSchedules({
        db,
        now,
        run: () => {
          throw new Error('falhou')
        },
      })

      expect(result).toMatchObject({ due: 1, ran: 0, failed: 1, missed: 0 })
      const updated = getSchedule(db, id)
      expect(updated?.lastRunAt).toBeNull()
      expect(updated?.nextRunAt).toBe('2026-03-11T12:00:00.000Z')
    } finally {
      close()
    }
  })

  it('once executado uma vez se desliga', async () => {
    const { db, close } = setup()
    try {
      const now = new Date('2026-03-10T15:00:00Z')
      const id = insertSchedule(db, {
        recurrence: 'once',
        runAt: '2026-03-10T14:00:00Z',
        nextRunAt: '2026-03-10T14:00:00Z',
      })

      await tickSchedules({ db, now, run: () => undefined })
      const updated = getSchedule(db, id)
      expect(updated?.enabled).toBe(false)
      expect(updated?.nextRunAt).toBeNull()
      expect(updated?.lastRunAt).toBe(now.toISOString())
    } finally {
      close()
    }
  })
})

describe('agendador — CRUD', () => {
  it('cria, atualiza, alterna e remove rotinas', () => {
    const { db, close } = setup()
    try {
      const from = new Date('2026-03-10T10:00:00Z')
      const created = createSchedule(
        db,
        {
          name: 'Rotina diária',
          kind: 'broadcast',
          payloadJson: '{"broadcastId":"x"}',
          recurrence: 'daily',
          runAt: '2026-03-10T09:00:00-03:00',
          timezone: 'America/Fortaleza',
        },
        from,
      )
      expect(created.nextRunAt).toBe('2026-03-10T12:00:00.000Z')

      const updated = updateSchedule(
        db,
        created.id,
        { recurrence: 'weekly', weekdaysJson: '[1]' },
        from,
      )
      expect(updated.nextRunAt).toBe('2026-03-16T12:00:00.000Z')

      expect(toggleSchedule(db, created.id).enabled).toBe(false)
      expect(toggleSchedule(db, created.id).enabled).toBe(true)

      expect(deleteSchedule(db, created.id)).toBe(true)
      expect(getSchedule(db, created.id)).toBeNull()
      expect(deleteSchedule(db, created.id)).toBe(false)
    } finally {
      close()
    }
  })
})
