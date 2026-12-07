/**
 * Direção (ENTRADA/SAÍDA), cronologia e filtros de contraparte DF-e —
 * lógica pura compartilhada entre main (Electron) e renderer: fonte única.
 *
 * Regra de negócio (Central de Documentos Fiscais):
 * - Cliente cadastrado como DESTINATÁRIO/tomador da operação → nota de ENTRADA.
 * - Cliente cadastrado como EMITENTE da operação → nota de SAÍDA.
 * - Ambos os polos são clientes cadastrados → AMBAS (casa nos dois filtros).
 * - Nenhum polo identificado → INDETERMINADA (nunca adivinhar como ENTRADA).
 *
 * O conjunto de referência é o universo de clientes cadastrados (CNPJ/CPF),
 * acrescido dos CNPJs vinculados à empresa consultada (matriz/filiais dos
 * certificados e do controle NSU). `tpNF` NÃO é usado: ele é a visão do
 * emitente (a saída do fornecedor é a entrada do cliente).
 */

export type DfeDirecao = 'ENTRADA' | 'SAIDA' | 'AMBAS' | 'INDETERMINADA'
export type DfeDirecaoFiltro = 'ENTRADA' | 'SAIDA' | 'ALL'

export interface DfeDirecaoInput {
  chaveAcesso?: string | null
  emitenteCnpj?: string | null
  destinatarioCnpj?: string | null
  tomadorCnpj?: string | null
  /** CNPJ da empresa consultada (companyId do registro). */
  companyCnpj?: string | null
}

export function onlyDfeDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

export function onlyDigits(value: string | null | undefined): string {
  return onlyDfeDigits(value)
}

/** CNPJ/CPF do emitente embutido na chave de acesso (posições 7–20). */
export function emitenteCnpjFromChaveDigits(chaveAcesso: string | null | undefined): string {
  const digits = onlyDfeDigits(chaveAcesso)
  if (digits.length < 44) return ''
  const cnpj = digits.slice(6, 20)
  return /^\d{14}$/.test(cnpj) && cnpj !== '00000000000000' ? cnpj : ''
}

export interface ResolvedDirecao {
  direcao: DfeDirecao
  emitenteCnpj: string
  /** Polo de entrada efetivo (destinatário; tomador quando destinatário ausente). */
  entradaCnpj: string
  emitenteEhCliente: boolean
  entradaEhCliente: boolean
  /** Destinatário inferido = empresa consultada (distribuição DF-e sem <dest>). */
  entradaInferida: boolean
}

export type ResolvedDfeDirecao = ResolvedDirecao

export function resolveDfeDirecao(
  input: DfeDirecaoInput,
  registeredCnpjs?: Iterable<string | null | undefined>,
  companyCnpjs?: Iterable<string | null | undefined>,
): ResolvedDirecao {
  const reference = new Set<string>()
  for (const v of registeredCnpjs ?? []) {
    const d = onlyDfeDigits(v)
    if (d) reference.add(d)
  }
  const companySet = new Set<string>()
  for (const v of companyCnpjs ?? []) {
    const d = onlyDfeDigits(v)
    if (d) companySet.add(d)
  }
  const companyMain = onlyDfeDigits(input.companyCnpj)
  if (companyMain) companySet.add(companyMain)
  for (const d of companySet) reference.add(d)

  const emitenteCnpj =
    onlyDfeDigits(input.emitenteCnpj) || emitenteCnpjFromChaveDigits(input.chaveAcesso)
  let entradaCnpj = onlyDfeDigits(input.destinatarioCnpj) || onlyDfeDigits(input.tomadorCnpj)
  let entradaInferida = false

  // Na distribuição DF-e consultada pelo CNPJ da empresa, resumo sem <dest>
  // tem como parte interessada a própria empresa consultada — mas apenas
  // quando o emitente NÃO é a própria empresa (matriz ou filial vinculada):
  // se o emitente é a empresa, a nota é de SAÍDA e o destinatário é terceiro.
  const emitenteEhEmpresa = Boolean(emitenteCnpj) && companySet.has(emitenteCnpj)
  if (!entradaCnpj && companyMain && !emitenteEhEmpresa) {
    entradaCnpj = companyMain
    entradaInferida = true
  }

  const emitenteEhCliente = Boolean(emitenteCnpj) && reference.has(emitenteCnpj)
  const entradaEhCliente = Boolean(entradaCnpj) && reference.has(entradaCnpj)

  let direcao: DfeDirecao
  if (emitenteEhCliente && entradaEhCliente && emitenteCnpj !== entradaCnpj) {
    direcao = 'AMBAS'
  } else if (emitenteEhCliente) {
    direcao = 'SAIDA'
  } else if (entradaEhCliente) {
    direcao = 'ENTRADA'
  } else {
    direcao = 'INDETERMINADA'
  }

  return {
    direcao,
    emitenteCnpj,
    entradaCnpj,
    emitenteEhCliente,
    entradaEhCliente,
    entradaInferida,
  }
}

export function matchesDfeDirecao(direcao: DfeDirecao, filtro: DfeDirecaoFiltro): boolean {
  if (filtro === 'ALL') return true
  if (direcao === 'AMBAS') return true
  return direcao === filtro
}

// ---------------------------------------------------------------------------
// Cronologia
// ---------------------------------------------------------------------------

const spDateFmt =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
    : null

