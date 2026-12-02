import { AppError } from '../../errors'

export function validateSerie(serie: string): void {
  if (!/^\d{5}$/.test(serie)) throw new AppError('VALIDATION', 'Serie deve ter 5 digitos')
  const n = Number(serie)
  if (n < 1 || n > 49999) throw new AppError('VALIDATION', 'Serie fora do intervalo 00001-49999')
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
