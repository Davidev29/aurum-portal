import { describe, expect, it } from 'vitest'
import { addMonths, monthsBetween, resolveRevenuePeriod } from '../../shared/revenue-collection'

describe('período da declaração de faturamento', () => {
  it('padrão: últimos 12 meses até o mês corrente', () => {
    const result = resolveRevenuePeriod({ preset: 'last12', today: '2026-12-21' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.period).toEqual({ preset: 'last12', from: '2025-12', to: '2026-11' })
    expect(result.months).toHaveLength(12)
    expect(result.months[0]).toBe('2025-12')
    expect(result.months[11]).toBe('2026-11')
    expect(result.label).toBe('12.2025 a 11.2026')
  })

  it('período personalizado válido e erros', () => {
    const ok = resolveRevenuePeriod({ preset: 'custom', from: '2025-03', to: '2025-05' })
    expect(ok.ok && ok.months).toEqual(['2025-03', '2025-04', '2025-05'])
    expect(
      resolveRevenuePeriod({ preset: 'custom', from: '2025-05', to: '2025-03' }),
    ).toMatchObject({ ok: false })
    expect(resolveRevenuePeriod({ preset: 'custom', from: '', to: '2025-03' })).toMatchObject({
      ok: false,
    })
    expect(
      resolveRevenuePeriod({ preset: 'custom', from: '2020-01', to: '2025-03' }),
    ).toMatchObject({ ok: false })
  })

  it('aritmética de meses cruza o ano', () => {
    expect(addMonths('2025-01', -1)).toBe('2024-12')
    expect(addMonths('2025-12', 1)).toBe('2026-01')
    expect(monthsBetween('2025-11', '2026-02')).toEqual([
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ])
  })
})
