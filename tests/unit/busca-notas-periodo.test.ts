/**
 * Período da UI: ISO e formato brasileiro viram competências AAAA-MM, sem
 * cair no mês corrente em silêncio quando o formato é outro.
 */
import { describe, expect, it } from 'vitest'
import { normalizarPeriodo } from '../../shared/periodo'

describe('normalizarPeriodo', () => {
  it('aceita ISO e devolve AAAA-MM', () => {
    expect(normalizarPeriodo({ from: '2025-01-01', to: '2025-12-01' })).toEqual({
      periodoInicio: '2025-01',
      periodoFim: '2025-12',
    })
  })

  it('aceita DD.MM.AAAA e DD/MM/AAAA', () => {
    expect(normalizarPeriodo({ from: '01.01.2025', to: '01.12.2025' })).toEqual({
      periodoInicio: '2025-01',
      periodoFim: '2025-12',
    })
    expect(normalizarPeriodo({ from: '01/01/2025', to: '01/12/2025' })).toEqual({
      periodoInicio: '2025-01',
      periodoFim: '2025-12',
    })
  })

  it('ordena intervalo invertido e rejeita mês/formato inválido', () => {
    expect(normalizarPeriodo({ from: '2025-12-01', to: '2025-01-01' })).toEqual({
      periodoInicio: '2025-01',
      periodoFim: '2025-12',
    })
    expect(normalizarPeriodo({ from: '2025-13-01', to: '2025-01-01' })).toBeNull()
    expect(normalizarPeriodo({ from: 'ontem', to: '2025-01-01' })).toBeNull()
  })
})
