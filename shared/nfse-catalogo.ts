import ctribnacJson from './catalogos/nfse-ctribnac.json'
import lc116Json from './catalogos/nfse-lc116.json'
import nbsSubitensJson from './catalogos/nfse-nbs-subitens.json'
import cstJson from './catalogos/nfse-cst.json'
import cclasstribJson from './catalogos/nfse-cclasstrib.json'
import cindopJson from './catalogos/nfse-cindop.json'
import municipiosJson from './catalogos/nfse-municipios.json'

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

export interface NfseCstOption {
  /** 3 dígitos, como o portal espera. */
  codigo: string
  descricao: string
  temNfse: boolean
  totalClasses: number
  classesNfse: string[]
  indRedAliq: boolean
  indRedBC: boolean
  indTransfCred: boolean
  indDif: boolean
}

export interface NfseCclassTribOption {
  /** 6 dígitos sem máscara, como o portal espera. */
  codigo: string
  descricao: string
  /** CST pai (3 dígitos). */
  cst: string
  descricaoCst: string
  pRedIBS: number
  pRedCBS: number
  tipoAliquota: string
  link: string
  indCredPresOper: boolean
  indEstornoCred: boolean
  indTribRegular: boolean
}

export interface NfseCindOpOption {
  /** 6 dígitos sem máscara, como o portal espera. */
  codigo: string
  nome: string
  dispositivoLegal: string
  localOperacao: string
  localFornec: string
  caracteristica: string
  /** true quando plausível em NFS-e (serviço). */
  servico: boolean
  inicioVigencia: string
  fimVigencia: string | null
}

export const NFSE_CST_OPTIONS: NfseCstOption[] = (cstJson as NfseCstOption[])
  .filter((item) => item.codigo?.length === 3)
  .sort((a, b) => a.codigo.localeCompare(b.codigo))

export const NFSE_CCLASSTRIB_OPTIONS: NfseCclassTribOption[] = (
  cclasstribJson as NfseCclassTribOption[]
)
  .filter((item) => item.codigo?.length === 6)
  .sort((a, b) => a.codigo.localeCompare(b.codigo))

export const NFSE_CINDOP_OPTIONS: NfseCindOpOption[] = (cindopJson as NfseCindOpOption[])
  .filter((item) => item.codigo?.length === 6)
  .sort((a, b) => a.codigo.localeCompare(b.codigo))

export const NFSE_CINDOP_SERVICOS: NfseCindOpOption[] = NFSE_CINDOP_OPTIONS.filter(
  (item) => item.servico,
)

export interface NfseMunicipioOption {
  /** Código IBGE de 7 dígitos. */
  code: string
  /** Nome do município. */
  municipio: string
  /** UF (sigla). */
  uf: string
}

export const NFSE_MUNICIPIO_OPTIONS: NfseMunicipioOption[] = (
  municipiosJson as Array<{ cMun: string; municipio: string; uf: string }>
)
  .map((item) => ({
    code: String(item.cMun).replace(/\D/g, '').padStart(7, '0'),
    municipio: item.municipio,
    uf: item.uf,
  }))
  .filter((item) => item.code.length === 7 && item.municipio)
  .sort((a, b) => `${a.municipio} ${a.uf}`.localeCompare(`${b.municipio} ${b.uf}`, 'pt-BR'))

export function normalizeMunicipio(input: string): string {
  return input.replace(/\D/g, '').slice(0, 7)
}

export function findMunicipio(input: string): NfseMunicipioOption | null {
  const code = normalizeMunicipio(input)
  if (code.length !== 7) return null
  return NFSE_MUNICIPIO_OPTIONS.find((option) => option.code === code) ?? null
}

export function findMunicipioByNameUf(
  name: string | null | undefined,
  uf: string | null | undefined,
): NfseMunicipioOption | null {
  if (!name || !uf) return null
  const targetName = normalizeName(name)
  const targetUf = String(uf).trim().toUpperCase()
  if (!targetName || targetUf.length !== 2) return null
  return (
    NFSE_MUNICIPIO_OPTIONS.find(
      (option) =>
        normalizeName(option.municipio) === targetName &&
        option.uf.toUpperCase() === targetUf,
    ) ?? null
  )
}

function normalizeName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .trim()
    .toLowerCase()
}

export function searchMunicipio(query: string, limit = 8): NfseMunicipioOption[] {
  const trimmed = query.trim()
  if (!trimmed) return NFSE_MUNICIPIO_OPTIONS.slice(0, limit)
  const digits = trimmed.replace(/\D/g, '')
  const text = normalize(trimmed)
  const onlyCode = /^[\d.\s]+$/.test(trimmed)
  return NFSE_MUNICIPIO_OPTIONS.filter((option) => {
    if (onlyCode && digits) return option.code.startsWith(digits)
    return (
      option.code.includes(digits || '\u0000') ||
      normalize(option.municipio).includes(text) ||
      normalize(option.uf).includes(text) ||
      `${option.municipio} ${option.uf}`.toLowerCase().includes(trimmed.toLowerCase())
    )
  }).slice(0, limit)
}

