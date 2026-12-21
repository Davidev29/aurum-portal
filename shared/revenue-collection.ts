/**
 * Tipos e resumo do histórico de receitas por cliente.
 *
 * O histórico guarda uma linha por (cliente, competência, fonte). O resumo
 * consolida a competência escolhendo a linha mais recente. `source` é apenas um
 * bucket de armazenamento; o nome que o operador vê é `sourceLabel`, livre.
 * Nunca há valor de documento aqui: só competência e centavos.
 */
import type { RevenueMonth } from './revenue-declaration'

export const REVENUE_SOURCES = ['pgdas', 'ecf', 'outros'] as const
export type RevenueSource = (typeof REVENUE_SOURCES)[number]

export interface ClientRevenueMonth {
  competence: string
  /** Bucket de armazenamento derivado do texto (não é a lista da UI). */
  source: RevenueSource
  /** Rótulo livre informado no molde (ex.: "PGDAS-D"). */
  sourceLabel: string | null
  valueCentavos: number
  previousValueCentavos: number | null
  deltaCentavos: number
  retificadora: boolean
  documentFileId: string | null
  updatedAt: string
}

export interface ClientRevenueSummary {
  clientId: string
  /** Uma linha por competência, consolidada. */
  months: ClientRevenueMonth[]
  maxMonth: ClientRevenueMonth | null
  minMonth: ClientRevenueMonth | null
  totalCentavos: number
}

/** Consolida por competência e calcula maior/menor mês por valor. */
export function summarizeRevenueMonths(
  clientId: string,
  rows: ClientRevenueMonth[],
): ClientRevenueSummary {
  const byCompetence = new Map<string, ClientRevenueMonth>()
  for (const row of rows) {
    const current = byCompetence.get(row.competence)
    if (
      !current ||
      row.updatedAt > current.updatedAt ||
      (row.updatedAt === current.updatedAt &&
        (row.sourceLabel ?? row.source).localeCompare(current.sourceLabel ?? current.source) < 0)
    ) {
      byCompetence.set(row.competence, row)
    }
  }
  const months = [...byCompetence.values()].sort((a, b) => a.competence.localeCompare(b.competence))
  let maxMonth: ClientRevenueMonth | null = null
  let minMonth: ClientRevenueMonth | null = null
  for (const month of months) {
    if (!maxMonth || month.valueCentavos > maxMonth.valueCentavos) maxMonth = month
    if (!minMonth || month.valueCentavos < minMonth.valueCentavos) minMonth = month
  }
  return {
    clientId,
    months,
    maxMonth,
    // Só faz sentido falar em menor mês quando há mais de um.
    minMonth: months.length > 1 ? minMonth : null,
    totalCentavos: months.reduce((sum, month) => sum + month.valueCentavos, 0),
  }
}

/** Soma o delta de uma declaração (usado no relatório de retificação). */
export function totalDelta(months: RevenueMonth[], previous: Map<string, number>): number {
  return months.reduce(
    (sum, month) => sum + (month.valueCentavos - (previous.get(month.competence) ?? 0)),
    0,
  )
}

/* ---------------- Período da declaração de faturamento ---------------- */

export type RevenuePeriodPreset = 'last12' | 'custom'

export interface RevenuePeriod {
  preset: RevenuePeriodPreset
  /** AAAA-MM inclusive. */
  from: string
  to: string
}

export type RevenuePeriodResult =
  | { ok: true; period: RevenuePeriod; months: string[]; label: string }
  | { ok: false; error: string }

export function addMonths(competence: string, delta: number): string {
  const year = Number(competence.slice(0, 4))
  const month = Number(competence.slice(5, 7))
  const total = year * 12 + (month - 1) + delta
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`
}

export function monthsBetween(from: string, to: string, max = 60): string[] {
  const out: string[] = []
  let cursor = from
  while (cursor <= to && out.length < max) {
    out.push(cursor)
    cursor = addMonths(cursor, 1)
  }
  return out
}

function formatMonthLabel(competence: string): string {
  return `${competence.slice(5)}.${competence.slice(0, 4)}`
}

/**
 * Período da declaração: por padrão os ÚLTIMOS 12 MESES; o usuário pode
 * especificar qualquer período (até 60 meses). Puro e testável.
 */
export function resolveRevenuePeriod(input: {
  preset: RevenuePeriodPreset
  from?: string | null
  to?: string | null
  /** AAAA-MM-DD; injetável nos testes. */
  today?: string
}): RevenuePeriodResult {
  const today = input.today ?? new Date().toISOString().slice(0, 10)
  const currentMonth = today.slice(0, 7)
  const validMonth = (value: string): boolean =>
    /^\d{4}-\d{2}$/.test(value) && Number(value.slice(5, 7)) >= 1 && Number(value.slice(5, 7)) <= 12

  if (input.preset === 'last12') {
    // Últimos 12 meses FECHADOS: o mês corrente (parcial) fica de fora.
    // Em dezembro, o período termina em novembro e vai 12 meses para trás.
    const to = addMonths(currentMonth, -1)
    const from = addMonths(to, -11)
    return {
      ok: true,
      period: { preset: 'last12', from, to },
      months: monthsBetween(from, to),
      label: `${formatMonthLabel(from)} a ${formatMonthLabel(to)}`,
    }
  }
  const from = (input.from ?? '').trim()
  const to = (input.to ?? '').trim()
  if (!validMonth(from) || !validMonth(to)) {
    return { ok: false, error: 'Informe o período inicial e final (MM.AAAA).' }
  }
  if (from > to) return { ok: false, error: 'O período inicial deve ser anterior ao final.' }
  const months = monthsBetween(from, to, 61)
  if (months.length > 60) return { ok: false, error: 'O período máximo é de 60 meses.' }
  return {
    ok: true,
    period: { preset: 'custom', from, to },
    months,
    label: `${formatMonthLabel(from)} a ${formatMonthLabel(to)}`,
  }
}
