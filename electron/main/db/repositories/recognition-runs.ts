import { randomUUID } from 'node:crypto'
import { recognitionRuns, type RecognitionRunRow } from '../schema'
import type { AppDatabase } from '../database'

export interface RecognitionRunInput {
  mode: 'shadow' | 'advisory'
  stagingPath: string
  suggested: Array<{ templateId: string; score: number; matched: string[] }>
  tookMs: number
  now?: string
}

/**
 * Telemetria do modo `shadow`/`advisory`: grava a sugestão, o tempo e o modo.
 * Só IDs de molde, escores e nomes de âncora — nunca texto do documento.
 */
export function recordRecognitionRun(
  db: AppDatabase,
  input: RecognitionRunInput,
): RecognitionRunRow {
  const row: RecognitionRunRow = {
    id: randomUUID(),
    mode: input.mode,
    stagingPath: input.stagingPath,
    suggestedJson: input.suggested,
    tookMs: input.tookMs,
    createdAt: input.now ?? new Date().toISOString(),
  }
  db.insert(recognitionRuns).values(row).run()
  return row
}
