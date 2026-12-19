import { describe, expect, it } from 'vitest'
import {
  compareNumber,
  compareText,
  nextSortDirection,
  parseCurrencyValue,
  sortRows,
  type SortableColumn,
} from '@/lib/fiscal-table-sort'

describe('fiscal-table-sort — ciclo de direção', () => {
  it('avança asc → desc → asc', () => {
    expect(nextSortDirection(null)).toBe('asc')
    expect(nextSortDirection('asc')).toBe('desc')
    expect(nextSortDirection('desc')).toBe('asc')
  })
})

describe('fiscal-table-sort — sortRows', () => {
  const column: SortableColumn<{ name: string }> = {
    id: 'name',
    compare: (a, b) => compareText(a.name, b.name),
  }

  it('sem coluna ou direção preserva a ordem original', () => {
    const rows = [{ name: 'b' }, { name: 'a' }]
    expect(sortRows(rows, null, null)).toEqual(rows)
    expect(sortRows(rows, column, null)).toEqual(rows)
    expect(sortRows(rows, null, 'asc')).toEqual(rows)
  })

  it('ordena asc e inverte no desc', () => {
    const rows = [{ name: 'delta' }, { name: 'alfa' }, { name: 'charlie' }]
    const asc = sortRows(rows, column, 'asc')
    expect(asc.map((r) => r.name)).toEqual(['alfa', 'charlie', 'delta'])
    const desc = sortRows(rows, column, 'desc')
    expect(desc.map((r) => r.name)).toEqual(['delta', 'charlie', 'alfa'])
  })

  it('ordena por número (valor) e não muta a entrada', () => {
    const rows = [
      { name: 'a', value: 'R$ 2.000,00' },
      { name: 'b', value: 'R$ 1.000,00' },
      { name: 'c', value: null },
    ]
    const byValue: SortableColumn<(typeof rows)[number]> = {
      id: 'value',
      compare: (a, b) => compareNumber(parseCurrencyValue(a.value), parseCurrencyValue(b.value)),
    }
    expect(sortRows(rows, byValue, 'asc').map((r) => r.name)).toEqual(['c', 'b', 'a'])
    expect(rows.map((r) => r.name)).toEqual(['a', 'b', 'c'])
  })
})

describe('fiscal-table-sort — comparadores', () => {
  it('compareText trata null/undefined como vazio', () => {
    expect(compareText(null, 'a')).toBeLessThan(0)
    expect(compareText('a', null)).toBeGreaterThan(0)
    expect(compareText(undefined, undefined)).toBe(0)
  })

  it('compareNumber aceita números e strings não numéricas', () => {
    expect(compareNumber(2, 1)).toBe(1)
    expect(compareNumber('10', '9')).toBe(1)
    expect(compareNumber(null, undefined)).toBe(0)
  })

  it('parseCurrencyValue converte moeda pt-BR', () => {
    expect(parseCurrencyValue('R$ 1.234,56')).toBeCloseTo(1234.56)
    expect(parseCurrencyValue(99.5)).toBe(99.5)
    expect(parseCurrencyValue(null)).toBe(0)
    expect(parseCurrencyValue('sem valor')).toBe(0)
  })
})
