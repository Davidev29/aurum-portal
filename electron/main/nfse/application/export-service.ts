import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { AppError } from '../../errors'
import * as exportRepo from '../../db/repositories/nfse-export-batches'
import * as notesRepo from '../../db/repositories/nfse-notes'

export interface ExportDeps {
  getSettings: () => AppSettings
  audit: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
}

export async function exportarLote(
  db: AppDatabase,
  deps: ExportDeps,
  input: {
    idempotencyKey: string
    clientId?: string | null
    competencia?: string
    status?: string
  },
) {
  if (!input.idempotencyKey) throw new AppError('VALIDATION', 'idempotencyKey obrigatorio')
  const batch = exportRepo.create(db, {
    idempotencyKey: input.idempotencyKey,
    clientId: input.clientId ?? null,
    filtersJson: { competencia: input.competencia, status: input.status },
    status: 'running',
  })

  const notes = notesRepo.list(db, {
    clientId: input.clientId ?? undefined,
    competencia: input.competencia,
    status: input.status,
  })

  // stub: mark done
  const updated = exportRepo.update(db, batch.id, { status: 'done' })
  deps.audit('nfse.export_batch', 'nfse_export_batch', batch.id, { count: notes.length })
  return { batch: updated, count: notes.length, notes }
}
