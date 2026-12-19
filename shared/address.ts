/**
 * Endereço do cliente (Brasil API / cadastro manual).
 *
 * O CEP é armazenado só com dígitos; aqui ficam a máscara de exibição e a
 * composição das linhas usadas na tela de detalhe, nos relatórios e no CSV.
 */

/** Siglas das 27 unidades federativas (inclui o DF), na ordem do IBGE. */
export const UF_SIGLAS = [
  'AC',
  'AL',
  'AP',
  'AM',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MT',
  'MS',
  'MG',
  'PA',
  'PB',
  'PR',
  'PE',
  'PI',
  'RJ',
  'RN',
  'RS',
  'RO',
  'RR',
  'SC',
  'SP',
  'SE',
  'TO',
] as const

export type UfSigla = (typeof UF_SIGLAS)[number]

export interface ClientAddressLike {
  cep?: string | null
  logradouro?: string | null
  numero?: string | null
  complemento?: string | null
  bairro?: string | null
  municipio?: string | null
  uf?: string | null
}

/** CEP digitado (com ou sem máscara) → só dígitos, ou null se incompleto. */
export function normalizeCep(value: string | null | undefined): string | null {
  const digits = String(value ?? '')
    .replace(/\D/g, '')
    .slice(0, 8)
  return digits.length === 8 ? digits : null
}

/** UF (2 letras) em maiúsculas, ou null quando vazia/inválida. */
export function normalizeUf(value: string | null | undefined): string | null {
  const uf = String(value ?? '')
    .trim()
    .toUpperCase()
  return /^[A-Z]{2}$/.test(uf) ? uf : null
}

/** CEP armazenado (dígitos) → "00000-000" para exibição. */
export function formatCep(value: string | null | undefined): string {
  const digits = String(value ?? '')
    .replace(/\D/g, '')
    .slice(0, 8)
  if (digits.length <= 5) return digits
  return `${digits.slice(0, 5)}-${digits.slice(5)}`
}

/** "Av. Paulista, 1000 · Sala 2" — logradouro, número e complemento. */
export function formatStreetLine(address: ClientAddressLike): string | null {
  const logradouro = address.logradouro?.trim()
  const numero = address.numero?.trim()
  const complemento = address.complemento?.trim()
  const street = [logradouro, numero].filter(Boolean).join(', ')
  const parts = [street, complemento].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** "Fortaleza/CE" — município e UF. */
export function formatCityLine(address: ClientAddressLike): string | null {
  const municipio = address.municipio?.trim()
  const uf = address.uf?.trim().toUpperCase()
  if (municipio && uf) return `${municipio}/${uf}`
  return municipio || uf || null
}

/** Endereço completo em uma linha (relatórios, CSV e textos corridos). */
export function formatAddressLine(address: ClientAddressLike): string | null {
  const parts = [
    formatStreetLine(address),
    address.bairro?.trim() || null,
    formatCityLine(address),
    address.cep ? `CEP ${formatCep(address.cep)}` : null,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}
