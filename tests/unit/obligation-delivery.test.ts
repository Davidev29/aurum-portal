import { describe, expect, it } from 'vitest'
import {
  deliveryCompetenceOf,
  isCompetence,
  referenceCompetenceOf,
  resolveDeliveryDueDate,
  shiftCompetence,
} from '../../shared/obligation-delivery'
import type { ObligationRule } from '../../shared/obligation-rules'

const mensal: ObligationRule = {
  recurrence: 'mensal',
  dueRule: 'dia_fixo',
  diaFixo: 15,
  diaUtil: null,
  mesReferencia: null,
  antecedenciaNotificacaoDias: 7,
}

function rule(overrides: Partial<ObligationRule>): ObligationRule {
  return { ...mensal, ...overrides }
}

describe('competência de referência × mês de entrega', () => {
  it('desloca meses com virada de ano nos dois sentidos', () => {
    expect(shiftCompetence('2026-12', 1)).toBe('2027-01')
    expect(shiftCompetence('2026-01', -1)).toBe('2025-12')
    expect(shiftCompetence('2026-11', 1)).toBe('2026-12')
    expect(shiftCompetence('2026-07', -12)).toBe('2025-07')
    expect(deliveryCompetenceOf('2026-11')).toBe('2026-12')
    expect(referenceCompetenceOf('2026-12')).toBe('2026-11')
    expect(referenceCompetenceOf(deliveryCompetenceOf('2026-01'))).toBe('2026-01')
  })

  it('rejeita competência fora de AAAA-MM', () => {
    expect(isCompetence('2026-11')).toBe(true)
    expect(isCompetence('2026-13')).toBe(false)
    expect(isCompetence('11/2026')).toBe(false)
    expect(() => shiftCompetence('2026-13', 1)).toThrow(/Competência inválida/)
  })

  it('mensal: baixa no mês seguinte, não no mês da competência', () => {
    const result = resolveDeliveryDueDate(mensal, '2026-11')
    expect(result).toEqual({ ok: true, dueDate: '2026-12-15', deliveryMonth: '2026-12' })
  })

  it('dia útil: considera feriados do mês de entrega', () => {
    const util = rule({ dueRule: 'dia_util', diaFixo: null, diaUtil: 3 })
    const result = resolveDeliveryDueDate(util, '2026-11', ['2026-12-01', '2026-12-02'])
    // 3º dia útil de dez/2026 descontando 01 e 02/12: 07/12 (segunda).
    expect(result.ok && result.dueDate).toBe('2026-12-07')
  })

  it('anual ancorada em dezembro: competência novembro entrega em dezembro', () => {
    const anual = rule({ recurrence: 'anual', mesReferencia: 12 })
    expect(resolveDeliveryDueDate(anual, '2026-11')).toEqual({
      ok: true,
      dueDate: '2026-12-15',
      deliveryMonth: '2026-12',
    })
  })

  it('anual ancorada em dezembro: competência outubro falha (não desliza em silêncio)', () => {
    const anual = rule({ recurrence: 'anual', mesReferencia: 12 })
    const result = resolveDeliveryDueDate(anual, '2026-10')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('not-occurrence-month')
    expect(result.deliveryMonth).toBe('2026-11')
    // Informativo: a próxima ocorrência é usada só na mensagem de erro.
    expect(result.nextOccurrence).toBe('2026-12-15')
  })

  it('trimestral ancorada em janeiro: só competências dez/mar/jun/set resolvem', () => {
    const trimestral = rule({ recurrence: 'trimestral', mesReferencia: 1 })
    expect(resolveDeliveryDueDate(trimestral, '2026-03')).toMatchObject({
      ok: true,
      dueDate: '2026-04-15',
    })
    expect(resolveDeliveryDueDate(trimestral, '2026-06')).toMatchObject({
      ok: true,
      dueDate: '2026-07-15',
    })
    // Entrega em março não é ocorrência (ocorrências: jan/abr/jul/out).
    expect(resolveDeliveryDueDate(trimestral, '2026-02').ok).toBe(false)
  })

  it('bimestral: mapeamento injetivo por mês de vencimento', () => {
    const bimestral = rule({ recurrence: 'bimestral', mesReferencia: 2 })
    const seen = new Set<string>()
    for (let month = 1; month <= 12; month += 1) {
      const competence = `2026-${String(month).padStart(2, '0')}`
      const result = resolveDeliveryDueDate(bimestral, competence)
      if (result.ok) {
        expect(seen.has(result.dueDate)).toBe(false)
        seen.add(result.dueDate)
      }
    }
    expect(seen.size).toBeGreaterThan(0)
  })

  it('eventual, regra incompleta e competência inválida têm erro tipado', () => {
    expect(resolveDeliveryDueDate(rule({ recurrence: 'eventual' }), '2026-11')).toMatchObject({
      ok: false,
      reason: 'eventual',
    })
    expect(
      resolveDeliveryDueDate(rule({ dueRule: 'dia_fixo', diaFixo: null }), '2026-11'),
    ).toMatchObject({ ok: false, reason: 'invalid-rule' })
    expect(resolveDeliveryDueDate(mensal, '11/2026')).toMatchObject({
      ok: false,
      reason: 'invalid-competence',
      deliveryMonth: null,
    })
  })
})
