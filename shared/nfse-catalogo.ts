import ctribnacJson from './catalogos/nfse-ctribnac.json'
import lc116Json from './catalogos/nfse-lc116.json'
import nbsSubitensJson from './catalogos/nfse-nbs-subitens.json'

export interface NfseCtribNacOption {
  /** Código de 6 dígitos, sem pontos. */
  code: string
  /** Código formatado no padrão do portal: 01.01.01. */
  formatted: string
  description: string
  item: string
  subitem: string
  /** true quando o item da LC 116 é de construção civil (07.x). */
  construcaoCivil: boolean
}

export interface NfseLc116Item {
  item: string
  subitem: string
  code: string
  description: string
  ctribnac: Array<{ codigo: string; descricao: string }>
}

const rawCtribNac = ctribnacJson as Record<string, string>

export const NFSE_CTRIBNAC_OPTIONS: NfseCtribNacOption[] = Object.entries(rawCtribNac)
  .map(([code, description]) => {
    const item = code.slice(0, 2)
    const subitem = code.slice(2, 4)
    return {
      code,
      formatted: `${item}.${subitem}.${code.slice(4, 6)}`,
      description,
      item,
      subitem,
      construcaoCivil: item === '07',
    }
  })
  .sort((a, b) => a.code.localeCompare(b.code))

export const NFSE_LC116_ITEMS = lc116Json as NfseLc116Item[]

export interface NfseNbsOption {
  /** 9 dígitos sem pontos, como o portal espera no XML. */
  codigo: string
  /** Formato de leitura: 1.0101.11.00. */
  codigoFormatado: string
  descricao: string
  chave: string
  chaveSuperior: string
}

export const NFSE_NBS_OPTIONS: NfseNbsOption[] = (nbsSubitensJson as NfseNbsOption[])
  .filter((item) => item.codigo?.length === 9)
  .sort((a, b) => a.codigo.localeCompare(b.codigo))

/** Formata 9 dígitos no padrão exibido pelo portal: 1.0101.11.00. */
export function formatNbs(input: string): string {
  const digits = input.replace(/\D/g, '').slice(0, 9)
  if (digits.length <= 1) return digits
  if (digits.length <= 5) return `${digits.slice(0, 1)}.${digits.slice(1)}`
  if (digits.length <= 7) return `${digits.slice(0, 1)}.${digits.slice(1, 5)}.${digits.slice(5)}`
  return `${digits.slice(0, 1)}.${digits.slice(1, 5)}.${digits.slice(5, 7)}.${digits.slice(7)}`
}

export function normalizeNbs(input: string): string {
  return input.replace(/\D/g, '').slice(0, 9)
}

export function findNbs(input: string): NfseNbsOption | null {
  const code = normalizeNbs(input)
  if (code.length !== 9) return null
  return NFSE_NBS_OPTIONS.find((option) => option.codigo === code) ?? null
}

export function searchNbs(query: string, limit = 8): NfseNbsOption[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  const digits = trimmed.replace(/\D/g, '')
  const text = normalize(trimmed)
  const onlyCode = /^[\d.\s]+$/.test(trimmed)
  return NFSE_NBS_OPTIONS.filter((option) => {
    if (onlyCode && digits) return option.codigo.startsWith(digits)
    return (
      option.codigo.includes(digits || '\u0000') ||
      normalize(option.descricao).includes(text) ||
      option.codigoFormatado.includes(trimmed)
    )
  }).slice(0, limit)
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/**
 * Auto-formata o que o operador digita no padrão do portal: 010101 → 01.01.01.
 * Mantém o usuário livre para digitar com ou sem pontos.
 */
export function formatCtribNac(input: string): string {
  const digits = input.replace(/\D/g, '').slice(0, 6)
  if (digits.length <= 2) return digits
  if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`
  return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`
}

export function normalizeCtribNac(input: string): string {
  return input.replace(/\D/g, '').slice(0, 6)
}

export function isConstrucaoCivilCode(input: string): boolean {
  return normalizeCtribNac(input).startsWith('07')
}

export function findCtribNac(input: string): NfseCtribNacOption | null {
  const code = normalizeCtribNac(input)
  if (code.length !== 6) return null
  return NFSE_CTRIBNAC_OPTIONS.find((option) => option.code === code) ?? null
}

export function searchCtribNac(query: string, limit = 8): NfseCtribNacOption[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  const digits = trimmed.replace(/\D/g, '')
  const text = normalize(trimmed)
  const onlyCode = /^[\d.\s]+$/.test(trimmed)
  const matches = NFSE_CTRIBNAC_OPTIONS.filter((option) => {
    if (onlyCode && digits) return option.code.startsWith(digits)
    return (
      option.code.includes(digits || '\u0000') ||
      normalize(option.description).includes(text) ||
      option.formatted.includes(trimmed)
    )
  })
  return matches.slice(0, limit)
}
