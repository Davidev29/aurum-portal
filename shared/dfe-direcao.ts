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
  /**
   * CNPJ/CPF efetivamente consultado na distribuição DF-e que coletou o
   * documento (proveniência real da coleta — empresa/PF via certificado).
   * É a única base legítima para inferir o polo de entrada quando o XML não
   * traz <dest>/tomador: nunca inferir `companyCnpj` quando a consulta difere.
   */
  consultaCnpj?: string | null
  /** Terceiros autorizados ao XML (`<autXML>` do procNFe/resNFe), quando parseados. */
  autXmlCnpjs?: Iterable<string | null | undefined>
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

export type DfeDirecaoFonte =
  | 'emitente-empresa'
  | 'emitente-cliente'
  | 'consulta-emitente'
  | 'entrada-empresa'
  | 'entrada-cliente'
  | 'consulta-entrada'
  | 'autxml'
  | 'inferida-consulta'
  | 'inferida-legado'
  | 'ambos-polos'
  | 'indeterminada'

export interface ResolvedDirecao {
  direcao: DfeDirecao
  emitenteCnpj: string
  /** Polo de entrada efetivo (destinatário; tomador quando destinatário ausente). */
  entradaCnpj: string
  emitenteEhCliente: boolean
  entradaEhCliente: boolean
  /** Destinatário inferido = empresa consultada (distribuição DF-e sem <dest>). */
  entradaInferida: boolean
  /** Origem da decisão (polos reais, empresa, consulta ou inferência). */
  direcaoFonte: DfeDirecaoFonte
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
  const consultaCnpj = onlyDfeDigits(input.consultaCnpj)
  const autXmlCnpjs: string[] = []
  for (const v of input.autXmlCnpjs ?? []) {
    const d = onlyDfeDigits(v)
    if (d && !autXmlCnpjs.includes(d)) autXmlCnpjs.push(d)
  }
  let entradaCnpj = onlyDfeDigits(input.destinatarioCnpj) || onlyDfeDigits(input.tomadorCnpj)
  const entradaRealCnpj = entradaCnpj
  let entradaInferida = false
  let entradaViaAutXml = false

  // CNPJs de matriz/filial só entram em companySet por vínculo explícito de
  // certificado (ver dfe-ownership). Sem vínculo não há equiparação por raiz:
  // empresa distinta com a mesma raiz nunca é tratada como a mesma empresa.
  const empresaLinked = (d: string): boolean => {
    if (!d) return false
    return companySet.has(d)
  }

  // (a)+(b) Emitente é a empresa/consultada ⇒ SAÍDA; a inferência de entrada
  // NUNCA pode disparar nesse caso.
  // A proveniência da coleta (`consultaCnpj`, extraída do certificado usado na
  // distribuição) é âncora suficiente: se o emitente é exatamente o CNPJ
  // consultado, a nota é de SAÍDA mesmo quando o cadastro da empresa usa CPF
  // (empresário individual / MEI, `CN=CPF:CNPJ`) ou o CNPJ ainda não entrou
  // em `companySet`. A guarda de atribuição da coleta (`dfe-sync.ts`) já
  // garante que o documento pertence ao titular do certificado — exigir
  // também a presença do CNPJ no cadastro transformava SAÍDA em ENTRADA.
  const emitenteEhConsulta = Boolean(consultaCnpj) && emitenteCnpj === consultaCnpj
  const emitenteEhEmpresa = empresaLinked(emitenteCnpj) || emitenteEhConsulta

  // (c) Polo de entrada real: dest/tomador/autXML == consulta ou vinculado
  // (exato) à empresa ⇒ ENTRADA.
  const entradaEhConsultaReal = Boolean(
    consultaCnpj && (entradaRealCnpj === consultaCnpj || autXmlCnpjs.includes(consultaCnpj)),
  )
  const entradaEhEmpresaReal =
    empresaLinked(entradaRealCnpj) || autXmlCnpjs.some((d) => empresaLinked(d))
  if (!entradaCnpj && autXmlCnpjs.length) {
    const autMatch = autXmlCnpjs.find(
      (d) => (consultaCnpj && d === consultaCnpj) || empresaLinked(d),
    )
    if (autMatch) {
      entradaCnpj = autMatch
      entradaViaAutXml = true
    }
  }

  // (d) Sem polo casando e sem <dest>: inferir entrada = consultaCnpj
  // (proveniência real da coleta — empresa/PF consultada via certificado),
  // nunca companyMain quando a consulta difere dela. Legado pré-migração
  // (consulta_cnpj nula, sem backfill): a linha foi arquivada na empresa
  // porque ela era a parte interessada — inferência sinalizada pela empresa
  // do registro ('inferida-legado'), nunca persistida como polo real.
  // Emitente == consulta também bloqueia a inferência (entrada inferida
  // seria o próprio emitente).
  const emitenteEhConsultada = Boolean(consultaCnpj) && emitenteCnpj === consultaCnpj
  const inferidaCnpj = consultaCnpj || companyMain
  if (!entradaCnpj && inferidaCnpj && !emitenteEhEmpresa && !emitenteEhConsultada) {
    entradaCnpj = inferidaCnpj
    entradaInferida = true
  }

