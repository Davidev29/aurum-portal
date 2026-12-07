import { eq, and } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { clients, dfeDocuments, dfeNsuControl, dfeServiceNsuControl } from '../../db/schema'
import type { DfeDocumentRow, NewDfeDocumentRow } from '../../db/schema'
import {
  emitenteCnpjFromChave,
  modeloFromChave,
  numeroFromChave,
  serieFromChave,
} from '../dfe-parser'
import {
  compareDfeChronoDesc,
  extractEmissionYmd,
  matchesDfeDirecao,
  resolveDfeDirecao,
  type DfeDirecao,
  type DfeDirecaoFiltro,
} from '../dfe-direcao'

const KNOWN_MODELOS = new Set(['55', '65', '57', '67', '58', '64'])

/**
 * Normaliza um filtro de modelo para o código de 2 dígitos da SEFAZ.
 * Aceita '55', 'nfe', 'NF-e', 'nfce', 'cte', 'cte-os', 'mdfe', etc.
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
  return aliases[raw] ?? null
}

export interface DfeDocument {
  id: string
  companyId: string
  companyName?: string | null
  companyCnpj?: string | null
  chaveAcesso: string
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
  fromDate?: string | null
  toDate?: string | null
  /** ENTRADA (cliente destinatário) | SAIDA (cliente emitente) | ALL. */
  direcao?: string | null
  /** Exclui resumos transitórios (RESUMO/AGUARDANDO_CIENCIA) da listagem pública. */
  somenteCompletos?: boolean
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
    rawResumoJson: row.rawResumoJson,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function onlyDigits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

interface DirecaoContext {
  /** Todos os CNPJ/CPF de clientes cadastrados (universo da regra de direção). */
  registered: Set<string>
  /** CNPJ/CPF vinculados a cada empresa (cadastro + certificados/NSU: matriz/filiais). */
  byCompany: Map<string, Set<string>>
}

function loadDirecaoContext(db: AppDatabase): DirecaoContext {
  const registered = new Set<string>()
  const byCompany = new Map<string, Set<string>>()
  const addTo = (companyId: string | null, digits: string) => {
    if (!digits) return
    registered.add(digits)
    if (companyId) {
      const set = byCompany.get(companyId) ?? new Set<string>()
      set.add(digits)
      byCompany.set(companyId, set)
    }
  }
  try {
    for (const r of db.select({ id: clients.id, document: clients.document }).from(clients).all()) {
      addTo(r.id, onlyDigits(r.document))
    }
  } catch {
    // fallback silencioso: direção cai para a inferência pela empresa do registro
  }
  try {
    for (const r of db
      .select({ companyId: dfeNsuControl.companyId, cnpj: dfeNsuControl.cnpj })
      .from(dfeNsuControl)
      .all()) {
      addTo(r.companyId, onlyDigits(r.cnpj))
    }
  } catch {
    // idem
  }
  try {
    for (const r of db
      .select({ companyId: dfeServiceNsuControl.companyId, cnpj: dfeServiceNsuControl.cnpj })
      .from(dfeServiceNsuControl)
      .all()) {
      addTo(r.companyId, onlyDigits(r.cnpj))
    }
  } catch {
    // tabela de serviço ainda não migrada — direção cai para as demais fontes
  }
  return { registered, byCompany }
}

