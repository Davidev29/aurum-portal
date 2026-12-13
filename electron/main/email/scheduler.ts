/**
 * Agendador de rotinas do módulo de comunicação.
 *
 * O Main roda `tickSchedules` a cada minuto. Cada rotina habilitada com
 * `next_run_at <= now` executa `run(schedule)` e recalcula o próximo horário.
 * Catch-up máximo de 2 h: acima disso a execução é registrada como perdida
 * (evento de auditoria `communication.schedule_missed`) e o horário salta
 * para a próxima ocorrência, sem executar.
 *
 * A tabela `communication_schedules` vive no schema central
 * (`electron/main/db/schema.ts`, Migration 45).
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq, lte } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import { appendAuditEvent } from '../db/repositories/audit'
import { communicationSchedules } from '../db/schema'
import { AppError } from '../errors'

export type ScheduleRow = typeof communicationSchedules.$inferSelect
export type ScheduleRecurrence = ScheduleRow['recurrence']
export type ScheduleKind = ScheduleRow['kind']

export interface ScheduleTiming {
  recurrence: ScheduleRecurrence
  runAt: string
  timezone?: string | null
  weekdaysJson?: string | null
  dayOfMonth?: number | null
}

const DEFAULT_TIMEZONE = 'America/Fortaleza'

// ---------------------------------------------------------------------------
// Fuso horário sem dependência externa (Intl)
// ---------------------------------------------------------------------------

interface WallClock {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function resolveTimeZone(timeZone: string | null | undefined): string {
  const candidate = (timeZone ?? '').trim() || DEFAULT_TIMEZONE
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0))
    return candidate
  } catch {
    return DEFAULT_TIMEZONE
  }
}

function wallFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone)
  if (cached) return cached
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  formatterCache.set(timeZone, formatter)
  return formatter
}

function wallClockOf(date: Date, timeZone: string): WallClock {
  const parts = wallFormatter(timeZone).formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  }
}

/** Deslocamento do fuso (ms) para um instante: parede − UTC. */
function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const wall = wallClockOf(date, timeZone)
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  return asUtc - Math.floor(date.getTime() / 1000) * 1000
}

/** Converte um horário de parede do fuso para o instante UTC correspondente. */
function wallClockToDate(wall: WallClock, timeZone: string): Date {
  const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  // Duas passadas cobrem transições de DST (offset muda entre palpite e real).
  let timestamp = guess - timeZoneOffsetMs(new Date(guess), timeZone)
  timestamp = guess - timeZoneOffsetMs(new Date(timestamp), timeZone)
  return new Date(timestamp)
}