  const emitenteEhCliente =
    Boolean(emitenteCnpj) && (reference.has(emitenteCnpj) || emitenteEhEmpresa)
  const entradaEhCliente = Boolean(
    entradaCnpj &&
    (reference.has(entradaCnpj) ||
      empresaLinked(entradaCnpj) ||
      (consultaCnpj && entradaCnpj === consultaCnpj) ||
      entradaInferida),
  )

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

  let direcaoFonte: DfeDirecaoFonte
  if (direcao === 'AMBAS') direcaoFonte = 'ambos-polos'
  else if (direcao === 'SAIDA')
    direcaoFonte = emitenteEhConsulta
      ? 'consulta-emitente'
      : emitenteEhEmpresa
        ? 'emitente-empresa'
        : 'emitente-cliente'
  else if (direcao === 'ENTRADA')
    direcaoFonte = entradaInferida
      ? consultaCnpj
        ? 'inferida-consulta'
        : 'inferida-legado'
      : entradaViaAutXml
        ? 'autxml'
        : entradaEhConsultaReal
          ? 'consulta-entrada'
          : entradaEhEmpresaReal
            ? 'entrada-empresa'
            : 'entrada-cliente'
  else direcaoFonte = 'indeterminada'

  return {
    direcao,
    emitenteCnpj,
    entradaCnpj,
    emitenteEhCliente,
    entradaEhCliente,
    entradaInferida,
    direcaoFonte,
  }
}

export function matchesDfeDirecao(direcao: DfeDirecao, filtro: DfeDirecaoFiltro): boolean {
  if (filtro === 'ALL') return true
  if (direcao === 'AMBAS') return true
  return direcao === filtro
}

// ---------------------------------------------------------------------------
// Pasta de arquivamento por direção (ENTRADA/SAIDA)
// ---------------------------------------------------------------------------

/** Segmento de direção no layout de pastas do cliente. */
export type DfeDirecaoPasta = 'ENTRADA' | 'SAIDA'

/**
 * Direção usada na PASTA do cliente (não é o filtro da Central):
 * - SAIDA quando a empresa do registro é o emitente;
 * - ENTRADA quando a empresa é destinatária/tomadora (nota recebida);
 * - AMBAS (contraparte também cliente) resolve pelo polo da empresa do
 *   registro: emitente vinculado à empresa ⇒ SAIDA, senão ENTRADA;
 * - INDETERMINADA cai em ENTRADA (mesma inferência da contagem de coleta).
 *
 * O tomador é o polo de entrada: em ENTRADA a pasta representa a nota
 * recebida (empresa como tomadora/destinatária).
 */
export function resolveDfeDirecaoPasta(
  input: DfeDirecaoInput,
  registeredCnpjs?: Iterable<string | null | undefined>,
  companyCnpjs?: Iterable<string | null | undefined>,
): DfeDirecaoPasta {
  const resolved = resolveDfeDirecao(input, registeredCnpjs, companyCnpjs)
  if (resolved.direcao === 'SAIDA') return 'SAIDA'
  if (resolved.direcao === 'ENTRADA') return 'ENTRADA'
  const companySet = new Set<string>()
  for (const v of companyCnpjs ?? []) {
    const d = onlyDfeDigits(v)
    if (d) companySet.add(d)
  }
  const company = onlyDfeDigits(input.companyCnpj)
  if (company) companySet.add(company)
  if (resolved.direcao === 'AMBAS') {
    // Contraparte também cliente: decide pelo polo da empresa dona da pasta.
    // Match exato do CNPJ da empresa vence; depois o emitente vinculado.
    if (company && onlyDfeDigits(resolved.entradaCnpj) === company) return 'ENTRADA'
    const emitente = onlyDfeDigits(resolved.emitenteCnpj)
    if (company && emitente === company) return 'SAIDA'
    return emitente && companySet.has(emitente) ? 'SAIDA' : 'ENTRADA'
  }
  return 'ENTRADA'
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

  // Data com offset (dhEmi da SEFAZ) ou sem componente horário: o prefácio já
  // é a data fiscal. Data sem offset COM horário não pode ser interpretada no
  // fuso do processo (numa máquina UTC `2026-12-08T00:00:00` virava 07/12):
  // nesse caso a conversão para America/Sao_Paulo abaixo é a fonte correta.
  // Datetime sem Z (com ou sem offset) / data pura: prefacio = data fiscal.
  // Apenas UTC explicito (Z) e convertido para America/Sao_Paulo.
  if (!trimmed.endsWith('Z')) return datePrefix[1]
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
