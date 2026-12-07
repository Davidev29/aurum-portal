import { eq, and } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { clients, dfeDocuments } from '../../db/schema'
import type { DfeDocumentRow, NewDfeDocumentRow } from '../../db/schema'
import { emitenteCnpjFromChave, numeroFromChave, serieFromChave } from '../dfe-parser'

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
  valorTotal: string | null
  dataEmissao: string | null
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
}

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

function enrichDocument(doc: DfeDocument, company?: CompanyBasic | null): DfeDocument {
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
  const numero = doc.numero ?? pickStr(rawObj?.numero) ?? numeroFromChave(doc.chaveAcesso)
  const serie = doc.serie ?? pickStr(rawObj?.serie) ?? serieFromChave(doc.chaveAcesso)

  const companyCnpj = company ? onlyDigits(company.document) : null
  const companyName = company?.name ?? null
  const emitDigits = onlyDigits(emitenteCnpj)

  if (companyCnpj && companyName) {
    // Na distribuição DF-e da SEFAZ contra o CNPJ da empresa, se o emitente
    // for terceiro (emitente != empresa), a empresa consultada é a destinatária/interessada.
    if (!destinatarioCnpj && (!emitDigits || emitDigits !== companyCnpj)) {
      destinatarioCnpj = companyCnpj
      destinatarioNome = destinatarioNome ?? companyName
    } else if (onlyDigits(destinatarioCnpj) === companyCnpj && !destinatarioNome) {
      destinatarioNome = companyName
    }
    if (emitDigits === companyCnpj && !emitenteNome) {
      emitenteNome = companyName
    }
  }

  if (!tomadorCnpj) {
    tomadorCnpj = destinatarioCnpj ?? companyCnpj ?? emitenteCnpj ?? null
  }
  if (!tomadorNome) {
    tomadorNome = destinatarioNome ?? companyName ?? emitenteNome ?? null
  }

  return {
    ...doc,
    companyName,
    companyCnpj,
    emitenteCnpj,
    emitenteNome,
    destinatarioCnpj,
    destinatarioNome,
    tomadorCnpj,
    tomadorNome,
    cfop,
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
): DfeDocument[] {
  if (!companyId || companyId === 'all') {
    return listAllOrFiltered(db, { modelo })
  }
  const hasModelo = Boolean(modelo && modelo !== 'all')
  const rows = db
    .select()
    .from(dfeDocuments)
    .where(
      hasModelo
        ? and(eq(dfeDocuments.companyId, companyId), eq(dfeDocuments.modelo, modelo as string))
        : eq(dfeDocuments.companyId, companyId),
    )
    .all()
  const company = loadSingleCompany(db, companyId)
  return rows
    .map((r) => enrichDocument(map(r), company))
    .sort((a, b) => (b.dataEmissao ?? b.createdAt).localeCompare(a.dataEmissao ?? a.createdAt))
}

export function listAllOrFiltered(db: AppDatabase, filter: DfeDocumentsFilter = {}): DfeDocument[] {
  const companyId = filter.companyId && filter.companyId !== 'all' ? filter.companyId.trim() : null
  const modelo = filter.modelo && filter.modelo !== 'all' ? filter.modelo.trim() : null
  const status = filter.status && filter.status !== 'all' ? filter.status.trim() : null
  const cfop = filter.cfop?.trim() || null
  const search = filter.search?.trim().toLowerCase() || null
  const fromDate = filter.fromDate?.trim().slice(0, 10) || null
  const toDate = filter.toDate?.trim().slice(0, 10) || null

  const rows = companyId
    ? modelo
      ? db
          .select()
          .from(dfeDocuments)
          .where(and(eq(dfeDocuments.companyId, companyId), eq(dfeDocuments.modelo, modelo)))
          .all()
      : db.select().from(dfeDocuments).where(eq(dfeDocuments.companyId, companyId)).all()
    : modelo
      ? db.select().from(dfeDocuments).where(eq(dfeDocuments.modelo, modelo)).all()
      : db.select().from(dfeDocuments).all()

  const companyMap = loadCompanyMap(db)
  const enriched = rows.map((row) =>
    enrichDocument(map(row), companyMap.get(row.companyId) ?? null),
  )

  return enriched
    .filter((doc) => {
      if (status && doc.status !== status) return false
      if (cfop && (doc.cfop ?? '') !== cfop) return false
      if (fromDate || toDate) {
        const docDate = (doc.dataEmissao ?? doc.createdAt ?? '').slice(0, 10)
        if (fromDate && docDate < fromDate) return false
        if (toDate && docDate > toDate) return false
      }
      if (!search) return true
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
    .sort((a, b) => (b.dataEmissao ?? b.createdAt).localeCompare(a.dataEmissao ?? a.createdAt))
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
  return enrichDocument(map(row), loadSingleCompany(db, companyId))
}

export function getById(db: AppDatabase, id: string): DfeDocument | null {
  const row = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, id)).get()
  if (!row) return null
  return enrichDocument(map(row), loadSingleCompany(db, row.companyId))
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
      status: input.status ?? existing?.status ?? 'RESUMO',
      emitenteCnpj: input.emitenteCnpj ?? existing?.emitenteCnpj ?? null,
      emitenteNome: input.emitenteNome ?? existing?.emitenteNome ?? null,
      destinatarioCnpj: input.destinatarioCnpj ?? existing?.destinatarioCnpj ?? null,
      destinatarioNome: input.destinatarioNome ?? existing?.destinatarioNome ?? null,
      tomadorCnpj: input.tomadorCnpj ?? existing?.tomadorCnpj ?? null,
      tomadorNome: input.tomadorNome ?? existing?.tomadorNome ?? null,
      cfop: input.cfop ?? existing?.cfop ?? null,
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
