'use client'

export type SortDirection = 'asc' | 'desc'

export interface SortableColumn<T> {
  id: string
  compare: (a: T, b: T) => number
}

/** Ciclo de direção: nulo/asc -> desc -> asc. */
export function nextSortDirection(current: SortDirection | null): SortDirection {
  return current === 'asc' ? 'desc' : 'asc'
}

/** Ordena uma cópia; sem coluna/direção, a ordem original é preservada. */
export function sortRows<T>(
  rows: T[],
  column: SortableColumn<T> | null,
  direction: SortDirection | null,
): T[] {
  if (!column || !direction) return rows
  const sorted = [...rows].sort((a, b) => column.compare(a, b))
  return direction === 'desc' ? sorted.reverse() : sorted
}

export function compareText(a: string | null | undefined, b: string | null | undefined): number {
  return (a ?? '').localeCompare(b ?? '', 'pt-BR')
}

export function compareNumber(
  a: number | string | null | undefined,
  b: number | string | null | undefined,
): number {
  const na = typeof a === 'number' ? a : Number(String(a ?? '').replace(/[^0-9-]/g, ''))
  const nb = typeof b === 'number' ? b : Number(String(b ?? '').replace(/[^0-9-]/g, ''))
  const va = Number.isFinite(na) ? na : 0
  const vb = Number.isFinite(nb) ? nb : 0
  if (va !== vb) return va - vb
  return compareText(String(a ?? ''), String(b ?? ''))
}

/** Converte valores monetários ("R$ 1.234,56") em número para comparação. */
export function parseCurrencyValue(value: string | number | null | undefined): number {
  if (typeof value === 'number') return value
  // pt-BR: "1.234,56" (ponto = milhar, vírgula = decimal).
  const cleaned = String(value ?? '').replace(/[^0-9.,]/g, '')
  const normalized = cleaned.includes(',')
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : cleaned.replace(/\./g, '')
  const parsed = Number.parseFloat(normalized)
  return Number.isFinite(parsed) ? parsed : 0
}
