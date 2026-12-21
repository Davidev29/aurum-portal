import { randomUUID } from 'node:crypto'
import { desc } from 'drizzle-orm'
import { recognitionLabels, type RecognitionLabelRow } from '../schema'
import type { AppDatabase } from '../database'

export interface RecordRecognitionLabelInput {
  fileId: string
  layoutSignature?: string | null
  clientId?: string | null
  obligationId?: string | null
  /** Inteiro AAAAMM. */
  competence?: number | null
  templateId?: string | null
  predicted?: unknown
  decision: 'accepted' | 'corrected' | 'rejected'
  acceptedFields?: string[]
  correctedFields?: string[]
  reasons?: string[]
  anchorNames?: string[]
  actorId?: string | null
  evidenceSnapshot?: unknown
  sampled?: boolean
  now?: string
}

/**
 * Registra a decisão humana (ground truth). Só metadados: nunca o corpo do
 * documento nem valores extraídos em claro.
 */
export function recordRecognitionLabel(
  db: AppDatabase,
  input: RecordRecognitionLabelInput,
): RecognitionLabelRow {
  const row: RecognitionLabelRow = {
    id: randomUUID(),
    fileId: input.fileId,
    layoutSignature: input.layoutSignature ?? null,
    clientId: input.clientId ?? null,
    obligationId: input.obligationId ?? null,
    competence: input.competence ?? null,
    templateId: input.templateId ?? null,
    predictedJson: input.predicted ?? null,
    decision: input.decision,
    acceptedFieldsJson: input.acceptedFields ?? null,
    correctedFieldsJson: input.correctedFields ?? null,
    reasonsJson: input.reasons ?? null,
    anchorNamesJson: input.anchorNames ?? null,
    actorId: input.actorId ?? null,
    evidenceSnapshotJson: input.evidenceSnapshot ?? null,
    sampled: input.sampled ?? false,
    createdAt: input.now ?? new Date().toISOString(),
  }
  db.insert(recognitionLabels).values(row).run()
  return row
}

/** Mais recentes primeiro; usado para reidratar o CaseIndex na abertura. */
export function listRecentRecognitionLabels(db: AppDatabase, limit = 500): RecognitionLabelRow[] {
  return db
    .select()
    .from(recognitionLabels)
    .orderBy(desc(recognitionLabels.createdAt))
    .limit(Math.min(Math.max(limit, 1), 2000))
    .all()
}
