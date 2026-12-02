import { AppError } from '../../errors'

/** Série 00001–49999 app próprio; 50000–89999 reservadas; 90000–99999 regime especial (exige flag). */
export function validateSerie(serie: string): void {
  if (!/^\d{5}$/.test(serie)) throw new AppError('VALIDATION', 'Serie deve ter 5 digitos')
  const n = Number(serie)
  if (n < 1 || n > 99999) throw new AppError('VALIDATION', 'Serie fora do intervalo 00001-99999')
  if (n >= 50000 && n <= 89999) {
    throw new AppError('VALIDATION', 'Serie 50000-89999 reservada (uso da SEFIN)')
  }
}

export function validateNDps(nDps: number | string): void {
  const n = typeof nDps === 'string' ? Number(nDps) : nDps
  if (!Number.isInteger(n) || n < 1 || n > 999999999999999) {
    throw new AppError('VALIDATION', 'nDPS fora do intervalo permitido')
  }
}

export function formatSerie(value: number): string {
  return String(value).padStart(5, '0')
}
