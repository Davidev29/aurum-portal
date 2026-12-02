import { AppError } from '../../errors'

export function validateCpfCnpj(value: string): void {
  const digits = value.replace(/\D/g, '')
  if (digits.length !== 11 && digits.length !== 14) {
    throw new AppError('VALIDATION', 'CPF/CNPJ invalido')
  }
}

export function validateEmail(value: string | null | undefined): void {
  if (!value) return
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new AppError('VALIDATION', 'Email invalido')
  }
}

export function validateCompetenciaFormat(value: string): void {
  if (!/^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new AppError('VALIDATION', 'Competencia invalida (YYYY-MM)')
  }
}

export function validateXmlBasic(xml: string): void {
  if (!xml || !xml.trim().startsWith('<')) throw new AppError('VALIDATION', 'XML invalido')
  if (!xml.includes('</') && !xml.includes('/>')) throw new AppError('VALIDATION', 'XML malformado')
}

export function validateDpsId(value: string): void {
  if (!value || value.length > 45) throw new AppError('VALIDATION', 'idDPS invalido')
}
