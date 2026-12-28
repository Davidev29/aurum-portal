/**
 * Normalização do período de busca (UI → competências AAAA-MM).
 *
 * Aceita ISO (`2025-01-01`) e o formato brasileiro (`01.01.2025`,
 * `01/01/2025`, `01-01-2025`), ordena intervalo invertido e devolve `null`
 * para mês/formato inválido em vez de cair no mês corrente em silêncio.
 */

export interface PeriodoCompetencia {
  from?: string | null
  to?: string | null
}

function competenciaDe(valor: string): string | null {
  const iso = valor.match(/^(\d{4})-(\d{2})(?:-|$)/)
  if (iso) {
    const mes = Number(iso[2])
    return mes >= 1 && mes <= 12 ? `${iso[1]}-${iso[2]}` : null
  }
  const br = valor.match(/^(\d{2})[./-](\d{2})[./-](\d{4})$/)
  if (br) {
    const mes = Number(br[2])
    return mes >= 1 && mes <= 12 ? `${br[3]}-${br[2]}` : null
  }
  return null
}

/** Ano inicial do SIGA (primeira competência suportada). */
export const ANO_INICIO_SIGA = 2019

/** Período da UI (ISO ou DD.MM.AAAA) → competências AAAA-MM, já ordenado. */
export function normalizarPeriodo(
  periodo: PeriodoCompetencia | null | undefined,
): { periodoInicio: string; periodoFim: string } | null {
  if (!periodo?.from || !periodo?.to) return null
  const inicio = competenciaDe(periodo.from)
  const fim = competenciaDe(periodo.to)
  if (!inicio || !fim) return null
  return inicio <= fim
    ? { periodoInicio: inicio, periodoFim: fim }
    : { periodoInicio: fim, periodoFim: inicio }
}