/**
 * Dia (AAAA-MM-DD) de referência de um documento:
 * - ISO com offset explícito (dhEmi SEFAZ, ex.: 2026-12-07T22:00:00-03:00):
 *   o prefácio é a data fiscal local da emissão — usar como está.
 * - ISO em UTC (createdAt/updatedAt, sufixo Z) ou sem offset: converter para
 *   America/Sao_Paulo (data fiscal brasileira), evitando o salto de dia UTC.
 */
export function extractEmissionYmd(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  const datePrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/)
  if (!datePrefix?.[1]) return null
  const hasOffset = /[+-]\d{2}:?\d{2}$/.test(trimmed) || /T\d{2}:\d{2}/.test(trimmed) === false
  if (hasOffset && !trimmed.endsWith('Z')) return datePrefix[1]
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return datePrefix[1]
  if (spDateFmt) {
    const formatted = spDateFmt.format(parsed)
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted
  }
  return datePrefix[1]
}

export const extractDfeEmissionYmd = extractEmissionYmd

export interface DfeChronoDoc {
  dataEmissao?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  numero?: string | null
  numeroNota?: string | null
  chaveAcesso?: string | null
}

/** Timestamp (ms) de emissão; fallback coleta (createdAt) e atualização. */
export function emissionTimestamp(doc: DfeChronoDoc): number {
  for (const candidate of [doc.dataEmissao, doc.createdAt, doc.updatedAt]) {
    if (!candidate) continue
    const t = Date.parse(candidate)
    if (Number.isFinite(t)) return t
  }
  return 0
}

export const dfeEmissionTimestamp = emissionTimestamp

/** Ordenador cronológico decrescente (mais recentes primeiro). */
export function compareDfeChronoDesc(a: DfeChronoDoc, b: DfeChronoDoc): number {
  const diff = emissionTimestamp(b) - emissionTimestamp(a)
  if (diff !== 0) return diff
  const numDiff = Number(b.numero ?? b.numeroNota ?? 0) - Number(a.numero ?? a.numeroNota ?? 0)
  if (numDiff !== 0) return numDiff
  return (b.chaveAcesso ?? '').localeCompare(a.chaveAcesso ?? '')
}

/** Cronologia decrescente (mais recentes primeiro) para listas do renderer. */
export function sortDfeDocumentsDesc<T extends DfeChronoDoc>(docs: T[]): T[] {
  return [...docs].sort(compareDfeChronoDesc)
}

export interface DfeDedupeDoc extends DfeChronoDoc {
  id: string
  chaveAcesso: string
  status: string
  xmlPath?: string | null
  xmlHash?: string | null
}

/**
 * Na visão unificada ("todas as empresas") a mesma chave pode vir arquivada
 * por dois clientes (emitente e destinatário cadastrados). Uma só linha por
 * chave: prefere COMPLETO com XML arquivado e, no empate, o mais atualizado.
 */
export function dedupeDfeDocumentsByChave<T extends DfeDedupeDoc>(docs: T[]): T[] {
  const byChave = new Map<string, T>()
  const score = (d: T): number =>
    (d.status === 'COMPLETO' ? 4 : 0) +
    (d.xmlPath ? 2 : 0) +
    (d.xmlHash ? 1 : 0) +
    (d.status === 'RESUMO' || d.status === 'AGUARDANDO_CIENCIA' ? -2 : 0)
  for (const doc of docs) {
    const key = onlyDfeDigits(doc.chaveAcesso) || doc.id
    const current = byChave.get(key)
    if (!current) {
      byChave.set(key, doc)
      continue
    }
    const candidateScore = score(doc)
    const currentScore = score(current)
    if (
      candidateScore > currentScore ||
      (candidateScore === currentScore && emissionTimestamp(doc) > emissionTimestamp(current))
    ) {
      byChave.set(key, doc)
    }
  }
  return [...byChave.values()]
}

// ---------------------------------------------------------------------------
// Filtro de contraparte (comboboxes da Central)
// ---------------------------------------------------------------------------

export function normalizeDfeSearchText(value: string | null | undefined): string {
  if (!value) return ''
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/**
 * Seleção de contraparte: id estável `cnpj:<dígitos>` (ou `nome:<normalizado>`
 * para contraparte sem CNPJ conhecido). Casa por igualdade — sem depender do
 * texto digitado nem de sugestões cortadas.
 */
export function matchesSelectedParty(
  selectedId: string,
  targetCnpj: string | null | undefined,
  targetName: string | null | undefined,
): boolean {
  if (!selectedId) return true
  if (selectedId.startsWith('cnpj:')) {
    return onlyDfeDigits(targetCnpj) === selectedId.slice('cnpj:'.length)
  }
  if (selectedId.startsWith('nome:')) {
    return normalizeDfeSearchText(targetName) === selectedId.slice('nome:'.length)
  }
  const digits = onlyDfeDigits(selectedId)
  const targetDigits = onlyDfeDigits(targetCnpj)
  if (digits && targetDigits.includes(digits)) return true
  return normalizeDfeSearchText(targetName).includes(normalizeDfeSearchText(selectedId))
}

export function partyOptionId(
  cnpj: string | null | undefined,
  name: string | null | undefined,
): string {
  const digits = onlyDfeDigits(cnpj)
  if (digits) return `cnpj:${digits}`
  const normalized = normalizeDfeSearchText(name)
  return normalized ? `nome:${normalized}` : ''
}
