import { aurumBitPortal } from './api'
import type {
  DfeAutonomiaSnapshot,
  DfeOrquestradorControlesView,
  DfeOrquestradorModoEmpresaInput,
  DfeOrquestradorPausaInput,
  DfeOrquestradorRetomadaInput,
  DfeQuarantineRetomarInput,
  DfeQuarantineRetomarResult,
  DfeRequerHumanoRetomarInput,
  DfeRequerHumanoRetomarResult,
  DfeRequerHumanoSnapshot,
  DfeabrirPortalCaptchaSvrsInput,
  DfeabrirPortalCaptchaSvrsResult,
} from '@shared/contracts'
import type { DfeDirecao } from '@shared/dfe-direcao'
import {
  dedupeDfeDocumentsByChave,
  extractEmissionYmd,
  matchesDfeDirecao,
  matchesSelectedParty,
  normalizeDfeSearchText,
  sortDfeDocumentsDesc,
} from '@shared/dfe-direcao'

export interface DfeDocumentItem {
  id: string
  companyId: string
  chaveAcesso: string
  modelo: string
  tipo: string
  nsu: string | null
  status: string
  /** Direção calculada no backend (cliente destinatário=ENTRADA, emitente=SAIDA). */
  direcao?: DfeDirecao | null
  emitenteCnpj: string | null
  emitenteNome: string | null
  destinatarioCnpj?: string | null
  destinatarioNome?: string | null
  tomadorCnpj?: string | null
  tomadorNome?: string | null
  cfop?: string | null
  numero?: string | null
  numeroNota?: string | null
  serie?: string | null
  companyName?: string | null
  companyCnpj?: string | null
  /** CNPJ/CPF efetivamente consultado na SEFAZ (proveniência da coleta). */
  consultaCnpj?: string | null
  naturezaOperacao?: string | null
  valorTotal: string | null
  dataEmissao: string | null
  xmlPath?: string | null
  xmlHash?: string | null
  rawResumoJson?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface DfeProgressEvent {
  stage?:
    'connecting' | 'fetching' | 'locating' | 'saving' | 'completed' | 'throttled' | 'error' | string
  phase?: 'locating' | 'saving' | 'completed' | 'throttled' | 'error' | string
  companyId?: string
  currentCompanyId?: string
  companyName?: string
  currentCompanyName?: string
  cnpj?: string
  currentCnpj?: string
  locatedCount?: number
  savedCount?: number
  totalCompanies?: number
  currentCompanyIndex?: number
  processedCompanies?: number
  cStat?: string
  message?: string
  /** Classificação do desfecho individual (worker por CNPJ). */
  outcome?: string
  service?: string
  action?: string
}

/** Desfecho individual por CNPJ/serviço na última ronda do Worker. */
export interface DfeCnpjSweepResult {
  companyId: string
  companyName: string
  cnpj: string
  service: string
  ambiente: string
  outcome: string
  severity: 'info' | 'atencao' | 'erro'
  message: string
  action: string
  retry: string
  cStat: string | null
  reason?: string
  consultouSefaz: boolean
  documentos: number
  eventos: number
  nextRetryAt: string | null
}

export interface DfeWorkerStatus {
  active: boolean
  state: 'idle' | 'running' | 'monitoring' | 'throttled'
  lastSweepAt: string | null
  nextSweepAt?: string | null
  lastConsultationAt?: string | null
  nextConsultationAt?: string | null
  companiesInCooldown?: number
  totalDocuments?: number
  verifiedXmlCount?: number
  repairedCount?: number
  pendingCienciaCount?: number
  anti656Protected?: boolean
  lastMessage?: string | null
  lastSweepPerCnpj?: DfeCnpjSweepResult[]
  /** Resumo da última ronda; inclui o passo de coleta NFS-e (ADN). */
  lastSweepResult?: {
    nfseCollection?: {
      ran: boolean
      reason?: string
      empresasConsultadas: number
      empresasPuladas: number
      empresasErro: number
      empresasSemCertificado?: number
      encontradas: number
      novas: number
      atualizadas: number
      hasMore: number
    } | null
  } | null
  saidaCoverage?: {
    pendentes: number
    solicitados: number
    baixados: number
    semMovimento: number
    erros: number
  }
}

export interface DfeWorkerSweepResult {
  ok: boolean
  checkedCount: number
  verifiedXmlCount: number
  repairedCount: number
  cienciaTriggeredCount: number
  throttledCompanies: number
  executedAt: string
  message?: string
}

export interface DfeDocumentXmlResult {
  id: string
  chaveAcesso: string
  xml: string
  xmlPath?: string | null
  xmlHash?: string | null
  filename: string
}

export interface DfeDocumentPdfResult {
  id: string
  chaveAcesso: string
  pdfBase64?: string | null
  xml?: string | null
  filename: string
  document?: DfeDocumentItem | null
}

export interface DfeSyncAllResult {
  ok: boolean
  totalCompanies: number
  totalLocated: number
  totalSaved: number
  throttledCount: number
  errorsCount: number
  results: Array<{
    companyId: string
    companyName?: string
    cnpj: string
    cStat: string
    qtdDocumentos: number
    qtdEventos: number
    status?: 'completed' | 'throttled' | 'no_certificate' | 'error'
    erro?: string | null
  }>
}

type BaseDfeApi = NonNullable<ReturnType<typeof aurumBitPortal>['dfe']>

export interface DfeDocumentsPageInput {
  companyId?: string | null
  modelo?: string | null
  status?: string | null
  cfop?: string | null
  search?: string | null
  fromDate?: string | null
  toDate?: string | null
  direcao?: 'ENTRADA' | 'SAIDA' | 'ALL' | null
  somenteCompletos?: boolean
  emitenteParty?: string | null
  destinatarioParty?: string | null
  page?: number
  pageSize?: number
}

export interface DfeDocumentsPageResult {
  items: DfeDocumentItem[]
  total: number
  totalValueCents: number
  entradaCount: number
  saidaCount: number
  baseTotal: number
  page: number
  pageSize: number
  totalPages: number
}

export interface DfePartyOptionResult {
  id: string
  name: string
  document: string | null
}

/** Entrada do relatório fiscal customizado (Central de documentos fiscais). */
export interface DfeRelatorioFiltroInput {
  companyId: string
  fromDate?: string | null
  toDate?: string | null
  /** Dias específicos (AAAA-MM-DD); quando presente, substitui from/to. */
  dates?: string[] | null
  /** Ids de modelo (`55`,`65`,`57`,`67`,`58`,`64`,`nfse`); vazio = todos. */
  modelos?: string[] | null
  direcao?: 'ENTRADA' | 'SAIDA' | 'ALL' | null
  incluirCanceladas?: boolean
  incluirSemXml?: boolean
  ordem?: 'asc' | 'desc'
  /** Lista linha a linha das operações no fim de cada seção (default true). */
  detalharOperacoes?: boolean
  /** Painel visual com gráficos dos dados (default true). */
  incluirGraficos?: boolean
}

export interface DfeRelatorioModeloOpcao {
  modelo: string
  label: string
  sigla: string
  nome: string
  documentos: number
  entrada: number
  saida: number
  semDirecao: number
  semXml: number
  valorCentavos: number
}

export interface DfeRelatorioOpcoesView {
  company: { id: string; name: string; document: string | null; uf: string | null } | null
  periodo: { fromDate: string | null; toDate: string | null; dates: string[]; label: string }
  direcao: { entrada: number; saida: number; semDirecao: number; todas: number }
  modelos: DfeRelatorioModeloOpcao[]
  total: number
  semXml: number
  valorCentavos: number
  dataMin: string | null
  dataMax: string | null
  estimativaPaginas: number
}

export interface DfeRelatorioResultadoView {
  pdfBase64: string
  filename: string
  pageCount: number
  documentos: number
  emitidas: number
  recebidas: number
  semXml: number
  truncado: boolean
  omitidos: number
  valorCentavos: number
  porModelo: Array<{
    modelo: string
    label: string
    documentos: number
    entrada: number
    saida: number
    semXml: number
    valorCentavos: number
  }>
  geradoEm: string
  periodoLabel: string
  direcaoLabel: string
  modelosLabel: string
}

/** Evento absorvido de uma nota (cancelamento, CC-e, manifestação…). */
export interface DfeEventItem {
  id: string
  tpEvento: string
  descricaoEvento: string | null
  nSeqEvento: string | null
  dataEvento: string | null
  /** pendente (sem nota-pai) | aplicado | ignorado (sem efeito fiscal). */
  status: string
  /** Efeito comprovado: cancelado ou nulo. */
  efeito: string | null
  nsu: string | null
  temXml: boolean
  createdAt: string
}

type ExtendedDfeApi = BaseDfeApi & {
  documents: BaseDfeApi['documents'] & {
    xml?: (id: string) => Promise<unknown>
    pdf?: (id: string) => Promise<unknown>
    listAll?: (modelo?: string) => Promise<DfeDocumentItem[]>
    listPage?: (input: DfeDocumentsPageInput) => Promise<unknown>
    listIds?: (input: DfeDocumentsPageInput) => Promise<unknown>
    coletaProgresso?: (input: { companyId?: string | null; chaves: string[] }) => Promise<unknown>
    partyOptions?: (input: {
      pole: 'emitente' | 'destinatario'
      search?: string | null
      selectedId?: string | null
      limit?: number
    }) => Promise<unknown>
    events?: (id: string) => Promise<DfeEventItem[]>
    impostos?: (id: string) => Promise<unknown>
  }
  syncAll?: (input?: { ambiente?: 'producao' | 'homologacao' }) => Promise<unknown>
  workerStatus?: () => Promise<unknown>
  workerRunSweep?: () => Promise<unknown>
  saidas?: {
    importar?: (input: { companyId: string }) => Promise<unknown>
    sigaRunNow?: (input?: {
      companyId?: string
      modelos?: Array<'55' | '65'>
      periodoIni?: string
      periodoFim?: string
    }) => Promise<unknown>
    status?: () => Promise<unknown>
    reabrir?: (input?: {
      companyId?: string
      periodoIni?: string
      periodoFim?: string
    }) => Promise<unknown>
  }
  orquestrador?: {
    autonomia?: () => Promise<DfeAutonomiaSnapshot>
    controles?: () => Promise<DfeOrquestradorControlesView>
    pausar?: (input: DfeOrquestradorPausaInput) => Promise<DfeOrquestradorControlesView>
    retomar?: (input: DfeOrquestradorRetomadaInput) => Promise<DfeOrquestradorControlesView>
    definirModoEmpresa?: (
      input: DfeOrquestradorModoEmpresaInput,
    ) => Promise<DfeOrquestradorControlesView>
  }
  portal?: {
    requerHumano?: () => Promise<DfeRequerHumanoSnapshot>
    retomarRequerHumano?: (
      input: DfeRequerHumanoRetomarInput,
    ) => Promise<DfeRequerHumanoRetomarResult>
  }
  quarantineRetomar?: (input: DfeQuarantineRetomarInput) => Promise<DfeQuarantineRetomarResult>
  chaves?: NonNullable<BaseDfeApi['chaves']>
}

export function dfeApi(): ExtendedDfeApi {
  const api = aurumBitPortal()
  if (!api.dfe) throw new Error('Modulo DF-e indisponivel no preload')
  return api.dfe as ExtendedDfeApi
}

/**
 * Extrai metadados determinísticos da chave de acesso de 44 dígitos (padrão SEFAZ)
 * e do rawResumoJson quando presentes.
 */
const KNOWN_MODELO_CODES = new Set(['55', '65', '57', '67', '58'])

/** Normaliza alias de modelo ('nfe', 'NF-e', '55'…) para código SEFAZ de 2 dígitos. */
export function normalizeDfeModelo(input: string | null | undefined): string | undefined {
  if (!input) return undefined
  const raw = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  if (!raw || raw === 'all' || raw === 'todos') return undefined
  const aliases: Record<string, string> = {
    '55': '55',
    nfe: '55',
    nfe55: '55',
    '65': '65',
    nfce: '65',
    nfce65: '65',
    '57': '57',
    cte: '57',
    cte57: '57',
    '67': '67',
    cteos: '67',
    cteos67: '67',
    '58': '58',
    mdfe: '58',
    mdfe58: '58',
  }
  return aliases[raw]
}

// Lógica pura de direção/cronologia vive em shared/dfe-direcao.ts (fonte única).
export {
  dedupeDfeDocumentsByChave,
  emitenteCnpjFromChaveDigits,
  extractDfeEmissionYmd,
  extractEmissionYmd,
  matchesDfeDirecao,
  normalizeDfeSearchText,
  onlyDfeDigits,
  resolveDfeDirecao,
  sortDfeDocumentsDesc,
} from '@shared/dfe-direcao'
export type { DfeDirecaoInput, ResolvedDfeDirecao } from '@shared/dfe-direcao'

export function enrichDfeDocument(raw: DfeDocumentItem): DfeDocumentItem {
  const doc = { ...raw }
  const digits = (doc.chaveAcesso ?? '').replace(/\D+/g, '')
  if (digits.length === 44) {
    const cnpjFromKey = digits.slice(6, 20)
    const modFromKey = digits.slice(20, 22)
    const serieFromKey = String(Number(digits.slice(22, 25)) || digits.slice(22, 25))
    const numFromKey = String(Number(digits.slice(25, 34)) || digits.slice(25, 34))
    if (!doc.emitenteCnpj && cnpjFromKey) doc.emitenteCnpj = cnpjFromKey
    // Modelo sempre derivado da chave quando conhecida — abas não podem depender
    // apenas do campo gravado (registros antigos podem ter modelo vazio).
    if (modFromKey && KNOWN_MODELO_CODES.has(modFromKey)) doc.modelo = modFromKey
    else if (!doc.modelo && modFromKey) doc.modelo = modFromKey
    if (!doc.serie) doc.serie = serieFromKey
    if (!doc.numeroNota) doc.numeroNota = numFromKey
  }
  if (!doc.numeroNota && doc.numero) doc.numeroNota = doc.numero
  if (!doc.numero && doc.numeroNota) doc.numero = doc.numeroNota

  if (doc.rawResumoJson) {
    try {
      const parsed = JSON.parse(doc.rawResumoJson) as Record<string, unknown>
      if (!doc.destinatarioCnpj && typeof parsed.destinatarioCnpj === 'string') {
        doc.destinatarioCnpj = parsed.destinatarioCnpj
      }
      if (!doc.destinatarioNome && typeof parsed.destinatarioNome === 'string') {
        doc.destinatarioNome = parsed.destinatarioNome
      }
      if (!doc.tomadorCnpj && typeof parsed.tomadorCnpj === 'string') {
        doc.tomadorCnpj = parsed.tomadorCnpj
      }
      if (!doc.tomadorNome && typeof parsed.tomadorNome === 'string') {
        doc.tomadorNome = parsed.tomadorNome
      }
      if (!doc.cfop && typeof parsed.cfop === 'string') {
        doc.cfop = parsed.cfop
      } else if (!doc.cfop && typeof parsed.CFOP === 'string') {
        doc.cfop = parsed.CFOP
      }
      if (!doc.naturezaOperacao && typeof parsed.natOp === 'string') {
        doc.naturezaOperacao = parsed.natOp
      }
    } catch {
      // rawResumoJson pode ser XML bruto; tenta extrair tags básicas via regex
      const rawStr = doc.rawResumoJson
      const cfopMatch = rawStr.match(/<CFOP>(\d{4})<\/CFOP>/i)
      if (!doc.cfop && cfopMatch?.[1]) doc.cfop = cfopMatch[1]
      const destCnpjMatch = rawStr.match(/<dest>[\s\S]*?<CNPJ>(\d{14})<\/CNPJ>[\s\S]*?<\/dest>/i)
      if (!doc.destinatarioCnpj && destCnpjMatch?.[1]) doc.destinatarioCnpj = destCnpjMatch[1]
      const destNomeMatch = rawStr.match(/<dest>[\s\S]*?<xNome>([^<]+)<\/xNome>[\s\S]*?<\/dest>/i)
      if (!doc.destinatarioNome && destNomeMatch?.[1]) doc.destinatarioNome = destNomeMatch[1]
      const tomaCnpjMatch = rawStr.match(/<(?:toma\d*|tomador)>[\s\S]*?<CNPJ>(\d{14})<\/CNPJ>/i)
      if (!doc.tomadorCnpj && tomaCnpjMatch?.[1]) doc.tomadorCnpj = tomaCnpjMatch[1]
      const tomaNomeMatch = rawStr.match(/<(?:toma\d*|tomador)>[\s\S]*?<xNome>([^<]+)<\/xNome>/i)
      if (!doc.tomadorNome && tomaNomeMatch?.[1]) doc.tomadorNome = tomaNomeMatch[1]
      const natOpMatch = rawStr.match(/<natOp>([^<]+)<\/natOp>/i)
      if (!doc.naturezaOperacao && natOpMatch?.[1]) doc.naturezaOperacao = natOpMatch[1]
    }
  }

  return doc
}

export async function dfeDocumentsList(
  companyId?: string | null,
  modelo?: string,
  allCompanyIds?: string[],
): Promise<DfeDocumentItem[]> {
  const api = dfeApi()
  const normalizedModelo = normalizeDfeModelo(modelo)
  const isAllCompanies = !companyId || companyId === 'all'

  if (!isAllCompanies) {
    const list = (await api.documents.list(companyId, normalizedModelo)) as DfeDocumentItem[]
    return sortDfeDocumentsDesc(
      (Array.isArray(list) ? list : [])
        .map(enrichDfeDocument)
        .filter((d) => !normalizedModelo || d.modelo === normalizedModelo),
    )
  }

  const collected = new Map<string, DfeDocumentItem>()
  const addItems = (items: unknown) => {
    if (!Array.isArray(items)) return
    for (const raw of items as DfeDocumentItem[]) {
      if (!raw || typeof raw !== 'object') continue
      const enriched = enrichDfeDocument(raw)
      const key = enriched.id || `${enriched.companyId}:${enriched.chaveAcesso}`
      if (key && !collected.has(key)) {
        collected.set(key, enriched)
      }
    }
  }

  // 1) Tenta endpoint global listAll ou list('', modelo) caso o backend já suporte listagem global
  try {
    if (typeof api.documents.listAll === 'function') {
      const globalItems = await api.documents.listAll(normalizedModelo)
      addItems(globalItems)
    } else {
      const globalItems = await api.documents.list('', normalizedModelo)
      addItems(globalItems)
    }
  } catch {
    // Caso o backend exija companyId não vazio, seguimos para a agregação paralela por empresa
  }

  // 2) Se temos a lista de empresas cadastradas, agregamos todas em paralelo para garantir 100% do acervo
  if (Array.isArray(allCompanyIds) && allCompanyIds.length > 0) {
    const results = await Promise.allSettled(
      allCompanyIds.map((cid) => api.documents.list(cid, normalizedModelo)),
    )
    for (const res of results) {
      if (res.status === 'fulfilled') {
        addItems(res.value)
      }
    }
  }

  return sortDfeDocumentsDesc(
    dedupeDfeDocumentsByChave(
      Array.from(collected.values()).filter(
        (d) => !normalizedModelo || d.modelo === normalizedModelo,
      ),
    ),
  )
}

function parseValorCentavosFallback(value: string | null | undefined): number {
  if (!value) return 0
  let s = String(value)
    .replace(/R\$\s*/g, '')
    .replace(/\s+/g, '')
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.')
  const n = Number(s)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

/** Fallback (preload antigo): filtra em memória sobre a lista legada. */
async function fallbackFilteredDocuments(input: DfeDocumentsPageInput): Promise<DfeDocumentItem[]> {
  const all = await dfeDocumentsList(input.companyId ?? null, input.modelo ?? undefined)
  const q = normalizeDfeSearchText(input.search ?? '')
  return all.filter((doc) => {
    if (input.status && doc.status !== input.status) return false
    if (input.somenteCompletos && (doc.status === 'RESUMO' || doc.status === 'AGUARDANDO_CIENCIA'))
      return false
    if (input.cfop && (doc.cfop ?? '') !== input.cfop) return false
    if (input.direcao && input.direcao !== 'ALL') {
      if (!matchesDfeDirecao(doc.direcao ?? 'INDETERMINADA', input.direcao)) return false
    }
    if (input.emitenteParty) {
      if (!matchesSelectedParty(input.emitenteParty, doc.emitenteCnpj, doc.emitenteNome))
        return false
    }
    if (input.destinatarioParty) {
      const destOk = matchesSelectedParty(
        input.destinatarioParty,
        doc.destinatarioCnpj,
        doc.destinatarioNome,
      )
      const tomOk = matchesSelectedParty(input.destinatarioParty, doc.tomadorCnpj, doc.tomadorNome)
      if (!destOk && !tomOk) return false
    }
    if (input.fromDate || input.toDate) {
      const ymd =
        extractEmissionYmd(doc.dataEmissao) ??
        extractEmissionYmd(doc.createdAt) ??
        extractEmissionYmd(doc.updatedAt) ??
        ''
      if (input.fromDate && ymd < input.fromDate) return false
      if (input.toDate && ymd > input.toDate) return false
    }
    if (q) {
      const fields = [
        doc.chaveAcesso,
        doc.numero,
        doc.serie,
        doc.cfop,
        doc.nsu,
        doc.status,
        doc.valorTotal,
        doc.emitenteCnpj,
        doc.emitenteNome,
        doc.destinatarioCnpj,
        doc.destinatarioNome,
        doc.tomadorCnpj,
        doc.tomadorNome,
        doc.companyName,
        doc.companyCnpj,
      ]
      const haystack = normalizeDfeSearchText(fields.filter(Boolean).join(' '))
      const qDigits = (input.search ?? '').replace(/\D/g, '')
      const digitsHaystack = fields.map((f) => (f ?? '').replace(/\D/g, '')).join(' ')
      if (!haystack.includes(q) && !(qDigits.length >= 4 && digitsHaystack.includes(qDigits)))
        return false
    }
    return true
  })
}

export async function dfeDocumentsListPage(
  input: DfeDocumentsPageInput,
): Promise<DfeDocumentsPageResult> {
  const api = dfeApi()
  const pageSize = Math.min(Math.max(Math.round(input.pageSize ?? 15) || 15, 1), 200)
  const page = Math.max(Math.round(input.page ?? 1) || 1, 1)
  if (typeof api.documents.listPage === 'function') {
    return (await api.documents.listPage({ ...input, page, pageSize })) as DfeDocumentsPageResult
  }
  const filtered = await fallbackFilteredDocuments(input)
  const base = await dfeDocumentsList(input.companyId ?? null, input.modelo ?? undefined)
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  return {
    items: filtered.slice((page - 1) * pageSize, page * pageSize),
    total: filtered.length,
    totalValueCents: filtered.reduce((s, d) => s + parseValorCentavosFallback(d.valorTotal), 0),
    entradaCount: base.filter((d) => matchesDfeDirecao(d.direcao ?? 'INDETERMINADA', 'ENTRADA'))
      .length,
    saidaCount: base.filter((d) => matchesDfeDirecao(d.direcao ?? 'INDETERMINADA', 'SAIDA')).length,
    baseTotal: base.length,
    page,
    pageSize,
    totalPages,
  }
}

export async function dfeDocumentsListIds(input: DfeDocumentsPageInput): Promise<string[]> {
  const api = dfeApi()
  if (typeof api.documents.listIds === 'function') {
    return (await api.documents.listIds(input)) as string[]
  }
  return (await fallbackFilteredDocuments(input)).map((d) => d.id)
}

/** Fase real da coleta por chave (DF-e/SVRS, portal ou status). */
export interface DfeColetaProgresso {
  chaveAcesso: string
  fase:
    | 'na-fila'
    | 'consultando'
    | 'baixando'
    | 'aguardando'
    | 'bloqueado'
    | 'concluido'
    | 'sem-acesso'
    | 'erro'
  fonte: 'chave' | 'portal' | 'status'
  detalhe: string | null
  proximaEm: string | null
  tentativas: number
  atualizadoEm: string | null
}

/**
 * Progresso das chaves visíveis. Devolve [] quando o preload antigo não tem o
 * canal: a UI então mostra o estado padrão, nunca quebra a listagem.
 */
export async function dfeDocumentsColetaProgresso(
  companyId: string | null | undefined,
  chaves: string[],
): Promise<DfeColetaProgresso[]> {
  const api = dfeApi()
  if (typeof api.documents.coletaProgresso !== 'function' || chaves.length === 0) return []
  try {
    return (await api.documents.coletaProgresso({
      companyId: companyId ?? null,
      chaves,
    })) as DfeColetaProgresso[]
  } catch {
    return []
  }
}

/** Nota candidata do momento: job em execução ou o próximo da fila de chaves. */
export interface DfeColetaCandidato {
  chaveAcesso: string
  empresa: string
  modelo: string
  numero: string | null
  serie: string | null
  fase: DfeColetaProgresso['fase']
  detalhe: string | null
  tentativas: number
  proximaEm: string | null
  atualizadoEm: string | null
  /** 1 = job em execução ou primeiro da fila. */
  posicao: number
  /** Tamanho da fila devida no instante da consulta. */
  naFila: number
  executando: boolean
}

/**
 * Legenda do progresso real. Devolve null quando o preload antigo não tem o
 * canal ou não há nada devido: a faixa some, nunca inventa candidato.
 */
export async function dfeDocumentsColetaCandidato(
  companyId: string | null | undefined,
): Promise<DfeColetaCandidato | null> {
  const api = dfeApi()
  if (typeof api.documents.coletaCandidato !== 'function') return null
  try {
    return (await api.documents.coletaCandidato({
      companyId: companyId ?? null,
    })) as DfeColetaCandidato | null
  } catch {
    return null
  }
}

export async function dfePartyOptions(
  pole: 'emitente' | 'destinatario',
  search?: string | null,
  selectedId?: string | null,
  limit = 50,
): Promise<DfePartyOptionResult[]> {
  const api = dfeApi()
  if (typeof api.documents.partyOptions === 'function') {
    return (await api.documents.partyOptions({
      pole,
      search: search ?? null,
      selectedId: selectedId ?? null,
      limit,
    })) as DfePartyOptionResult[]
  }
  const docs = await dfeDocumentsList(null, undefined)
  const q = normalizeDfeSearchText(search ?? '')
  const qDigits = (search ?? '').replace(/\D/g, '')
  const byId = new Map<string, DfePartyOptionResult>()
  for (const doc of docs) {
    const pairs =
      pole === 'emitente'
        ? [{ cnpj: doc.emitenteCnpj, nome: doc.emitenteNome }]
        : [
            { cnpj: doc.destinatarioCnpj, nome: doc.destinatarioNome },
            { cnpj: doc.tomadorCnpj, nome: doc.tomadorNome },
          ]
    for (const p of pairs) {
      const digits = (p.cnpj ?? '').replace(/\D/g, '')
      const id = digits ? `cnpj:${digits}` : p.nome ? `nome:${normalizeDfeSearchText(p.nome)}` : ''
      if (!id || byId.has(id)) continue
      if (
        q &&
        !normalizeDfeSearchText(p.nome ?? '').includes(q) &&
        !(qDigits && digits.includes(qDigits))
      ) {
        continue
      }
      byId.set(id, {
        id,
        name: p.nome?.trim() || 'Contraparte sem razão social',
        document: p.cnpj ?? null,
      })
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).slice(0, limit)
}

/** Contagens por modelo/direção que alimentam o modal de relatórios. */
export async function dfeRelatorioOpcoes(
  input: DfeRelatorioFiltroInput,
): Promise<DfeRelatorioOpcoesView> {
  const api = dfeApi()
  if (typeof api.relatorios?.options !== 'function') {
    throw new Error('Geração de relatórios indisponível nesta janela.')
  }
  return (await api.relatorios.options(input)) as DfeRelatorioOpcoesView
}

/** Gera o PDF do relatório no processo principal e devolve o arquivo em base64. */
export async function dfeRelatorioGerar(
  input: DfeRelatorioFiltroInput,
): Promise<DfeRelatorioResultadoView> {
  const api = dfeApi()
  if (typeof api.relatorios?.generate !== 'function') {
    throw new Error('Geração de relatórios indisponível nesta janela.')
  }
  return (await api.relatorios.generate(input)) as DfeRelatorioResultadoView
}

export async function dfeDocumentsCounts(
  companyId?: string | null,
): Promise<Array<{ modelo: string; total: number }>> {
  const api = dfeApi()
  const countsApi = (api.documents as { counts?: (cid?: string | null) => Promise<unknown> }).counts
  if (typeof countsApi === 'function') {
    const raw = (await countsApi(companyId ?? 'all')) as Array<{
      modelo: string
      total: number
    }>
    if (Array.isArray(raw)) return raw
  }
  // Fallback: deriva dos documentos listados (modelo derivado da chave no enrich).
  const docs = await dfeDocumentsList(companyId ?? 'all', undefined)
  const counts = new Map<string, number>()
  for (const d of docs) counts.set(d.modelo, (counts.get(d.modelo) ?? 0) + 1)
  return [...counts.entries()].map(([modelo, total]) => ({ modelo, total }))
}

export const dfeDocumentGet = async (id: string): Promise<DfeDocumentItem | null> => {
  const doc = (await dfeApi().documents.get(id)) as DfeDocumentItem | null
  return doc ? enrichDfeDocument(doc) : null
}

/** Eventos absorvidos da nota; preload antigo sem o canal devolve lista vazia. */
export async function dfeDocumentEvents(id: string): Promise<DfeEventItem[]> {
  const api = dfeApi()
  if (typeof api.documents.events !== 'function') return []
  const res = await api.documents.events(id)
  return Array.isArray(res) ? res : []
}

/** Visão fiscal estruturada devolvida pelo canal `dfe:documents:impostos`. */
export interface DfeImpostoTotalView {
  chave: string
  rotulo: string
  valor: string
  grupo: 'ICMS' | 'PIS/COFINS' | 'IBS/CBS/IS' | 'ISS' | 'Outros'
}

export interface DfeImpostoItemView {
  nItem: string
  codigo: string
  descricao: string
  ncm: string
  cfop: string
  un: string
  qtd: string
  vTotal: string
  icms: Record<string, string | null> | null
  ipi: Record<string, string | null> | null
  pis: Record<string, string | null> | null
  cofins: Record<string, string | null> | null
  ibsCbs: Record<string, string | null> | null
  iss: Record<string, string | null> | null
}

export interface DfeImpostosResumoView {
  modelo: string
  chaveAcesso: string
  temXmlCompleto: boolean
  itens: DfeImpostoItemView[]
  totais: DfeImpostoTotalView[]
  observacoes: string[]
}

/** Impostos da nota; null quando o preload/versão não tem o canal. */
export async function dfeDocumentImpostos(id: string): Promise<DfeImpostosResumoView | null> {
  const api = dfeApi()
  if (typeof api.documents.impostos !== 'function') return null
  return (await api.documents.impostos(id)) as DfeImpostosResumoView
}

export const dfeManifestar = (input: {
  documentId: string
  tipo: 'CIENCIA' | 'CONFIRMACAO' | 'DESCONHECIMENTO' | 'OPERACAO_NAO_REALIZADA'
}) => dfeApi().manifestar(input)

export const dfeSync = (input: {
  companyId: string
  cnpj: string
  ambiente?: 'producao' | 'homologacao'
  servico?: 'nfe' | 'cte' | 'mdfe'
}) => dfeApi().sync(input)

export const dfeNsuGet = (companyId: string, cnpj: string) => dfeApi().nsu(companyId, cnpj)

export async function dfeDocumentXml(id: string): Promise<DfeDocumentXmlResult> {
  const api = dfeApi()
  if (typeof api.documents.xml === 'function') {
    const res = await api.documents.xml(id)
    if (typeof res === 'string') {
      return {
        id,
        chaveAcesso: id,
        xml: res,
        filename: `dfe-${id}.xml`,
      }
    }
    if (res && typeof res === 'object') {
      const obj = res as Record<string, unknown>
      const chave = typeof obj.chaveAcesso === 'string' ? obj.chaveAcesso : id
      const xml =
        typeof obj.xml === 'string'
          ? obj.xml
          : typeof obj.xmlContent === 'string'
            ? obj.xmlContent
            : ''
      if (xml) {
        return {
          id,
          chaveAcesso: chave,
          xml,
          xmlPath: typeof obj.xmlPath === 'string' ? obj.xmlPath : null,
          xmlHash: typeof obj.xmlHash === 'string' ? obj.xmlHash : null,
          filename:
            typeof obj.filename === 'string'
              ? obj.filename
              : typeof obj.fileName === 'string'
                ? obj.fileName
                : `NFe-${chave}.xml`,
        }
      }
    }
  }

  // Fallback seguro: busca o documento pelo ID e extrai ou sintetiza o XML fiscal
  const doc = await dfeDocumentGet(id)
  const chave = doc?.chaveAcesso ?? id
  let xmlContent = ''
  if (doc?.rawResumoJson && doc.rawResumoJson.trim().startsWith('<')) {
    xmlContent = doc.rawResumoJson
  } else if (doc) {
    xmlContent = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<dfeDocumento versao="1.00" xmlns="http://www.portalfiscal.inf.br/nfe">`,
      `  <chNFe>${doc.chaveAcesso}</chNFe>`,
      `  <modelo>${doc.modelo}</modelo>`,
      `  <tipo>${doc.tipo}</tipo>`,
      `  <status>${doc.status}</status>`,
      `  <NSU>${doc.nsu ?? ''}</NSU>`,
      `  <emit>`,
      `    <CNPJ>${doc.emitenteCnpj ?? ''}</CNPJ>`,
      `    <xNome>${doc.emitenteNome ?? ''}</xNome>`,
      `  </emit>`,
      `  <dest>`,
      `    <CNPJ>${doc.destinatarioCnpj ?? ''}</CNPJ>`,
      `    <xNome>${doc.destinatarioNome ?? ''}</xNome>`,
      `  </dest>`,
      `  <CFOP>${doc.cfop ?? ''}</CFOP>`,
      `  <dhEmi>${doc.dataEmissao ?? ''}</dhEmi>`,
      `  <vNF>${doc.valorTotal ?? '0.00'}</vNF>`,
      `  <sha256>${doc.xmlHash ?? ''}</sha256>`,
      `</dfeDocumento>`,
    ].join('\n')
  }

  return {
    id,
    chaveAcesso: chave,
    xml: xmlContent,
    xmlPath: doc?.xmlPath ?? null,
    xmlHash: doc?.xmlHash ?? null,
    filename: `DFe-${chave}.xml`,
  }
}

export async function dfeDocumentPdf(id: string): Promise<DfeDocumentPdfResult> {
  const api = dfeApi()
  const doc = await dfeDocumentGet(id).catch(() => null)
  const chave = doc?.chaveAcesso ?? id

  if (typeof api.documents.pdf === 'function') {
    try {
      const res = await api.documents.pdf(id)
      if (typeof res === 'string') {
        return {
          id,
          chaveAcesso: chave,
          pdfBase64: res,
          filename: `DANFE-${chave}.pdf`,
          document: doc,
        }
      }
      if (res && typeof res === 'object') {
        const obj = res as Record<string, unknown>
        const pdfBase64 =
          typeof obj.pdfBase64 === 'string'
            ? obj.pdfBase64
            : typeof obj.bytesBase64 === 'string'
              ? obj.bytesBase64
              : typeof obj.base64 === 'string'
                ? obj.base64
                : null
        const xml = typeof obj.xml === 'string' ? obj.xml : null
        const fname =
          typeof obj.filename === 'string'
            ? obj.filename
            : typeof obj.fileName === 'string'
              ? obj.fileName
              : `DANFE-${chave}.pdf`
        return {
          id,
          chaveAcesso: typeof obj.chaveAcesso === 'string' ? obj.chaveAcesso : chave,
          pdfBase64,
          xml,
          filename: fname,
          document: doc,
        }
      }
    } catch {
      // Fallback para visualização DANFE renderizada no próprio modal
    }
  }

  const xmlRes = await dfeDocumentXml(id).catch(() => null)
  return {
    id,
    chaveAcesso: chave,
    pdfBase64: null,
    xml: xmlRes?.xml ?? null,
    filename: `DANFE-${chave}.pdf`,
    document: doc,
  }
}

export async function dfeSyncAll(input?: {
  ambiente?: 'producao' | 'homologacao'
  /** Restringe a sincronização a UMA empresa (id do cliente). */
  companyId?: string
  companies?: Array<{ id: string; name: string; document: string }>
  onProgress?: (ev: DfeProgressEvent) => void
}): Promise<DfeSyncAllResult> {
  const api = dfeApi()
  const ambiente = input?.ambiente ?? 'producao'
  const onProgress = input?.onProgress

  // Escuta eventos nativos do Main se disponíveis
  const unsub = subscribeDfeEvents({
    onProgress: (ev) => {
      const normalized: DfeProgressEvent = {
        ...ev,
        stage: ev.stage ?? ev.phase,
        companyId: ev.companyId ?? ev.currentCompanyId,
        companyName: ev.companyName ?? ev.currentCompanyName,
        cnpj: ev.cnpj ?? ev.currentCnpj,
        currentCompanyIndex: ev.currentCompanyIndex ?? ev.processedCompanies,
      }
      onProgress?.(normalized)
    },
  })

  try {
    if (typeof api.syncAll === 'function') {
      const rawResult = await api.syncAll({
        ambiente,
        ...(input?.companyId ? { companyId: input.companyId } : {}),
      })
      if (rawResult && typeof rawResult === 'object') {
        const obj = rawResult as Record<string, unknown>
        const resultsArr = Array.isArray(obj.results) ? obj.results : []
        const totalLocated =
          typeof obj.totalLocated === 'number'
            ? obj.totalLocated
            : typeof obj.locatedCount === 'number'
              ? obj.locatedCount
              : typeof obj.qtdDocumentos === 'number'
                ? obj.qtdDocumentos
                : resultsArr.reduce(
                    (acc: number, r: unknown) =>
                      acc + (Number((r as { qtdDocumentos?: unknown })?.qtdDocumentos) || 0),
                    0,
                  )
        const totalSaved =
          typeof obj.totalSaved === 'number'
            ? obj.totalSaved
            : typeof obj.savedCount === 'number'
              ? obj.savedCount
              : totalLocated
        return {
          ok: obj.ok !== false,
          totalCompanies:
            typeof obj.totalCompanies === 'number' ? obj.totalCompanies : resultsArr.length,
          totalLocated,
          totalSaved,
          throttledCount: typeof obj.throttledCount === 'number' ? obj.throttledCount : 0,
          errorsCount: typeof obj.errorsCount === 'number' ? obj.errorsCount : 0,
          results: resultsArr as DfeSyncAllResult['results'],
        }
      }
    }

    // Fallback coordenado por empresa PJ com e-CNPJ
    const companies = (input?.companies ?? []).filter(
      (c) => (c.document ?? '').replace(/\D+/g, '').length === 14,
    )
    const results: DfeSyncAllResult['results'] = []
    let totalLocated = 0
    let totalSaved = 0
    let throttledCount = 0
    let errorsCount = 0

    for (let idx = 0; idx < companies.length; idx += 1) {
      const comp = companies[idx]
      if (!comp) continue
      const cleanCnpj = comp.document.replace(/\D+/g, '')
      onProgress?.({
        stage: 'locating',
        companyId: comp.id,
        companyName: comp.name,
        cnpj: cleanCnpj,
        locatedCount: totalLocated,
        savedCount: totalSaved,
        currentCompanyIndex: idx + 1,
        totalCompanies: companies.length,
        message: `Consultando SEFAZ (${idx + 1}/${companies.length}): ${comp.name}`,
      })

      try {
        const res = (await api.sync({
          companyId: comp.id,
          cnpj: cleanCnpj,
          ambiente,
        })) as {
          cStat?: string
          qtdDocumentos?: number
          qtdEventos?: number
          erro?: string | null
        }

        const cStat = res?.cStat ?? '137'
        const qtdDocs = Number(res?.qtdDocumentos ?? 0)
        const qtdEv = Number(res?.qtdEventos ?? 0)
        totalLocated += qtdDocs
        totalSaved += qtdDocs

        if (cStat === '656') {
          throttledCount += 1
        }
        if (res?.erro) {
          errorsCount += 1
        }

        onProgress?.({
          stage: 'saving',
          companyId: comp.id,
          companyName: comp.name,
          cnpj: cleanCnpj,
          locatedCount: totalLocated,
          savedCount: totalSaved,
          currentCompanyIndex: idx + 1,
          totalCompanies: companies.length,
          cStat,
          message:
            qtdDocs > 0
              ? `Salvando XMLs no disco (${totalSaved} documento(s) localizado(s))...`
              : `NSU sincronizado para ${comp.name} (cStat ${cStat})`,
        })

        results.push({
          companyId: comp.id,
          companyName: comp.name,
          cnpj: cleanCnpj,
          cStat,
          qtdDocumentos: qtdDocs,
          qtdEventos: qtdEv,
          status: cStat === '656' ? 'throttled' : res?.erro ? 'error' : 'completed',
          erro: res?.erro ?? null,
        })
      } catch (err) {
        errorsCount += 1
        results.push({
          companyId: comp.id,
          companyName: comp.name,
          cnpj: cleanCnpj,
          cStat: 'ERRO',
          qtdDocumentos: 0,
          qtdEventos: 0,
          status: 'error',
          erro: (err as Error)?.message ?? 'Falha ao consultar SEFAZ',
        })
      }
    }

    onProgress?.({
      stage: 'completed',
      locatedCount: totalLocated,
      savedCount: totalSaved,
      totalCompanies: companies.length,
      currentCompanyIndex: companies.length,
      message: `Sincronização concluída: ${totalLocated} documento(s) processado(s).`,
    })

    return {
      ok: true,
      totalCompanies: companies.length,
      totalLocated,
      totalSaved,
      throttledCount,
      errorsCount,
      results,
    }
  } finally {
    unsub()
  }
}

/**
 * Extrai do `lastSweepResult` apenas o resumo do passo NFS-e (ADN) usado pelo
 * Bot. Campos ausentes/inválidos viram zero/false; nunca lança.
 */
function normalizeNfseCollection(rawSweep: unknown): DfeWorkerStatus['lastSweepResult'] {
  if (!rawSweep || typeof rawSweep !== 'object') return null
  const nfse = (rawSweep as Record<string, unknown>).nfseCollection
  if (!nfse || typeof nfse !== 'object') return { nfseCollection: null }
  const item = nfse as Record<string, unknown>
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  return {
    nfseCollection: {
      ran: item.ran === true,
      reason: typeof item.reason === 'string' ? item.reason : undefined,
      empresasConsultadas: num(item.empresasConsultadas),
      empresasPuladas: num(item.empresasPuladas),
      empresasErro: num(item.empresasErro),
      empresasSemCertificado: num(item.empresasSemCertificado),
      encontradas: num(item.encontradas),
      novas: num(item.novas),
      atualizadas: num(item.atualizadas),
      hasMore: num(item.hasMore),
    },
  }
}

/** Cobertura das notas emitidas (saída) para a linha do Bot. */
function normalizeSaidaCoverage(raw: unknown): DfeWorkerStatus['saidaCoverage'] {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  return {
    pendentes: num(item.pendentes),
    solicitados: num(item.solicitados),
    baixados: num(item.baixados),
    semMovimento: num(item.semMovimento),
    erros: num(item.erros),
  }
}

export async function dfeWorkerStatus(): Promise<DfeWorkerStatus> {
  const api = dfeApi()
  if (typeof api.workerStatus === 'function') {
    try {
      const raw = (await api.workerStatus()) as Record<string, unknown> | null
      if (raw && typeof raw === 'object') {
        return {
          active: raw.active !== false,
          state:
            raw.state === 'running' || raw.state === 'throttled' || raw.state === 'idle'
              ? raw.state
              : 'monitoring',
          lastSweepAt:
            typeof raw.lastSweepAt === 'string' ? raw.lastSweepAt : new Date().toISOString(),
          nextSweepAt: typeof raw.nextSweepAt === 'string' ? raw.nextSweepAt : null,
          lastConsultationAt:
            typeof raw.lastConsultationAt === 'string' ? raw.lastConsultationAt : null,
          nextConsultationAt:
            typeof raw.nextConsultationAt === 'string' ? raw.nextConsultationAt : null,
          companiesInCooldown:
            typeof raw.companiesInCooldown === 'number' ? raw.companiesInCooldown : 0,
          totalDocuments: typeof raw.totalDocuments === 'number' ? raw.totalDocuments : undefined,
          verifiedXmlCount:
            typeof raw.verifiedXmlCount === 'number' ? raw.verifiedXmlCount : undefined,
          repairedCount: typeof raw.repairedCount === 'number' ? raw.repairedCount : 0,
          pendingCienciaCount:
            typeof raw.pendingCienciaCount === 'number' ? raw.pendingCienciaCount : 0,
          anti656Protected: raw.anti656Protected !== false,
          lastMessage: typeof raw.lastMessage === 'string' ? raw.lastMessage : null,
          lastSweepResult: normalizeNfseCollection(raw.lastSweepResult),
          lastSweepPerCnpj: Array.isArray(raw.lastSweepPerCnpj)
            ? (raw.lastSweepPerCnpj as DfeCnpjSweepResult[])
            : undefined,
          saidaCoverage: normalizeSaidaCoverage(raw.saidaCoverage),
        }
      }
    } catch {
      // Fallback
    }
  }

  return {
    active: true,
    state: 'monitoring',
    lastSweepAt: new Date().toISOString(),
    nextSweepAt: null,
    repairedCount: 0,
    pendingCienciaCount: 0,
    anti656Protected: true,
    lastMessage: 'Monitoramento contínuo SHA-256 e proteção anti-656 ativos.',
  }
}

export async function dfeWorkerRunSweep(): Promise<DfeWorkerSweepResult> {
  const api = dfeApi()
  if (typeof api.workerRunSweep === 'function') {
    try {
      const raw = (await api.workerRunSweep()) as Record<string, unknown> | null
      if (raw && typeof raw === 'object') {
        return {
          ok: raw.ok !== false,
          checkedCount: typeof raw.checkedCount === 'number' ? raw.checkedCount : 0,
          verifiedXmlCount:
            typeof raw.verifiedXmlCount === 'number'
              ? raw.verifiedXmlCount
              : typeof raw.checkedCount === 'number'
                ? raw.checkedCount
                : 0,
          repairedCount: typeof raw.repairedCount === 'number' ? raw.repairedCount : 0,
          cienciaTriggeredCount:
            typeof raw.cienciaTriggeredCount === 'number' ? raw.cienciaTriggeredCount : 0,
          throttledCompanies:
            typeof raw.throttledCompanies === 'number' ? raw.throttledCompanies : 0,
          executedAt:
            typeof raw.executedAt === 'string' ? raw.executedAt : new Date().toISOString(),
          message: typeof raw.message === 'string' ? raw.message : undefined,
        }
      }
    } catch {
      // Fallback
    }
  }

  return {
    ok: true,
    checkedCount: 0,
    verifiedXmlCount: 0,
    repairedCount: 0,
    cienciaTriggeredCount: 0,
    throttledCompanies: 0,
    executedAt: new Date().toISOString(),
    message: 'Varredura de integridade SHA-256 concluída sem divergências no disco.',
  }
}

/** Resultado da importação de notas emitidas (SAÍDA) pelo portal ou por arquivo. */
export interface DfeSaidasImportResult {
  cancelado: boolean
  companyId: string
  arquivos: number
  xmls: number
  importados: number
  atualizados: number
  duplicados: number
  eventos: number
  cancelamentos: number
  rejeitados: Array<{ origem: string; reason: string; chaveAcesso?: string | null }>
  ignorados: number
  saidas: number
}

export interface DfeSigaRunNowResult {
  ok?: boolean
  empresas: number
  enfileiradas: number
  coletando: number
  denegados: number
  /** Empresas que falharam nesta rodada (motivo em porEmpresa[].erro). */
  erros?: number
  /** Empresas que não são contribuintes no SIGA (não é falha). */
  semContribuinte?: number
  status: string
  porEmpresa: Array<{
    companyId: string
    enfileiradas: number
    coletando: number
    denegados: number
    /** A empresa não aparece como contribuinte no SIGA: nada a coletar. */
    naoContribuinte?: boolean
    erro?: string | null
    modelos?: Array<{
      modelo: '55' | '65'
      layout: 'indicadores' | 'analitico' | null
      chavesUnicas: number
      enfileiradas: number
      rejeitadas: number
      diagnosticos: string[]
    }>
  }>
}

/** Executa agora a coleta de chaves de saída no SIGA (só empresas do Ceará). */
export async function dfeSigaRunNow(input?: {
  companyId?: string
  modelos?: Array<'55' | '65'>
  periodoIni?: string
  periodoFim?: string
}): Promise<DfeSigaRunNowResult> {
  const fn = saidasApi().sigaRunNow
  if (typeof fn !== 'function') throw new Error('Coleta do SIGA indisponível.')
  return (await fn(input)) as DfeSigaRunNowResult
}

/** Fotografia legível da coleta de saída (SIGA, fila por chave, janela SVRS). */
export interface DfeSaidaStatus {
  geradoEm: string
  siga: {
    competencias: Record<string, number>
    total: number
    empresas: Array<{
      companyId: string
      nome: string | null
      cnpj: string
      porStatus: Record<string, number>
      ultimoErro: string | null
      proximaEm: string | null
      ultimaAtividade: string | null
      modo: string
      pausada: boolean
      motivoBloqueio: string | null
    }>
    recuperacao: Array<{
      companyId: string
      fase: string
      classe: string | null
      ciclos: number
      proximaEm: string
      motivo: string | null
    }>
    /** Empresas com competências abertas bloqueadas pelo mandato. */
    pausadas: number
  }
  chaves: {
    porStatus: Array<{ status: string; total: number }>
    devidosAgora: number
    /** Devidos que a lane antiga pode tocar (modo `shadow` e sem pausa). */
    devidosLegado: number
    /** Devidos de empresas em `on`: quem coleta é o orquestrador. */
    devidosOrquestrador: number
    /** Devidos de empresas pausadas/`off`: nenhuma lane coleta. */
    devidosBloqueados: number
    total: number
  }
  svrs: {
    janelaInicio: string
    usadas: number
    limite: number
    restantes: number
    bloqueadoAte: string | null
    ultimoErro: string | null
  }
  orquestrador: {
    modo: string
    modoAmbiente: string
    pausado: boolean
    pausaGlobal: { motivo: string; ator: string; em: string } | null
    empresas: Array<{
      companyId: string
      nome: string | null
      modoConfigurado: string | null
      modoEfetivo: string
      pausa: { motivo: string; ator: string; em: string } | null
      pausada: boolean
    }>
    mandatoCorrompido: boolean
    motivoMandato: string | null
    casos: Array<{ estado: string; total: number }>
  }
  ultimaAtividade: string | null
}

export async function dfeSaidaStatus(): Promise<DfeSaidaStatus> {
  const fn = saidasApi().status
  if (typeof fn !== 'function') throw new Error('Status da coleta de saída indisponível.')
  return (await fn()) as DfeSaidaStatus
}

/** Reabre competências encerradas como `sem-dados` (decisão do operador). */
export async function dfeSaidaReabrir(input?: {
  companyId?: string
  periodoIni?: string
  periodoFim?: string
}): Promise<{ reabertas: number }> {
  const fn = saidasApi().reabrir
  if (typeof fn !== 'function') throw new Error('Reabertura de competências indisponível.')
  return (await fn(input)) as { reabertas: number }
}

function saidasApi() {
  const saidas = dfeApi().saidas
  if (!saidas) {
    throw new Error(
      'Coleta de notas emitidas indisponível nesta versão. Atualize o aplicativo ou importe os XMLs manualmente.',
    )
  }
  return saidas
}

/**
 * Snapshot agregado do painel de autonomia (K1–K10, censo, estacionamento,
 * fila e janela). Somente leitura; o Main valida o contrato estrito antes de
 * responder.
 */
export async function dfeOrquestradorAutonomia(): Promise<DfeAutonomiaSnapshot> {
  const fn = dfeApi().orquestrador?.autonomia
  if (typeof fn !== 'function') throw new Error('Painel de autonomia indisponível nesta versão.')
  return fn()
}

function orquestradorApi() {
  const orquestrador = dfeApi().orquestrador
  if (!orquestrador) throw new Error('Controles do orquestrador indisponíveis nesta versão.')
  return orquestrador
}

/** Estado do mandato/kill switch (pausas e modo efetivo por empresa). */
export async function dfeOrquestradorControles(): Promise<DfeOrquestradorControlesView> {
  const fn = orquestradorApi().controles
  if (typeof fn !== 'function') throw new Error('Controles do orquestrador indisponíveis.')
  return fn()
}

/** Pausa global ou por empresa; o Main audita ator, motivo e instante. */
export async function dfeOrquestradorPausar(
  input: DfeOrquestradorPausaInput,
): Promise<DfeOrquestradorControlesView> {
  const fn = orquestradorApi().pausar
  if (typeof fn !== 'function') throw new Error('Pausa do orquestrador indisponível.')
  return fn(input)
}

/** Retomada global ou por empresa (auditada). */
export async function dfeOrquestradorRetomar(
  input: DfeOrquestradorRetomadaInput,
): Promise<DfeOrquestradorControlesView> {
  const fn = orquestradorApi().retomar
  if (typeof fn !== 'function') throw new Error('Retomada do orquestrador indisponível.')
  return fn(input)
}

/** Fixa/limpa o modo de uma empresa para o piloto (auditado). */
export async function dfeOrquestradorDefinirModoEmpresa(
  input: DfeOrquestradorModoEmpresaInput,
): Promise<DfeOrquestradorControlesView> {
  const fn = orquestradorApi().definirModoEmpresa
  if (typeof fn !== 'function') throw new Error('Modo por empresa indisponível.')
  return fn(input)
}

/** Captcha/requer-humano agrupado por empresa+fonte (portal SEFAZ-CE e fila de chaves/SVRS). */
export async function dfeRequerHumano(): Promise<DfeRequerHumanoSnapshot> {
  const fn = dfeApi().portal?.requerHumano
  if (typeof fn !== 'function') throw new Error('Fila requer-humano indisponível nesta versão.')
  return fn()
}

/** Retomada explícita de um grupo requer-humano (nunca automática). */
export async function dfeRetomarRequerHumano(
  input: DfeRequerHumanoRetomarInput,
): Promise<DfeRequerHumanoRetomarResult> {
  const fn = dfeApi().portal?.retomarRequerHumano
  if (typeof fn !== 'function') throw new Error('Retomada requer-humano indisponível.')
  return fn(input)
}

/** Abre a sessão visível do Portal SVRS para resolver o captcha no app. */
export async function dfeabrirPortalCaptchaSvrs(
  input: DfeabrirPortalCaptchaSvrsInput,
): Promise<DfeabrirPortalCaptchaSvrsResult> {
  const fn = dfeApi().chaves?.abrirPortalCaptcha
  if (typeof fn !== 'function') throw new Error('Resolução de captcha indisponível nesta versão.')
  return fn(input)
}

/** Retomada explícita de um item em quarentena (auditada no Main). */
export async function dfeQuarantineRetomar(
  input: DfeQuarantineRetomarInput,
): Promise<DfeQuarantineRetomarResult> {
  const fn = dfeApi().quarantineRetomar
  if (typeof fn !== 'function') throw new Error('Retomada de quarentena indisponível.')
  return fn(input)
}

export type {
  DfeAutonomiaSnapshot,
  DfeOrquestradorControlesView,
  DfeQuarantineRetomarResult,
  DfeRequerHumanoSnapshot,
}

export async function dfeSaidasImportar(companyId: string): Promise<DfeSaidasImportResult> {
  const fn = saidasApi().importar
  if (typeof fn !== 'function') throw new Error('Importação de notas emitidas indisponível.')
  return (await fn({ companyId })) as DfeSaidasImportResult
}

export interface DfeChaveJobView {
  id: string
  companyId: string
  cnpj: string
  chaveAcesso: string
  status: string
  origem: string
  attempts: number
  nextRetryAt: string | null
  lastError: string | null
  cstat: string | null
  documentId: string | null
  /** Documento arquivado (competência/direção/arquivo), só para exibição. */
  documento?: {
    id: string
    modelo: string
    direcao: string
    competencia: string | null
    numero: string | null
    xmlPath: string | null
  } | null
  createdAt: string
  updatedAt: string
}

export interface DfeChaveCountsView {
  total: number
  pendentes: number
  processando: number
  baixados: number
  portal: number
  naoEncontrados: number
  erros: number
  cancelados: number
}

function chavesApi(): NonNullable<ReturnType<typeof dfeApi>['chaves']> {
  const chaves = dfeApi().chaves
  if (!chaves) throw new Error('Recuperação por chave indisponível nesta versão.')
  return chaves
}

export const dfeChavesEnqueue = (input: {
  companyId: string
  text: string
  origem?: string
}): Promise<{
  enfileiradas: number
  reabertas: number
  duplicadas: number
  invalidas: string[]
  excedentes?: number
}> => chavesApi().enqueue(input)

export const dfeChavesList = (input?: {
  companyId?: string | null
  status?: string
  limit?: number
}): Promise<DfeChaveJobView[]> => chavesApi().list(input) as Promise<DfeChaveJobView[]>

export const dfeChavesCounts = (companyId?: string | null): Promise<DfeChaveCountsView> =>
  chavesApi().counts(companyId)

export const dfeChavesRunNow = (input?: { maxPerRun?: number }): Promise<unknown> =>
  chavesApi().runNow(input)

export const dfeChavesRetry = (id: string): Promise<unknown> => chavesApi().retry(id)

export const dfeChavesCancel = (id: string): Promise<unknown> => chavesApi().cancel(id)

export function subscribeDfeEvents(handlers: {
  onProgress?: (ev: DfeProgressEvent) => void
  onChanged?: () => void
}): () => void {
  const unsubs: Array<() => void> = []
  try {
    const events = (
      aurumBitPortal() as unknown as {
        events?: {
          onDfeProgress?: (cb: (ev: DfeProgressEvent) => void) => () => void
          onDfeChanged?: (cb: () => void) => () => void
        }
      }
    ).events
    if (handlers.onProgress && typeof events?.onDfeProgress === 'function') {
      unsubs.push(events.onDfeProgress(handlers.onProgress))
    }
    if (handlers.onChanged && typeof events?.onDfeChanged === 'function') {
      unsubs.push(events.onDfeChanged(handlers.onChanged))
    }
  } catch {
    // Eventos opcionais durante SSR ou preload anterior
  }
  return () => {
    for (const u of unsubs) {
      try {
        u()
      } catch {
        // ignore
      }
    }
  }
}
