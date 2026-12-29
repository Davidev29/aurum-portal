import { eq, and, inArray, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { AppDatabase } from '../../db/database'
import { clients, dfeDocuments } from '../../db/schema'
import type { DfeDocumentRow, NewDfeDocumentRow } from '../../db/schema'
import { loadDfeCompanyOwnership } from '../dfe-ownership'
import { resolverStatusPersistido } from '../dfe-status-policy'
import {
  emitenteCnpjFromChave,
  modeloFromChave,
  numeroFromChave,
  serieFromChave,
} from '../dfe-parser'
import {
  compareDfeChronoDesc,
  emissionTimestamp,
  extractEmissionYmd,
  matchesDfeDirecao,
  matchesSelectedParty,
  normalizeDfeSearchText,
  partyOptionId,
  resolveDfeDirecao,
  type DfeDirecao,
  type DfeDirecaoFiltro,
} from '../dfe-direcao'

const KNOWN_MODELOS = new Set(['55', '65', '57', '67', '58', '64'])

/**
 * Normaliza um filtro de modelo para o código de 2 dígitos da SEFAZ.
 * Aceita '55', 'nfe', 'NF-e', 'cte', 'cte-os', 'mdfe', etc.
 * Retorna null para "todos" (undefined/null/'all'/'todos'/vazio).
 */
export function normalizeModeloCode(input: string | null | undefined): string | null {
  if (!input) return null
  const raw = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  if (!raw || raw === 'all' || raw === 'todos') return null
  const aliases: Record<string, string> = {
    '55': '55',
    nfe: '55',
    nfe55: '55',
    '65': '65',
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
  return aliases[raw] ?? null
}

export interface DfeDocument {
  id: string
  companyId: string
  companyName?: string | null
  companyCnpj?: string | null
  chaveAcesso: string
  /** producao | homologacao (v71): a mesma chave pode existir nos dois. */
  ambiente?: string
  modelo: string
  tipo: string
  nsu: string | null
  status: string
  emitenteCnpj: string | null
  emitenteNome: string | null
  destinatarioCnpj: string | null
  destinatarioNome: string | null
  tomadorCnpj: string | null
  tomadorNome: string | null
  cfop: string | null
  numero: string | null
  serie: string | null
  /** Polos extras do CT-e (57/67); NULL na NF-e/MDF-e. */
  remetenteCnpj?: string | null
  remetenteNome?: string | null
  expedidorCnpj?: string | null
  expedidorNome?: string | null
  recebedorCnpj?: string | null
  recebedorNome?: string | null
  /** CNPJ consultado na distribuição que trouxe o documento (MDF-e autXML). */
  consultaCnpj?: string | null
  valorTotal: string | null
  dataEmissao: string | null
  /**
   * Direção calculada no enriquecimento: cliente destinatário → ENTRADA,
   * cliente emitente → SAIDA, ambos os polos clientes → AMBAS.
   */
  direcao?: DfeDirecao
  xmlPath: string | null
  xmlHash: string | null
  /** Estado do PDF arquivado: pendente|ok|erro|desconhecido (fila de PDF v34). */
  pdfStatus?: string | null
  parserVersion?: string | null
  xmlVerifiedAt?: string | null
  /** Metadados materializados para paginação server-side (v35). */
  valorCentavos?: number | null
  searchBlob?: string | null
  sortTs?: number | null
  emissionYmd?: string | null
  rawResumoJson: string | null
  createdAt: string
  updatedAt: string
}

export interface DfeDocumentsFilter {
  companyId?: string | null
  modelo?: string | null
  status?: string | null
  cfop?: string | null
  search?: string | null
  numeroNota?: string | null
  produto?: string | null
  cstIcms?: string | null
  cstPisCofins?: string | null
  cstIbs?: string | null
  cClassTrib?: string | null
  fromDate?: string | null
  toDate?: string | null
  /** ENTRADA (cliente destinatário) | SAIDA (cliente emitente) | ALL. */
  direcao?: string | null
  /** Exclui resumos transitórios (RESUMO/AGUARDANDO_CIENCIA) da listagem pública. */
  somenteCompletos?: boolean
}

/** Converte valorTotal textual (formatos SEFAZ/UI) para centavos inteiros. */
export function parseValorCentavos(value: string | null | undefined): number | null {
  if (!value) return null
  let s = String(value)
    .replace(/R\$\s*/g, '')
    .replace(/\s+/g, '')
  if (!s) return null
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.')
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  return Math.round(n * 100)
}

const digitsOnly = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '')

/** Blob de busca normalizado (sem acentos) montado a partir do documento enriquecido. */
export function buildDfeSearchBlob(
  doc: DfeDocument,
  companyName?: string | null,
  productText?: string | null,
): string {
  const parts = [
    doc.chaveAcesso,
    doc.numero,
    doc.serie,
    doc.cfop,
    doc.nsu,
    doc.status,
    doc.valorTotal,
    digitsOnly(doc.emitenteCnpj),
    doc.emitenteNome,
    digitsOnly(doc.destinatarioCnpj),
    doc.destinatarioNome,
    digitsOnly(doc.tomadorCnpj),
    doc.tomadorNome,
    digitsOnly(doc.remetenteCnpj),
    doc.remetenteNome,
    digitsOnly(doc.expedidorCnpj),
    doc.expedidorNome,
    digitsOnly(doc.recebedorCnpj),
    doc.recebedorNome,
    digitsOnly(doc.consultaCnpj),
    digitsOnly(doc.companyCnpj),
    companyName ?? doc.companyName,
    productText ?? '',
  ]
  return normalizeDfeSearchText(parts.filter(Boolean).join(' '))
}

interface ListMetadataFields {
  valorCentavos: number | null
  searchBlob: string
  sortTs: number
  emissionYmd: string | null
}

function extractProductTextFromXml(xmlPath: string | null | undefined): string {
  if (!xmlPath) return ''
  try {
    const raw = fs.readFileSync(String(xmlPath), 'utf8')
    const produtos = [...raw.matchAll(/<xProd>([\s\S]*?)<\/xProd>/gi)].map((m) =>
      String(m[1] ?? '').trim(),
    )
    const csts = [...raw.matchAll(/<CST>([\s\S]*?)<\/CST>/gi)].map((m) => String(m[1] ?? '').trim())
    const cclass = [...raw.matchAll(/<cClassTrib>([\s\S]*?)<\/cClassTrib>/gi)].map((m) =>
      String(m[1] ?? '').trim(),
    )
    return [...produtos, ...csts, ...cclass].filter(Boolean).join(' ')
  } catch {
    return ''
  }
}

function computeListMetadata(doc: DfeDocument, companyName?: string | null): ListMetadataFields {
  const productText = extractProductTextFromXml(doc.xmlPath)
  return {
    valorCentavos: parseValorCentavos(doc.valorTotal),
    searchBlob: buildDfeSearchBlob(doc, companyName, productText),
    sortTs: emissionTimestamp(doc),
    emissionYmd:
      extractEmissionYmd(doc.dataEmissao) ??
      extractEmissionYmd(doc.createdAt) ??
      extractEmissionYmd(doc.updatedAt),
  }
}

/**
 * Backfill idempotente dos metadados de paginação (v35) para linhas legadas,
 * usando o mesmo enriquecimento da listagem atual. Roda na primeira consulta
 * paginada; linhas novas já nascem materializadas via `upsert`.
 */
export function ensureListMetadata(db: AppDatabase): void {
  const pending = db
    .select()
    .from(dfeDocuments)
    .where(
      sql`${dfeDocuments.searchBlob} IS NULL OR ${dfeDocuments.sortTs} IS NULL OR ${dfeDocuments.emissionYmd} IS NULL`,
    )
    .all()
  if (pending.length === 0) return
  const companyMap = loadCompanyMap(db)
  db.transaction((tx) => {
    for (const row of pending) {
      const company = companyMap.get(row.companyId) ?? null
      // Persistência: não gravar polos fabricados por inferência de direção.
      const enriched = enrichDocument(map(row), company, undefined, { forPersistence: true })
      const meta = computeListMetadata(enriched, company?.name)
      tx.update(dfeDocuments)
        .set({
          valorCentavos: meta.valorCentavos,
          searchBlob: meta.searchBlob,
          sortTs: meta.sortTs,
          emissionYmd: meta.emissionYmd,
          // Polos/modelo enriquecidos voltam para as colunas (legado só no JSON).
          emitenteCnpj: enriched.emitenteCnpj ?? row.emitenteCnpj,
          emitenteNome: enriched.emitenteNome ?? row.emitenteNome,
          destinatarioCnpj: enriched.destinatarioCnpj ?? row.destinatarioCnpj,
          destinatarioNome: enriched.destinatarioNome ?? row.destinatarioNome,
          tomadorCnpj: enriched.tomadorCnpj ?? row.tomadorCnpj,
          tomadorNome: enriched.tomadorNome ?? row.tomadorNome,
          cfop: enriched.cfop ?? row.cfop,
          numero: enriched.numero ?? row.numero,
          serie: enriched.serie ?? row.serie,
          modelo: enriched.modelo || row.modelo,
        })
        .where(eq(dfeDocuments.id, row.id))
        .run()
    }
  })
}

export function normalizeDirecaoFiltro(input: string | null | undefined): DfeDirecaoFiltro {
  const raw = (input ?? '').trim().toUpperCase()
  if (raw === 'ENTRADA' || raw === 'SAIDA') return raw
  return 'ALL'
}

export const RESUMO_STATUSES = new Set(['RESUMO', 'AGUARDANDO_CIENCIA'])

interface CompanyBasic {
  id: string
  name: string
  document: string
}

function map(row: DfeDocumentRow): DfeDocument {
  return {
    id: row.id,
    companyId: row.companyId,
    chaveAcesso: row.chaveAcesso,
    ambiente: row.ambiente ?? 'producao',
    modelo: row.modelo,
    tipo: row.tipo,
    nsu: row.nsu,
    status: row.status,
    emitenteCnpj: row.emitenteCnpj,
    emitenteNome: row.emitenteNome,
    destinatarioCnpj: row.destinatarioCnpj ?? null,
    destinatarioNome: row.destinatarioNome ?? null,
    tomadorCnpj: row.tomadorCnpj ?? null,
    tomadorNome: row.tomadorNome ?? null,
    cfop: row.cfop ?? null,
    numero: row.numero ?? null,
    serie: row.serie ?? null,
    remetenteCnpj: row.remetenteCnpj ?? null,
    remetenteNome: row.remetenteNome ?? null,
    expedidorCnpj: row.expedidorCnpj ?? null,
    expedidorNome: row.expedidorNome ?? null,
    recebedorCnpj: row.recebedorCnpj ?? null,
    recebedorNome: row.recebedorNome ?? null,
    consultaCnpj: row.consultaCnpj ?? null,
    valorTotal: row.valorTotal,
    dataEmissao: row.dataEmissao,
    xmlPath: row.xmlPath,
    xmlHash: row.xmlHash,
    pdfStatus: row.pdfStatus ?? 'desconhecido',
    parserVersion: row.parserVersion ?? null,
    xmlVerifiedAt: row.xmlVerifiedAt ?? null,
    valorCentavos: row.valorCentavos ?? null,
    searchBlob: row.searchBlob ?? null,
    sortTs: row.sortTs ?? null,
    emissionYmd: row.emissionYmd ?? null,
    rawResumoJson: row.rawResumoJson,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function onlyDigits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

interface DirecaoContext {
  /** Todos os CNPJ/CPF de empresas e certificados com vínculo explícito. */
  registered: Set<string>
  /** CNPJ/CPF vinculados a cada empresa (cadastro + certificado explícito: matriz/filiais). */
  byCompany: Map<string, Set<string>>
}

function loadDirecaoContext(db: AppDatabase): DirecaoContext {
  // Fonte única de propriedade: cadastro + certificados com vínculo explícito.
  // NSU control e consultaCnpj de documentos ficam de fora: consultar não
  // torna o CNPJ parte da empresa (autXML/terceiros não vazam para a direção).
  const ownership = loadDfeCompanyOwnership(db)
  const registered = new Set<string>(ownership.byCnpj.keys())
  const byCompany = new Map<string, Set<string>>()
  for (const [companyId, cnpjs] of ownership.byCompany) {
    byCompany.set(companyId, new Set(cnpjs))
  }
  return { registered, byCompany }
}

function enrichDocument(
  doc: DfeDocument,
  company?: CompanyBasic | null,
  direcaoCtx?: DirecaoContext,
  options?: { forPersistence?: boolean },
): DfeDocument {
  // Leitura (default): polos inferidos podem ser exibidos. Persistência
  // (`forPersistence`): destinatario/tomador fabricados por inferência viram
  // null no banco — a leitura recalcula a direção a cada exibição.
  const forPersistence = Boolean(options?.forPersistence)
  let rawObj: Record<string, unknown> | null = null
  if (doc.rawResumoJson) {
    try {
      rawObj = JSON.parse(doc.rawResumoJson) as Record<string, unknown>
    } catch {
      rawObj = null
    }
  }

  const pickStr = (val: unknown): string | null =>
    typeof val === 'string' && val.trim().length > 0 ? val.trim() : null

  const emitenteCnpj =
    doc.emitenteCnpj ?? pickStr(rawObj?.cnpj) ?? emitenteCnpjFromChave(doc.chaveAcesso)

  let emitenteNome = doc.emitenteNome ?? pickStr(rawObj?.xNome)
  let destinatarioCnpj = doc.destinatarioCnpj ?? pickStr(rawObj?.destinatarioCnpj)
  let destinatarioNome = doc.destinatarioNome ?? pickStr(rawObj?.destinatarioNome)
  let tomadorCnpj = doc.tomadorCnpj ?? pickStr(rawObj?.tomadorCnpj)
  let tomadorNome = doc.tomadorNome ?? pickStr(rawObj?.tomadorNome)
  const cfop = doc.cfop ?? pickStr(rawObj?.cfop)
  const remetenteCnpj = doc.remetenteCnpj ?? pickStr(rawObj?.remetenteCnpj)
  const remetenteNome = doc.remetenteNome ?? pickStr(rawObj?.remetenteNome)
  const expedidorCnpj = doc.expedidorCnpj ?? pickStr(rawObj?.expedidorCnpj)
  const expedidorNome = doc.expedidorNome ?? pickStr(rawObj?.expedidorNome)
  const recebedorCnpj = doc.recebedorCnpj ?? pickStr(rawObj?.recebedorCnpj)
  const recebedorNome = doc.recebedorNome ?? pickStr(rawObj?.recebedorNome)
  const consultaCnpj = doc.consultaCnpj ?? pickStr(rawObj?.consultaCnpj)
  const numero = doc.numero ?? pickStr(rawObj?.numero) ?? numeroFromChave(doc.chaveAcesso)
  const serie = doc.serie ?? pickStr(rawObj?.serie) ?? serieFromChave(doc.chaveAcesso)

  const companyCnpj = company ? onlyDigits(company.document) : null
  const companyName = company?.name ?? null
  const emitDigits = onlyDigits(emitenteCnpj)

  // Direção pela regra do negócio: cliente destinatário → ENTRADA,
  // cliente emitente → SAIDA, ambos → AMBAS. O conjunto inclui todos os
  // clientes cadastrados e os CNPJ vinculados à empresa (matriz/filiais).
  const companyCnpjs = direcaoCtx?.byCompany.get(doc.companyId)
  const rawAutXmlCnpjs = [
    ...(Array.isArray(rawObj?.autXmlCnpjs) ? rawObj.autXmlCnpjs : []),
    ...(Array.isArray(rawObj?.autorizadosCnpj) ? rawObj.autorizadosCnpj : []),
  ].filter((v): v is string => typeof v === 'string')
  const resolvedDirecao = resolveDfeDirecao(
    {
      chaveAcesso: doc.chaveAcesso,
      emitenteCnpj,
      destinatarioCnpj,
      tomadorCnpj,
      companyCnpj,
      // Proveniência real da coleta (nunca companyMain quando difere dela).
      consultaCnpj: consultaCnpj ?? doc.consultaCnpj ?? null,
      autXmlCnpjs: rawAutXmlCnpjs,
    },
    direcaoCtx?.registered,
    companyCnpjs,
  )

  // Polos REAIS (parseados/gravados) — base única do tomador persistido.
  const destRealCnpj = destinatarioCnpj
  const destRealNome = destinatarioNome
  const tomadorRealCnpj = tomadorCnpj

  if (companyCnpj && companyName) {
    // Resumo sem <dest>: a parte interessada é a consultada (consultaCnpj
    // resolvido) — exibição de leitura apenas; na persistência fica null.
    // Quando o emitente é a empresa (matriz/filial), a nota é de SAÍDA e
    // `entradaInferida` é false: nenhum destinatário é fabricado.
    if (!destRealCnpj && resolvedDirecao.entradaInferida && !forPersistence) {
      destinatarioCnpj = resolvedDirecao.entradaCnpj || null
      if (!destinatarioNome && destinatarioCnpj && onlyDigits(destinatarioCnpj) === companyCnpj) {
        destinatarioNome = companyName
      }
    } else if (onlyDigits(destRealCnpj) === companyCnpj && !destinatarioNome) {
      destinatarioNome = companyName
    }
    if (
      !emitenteNome &&
      emitDigits &&
      (companyCnpjs?.has(emitDigits) || emitDigits === companyCnpj)
    ) {
      emitenteNome = companyName
    }
  }

  // Tomador: só de polos reais (tomador parseado ou dest parseado). Nunca
  // fabricar a partir de company/emitente — em especial quando a direção é
  // SAIDA ou o destinatário foi apenas inferido. Na leitura de entrada
  // inferida, exibe o polo inferido (comportamento de resumo, sem persistir).
  if (!tomadorCnpj) {
    if (!forPersistence && resolvedDirecao.entradaInferida && !destRealCnpj) {
      tomadorCnpj = destinatarioCnpj
      tomadorNome = tomadorNome ?? destinatarioNome
    } else if (destRealCnpj) {
      tomadorCnpj = destRealCnpj
      tomadorNome = tomadorNome ?? destRealNome ?? null
    } else {
      tomadorCnpj = null
      tomadorNome = null
    }
  }
  if (!tomadorNome && tomadorCnpj && tomadorRealCnpj && onlyDigits(tomadorCnpj) === companyCnpj) {
    tomadorNome = companyName
  }

  // Modelo derivado da chave de acesso (posições 21–22) quando o gravado está
  // vazio/divergente — garante que as abas por modelo encontrem o documento.
  const derivedModelo = modeloFromChave(doc.chaveAcesso)
  const modelo = derivedModelo && KNOWN_MODELOS.has(derivedModelo) ? derivedModelo : doc.modelo

  return {
    ...doc,
    modelo,
    companyName,
    companyCnpj,
    direcao: resolvedDirecao.direcao,
    emitenteCnpj: resolvedDirecao.emitenteCnpj || emitenteCnpj,
    emitenteNome,
    destinatarioCnpj,
    destinatarioNome,
    tomadorCnpj,
    tomadorNome,
    cfop,
    remetenteCnpj,
    remetenteNome,
    expedidorCnpj,
    expedidorNome,
    recebedorCnpj,
    recebedorNome,
    consultaCnpj,
    numero,
    serie,
  }
}

function loadCompanyMap(db: AppDatabase): Map<string, CompanyBasic> {
  const mapOut = new Map<string, CompanyBasic>()
  try {
    const rows = db
      .select({ id: clients.id, name: clients.name, document: clients.document })
      .from(clients)
      .all()
    for (const r of rows) {
      mapOut.set(r.id, r)
    }
  } catch {
    // fallback silencioso
  }
  return mapOut
}

function loadSingleCompany(db: AppDatabase, companyId: string): CompanyBasic | null {
  try {
    const row = db
      .select({ id: clients.id, name: clients.name, document: clients.document })
      .from(clients)
      .where(eq(clients.id, companyId))
      .get()
    return row ?? null
  } catch {
    return null
  }
}

export function listByCompanyAndModelo(
  db: AppDatabase,
  companyId: string,
  modelo?: string,
  filter: DfeDocumentsFilter = {},
): DfeDocument[] {
  if (!companyId || companyId === 'all') {
    return listAllOrFiltered(db, { ...filter, modelo: modelo ?? filter.modelo })
  }
  const modeloCode = normalizeModeloCode(modelo ?? filter.modelo)
  const direcaoFiltro = normalizeDirecaoFiltro(filter.direcao)
  const rows = db.select().from(dfeDocuments).where(eq(dfeDocuments.companyId, companyId)).all()
  const company = loadSingleCompany(db, companyId)
  const direcaoCtx = loadDirecaoContext(db)
  return rows
    .map((r) => enrichDocument(map(r), company, direcaoCtx))
    .filter((d) => {
      if (filter.somenteCompletos && RESUMO_STATUSES.has(d.status)) return false
      if (modeloCode && d.modelo !== modeloCode) return false
      if (!matchesDfeDirecao(d.direcao ?? 'INDETERMINADA', direcaoFiltro)) return false
      return true
    })
    .sort(compareDfeChronoDesc)
}

export function listAllOrFiltered(db: AppDatabase, filter: DfeDocumentsFilter = {}): DfeDocument[] {
  const companyId = filter.companyId && filter.companyId !== 'all' ? filter.companyId.trim() : null
  const modelo = normalizeModeloCode(filter.modelo)
  const status = filter.status && filter.status !== 'all' ? filter.status.trim() : null
  const cfop = filter.cfop?.trim() || null
  const search = filter.search?.trim().toLowerCase() || null
  const fromDate = filter.fromDate?.trim().slice(0, 10) || null
  const toDate = filter.toDate?.trim().slice(0, 10) || null

  // Filtra por modelo DEPOIS do enriquecimento (modelo derivado da chave):
  // registros antigos com modelo vazio/divergente continuam encontráveis pelas abas.
  const rows = companyId
    ? db.select().from(dfeDocuments).where(eq(dfeDocuments.companyId, companyId)).all()
    : db.select().from(dfeDocuments).all()

  const companyMap = loadCompanyMap(db)
  const direcaoCtx = loadDirecaoContext(db)
  const direcaoFiltro = normalizeDirecaoFiltro(filter.direcao)
  const enriched = rows.map((row) =>
    enrichDocument(map(row), companyMap.get(row.companyId) ?? null, direcaoCtx),
  )

  return enriched
    .filter((doc) => {
      if (filter.somenteCompletos && RESUMO_STATUSES.has(doc.status)) return false
      if (modelo && doc.modelo !== modelo) return false
      if (status && doc.status !== status) return false
      if (cfop && (doc.cfop ?? '') !== cfop) return false
      if (!matchesDfeDirecao(doc.direcao ?? 'INDETERMINADA', direcaoFiltro)) return false
      if (fromDate || toDate) {
        const docDate =
          extractEmissionYmd(doc.dataEmissao) ?? extractEmissionYmd(doc.createdAt) ?? ''
        if (fromDate && docDate < fromDate) return false
        if (toDate && docDate > toDate) return false
      }
      if (!search) return true
      // Busca por CNPJ digitado com ou sem máscara (ex.: 11.222.333/0001-81)
      const searchDigits = search.replace(/\D/g, '')
      if (searchDigits.length >= 4) {
        const cnpjFields = [
          doc.emitenteCnpj,
          doc.destinatarioCnpj,
          doc.tomadorCnpj,
          doc.companyCnpj,
        ]
          .map((v) => (v ?? '').replace(/\D/g, ''))
          .filter(Boolean)
        if (cnpjFields.some((d) => d.includes(searchDigits))) return true
      }
      const haystack = [
        doc.chaveAcesso,
        doc.numero ?? '',
        doc.serie ?? '',
        doc.cfop ?? '',
        doc.emitenteNome ?? '',
        doc.emitenteCnpj ?? '',
        doc.destinatarioNome ?? '',
        doc.destinatarioCnpj ?? '',
        doc.tomadorNome ?? '',
        doc.tomadorCnpj ?? '',
        doc.companyName ?? '',
        doc.companyCnpj ?? '',
        doc.valorTotal ?? '',
        doc.status,
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(search)
    })
    .sort(compareDfeChronoDesc)
}

export interface DfeDocumentsPageFilter extends DfeDocumentsFilter {
  /** Id de contraparte do combobox (`cnpj:<dígitos>` ou `nome:<normalizado>`). */
  emitenteParty?: string | null
  destinatarioParty?: string | null
  page?: number
  pageSize?: number
}

export interface DfeDocumentsPage {
  items: DfeDocument[]
  total: number
  totalValueCents: number
  entradaCount: number
  saidaCount: number
  /** Total do escopo base (empresa+modelo, dedupado), antes dos demais filtros. */
  baseTotal: number
  page: number
  pageSize: number
  totalPages: number
}

interface PageCandidate {
  id: string
  companyId: string
  chaveAcesso: string
  status: string
  emitenteCnpj: string | null
  emitenteNome: string | null
  destinatarioCnpj: string | null
  destinatarioNome: string | null
  tomadorCnpj: string | null
  tomadorNome: string | null
  numero: string | null
  valorCentavos: number | null
  valorTotal: string | null
  sortTs: number | null
  xmlPath: string | null
  xmlHash: string | null
  consultaCnpj: string | null
  ownerDocument: string | null
  ownerName: string | null
  /** Blob/datas materializados (v35) para busca/período em memória sobre o candidato. */
  searchBlob: string | null
  emissionYmd: string | null
  direcao: DfeDirecao
  entradaCnpj: string
  entradaInferida: boolean
}

function dedupeCandidatesByChave(candidates: PageCandidate[]): PageCandidate[] {
  const score = (d: PageCandidate): number =>
    (d.status === 'COMPLETO' ? 4 : 0) +
    (d.xmlPath ? 2 : 0) +
    (d.xmlHash ? 1 : 0) +
    (d.status === 'RESUMO' || d.status === 'AGUARDANDO_CIENCIA' ? -2 : 0)
  const byChave = new Map<string, PageCandidate>()
  for (const cand of candidates) {
    const key = digitsOnly(cand.chaveAcesso) || cand.id
    const current = byChave.get(key)
    if (
      !current ||
      score(cand) > score(current) ||
      (score(cand) === score(current) && (cand.sortTs ?? 0) > (current.sortTs ?? 0))
    ) {
      byChave.set(key, cand)
    }
  }
  return [...byChave.values()]
}

function sortCandidatesDesc(candidates: PageCandidate[]): PageCandidate[] {
  return [...candidates].sort(
    (a, b) =>
      (b.sortTs ?? 0) - (a.sortTs ?? 0) ||
      Number(b.numero ?? 0) - Number(a.numero ?? 0) ||
      b.chaveAcesso.localeCompare(a.chaveAcesso) ||
      b.id.localeCompare(a.id),
  )
}

/**
 * Pipeline de candidatos da listagem paginada:
 * SQL filtra o grosso (empresa/modelo/status/CFOP/datas/busca via blob) trazendo
 * só colunas leves; direção e contraparte são resolvidas em JS com o **mesmo**
 * contexto de `listAllOrFiltered` (paridade), e só a página final é enriquecida.
 */
function queryPageCandidates(
  db: AppDatabase,
  filter: DfeDocumentsPageFilter,
  opts: { applySearchAndDates: boolean },
): { candidates: PageCandidate[]; direcaoCtx: DirecaoContext } {
  ensureListMetadata(db)
  const companyId = filter.companyId && filter.companyId !== 'all' ? filter.companyId.trim() : null
  const modelo = normalizeModeloCode(filter.modelo)
  const status = filter.status && filter.status !== 'all' ? filter.status.trim() : null
  const cfop = filter.cfop?.trim() || null
  const fromDate = filter.fromDate?.trim().slice(0, 10) || null
  const toDate = filter.toDate?.trim().slice(0, 10) || null

  const conditions = []
  if (companyId) conditions.push(eq(dfeDocuments.companyId, companyId))
  if (modelo) {
    conditions.push(
      sql`(CASE WHEN substr(${dfeDocuments.chaveAcesso}, 21, 2) IN ('55','65','57','67','58','64') THEN substr(${dfeDocuments.chaveAcesso}, 21, 2) ELSE ${dfeDocuments.modelo} END) = ${modelo}`,
    )
  }
  if (status) conditions.push(eq(dfeDocuments.status, status))
  if (filter.somenteCompletos) {
    conditions.push(sql`${dfeDocuments.status} NOT IN ('RESUMO', 'AGUARDANDO_CIENCIA')`)
  }
  if (cfop) conditions.push(eq(dfeDocuments.cfop, cfop))
  const numeroNota = filter.numeroNota?.trim()
  if (numeroNota) conditions.push(sql`${dfeDocuments.numero} LIKE ${`%${numeroNota}%`}`)
  const produto = filter.produto?.trim()
  if (produto) {
    const qProduto = normalizeDfeSearchText(produto)
    if (qProduto) conditions.push(sql`${dfeDocuments.searchBlob} LIKE ${`%${qProduto}%`}`)
  }
  const cstIcms = filter.cstIcms?.trim()
  if (cstIcms) {
    const q = normalizeDfeSearchText(cstIcms)
    if (q) conditions.push(sql`${dfeDocuments.searchBlob} LIKE ${`%${q}%`}`)
  }
  const cstPisCofins = filter.cstPisCofins?.trim()
  if (cstPisCofins) {
    const q = normalizeDfeSearchText(cstPisCofins)
    if (q) conditions.push(sql`${dfeDocuments.searchBlob} LIKE ${`%${q}%`}`)
  }
  const cstIbs = filter.cstIbs?.trim()
  if (cstIbs) {
    const q = normalizeDfeSearchText(cstIbs)
    if (q) conditions.push(sql`${dfeDocuments.searchBlob} LIKE ${`%${q}%`}`)
  }
  const cClassTrib = filter.cClassTrib?.trim()
  if (cClassTrib) {
    const q = normalizeDfeSearchText(cClassTrib)
    if (q) conditions.push(sql`${dfeDocuments.searchBlob} LIKE ${`%${q}%`}`)
  }
  if (opts.applySearchAndDates) {
    if (fromDate) conditions.push(sql`${dfeDocuments.emissionYmd} >= ${fromDate}`)
    if (toDate) conditions.push(sql`${dfeDocuments.emissionYmd} <= ${toDate}`)
    const search = filter.search?.trim()
    if (search) {
      const q = normalizeDfeSearchText(search)
      const qDigits = search.replace(/\D/g, '')
      if (q && qDigits.length >= 4 && qDigits !== q) {
        conditions.push(
          sql`(${dfeDocuments.searchBlob} LIKE ${`%${q}%`} OR ${dfeDocuments.searchBlob} LIKE ${`%${qDigits}%`})`,
        )
      } else if (q) {
        conditions.push(sql`${dfeDocuments.searchBlob} LIKE ${`%${q}%`}`)
      }
    }
  }

  const rows = db
    .select({
      id: dfeDocuments.id,
      companyId: dfeDocuments.companyId,
      chaveAcesso: dfeDocuments.chaveAcesso,
      status: dfeDocuments.status,
      emitenteCnpj: dfeDocuments.emitenteCnpj,
      emitenteNome: dfeDocuments.emitenteNome,
      destinatarioCnpj: dfeDocuments.destinatarioCnpj,
      destinatarioNome: dfeDocuments.destinatarioNome,
      tomadorCnpj: dfeDocuments.tomadorCnpj,
      tomadorNome: dfeDocuments.tomadorNome,
      numero: dfeDocuments.numero,
      valorCentavos: dfeDocuments.valorCentavos,
      valorTotal: dfeDocuments.valorTotal,
      sortTs: dfeDocuments.sortTs,
      xmlPath: dfeDocuments.xmlPath,
      xmlHash: dfeDocuments.xmlHash,
      consultaCnpj: dfeDocuments.consultaCnpj,
      searchBlob: dfeDocuments.searchBlob,
      emissionYmd: dfeDocuments.emissionYmd,
      ownerDocument: clients.document,
      ownerName: clients.name,
    })
    .from(dfeDocuments)
    .leftJoin(clients, eq(clients.id, dfeDocuments.companyId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .all()

  const direcaoCtx = loadDirecaoContext(db)
  let candidates: PageCandidate[] = rows.map((r) => ({
    ...r,
    direcao: 'INDETERMINADA' as DfeDirecao,
    entradaCnpj: '',
    entradaInferida: false,
  }))
  if (!companyId) candidates = dedupeCandidatesByChave(candidates)

  for (const cand of candidates) {
    const resolved = resolveDfeDirecao(
      {
        chaveAcesso: cand.chaveAcesso,
        emitenteCnpj: cand.emitenteCnpj,
        destinatarioCnpj: cand.destinatarioCnpj,
        tomadorCnpj: cand.tomadorCnpj,
        companyCnpj: cand.ownerDocument,
        consultaCnpj: cand.consultaCnpj,
      },
      direcaoCtx.registered,
      direcaoCtx.byCompany.get(cand.companyId),
    )
    cand.direcao = resolved.direcao
    cand.entradaCnpj = resolved.entradaCnpj
    cand.entradaInferida = resolved.entradaInferida
  }
  return { candidates, direcaoCtx }
}

function candidateEmitenteName(cand: PageCandidate): string | null {
  if (cand.emitenteNome) return cand.emitenteNome
  const emitDigits = digitsOnly(cand.emitenteCnpj)
  if (emitDigits && emitDigits === digitsOnly(cand.ownerDocument)) return cand.ownerName
  return null
}

function candidateDestName(cand: PageCandidate): string | null {
  if (cand.destinatarioNome) return cand.destinatarioNome
  if (!digitsOnly(cand.destinatarioCnpj) && !digitsOnly(cand.tomadorCnpj)) {
    // Sem polo real: só nomeia o dono quando a entrada foi inferida da consulta
    // (SAIDA sem <dest> não tem destinatário da empresa para casar).
    return cand.entradaInferida ? cand.ownerName : null
  }
  return null
}

function applyPartyAndDirecaoFilters(
  candidates: PageCandidate[],
  filter: DfeDocumentsPageFilter,
): PageCandidate[] {
  const direcaoFiltro = normalizeDirecaoFiltro(filter.direcao)
  return candidates.filter((cand) => {
    if (!matchesDfeDirecao(cand.direcao, direcaoFiltro)) return false
    if (filter.emitenteParty) {
      const emitDigits =
        digitsOnly(cand.emitenteCnpj) ||
        (cand.chaveAcesso.length >= 44 ? cand.chaveAcesso.slice(6, 20) : '')
      if (
        !matchesSelectedParty(
          filter.emitenteParty,
          emitDigits || cand.emitenteCnpj,
          candidateEmitenteName(cand),
        )
      ) {
        return false
      }
    }
    if (filter.destinatarioParty) {
      const destCnpjEff = cand.destinatarioCnpj || (cand.entradaInferida ? cand.entradaCnpj : null)
      const destOk = matchesSelectedParty(
        filter.destinatarioParty,
        destCnpjEff,
        candidateDestName(cand),
      )
      const tomOk = matchesSelectedParty(
        filter.destinatarioParty,
        cand.tomadorCnpj,
        cand.tomadorNome ?? candidateDestName(cand),
      )
      if (!destOk && !tomOk) return false
    }
    return true
  })
}

/**
 * Busca/período sobre candidatos já trazidos pelo SQL do escopo base.
 * Equivale aos `LIKE`/`range` que `queryPageCandidates` aplicava em SQL
 * (mesmo blob normalizado, mesmos dígitos, `emissionYmd` materializado —
 * `null` fora do período, como no SQL), sem uma segunda varredura.
 */
function filterCandidatesBySearchAndDates(
  candidates: PageCandidate[],
  filter: DfeDocumentsPageFilter,
): PageCandidate[] {
  const fromDate = filter.fromDate?.trim().slice(0, 10) || null
  const toDate = filter.toDate?.trim().slice(0, 10) || null
  const search = filter.search?.trim() ?? ''
  const q = normalizeDfeSearchText(search)
  const qDigits = search.replace(/\D/g, '')
  if (!fromDate && !toDate && !q) return candidates
  return candidates.filter((cand) => {
    if (fromDate || toDate) {
      // SQL: `emission_ymd >= ?`/`<= ?` exclui NULL — mesma semântica aqui.
      if (!cand.emissionYmd) return false
      if (fromDate && cand.emissionYmd < fromDate) return false
      if (toDate && cand.emissionYmd > toDate) return false
    }
    if (q) {
      const blob = cand.searchBlob ?? ''
      if (blob.includes(q)) return true
      if (qDigits.length >= 4 && qDigits !== q && blob.includes(qDigits)) return true
      return false
    }
    return true
  })
}

/**
 * Listagem paginada server-side (lazy loading): filtros/totais no backend e
 * apenas a página atual trafega para o renderer (DTO sem `rawResumoJson`).
 * Paridade com `listAllOrFiltered` + filtros de contraparte/direção da tela.
 *
 * Uma única varredura de candidatos por chamada: o escopo base
 * (empresa/modelo/status/CFOP) resolve contadores de direção, total base e
 * — após busca/período/contraparte em memória sobre as colunas leves —
 * a página. Antes, `queryPageCandidates` rodava 2× (base + principal),
 * cada uma recarregando o contexto de direção inteiro.
 */
export function listPaged(db: AppDatabase, filter: DfeDocumentsPageFilter = {}): DfeDocumentsPage {
  const pageSize = Math.min(Math.max(Math.round(filter.pageSize ?? 15) || 15, 1), 200)
  const page = Math.max(Math.round(filter.page ?? 1) || 1, 1)

  // Contadores de direção no escopo base (empresa+modelo+status/CFOP), como a UI atual.
  const base = queryPageCandidates(db, filter, { applySearchAndDates: false })
  const entradaCount = base.candidates.filter((c) => matchesDfeDirecao(c.direcao, 'ENTRADA')).length
  const saidaCount = base.candidates.filter((c) => matchesDfeDirecao(c.direcao, 'SAIDA')).length

  const mainCandidates = filterCandidatesBySearchAndDates(base.candidates, filter)
  const filtered = sortCandidatesDesc(applyPartyAndDirecaoFilters(mainCandidates, filter))
  const total = filtered.length
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const totalValueCents = filtered.reduce(
    (sum, c) => sum + (c.valorCentavos ?? parseValorCentavos(c.valorTotal) ?? 0),
    0,
  )

  const start = (page - 1) * pageSize
  const pageIds = filtered.slice(start, start + pageSize).map((c) => c.id)
  if (pageIds.length === 0) {
    return {
      items: [],
      total,
      totalValueCents,
      entradaCount,
      saidaCount,
      baseTotal: base.candidates.length,
      page,
      pageSize,
      totalPages,
    }
  }

  const rows = db.select().from(dfeDocuments).where(inArray(dfeDocuments.id, pageIds)).all()
  const rowsById = new Map(rows.map((r) => [r.id, r]))
  const companyIds = [...new Set(rows.map((r) => r.companyId))]
  const companyRows =
    companyIds.length > 0
      ? db.select().from(clients).where(inArray(clients.id, companyIds)).all()
      : []
  const companyMap = new Map(companyRows.map((c) => [c.id, c]))
  const items = pageIds
    .map((id) => rowsById.get(id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map((row) => {
      const enriched = enrichDocument(
        map(row),
        companyMap.get(row.companyId) ?? null,
        base.direcaoCtx,
      )
      // DTO leve de listagem: o JSON bruto só trafega no detalhe sob demanda.
      return { ...enriched, rawResumoJson: null }
    })

  return {
    items,
    total,
    totalValueCents,
    entradaCount,
    saidaCount,
    baseTotal: base.candidates.length,
    page,
    pageSize,
    totalPages,
  }
}

/** IDs de todos os documentos do filtro (seleção em lote server-side). */
export function listIdsFiltered(db: AppDatabase, filter: DfeDocumentsPageFilter = {}): string[] {
  const main = queryPageCandidates(db, filter, { applySearchAndDates: true })
  return sortCandidatesDesc(applyPartyAndDirecaoFilters(main.candidates, filter)).map((c) => c.id)
}

export interface DfePartyOption {
  id: string
  name: string
  document: string | null
}

/** Opções de contraparte para os comboboxes: clientes cadastrados + polos distintos dos documentos. */
export function listPartyOptions(
  db: AppDatabase,
  input: {
    pole: 'emitente' | 'destinatario'
    search?: string | null
    selectedId?: string | null
    limit?: number
  },
): DfePartyOption[] {
  ensureListMetadata(db)
  const limit = Math.min(Math.max(Math.round(input.limit ?? 50) || 50, 1), 300)
  const q = normalizeDfeSearchText(input.search ?? '')
  const qDigits = digitsOnly(input.search ?? '')
  const matches = (name: string | null, document: string | null) => {
    if (!q && !qDigits) return true
    if (qDigits && digitsOnly(document).includes(qDigits)) return true
    return normalizeDfeSearchText(name ?? '').includes(q)
  }

  const byId = new Map<string, DfePartyOption>()
  const push = (name: string | null, document: string | null) => {
    const id = partyOptionId(document, name)
    if (!id || byId.has(id)) return
    const optName = (name ?? '').trim() || 'Contraparte sem razão social'
    byId.set(id, { id, name: optName, document: document ?? null })
  }

  // Clientes cadastrados têm prioridade (desempate pelo nome do cadastro).
  for (const c of db.select().from(clients).all()) {
    if (matches(c.name, c.document)) push(c.name, c.document)
  }

  const poleColumns =
    input.pole === 'emitente'
      ? [{ cnpj: dfeDocuments.emitenteCnpj, nome: dfeDocuments.emitenteNome }]
      : [
          { cnpj: dfeDocuments.destinatarioCnpj, nome: dfeDocuments.destinatarioNome },
          { cnpj: dfeDocuments.tomadorCnpj, nome: dfeDocuments.tomadorNome },
        ]
  for (const cols of poleColumns) {
    const distinct = db
      .select({ cnpj: cols.cnpj, nome: cols.nome })
      .from(dfeDocuments)
      .groupBy(cols.cnpj, cols.nome)
      .all()
    for (const row of distinct) {
      if (matches(row.nome, row.cnpj)) push(row.nome, row.cnpj)
    }
  }

  const sorted = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
  const result = sorted.slice(0, limit)

  // A opção selecionada sempre volta na lista (o combobox resolve o rótulo por id).
  if (input.selectedId && !result.some((o) => o.id === input.selectedId)) {
    const selected = byId.get(input.selectedId)
    if (selected) result.push(selected)
    else {
      const selectedDigits = digitsOnly(input.selectedId)
      const client = db
        .select()
        .from(clients)
        .all()
        .find((c) => digitsOnly(c.document) === selectedDigits)
      if (client) {
        result.push({
          id: partyOptionId(client.document, client.name),
          name: client.name,
          document: client.document,
        })
      }
    }
  }
  return result
}

/** Contadores por modelo (derivado da chave) para as abas — feedback imediato. */
export function countByModelo(
  db: AppDatabase,
  companyId?: string | null,
): Array<{ modelo: string; total: number }> {
  const scope = companyId && companyId !== 'all' ? companyId.trim() : null
  // Contadores refletem exatamente o que a listagem exibe — incluindo resumos
  // (status sinalizado na linha), para a aba não subcontar notas recém-coletadas.
  const modeloExpr = sql<string>`CASE WHEN length(${dfeDocuments.chaveAcesso}) >= 44 THEN substr(${dfeDocuments.chaveAcesso}, 21, 2) ELSE ${dfeDocuments.modelo} END`
  const query = db
    .select({ modelo: modeloExpr, n: sql<number>`count(*)` })
    .from(dfeDocuments)
    .groupBy(modeloExpr)
  const rows = (scope ? query.where(eq(dfeDocuments.companyId, scope)) : query).all()
  return rows
    .map((r) => ({ modelo: r.modelo || '??', total: Number(r.n) }))
    .sort((x, y) => x.modelo.localeCompare(y.modelo))
}

/** Existência + campos mínimos por chave, sem enriquecimento (caminho quente do sync). */
export function getByChaveRaw(
  db: AppDatabase,
  companyId: string,
  chaveAcesso: string,
  ambiente = 'producao',
): {
  id: string
  status: string
  nsu: string | null
  pdfStatus: string | null
  rawResumoJson: string | null
} | null {
  const row = db
    .select({
      id: dfeDocuments.id,
      status: dfeDocuments.status,
      nsu: dfeDocuments.nsu,
      pdfStatus: dfeDocuments.pdfStatus,
      rawResumoJson: dfeDocuments.rawResumoJson,
    })
    .from(dfeDocuments)
    .where(
      and(
        eq(dfeDocuments.companyId, companyId),
        eq(dfeDocuments.chaveAcesso, chaveAcesso),
        eq(dfeDocuments.ambiente, ambiente),
      ),
    )
    .get()
  return row ?? null
}

export function getByChave(
  db: AppDatabase,
  companyId: string,
  chaveAcesso: string,
  ambiente = 'producao',
): DfeDocument | null {
  const row = db
    .select()
    .from(dfeDocuments)
    .where(
      and(
        eq(dfeDocuments.companyId, companyId),
        eq(dfeDocuments.chaveAcesso, chaveAcesso),
        eq(dfeDocuments.ambiente, ambiente),
      ),
    )
    .get()
  if (!row) return null
  return enrichDocument(map(row), loadSingleCompany(db, companyId), loadDirecaoContext(db))
}

/** Documento por chave em QUALQUER empresa (roteamento de eventos/atribuição). */
export function getByChaveAnyCompany(
  db: AppDatabase,
  chaveAcesso: string,
): { id: string; companyId: string } | null {
  const row = db
    .select({ id: dfeDocuments.id, companyId: dfeDocuments.companyId })
    .from(dfeDocuments)
    .where(eq(dfeDocuments.chaveAcesso, chaveAcesso))
    .get()
  return row ?? null
}

export function getById(db: AppDatabase, id: string): DfeDocument | null {
  const row = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, id)).get()
  if (!row) return null
  return enrichDocument(map(row), loadSingleCompany(db, row.companyId), loadDirecaoContext(db))
}

/**
 * Vários documentos por id, enriquecidos (direção/polos/nomes) numa única
 * varredura de contexto. Usado por telas que listam filas com vínculo a um
 * documento (ex.: recuperação por chave) sem N+1 de contexto de direção.
 */
export function listByIdsEnriched(db: AppDatabase, ids: string[]): DfeDocument[] {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return []
  const companyMap = loadCompanyMap(db)
  const direcaoCtx = loadDirecaoContext(db)
  return db
    .select()
    .from(dfeDocuments)
    .where(inArray(dfeDocuments.id, unique))
    .all()
    .map((row) => enrichDocument(map(row), companyMap.get(row.companyId) ?? null, direcaoCtx))
}

export function upsert(
  db: AppDatabase,
  input: Partial<DfeDocument> & {
    companyId: string
    chaveAcesso: string
    modelo: string
    tipo: string
  },
  options?: { fast?: boolean },
): DfeDocument {
  const now = new Date().toISOString()
  const company = loadSingleCompany(db, input.companyId)
  // Existente sempre em forma crua (map da linha), nunca enriquecida: polos
  // exibidos por inferência de leitura não podem voltar ao banco como reais.
  // O contexto de direção da leitura é carregado aqui e passado ao
  // enriquecimento de persistência — mesmo contexto de listAllOrFiltered.
  // `options.fast` só muda o retorno (rascunho persistido vs. releitura).
  const existing = (() => {
    const row = db
      .select()
      .from(dfeDocuments)
      .where(
        and(
          eq(dfeDocuments.companyId, input.companyId),
          eq(dfeDocuments.chaveAcesso, input.chaveAcesso),
          eq(dfeDocuments.ambiente, input.ambiente ?? 'producao'),
        ),
      )
      .get()
    return row ? map(row) : null
  })()
  const direcaoCtx = loadDirecaoContext(db)

  const draft: DfeDocument = enrichDocument(
    {
      id: existing?.id ?? input.id ?? randomUUID(),
      companyId: input.companyId,
      chaveAcesso: input.chaveAcesso,
      ambiente: input.ambiente ?? existing?.ambiente ?? 'producao',
      modelo: input.modelo,
      tipo: input.tipo,
      nsu: input.nsu ?? existing?.nsu ?? null,
      // Terminal (CANCELADO/DENEGADO) nunca regride e RESUMO nunca rebaixa
      // um documento já completo/manifestado (re-coleta não “descancela”).
      status: resolverStatusPersistido(existing?.status, input.status),
      emitenteCnpj: input.emitenteCnpj ?? existing?.emitenteCnpj ?? null,
      emitenteNome: input.emitenteNome ?? existing?.emitenteNome ?? null,
      destinatarioCnpj: input.destinatarioCnpj ?? existing?.destinatarioCnpj ?? null,
      destinatarioNome: input.destinatarioNome ?? existing?.destinatarioNome ?? null,
      tomadorCnpj: input.tomadorCnpj ?? existing?.tomadorCnpj ?? null,
      tomadorNome: input.tomadorNome ?? existing?.tomadorNome ?? null,
      cfop: input.cfop ?? existing?.cfop ?? null,
      remetenteCnpj: input.remetenteCnpj ?? existing?.remetenteCnpj ?? null,
      remetenteNome: input.remetenteNome ?? existing?.remetenteNome ?? null,
      expedidorCnpj: input.expedidorCnpj ?? existing?.expedidorCnpj ?? null,
      expedidorNome: input.expedidorNome ?? existing?.expedidorNome ?? null,
      recebedorCnpj: input.recebedorCnpj ?? existing?.recebedorCnpj ?? null,
      recebedorNome: input.recebedorNome ?? existing?.recebedorNome ?? null,
      // Proveniência: o primeiro consulta_cnpj não-nulo vence (nunca sobrescrever).
      consultaCnpj: existing?.consultaCnpj ?? input.consultaCnpj ?? null,
      numero: input.numero ?? existing?.numero ?? null,
      serie: input.serie ?? existing?.serie ?? null,
      valorTotal: input.valorTotal ?? existing?.valorTotal ?? null,
      dataEmissao: input.dataEmissao ?? existing?.dataEmissao ?? null,
      xmlPath: input.xmlPath ?? existing?.xmlPath ?? null,
      xmlHash: input.xmlHash ?? existing?.xmlHash ?? null,
      pdfStatus: input.pdfStatus ?? existing?.pdfStatus ?? 'pendente',
      parserVersion: input.parserVersion ?? existing?.parserVersion ?? null,
      xmlVerifiedAt: input.xmlVerifiedAt ?? existing?.xmlVerifiedAt ?? null,
      rawResumoJson: input.rawResumoJson ?? existing?.rawResumoJson ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    },
    company,
    direcaoCtx,
    { forPersistence: true },
  )

  const listMeta = computeListMetadata(draft, company?.name)

  if (existing) {
    db.update(dfeDocuments)
      .set({
        modelo: draft.modelo,
        tipo: draft.tipo,
        nsu: draft.nsu,
        status: draft.status,
        emitenteCnpj: draft.emitenteCnpj,
        emitenteNome: draft.emitenteNome,
        destinatarioCnpj: draft.destinatarioCnpj,
        destinatarioNome: draft.destinatarioNome,
        tomadorCnpj: draft.tomadorCnpj,
        tomadorNome: draft.tomadorNome,
        cfop: draft.cfop,
        remetenteCnpj: draft.remetenteCnpj ?? null,
        remetenteNome: draft.remetenteNome ?? null,
        expedidorCnpj: draft.expedidorCnpj ?? null,
        expedidorNome: draft.expedidorNome ?? null,
        recebedorCnpj: draft.recebedorCnpj ?? null,
        recebedorNome: draft.recebedorNome ?? null,
        consultaCnpj: draft.consultaCnpj ?? null,
        numero: draft.numero,
        serie: draft.serie,
        valorTotal: draft.valorTotal,
        dataEmissao: draft.dataEmissao,
        xmlPath: draft.xmlPath,
        xmlHash: draft.xmlHash,
        pdfStatus: draft.pdfStatus ?? 'desconhecido',
        parserVersion: draft.parserVersion ?? null,
        xmlVerifiedAt: draft.xmlVerifiedAt ?? null,
        valorCentavos: listMeta.valorCentavos,
        searchBlob: listMeta.searchBlob,
        sortTs: listMeta.sortTs,
        emissionYmd: listMeta.emissionYmd,
        rawResumoJson: draft.rawResumoJson,
        updatedAt: now,
      })
      .where(eq(dfeDocuments.id, existing.id))
      .run()
    if (options?.fast) return draft
    const updated = getById(db, existing.id)
    if (!updated) throw new Error('dfe_documents upsert failed')
    return updated
  }

  const row: NewDfeDocumentRow = {
    id: draft.id,
    companyId: draft.companyId,
    chaveAcesso: draft.chaveAcesso,
    ambiente: draft.ambiente,
    modelo: draft.modelo,
    tipo: draft.tipo,
    nsu: draft.nsu,
    status: draft.status,
    emitenteCnpj: draft.emitenteCnpj,
    emitenteNome: draft.emitenteNome,
    destinatarioCnpj: draft.destinatarioCnpj,
    destinatarioNome: draft.destinatarioNome,
    tomadorCnpj: draft.tomadorCnpj,
    tomadorNome: draft.tomadorNome,
    cfop: draft.cfop,
    remetenteCnpj: draft.remetenteCnpj ?? null,
    remetenteNome: draft.remetenteNome ?? null,
    expedidorCnpj: draft.expedidorCnpj ?? null,
    expedidorNome: draft.expedidorNome ?? null,
    recebedorCnpj: draft.recebedorCnpj ?? null,
    recebedorNome: draft.recebedorNome ?? null,
    consultaCnpj: draft.consultaCnpj ?? null,
    numero: draft.numero,
    serie: draft.serie,
    valorTotal: draft.valorTotal,
    dataEmissao: draft.dataEmissao,
    xmlPath: draft.xmlPath,
    xmlHash: draft.xmlHash,
    pdfStatus: draft.pdfStatus ?? 'pendente',
    parserVersion: draft.parserVersion ?? null,
    xmlVerifiedAt: draft.xmlVerifiedAt ?? null,
    valorCentavos: listMeta.valorCentavos,
    searchBlob: listMeta.searchBlob,
    sortTs: listMeta.sortTs,
    emissionYmd: listMeta.emissionYmd,
    rawResumoJson: draft.rawResumoJson,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(dfeDocuments).values(row).run()
  if (options?.fast) return draft
  const created = getById(db, draft.id)
  if (!created) throw new Error('dfe_documents insert failed')
  return created
}

/**
 * Atualiza o status de UM documento SEMPRE pela política (`dfe-status-policy`):
 * terminal (CANCELADO/DENEGADO) nunca regride e completude é monotônica.
 * É o único escritor de status fora do `upsert` (que aplica a mesma política).
 */
export function updateStatus(
  db: AppDatabase,
  id: string,
  status: string,
  xmlPath?: string | null,
  xmlHash?: string | null,
): void {
  const atual = db
    .select({ status: dfeDocuments.status })
    .from(dfeDocuments)
    .where(eq(dfeDocuments.id, id))
    .get()
  const efetivo = resolverStatusPersistido(atual?.status, status)
  db.update(dfeDocuments)
    .set({
      status: efetivo,
      xmlPath: xmlPath ?? undefined,
      xmlHash: xmlHash ?? undefined,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(dfeDocuments.id, id))
    .run()
}

export function updatePdfStatus(
  db: AppDatabase,
  id: string,
  pdfStatus: string,
  parserVersion?: string | null,
): void {
  db.update(dfeDocuments)
    .set({
      pdfStatus,
      ...(parserVersion !== undefined ? { parserVersion } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(dfeDocuments.id, id))
    .run()
}

export function remove(db: AppDatabase, id: string): void {
  db.delete(dfeDocuments).where(eq(dfeDocuments.id, id)).run()
}