function addDays(wall: WallClock, days: number): WallClock {
  const date = new Date(
    Date.UTC(wall.year, wall.month - 1, wall.day + days, wall.hour, wall.minute, wall.second),
  )
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function weekdayOf(wall: WallClock): number {
  return new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay()
}

function parseWeekdays(json: string | null | undefined, anchor: WallClock): number[] {
  if (json) {
    try {
      const parsed: unknown = JSON.parse(json)
      if (Array.isArray(parsed)) {
        const days = parsed.filter(
          (day): day is number => Number.isInteger(day) && day >= 0 && day <= 6,
        )
        if (days.length > 0) return [...new Set(days)]
      }
    } catch {
      // JSON inválido cai no dia da âncora.
    }
  }
  return [weekdayOf(anchor)]
}

// ---------------------------------------------------------------------------
// Recorrência
// ---------------------------------------------------------------------------

/**
 * Próxima ocorrência estritamente depois de `from`, ou `null` quando não há
 * (ex.: `once` já passou). Mensal no dia 31 usa o último dia do mês curto.
 */
export function computeNextRun(schedule: ScheduleTiming, from: Date): Date | null {
  const anchor = new Date(schedule.runAt)
  if (Number.isNaN(anchor.getTime())) return null
  if (schedule.recurrence === 'once') {
    return anchor.getTime() > from.getTime() ? anchor : null
  }

  const timeZone = resolveTimeZone(schedule.timezone)
  const anchorWall = wallClockOf(anchor, timeZone)
  const today = wallClockOf(from, timeZone)
  const timeOfDay = {
    hour: anchorWall.hour,
    minute: anchorWall.minute,
    second: anchorWall.second,
  }

  if (schedule.recurrence === 'daily') {
    for (let offset = 0; offset <= 1; offset += 1) {
      const candidate = wallClockToDate({ ...addDays(today, offset), ...timeOfDay }, timeZone)
      if (candidate.getTime() > from.getTime()) return candidate
    }
    return null
  }

  if (schedule.recurrence === 'weekly') {
    const weekdays = parseWeekdays(schedule.weekdaysJson, anchorWall)
    for (let offset = 0; offset <= 7; offset += 1) {
      const wall = addDays(today, offset)
      if (!weekdays.includes(weekdayOf(wall))) continue
      const candidate = wallClockToDate({ ...wall, ...timeOfDay }, timeZone)
      if (candidate.getTime() > from.getTime()) return candidate
    }
    return null
  }

  // monthly
  const dayOfMonth = schedule.dayOfMonth ?? anchorWall.day
  for (let offset = 0; offset <= 12; offset += 1) {
    const monthIndex = today.month - 1 + offset
    const year = today.year + Math.floor(monthIndex / 12)
    const month = (((monthIndex % 12) + 12) % 12) + 1
    const day = Math.min(Math.max(dayOfMonth, 1), daysInMonth(year, month))
    const candidate = wallClockToDate({ year, month, day, ...timeOfDay }, timeZone)
    if (candidate.getTime() > from.getTime()) return candidate
  }
  return null
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export interface CreateScheduleInput {
  name: string
  kind: ScheduleKind
  payloadJson: string
  recurrence: ScheduleRecurrence
  runAt: string
  timezone?: string | null
  weekdaysJson?: string | null
  dayOfMonth?: number | null
  enabled?: boolean
  createdBy?: string | null
  nextRunAt?: string | null
}

function assertRunAt(runAt: string): void {
  if (Number.isNaN(new Date(runAt).getTime())) {
    throw new AppError('VALIDATION', 'Data de execução inválida')
  }
}

function nextRunIso(timing: ScheduleTiming, from: Date): string | null {
  return computeNextRun(timing, from)?.toISOString() ?? null
}

export function createSchedule(
  db: AppDatabase,
  input: CreateScheduleInput,
  from: Date = new Date(),
): ScheduleRow {
  const name = input.name.trim()
  if (!name) throw new AppError('VALIDATION', 'Informe o nome da rotina')
  assertRunAt(input.runAt)

  const timing: ScheduleTiming = {
    recurrence: input.recurrence,
    runAt: input.runAt,
    timezone: input.timezone,
    weekdaysJson: input.weekdaysJson,
    dayOfMonth: input.dayOfMonth,
  }
  const id = randomUUID()
  const now = from.toISOString()
  db.insert(communicationSchedules)
    .values({
      id,
      name,
      kind: input.kind,
      payloadJson: input.payloadJson,
      recurrence: input.recurrence,
      runAt: input.runAt,
      timezone: resolveTimeZone(input.timezone),
      weekdaysJson: input.weekdaysJson ?? null,
      dayOfMonth: input.dayOfMonth ?? null,
      nextRunAt: input.nextRunAt !== undefined ? input.nextRunAt : nextRunIso(timing, from),
      lastRunAt: null,
      enabled: input.enabled ?? true,
      createdAt: now,
      createdBy: input.createdBy ?? null,
      updatedAt: now,
    })
    .run()
  const row = getSchedule(db, id)
  if (!row) throw new AppError('INTERNAL', 'Rotina criada sem registro')
  return row
}

export function getSchedule(db: AppDatabase, id: string): ScheduleRow | null {
  return (
    db.select().from(communicationSchedules).where(eq(communicationSchedules.id, id)).get() ?? null
  )
}

export function listSchedules(db: AppDatabase, filter: { enabled?: boolean } = {}): ScheduleRow[] {
  return db
    .select()
    .from(communicationSchedules)
    .where(
      filter.enabled === undefined ? undefined : eq(communicationSchedules.enabled, filter.enabled),
    )
    .orderBy(asc(communicationSchedules.nextRunAt), asc(communicationSchedules.createdAt))
    .all()
}

export function updateSchedule(
  db: AppDatabase,
  id: string,
  patch: Partial<CreateScheduleInput>,
  from: Date = new Date(),
): ScheduleRow {
  const current = getSchedule(db, id)
  if (!current) throw new AppError('NOT_FOUND', 'Rotina não encontrada')
  if (patch.runAt !== undefined) assertRunAt(patch.runAt)

  const set: Partial<typeof communicationSchedules.$inferInsert> = { updatedAt: from.toISOString() }
  if (patch.name !== undefined) set.name = patch.name.trim()
  if (patch.kind !== undefined) set.kind = patch.kind
  if (patch.payloadJson !== undefined) set.payloadJson = patch.payloadJson
  if (patch.recurrence !== undefined) set.recurrence = patch.recurrence
  if (patch.runAt !== undefined) set.runAt = patch.runAt
  if (patch.timezone !== undefined) set.timezone = resolveTimeZone(patch.timezone)
  if (patch.weekdaysJson !== undefined) set.weekdaysJson = patch.weekdaysJson
  if (patch.dayOfMonth !== undefined) set.dayOfMonth = patch.dayOfMonth
  if (patch.enabled !== undefined) set.enabled = patch.enabled
  if (patch.createdBy !== undefined) set.createdBy = patch.createdBy

  const timingChanged =
    patch.recurrence !== undefined ||
    patch.runAt !== undefined ||
    patch.timezone !== undefined ||
    patch.weekdaysJson !== undefined ||
    patch.dayOfMonth !== undefined
  if (patch.nextRunAt !== undefined) {
    set.nextRunAt = patch.nextRunAt
  } else if (timingChanged) {
    set.nextRunAt = nextRunIso(
      {
        recurrence: patch.recurrence ?? current.recurrence,
        runAt: patch.runAt ?? current.runAt,
        timezone: patch.timezone ?? current.timezone,
        weekdaysJson: patch.weekdaysJson ?? current.weekdaysJson,
        dayOfMonth: patch.dayOfMonth ?? current.dayOfMonth,
      },
      from,
    )
  }

  db.update(communicationSchedules).set(set).where(eq(communicationSchedules.id, id)).run()
  const row = getSchedule(db, id)
  if (!row) throw new AppError('NOT_FOUND', 'Rotina não encontrada')
  return row
}

/** Liga/desliga (ou inverte) a rotina; ao ligar sem próximo horário, calcula. */
export function toggleSchedule(
  db: AppDatabase,
  id: string,
  enabled?: boolean,
  from: Date = new Date(),
): ScheduleRow {
  const current = getSchedule(db, id)
  if (!current) throw new AppError('NOT_FOUND', 'Rotina não encontrada')
  const nextEnabled = enabled ?? !current.enabled
  const set: Partial<typeof communicationSchedules.$inferInsert> = {
    enabled: nextEnabled,
    updatedAt: from.toISOString(),
  }
  if (nextEnabled && !current.nextRunAt) {
    set.nextRunAt = nextRunIso(current, from)
  }
  db.update(communicationSchedules).set(set).where(eq(communicationSchedules.id, id)).run()
  const row = getSchedule(db, id)
  if (!row) throw new AppError('NOT_FOUND', 'Rotina não encontrada')
  return row
}

export function deleteSchedule(db: AppDatabase, id: string): boolean {
  return (
    db.delete(communicationSchedules).where(eq(communicationSchedules.id, id)).run().changes > 0
  )
}

// ---------------------------------------------------------------------------
// Tick (1 minuto no Main)
// ---------------------------------------------------------------------------

export interface TickSchedulesDeps {
  db: AppDatabase
  now: Date
  run: (schedule: ScheduleRow) => void | Promise<void>
  /** Catch-up máximo antes de registrar perda (default 2 h). */
  maxCatchUpMs?: number
}

export interface TickSchedulesResult {
  due: number
  ran: number
  failed: number
  missed: number
  missedIds: string[]
}

const DEFAULT_MAX_CATCH_UP_MS = 2 * 60 * 60 * 1000

function auditSchedule(
  db: AppDatabase,
  type: string,
  schedule: ScheduleRow,
  metadata: Record<string, unknown>,
): void {
  try {
    appendAuditEvent(db, {
      type,
      entity: 'communication_schedule',
      entityId: schedule.id,
      metadata,
    })
  } catch {
    // Auditoria nunca bloqueia o agendador.
  }
}

function advanceSchedule(
  db: AppDatabase,
  schedule: ScheduleRow,
  nextRunAt: string | null,
  nowIso: string,
  ran: boolean,
): void {
  db.update(communicationSchedules)
    .set({
      nextRunAt,
      ...(ran ? { lastRunAt: nowIso } : {}),
      // `once` sem próxima ocorrência se desliga sozinho.
      enabled: nextRunAt ? schedule.enabled : false,
      updatedAt: nowIso,
    })
    .where(eq(communicationSchedules.id, schedule.id))
    .run()
}

/**
 * Processa as rotinas vencidas. Erros de `run` contam como `failed` e o
 * horário avança mesmo assim (sem laço de retentativa a cada minuto).
 */
export async function tickSchedules(deps: TickSchedulesDeps): Promise<TickSchedulesResult> {
  const { db, now, run } = deps
  const maxCatchUpMs = deps.maxCatchUpMs ?? DEFAULT_MAX_CATCH_UP_MS
  const nowIso = now.toISOString()
  const due = db
    .select()
    .from(communicationSchedules)
    .where(
      and(eq(communicationSchedules.enabled, true), lte(communicationSchedules.nextRunAt, nowIso)),
    )
    .orderBy(asc(communicationSchedules.nextRunAt))
    .all()

  const result: TickSchedulesResult = {
    due: due.length,
    ran: 0,
    failed: 0,
    missed: 0,
    missedIds: [],
  }

  for (const schedule of due) {
    const scheduledFor = schedule.nextRunAt ? new Date(schedule.nextRunAt) : now
    const lateMs = Math.max(0, now.getTime() - scheduledFor.getTime())
    const nextRunAt = nextRunIso(schedule, now)

    if (lateMs > maxCatchUpMs) {
      // Perdeu a janela de catch-up: registra e salta sem executar.
      result.missed += 1
      result.missedIds.push(schedule.id)
      auditSchedule(db, 'communication.schedule_missed', schedule, {
        nextRunAt: schedule.nextRunAt,
        lateMinutes: Math.round(lateMs / 60_000),
      })
      advanceSchedule(db, schedule, nextRunAt, nowIso, false)
      continue
    }

    try {
      await run(schedule)
      advanceSchedule(db, schedule, nextRunAt, nowIso, true)
      result.ran += 1
    } catch (error) {
      result.failed += 1
      auditSchedule(db, 'communication.schedule_failed', schedule, {
        message: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
      })
      advanceSchedule(db, schedule, nextRunAt, nowIso, false)
    }
  }

  return result
}