function enrichDocument(
  doc: DfeDocument,
  company?: CompanyBasic | null,
  direcaoCtx?: DirecaoContext,
): DfeDocument {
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
  const resolvedDirecao = resolveDfeDirecao(
    {
      chaveAcesso: doc.chaveAcesso,
      emitenteCnpj,
      destinatarioCnpj,
      tomadorCnpj,
      companyCnpj,
    },
    direcaoCtx?.registered,
    companyCnpjs,
  )

  if (companyCnpj && companyName) {
    // Resumo sem <dest>: a parte interessada é a empresa consultada — exceto
    // quando o emitente é a própria empresa (matriz/filial), caso de SAÍDA.
    if (!destinatarioCnpj && resolvedDirecao.entradaInferida) {
      destinatarioCnpj = companyCnpj
      destinatarioNome = destinatarioNome ?? companyName
    } else if (onlyDigits(destinatarioCnpj) === companyCnpj && !destinatarioNome) {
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

  if (!tomadorCnpj) {
    tomadorCnpj = destinatarioCnpj ?? companyCnpj ?? emitenteCnpj ?? null
  }
  if (!tomadorNome) {
    tomadorNome = destinatarioNome ?? companyName ?? emitenteNome ?? null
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

/** Contadores por modelo (derivado da chave) para as abas — feedback imediato. */
export function countByModelo(
  db: AppDatabase,
  companyId?: string | null,
): Array<{ modelo: string; total: number }> {
  const scope = companyId && companyId !== 'all' ? companyId.trim() : null
  const rows = scope
    ? db.select().from(dfeDocuments).where(eq(dfeDocuments.companyId, scope)).all()
    : db.select().from(dfeDocuments).all()
  const counts = new Map<string, number>()
  for (const row of rows) {
    // Contadores refletem exatamente o que a listagem exibe — incluindo
    // resumos (status sinalizado na linha), para a aba não subcontar notas
    // recém-coletadas ainda em completude.
    const modelo = modeloFromChave(row.chaveAcesso) || row.modelo || '??'
    counts.set(modelo, (counts.get(modelo) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([modelo, total]) => ({ modelo, total }))
    .sort((x, y) => x.modelo.localeCompare(y.modelo))
}

export function getByChave(
  db: AppDatabase,
  companyId: string,
  chaveAcesso: string,
): DfeDocument | null {
  const row = db
    .select()
    .from(dfeDocuments)
    .where(and(eq(dfeDocuments.companyId, companyId), eq(dfeDocuments.chaveAcesso, chaveAcesso)))
    .get()
  if (!row) return null
  return enrichDocument(map(row), loadSingleCompany(db, companyId), loadDirecaoContext(db))
}

export function getById(db: AppDatabase, id: string): DfeDocument | null {
  const row = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, id)).get()
  if (!row) return null
  return enrichDocument(map(row), loadSingleCompany(db, row.companyId), loadDirecaoContext(db))
}

export function upsert(
  db: AppDatabase,
  input: Partial<DfeDocument> & {
    companyId: string
    chaveAcesso: string
    modelo: string
    tipo: string
  },
): DfeDocument {
  const now = new Date().toISOString()
  const company = loadSingleCompany(db, input.companyId)
  const existing = getByChave(db, input.companyId, input.chaveAcesso)

  const draft: DfeDocument = enrichDocument(
    {
      id: existing?.id ?? input.id ?? randomUUID(),
      companyId: input.companyId,
      chaveAcesso: input.chaveAcesso,
      modelo: input.modelo,
      tipo: input.tipo,
      nsu: input.nsu ?? existing?.nsu ?? null,
      status:
        existing?.status === 'COMPLETO' && input.status === 'RESUMO'
          ? 'COMPLETO'
          : (input.status ?? existing?.status ?? 'RESUMO'),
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
      rawResumoJson: input.rawResumoJson ?? existing?.rawResumoJson ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    },
    company,
  )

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
        rawResumoJson: draft.rawResumoJson,
        updatedAt: now,
      })
      .where(eq(dfeDocuments.id, existing.id))
      .run()
    const updated = getById(db, existing.id)
    if (!updated) throw new Error('dfe_documents upsert failed')
    return updated
  }

  const row: NewDfeDocumentRow = {
    id: draft.id,
    companyId: draft.companyId,
    chaveAcesso: draft.chaveAcesso,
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
    rawResumoJson: draft.rawResumoJson,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(dfeDocuments).values(row).run()
  const created = getById(db, draft.id)
  if (!created) throw new Error('dfe_documents insert failed')
  return created
}

export function updateStatus(
  db: AppDatabase,
  id: string,
  status: string,
  xmlPath?: string | null,
  xmlHash?: string | null,
): void {
  db.update(dfeDocuments)
    .set({
      status,
      xmlPath: xmlPath ?? undefined,
      xmlHash: xmlHash ?? undefined,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(dfeDocuments.id, id))
    .run()
}

export function remove(db: AppDatabase, id: string): void {
  db.delete(dfeDocuments).where(eq(dfeDocuments.id, id)).run()
}
