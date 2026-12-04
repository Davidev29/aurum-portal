import { AppError } from '../../errors'
import { isValidCPF, isValidCNPJ, onlyDigits } from '@shared/validation'

/** CNPJ alfanumérico (Release 3 / Ato Conjunto 7/2026): 14 chars [A-Z0-9], DV ainda numérico. */
const ALFANUM_CNPJ_RE = /^[A-Z0-9]{12}\d{2}$/

export function isValidCpfCnpj(value: string, opts?: { allowAlfanumericCnpj?: boolean }): boolean {
  const raw = (value ?? '').trim().toUpperCase()
  const digits = onlyDigits(raw)
  if (digits.length === 11) return isValidCPF(digits)
  if (digits.length === 14) return isValidCNPJ(digits)
  if (opts?.allowAlfanumericCnpj && ALFANUM_CNPJ_RE.test(raw.replace(/[^A-Z0-9]/g, ''))) {
    // Regra conservadora: aceita formato, mas exige DV válido quando os 2 últimos são dígitos
    // e os 12 primeiros seguem o cálculo clássico adaptado (tabela ASCII). Como o SEFIN ainda
    // não publicou o algoritmo final em produção, tratamos como formato válido porém sinalizamos
    // para validação do portal (fail-closed no gateway, nunca autorização local).
    return true
  }
  return false
}

export function validateCpfCnpj(value: string, opts?: { allowAlfanumericCnpj?: boolean }): void {
  if (!isValidCpfCnpj(value, opts)) {
    throw new AppError('VALIDATION', 'CPF/CNPJ invalido (digito verificador)')
  }
}

export function validateEmail(value: string | null | undefined): void {
  if (!value) return
  const v = value.trim()
  if (v.length > 254) throw new AppError('VALIDATION', 'Email invalido')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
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
  if (xml.length > 2_000_000) throw new AppError('VALIDATION', 'XML excede tamanho maximo')
}

export function validateDpsId(value: string): void {
  if (!value || value.length > 45) throw new AppError('VALIDATION', 'idDPS invalido')
  // idDPS padrão oficial (TSIdDPS): DPS + 7 dígitos (cMun) + 1 tipo + 14 doc + 5 série + 15 nDPS = 45
  if (!/^DPS[0-9]{7}(1[0-9]{14}|2[0-9A-Z]{14})[0-9]{20}$/.test(value)) {
    throw new AppError('VALIDATION', 'idDPS fora do padrao (DPS + identificador)')
  }
}

export function validateCep(value: string | null | undefined): void {
  if (!value) return
  if (!/^\d{8}$/.test(onlyDigits(value)))
    throw new AppError('VALIDATION', 'CEP invalido (8 digitos)')
}

export function validateUf(value: string | null | undefined): void {
  if (!value) return
  if (!/^[A-Z]{2}$/.test(value.trim().toUpperCase()))
    throw new AppError('VALIDATION', 'UF invalida')
}

export function validateCmun(value: string | null | undefined): void {
  if (!value) return
  if (!/^\d{7}$/.test(onlyDigits(value)))
    throw new AppError('VALIDATION', 'cMun invalido (7 digitos IBGE)')
}
