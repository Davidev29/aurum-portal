/**
 * Competência de referência × mês de entrega das obrigações.
 *
 * Invariante (ADR 0021):
 * - `competence` é o mês de REFERÊNCIA/apuração do documento (ex.: 2026-11).
 * - A entrega/vencimento/baixa ocorre no MÊS SEGUINTE (ex.: 2026-12).
 * - O calendário (`listMonthOverview`) é indexado pelo mês do `dueDate`.
 *
 * Módulo puro: usado pelo Main (baixa do protocolo e painel de documentos) e
 * pelo renderer (calendário e conferência). Nunca usa `Date` local.
 */

import {
  computeDueDate,
  nextDueDate,
  obligationRuleIssues,
  type ObligationRule,
} from './obligation-rules'

const COMPETENCE_RE = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/

export function isCompetence(value: string): boolean {
  return COMPETENCE_RE.test(value)
}

/** Aritmética inteira de meses em AAAA-MM (nunca `Date` local). */
export function shiftCompetence(competence: string, delta: number): string {
  const match = COMPETENCE_RE.exec(competence)
  if (!match) throw new Error(`Competência inválida: ${competence}`)
  const year = Number(competence.slice(0, 4))
  const month = Number(competence.slice(5, 7))
  const total = year * 12 + (month - 1) + delta
  const shiftedYear = Math.floor(total / 12)
  const shiftedMonth = (((total % 12) + 12) % 12) + 1
  return `${String(shiftedYear).padStart(4, '0')}-${String(shiftedMonth).padStart(2, '0')}`
}

/** Mês em que a entrega da competência deve ocorrer (competência + 1). */
export function deliveryCompetenceOf(competence: string): string {
  return shiftCompetence(competence, 1)
}

/** Competência de referência de uma entrega (mês da entrega − 1). */
export function referenceCompetenceOf(deliveryMonth: string): string {
  return shiftCompetence(deliveryMonth, -1)
}

export type DeliveryDueResolutionReason =
  'invalid-competence' | 'eventual' | 'invalid-rule' | 'not-occurrence-month'

export type DeliveryDueResolution =
  | { ok: true; dueDate: string; deliveryMonth: string }
  | {
      ok: false
      reason: DeliveryDueResolutionReason
      deliveryMonth: string | null
      /** Apenas informativo para a mensagem de erro — nunca usado para gravar. */
      nextOccurrence: string | null
    }

/**
 * Resolve a ocorrência (dueDate) correspondente a uma competência de
 * referência: sempre a ocorrência do MÊS DE ENTREGA (competência + 1).
 *
 * Resolução estrita: se o mês de entrega não é mês de ocorrência da
 * obrigação, devolve erro tipado com a próxima ocorrência apenas informativa.
 * Nunca desliza em silêncio para outro mês — o mapeamento precisa ser
 * injetivo porque a baixa é identificada por (cliente, obrigação, dueDate).
 */
export function resolveDeliveryDueDate(
  rule: ObligationRule,
  competence: string,
  extraHolidays: Iterable<string> = [],
): DeliveryDueResolution {
  if (!isCompetence(competence)) {
    return {
      ok: false,
      reason: 'invalid-competence',
      deliveryMonth: null,
      nextOccurrence: null,
    }
  }
  const deliveryMonth = deliveryCompetenceOf(competence)
  if (rule.recurrence === 'eventual') {
    return { ok: false, reason: 'eventual', deliveryMonth, nextOccurrence: null }
  }
  if (obligationRuleIssues(rule).length > 0) {
    return { ok: false, reason: 'invalid-rule', deliveryMonth, nextOccurrence: null }
  }
  const holidays = [...extraHolidays]
  const year = Number(deliveryMonth.slice(0, 4))
  const monthIndex0 = Number(deliveryMonth.slice(5, 7)) - 1
  const dueDate = computeDueDate(rule, year, monthIndex0, holidays)
  if (dueDate) return { ok: true, dueDate, deliveryMonth }
  return {
    ok: false,
    reason: 'not-occurrence-month',
    deliveryMonth,
    nextOccurrence: nextDueDate(rule, `${deliveryMonth}-01`, holidays),
  }
}
