import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm'
import type {
  AttentionReason,
  DocumentPanelItem,
  FileEntry,
  FileProtocolStatus,
  FileReviewStatus,
  FileStatus,
} from '../../../../shared/types'
import type { RecognitionEvidence } from '../../../../shared/recognition-evidence'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { documentFiles, protocolRecords, type DocumentFileRow } from '../schema'

export function mapDocumentFile(row: DocumentFileRow): FileEntry {
  return {
    id: row.id,
    clientId: row.clientId,
    obligationId: row.obligationId,
    templateId: row.templateId,
    jobId: row.jobId,
    relativePath: row.relativePath,
    storedName: row.storedName,
    competence: row.competence,
    documentType: row.documentType,
    protocolo: row.protocolo,
    manualData: row.manualData ?? null,
    protocolStatus: row.protocolStatus,
    protocolDecision: row.protocolDecision,
    parentFileId: row.parentFileId,
    deliveryId: row.deliveryId,
    attentionReason: row.attentionReason,
    autoProtocolEligible: row.autoProtocolEligible,
    reviewStatus: row.reviewStatus,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    confidence: row.confidence,
    evidence: row.evidenceJson ?? null,
    evidenceStatus: row.evidenceStatus,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    status: row.status,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export interface DocumentPanelExtras {
  protocoledAt?: string | null
  dueDate?: string | null
  traceCode?: string | null
}

export function mapDocumentPanelItem(
  row: DocumentFileRow,
  extras: DocumentPanelExtras = {},
): DocumentPanelItem {
  return {
    fileId: row.id,
    clientId: row.clientId,
    obligationId: row.obligationId ?? '',
    competence: row.competence ?? '',
    documentType: row.documentType,
    fileName: row.storedName,
    protocoledAt: extras.protocoledAt ?? null,
    dueDate: extras.dueDate ?? null,
    traceCode: extras.traceCode ?? null,
    evidence: row.evidenceJson ?? null,
    confidence: row.confidence ?? 0,
    protocolo: row.protocolo,
    manualData: row.manualData ?? null,
    protocolStatus: row.protocolStatus,
    status: row.status,
    reviewStatus: row.reviewStatus,
    attentionReason: row.attentionReason,
    autoProtocolEligible: row.autoProtocolEligible,
    deliveryId: row.deliveryId,
    createdAt: row.createdAt,
  }
}

/** Campos graváveis — o resto (`id`, `createdAt`) é gerenciado pelo repositório. */
export interface DocumentFileInput {
  clientId: string
  obligationId?: string | null
  templateId?: string | null
  jobId?: string | null
  relativePath: string
  storedName: string
  competence?: string | null
  documentType?: string | null
  protocolo?: string | null
  manualData?: DocumentFileRow['manualData']
  protocolStatus?: FileProtocolStatus
  protocolDecision?: 'replace' | 'complement' | 'keep' | null
  parentFileId?: string | null
  deliveryId?: string | null
  attentionReason?: AttentionReason | null
  autoProtocolEligible?: boolean
  reviewStatus?: FileReviewStatus
  reviewedBy?: string | null
  reviewedAt?: string | null
  confidence?: number | null
  /** Vetor de evidência do reconhecimento. */
  evidenceJson?: RecognitionEvidence | null
  evidenceStatus?: 'present' | 'legacy' | 'missing' | null
  engineVersion?: string | null
  sizeBytes?: number | null
  sha256?: string | null
  status?: FileStatus
  archivedAt?: string | null
  id?: string
}

export type DocumentFilePatch = Partial<DocumentFileInput>

function nowIso(): string {
  return new Date().toISOString()
}

/** Chave de destino única — NULL precisa de `isNull` (SQLite compara NULL ≠ NULL). */
function destinationCondition(
  input: Pick<DocumentFileInput, 'clientId' | 'obligationId' | 'competence' | 'storedName'>,
) {
  return and(
    eq(documentFiles.clientId, input.clientId),
    input.obligationId
      ? eq(documentFiles.obligationId, input.obligationId)
      : isNull(documentFiles.obligationId),
    input.competence
      ? eq(documentFiles.competence, input.competence)
      : isNull(documentFiles.competence),
    eq(documentFiles.storedName, input.storedName),
  )
}

export function findByDestination(
  db: AppDatabase,
  input: Pick<DocumentFileInput, 'clientId' | 'obligationId' | 'competence' | 'storedName'>,
): DocumentFileRow | undefined {
  return db.select().from(documentFiles).where(destinationCondition(input)).get()
}

function rowValues(input: DocumentFileInput, id: string, timestamp: string): DocumentFileRow {
  return {
    id,
    clientId: input.clientId,
    obligationId: input.obligationId ?? null,
    templateId: input.templateId ?? null,
    jobId: input.jobId ?? null,
    relativePath: input.relativePath,
    storedName: input.storedName,
    competence: input.competence ?? null,
    documentType: input.documentType ?? null,
    protocolo: input.protocolo ?? null,
    manualData: input.manualData ?? null,
    protocolStatus: input.protocolStatus ?? 'none',
    protocolDecision: input.protocolDecision ?? null,
    parentFileId: input.parentFileId ?? null,
    deliveryId: input.deliveryId ?? null,
    attentionReason: input.attentionReason ?? null,
    autoProtocolEligible: input.autoProtocolEligible ?? false,
    reviewStatus: input.reviewStatus ?? 'pending',
    reviewedBy: input.reviewedBy ?? null,
    reviewedAt: input.reviewedAt ?? null,
    confidence: input.confidence ?? null,
    evidenceJson: input.evidenceJson ?? null,
    evidenceStatus: input.evidenceStatus ?? 'missing',
    engineVersion: input.engineVersion ?? null,
    sizeBytes: input.sizeBytes ?? null,
    sha256: input.sha256 ?? null,
    status: input.status ?? 'staged',
    archivedAt: input.archivedAt ?? null,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

/** Inserts simples falham em colisão de destino (usa o índice único). */
export function createDocumentFile(db: AppDatabase, input: DocumentFileInput): FileEntry {
  const row = rowValues(input, input.id ?? randomUUID(), nowIso())
  try {
    db.insert(documentFiles).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Já existe arquivo neste destino')
    }
    throw error
  }
  return mapDocumentFile(row)
}

/** Upsert idempotente: mesma chave de destino atualiza metadados, sem duplicar. */
export function upsertDocumentFile(db: AppDatabase, input: DocumentFileInput): FileEntry {
  const existing = findByDestination(db, input)
  if (!existing) return createDocumentFile(db, input)
  const patch: DocumentFilePatch = { ...input }
  delete patch.id
  delete patch.clientId
  delete patch.obligationId
  delete patch.competence
  delete patch.storedName
  return updateDocumentFile(db, existing.id, patch)
}

/** Índice de um caminho físico específico (explorador de disco). */
export function findDocumentFileByPath(
  db: AppDatabase,
  relativePath: string,
): DocumentFileRow | undefined {
  return db.select().from(documentFiles).where(eq(documentFiles.relativePath, relativePath)).get()
}

/** Todos os registros cujo caminho começa com o prefixo (renomeio/quarentena de pasta). */
export function listDocumentFilesByPathPrefix(db: AppDatabase, prefix: string): DocumentFileRow[] {
  return db
    .select()
    .from(documentFiles)
    .all()
    .filter((row) => row.relativePath.startsWith(prefix))
}

export function getDocumentFile(db: AppDatabase, id: string): FileEntry | null {
  const row = db.select().from(documentFiles).where(eq(documentFiles.id, id)).get()
  return row ? mapDocumentFile(row) : null
}

export function getDocumentFileByJobId(db: AppDatabase, jobId: string): FileEntry | null {
  const row = db
    .select()
    .from(documentFiles)
    .where(eq(documentFiles.jobId, jobId))
    .orderBy(desc(documentFiles.createdAt))
    .get()
  return row ? mapDocumentFile(row) : null
}

export function updateDocumentFile(
  db: AppDatabase,
  id: string,
  patch: DocumentFilePatch,
): FileEntry {
  const current = db.select().from(documentFiles).where(eq(documentFiles.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Arquivo não encontrado')
  const allowed = { ...patch } as Record<string, unknown>
  delete allowed.id
  const values = { ...allowed, updatedAt: nowIso() } as Partial<DocumentFileRow>
  db.update(documentFiles).set(values).where(eq(documentFiles.id, id)).run()
  return mapDocumentFile({ ...current, ...values } as DocumentFileRow)
}

export interface ProtocoledFilesFilter {
  clientId?: string
  obligationId?: string
  limit?: number
}

/**
 * Arquivos com protocolo efetivado (registered/complemented) que precisam ter
 * baixa no calendário e registro de protocolo consistentes. Base da
 * reconciliação automática (ADR 0022).
 */
export function listProtocoledFiles(
  db: AppDatabase,
  filter: ProtocoledFilesFilter = {},
): DocumentFileRow[] {
  const conditions = [
    inArray(documentFiles.protocolStatus, ['registered', 'complemented']),
    isNotNull(documentFiles.obligationId),
    isNotNull(documentFiles.competence),
  ]
  if (filter.clientId) conditions.push(eq(documentFiles.clientId, filter.clientId))
  if (filter.obligationId) conditions.push(eq(documentFiles.obligationId, filter.obligationId))
  return db
    .select()
    .from(documentFiles)
    .where(and(...conditions))
    .limit(Math.min(Math.max(filter.limit ?? 2000, 1), 5000))
    .all()
}

export interface ListDocumentFilesFilter {
  clientId?: string
  status?: FileStatus
  cursor?: string
  limit?: number
}

/** Cursor por id (índice de chave primária) — sem offset instável. */
export function listDocumentFiles(
  db: AppDatabase,
  filter: ListDocumentFilesFilter = {},
): { items: FileEntry[]; nextCursor?: string } {
  const limit = Math.min(Math.max(filter.limit ?? 100, 1), 200)
  const conditions = []
  if (filter.clientId) conditions.push(eq(documentFiles.clientId, filter.clientId))
  if (filter.status) conditions.push(eq(documentFiles.status, filter.status))
  if (filter.cursor) conditions.push(lt(documentFiles.id, filter.cursor))
  const rows = db
    .select()
    .from(documentFiles)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(documentFiles.id))
    .limit(limit + 1)
    .all()
  const items = rows.slice(0, limit).map(mapDocumentFile)
  const nextCursor = rows.length > limit ? items[items.length - 1]?.id : undefined
  return nextCursor ? { items, nextCursor } : { items }
}

/**
 * Query do painel D20 — usa `doc_files_obligation_panel_idx`
 * (clientId, obligationId, competence, protocolStatus). Nunca devolve
 * caminhos absolutos.
 */
export function listByClientObligationCompetence(
  db: AppDatabase,
  input: { clientId: string; obligationId: string; competence: string },
): DocumentPanelItem[] {
  return db
    .select({
      file: documentFiles,
      protocoledAt: protocolRecords.createdAt,
      dueDate: protocolRecords.dueDate,
      traceCode: protocolRecords.traceCode,
    })
    .from(documentFiles)
    .leftJoin(protocolRecords, eq(protocolRecords.fileId, documentFiles.id))
    .where(
      and(
        eq(documentFiles.clientId, input.clientId),
        eq(documentFiles.obligationId, input.obligationId),
        eq(documentFiles.competence, input.competence),
      ),
    )
    .orderBy(asc(documentFiles.createdAt), asc(documentFiles.id))
    .all()
    .map(({ file, protocoledAt, dueDate, traceCode }) =>
      mapDocumentPanelItem(file, { protocoledAt, dueDate, traceCode }),
    )
}

/** Pairs competência/cliente com qualquer status, para contagens do calendário. */
export function listByClientAndCompetence(
  db: AppDatabase,
  clientId: string,
  competence: string,
): DocumentPanelItem[] {
  return db
    .select()
    .from(documentFiles)
    .where(and(eq(documentFiles.clientId, clientId), eq(documentFiles.competence, competence)))
    .orderBy(asc(documentFiles.id))
    .all()
    .map((row) => mapDocumentPanelItem(row))
}

export function countDocumentFilesByStatus(
  db: AppDatabase,
  clientId?: string,
): Array<{ status: FileStatus; count: number }> {
  const rows = db
    .select({ status: documentFiles.status, count: documentFiles.id })
    .from(documentFiles)
    .where(clientId ? eq(documentFiles.clientId, clientId) : undefined)
    .all()
  const counts = new Map<FileStatus, number>()
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
  return [...counts.entries()].map(([status, count]) => ({ status, count }))
}

/** Todos os protocolos ativos da obrigação/competência (principal e complementares). */
export function listActiveProtocolsForCompetence(
  db: AppDatabase,
  input: { clientId: string; obligationId: string; competence: string; excludeId?: string },
): DocumentFileRow[] {
  return db
    .select()
    .from(documentFiles)
    .where(
      and(
        eq(documentFiles.clientId, input.clientId),
        eq(documentFiles.obligationId, input.obligationId),
        eq(documentFiles.competence, input.competence),
        eq(documentFiles.status, 'archived'),
        or(
          eq(documentFiles.protocolStatus, 'registered'),
          eq(documentFiles.protocolStatus, 'complemented'),
        ),
      ),
    )
    .orderBy(asc(documentFiles.createdAt), asc(documentFiles.id))
    .all()
    .filter((row) => row.id !== input.excludeId)
}

/** Qualquer protocolo ativo da obrigação/competência (mesmo com hash diferente). */
export function findActiveProtocolForCompetence(
  db: AppDatabase,
  input: { clientId: string; obligationId: string; competence: string; excludeId?: string },
): DocumentFileRow | undefined {
  return listActiveProtocolsForCompetence(db, input)[0]
}
export function findConflictingProtocol(
  db: AppDatabase,
  input: { clientId: string; obligationId: string; competence: string; sha256: string | null },
): DocumentFileRow | undefined {
  if (!input.sha256) return undefined
  return db
    .select()
    .from(documentFiles)
    .where(
      and(
        eq(documentFiles.clientId, input.clientId),
        eq(documentFiles.obligationId, input.obligationId),
        eq(documentFiles.competence, input.competence),
        eq(documentFiles.sha256, input.sha256),
        eq(documentFiles.status, 'archived'),
        or(
          eq(documentFiles.protocolStatus, 'registered'),
          eq(documentFiles.protocolStatus, 'complemented'),
        ),
      ),
    )
    .orderBy(asc(documentFiles.createdAt))
    .limit(1)
    .get()
}

/** Igualdade de bytes + destino e competência, restrita a documentos já protocolados. */
export function findPreviouslyProtocolledIdentical(
  db: AppDatabase,
  input: { clientId: string; obligationId: string; competence: string; sha256: string | null },
): DocumentFileRow | undefined {
  if (!input.sha256) return undefined
  return db
    .select()
    .from(documentFiles)
    .where(
      and(
        eq(documentFiles.clientId, input.clientId),
        eq(documentFiles.obligationId, input.obligationId),
        eq(documentFiles.competence, input.competence),
        eq(documentFiles.sha256, input.sha256),
        eq(documentFiles.status, 'archived'),
        or(
          eq(documentFiles.protocolStatus, 'registered'),
          eq(documentFiles.protocolStatus, 'complemented'),
          eq(documentFiles.protocolStatus, 'superseded'),
        ),
      ),
    )
    .orderBy(asc(documentFiles.createdAt))
    .limit(1)
    .get()
}

/**
 * Duplicidade real: hash + obrigação + competência (+ departamento via obrigação).
 * `excludeId` ignora o próprio arquivo (reprocessamento idempotente).
 * Regra configurável: strict exige os 4; fallback ignora departamento.
 */
export function findDuplicateDocument(
  db: AppDatabase,
  input: {
    sha256: string | null
    clientId: string
    obligationId: string | null
    competence: string | null
    excludeId?: string
  },
): DocumentFileRow | undefined {
  if (!input.sha256 || !input.obligationId || !input.competence) return undefined
  const rows = db
    .select()
    .from(documentFiles)
    .where(
      and(
        eq(documentFiles.sha256, input.sha256),
        eq(documentFiles.clientId, input.clientId),
        eq(documentFiles.obligationId, input.obligationId),
        eq(documentFiles.competence, input.competence),
      ),
    )
    .orderBy(asc(documentFiles.createdAt))
    .all()
  return rows.find((row) => row.id !== input.excludeId && row.status !== 'quarantined')
}