export function normalizeCst(input: string): string {
  return input.replace(/\D/g, '').slice(0, 3)
}

export function formatCst(input: string): string {
  return normalizeCst(input)
}

export function findCst(input: string): NfseCstOption | null {
  const code = normalizeCst(input)
  if (code.length !== 3) return null
  return NFSE_CST_OPTIONS.find((option) => option.codigo === code) ?? null
}

export function searchCst(query: string, limit = 8): NfseCstOption[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  const digits = trimmed.replace(/\D/g, '')
  const text = normalize(trimmed)
  const onlyCode = /^[\d.\s]+$/.test(trimmed)
  return NFSE_CST_OPTIONS.filter((option) => {
    if (onlyCode && digits) return option.codigo.startsWith(digits)
    return (
      (digits ? option.codigo.includes(digits) : false) ||
      normalize(option.descricao).includes(text)
    )
  }).slice(0, limit)
}

export function normalizeCclassTrib(input: string): string {
  return input.replace(/\D/g, '').slice(0, 6)
}

export function formatCclassTrib(input: string): string {
  return normalizeCclassTrib(input)
}

export function findCclassTrib(
  input: string,
  opts?: { cst?: string | null },
): NfseCclassTribOption | null {
  const code = normalizeCclassTrib(input)
  if (code.length !== 6) return null
  const found = NFSE_CCLASSTRIB_OPTIONS.find((option) => option.codigo === code) ?? null
  if (!found) return null
  if (opts?.cst && normalizeCst(opts.cst).length === 3 && found.cst !== normalizeCst(opts.cst))
    return null
  return found
}

export function searchCclassTrib(
  query: string,
  limit = 8,
  opts?: { cst?: string | null },
): NfseCclassTribOption[] {
  const trimmed = query.trim()
  const cstFilter = opts?.cst ? normalizeCst(opts.cst) : ''
  const scoped =
    cstFilter.length === 3
      ? NFSE_CCLASSTRIB_OPTIONS.filter((option) => option.cst === cstFilter)
      : NFSE_CCLASSTRIB_OPTIONS
  if (!trimmed) return scoped.slice(0, limit)
  const digits = trimmed.replace(/\D/g, '')
  const text = normalize(trimmed)
  const onlyCode = /^[\d.\s]+$/.test(trimmed)
  return scoped
    .filter((option) => {
      if (onlyCode && digits) return option.codigo.startsWith(digits)
      return (
        (digits ? option.codigo.includes(digits) : false) ||
        normalize(`${option.descricao} ${option.descricaoCst}`).includes(text)
      )
    })
    .slice(0, limit)
}

export function cstOfCclassTrib(input: string): NfseCstOption | null {
  const found = findCclassTrib(input)
  return found ? (findCst(found.cst) ?? null) : null
}

export function cclassTribsOfCst(cst: string): NfseCclassTribOption[] {
  const code = normalizeCst(cst)
  if (code.length !== 3) return []
  return NFSE_CCLASSTRIB_OPTIONS.filter((option) => option.cst === code)
}

export function isCclassTribOfCst(cclassTrib: string, cst: string): boolean {
  const cstCode = normalizeCst(cst)
  if (cstCode.length !== 3) return false
  const found = findCclassTrib(cclassTrib)
  return found?.cst === cstCode
}

export function normalizeCindOp(input: string): string {
  return input.replace(/\D/g, '').slice(0, 6)
}

export function formatCindOp(input: string): string {
  return normalizeCindOp(input)
}

export function findCindOp(input: string): NfseCindOpOption | null {
  const code = normalizeCindOp(input)
  if (code.length !== 6) return null
  return NFSE_CINDOP_OPTIONS.find((option) => option.codigo === code) ?? null
}

export function searchCindOp(
  query: string,
  limit = 8,
  opts?: { onlyServicos?: boolean },
): NfseCindOpOption[] {
  const trimmed = query.trim()
  const scoped =
    opts?.onlyServicos === false
      ? NFSE_CINDOP_OPTIONS
      : NFSE_CINDOP_OPTIONS.filter((option) => option.servico)
  if (!trimmed) return scoped.slice(0, limit)
  const digits = trimmed.replace(/\D/g, '')
  const text = normalize(trimmed)
  const onlyCode = /^[\d.\s]+$/.test(trimmed)
  return scoped
    .filter((option) => {
      if (onlyCode && digits) return option.codigo.startsWith(digits)
      return (
        (digits ? option.codigo.includes(digits) : false) ||
        normalize(`${option.nome} ${option.caracteristica} ${option.localOperacao}`).includes(text)
      )
    })
    .slice(0, limit)
}
