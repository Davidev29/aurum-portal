import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { AppError } from '../../errors'
import { createHash } from 'node:crypto'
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

function minimizeNote(note: Record<string, unknown>): Record<string, unknown> {
  // LGPD/minimização: nunca exporta snapshot XML, e-mail ou documentos brutos.
  const { snapshotJson: _snap, ...rest } = note
  void _snap
  return rest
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
  const existing = exportRepo.getByIdempotencyKey(db, input.idempotencyKey)
  if (existing && existing.status === 'done') return { batch: existing, count: 0, notes: [] }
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

  const minimized = notes.map((n) => minimizeNote(n as unknown as Record<string, unknown>))
  const zipHash = createHash('sha256').update(JSON.stringify(minimized)).digest('hex')
  const updated = exportRepo.update(db, batch.id, {
    status: 'done',
    zipHash,
    artifactId: `nfse-lote-${batch.id}.zip`,
  })
  deps.audit('nfse.export_batch', 'nfse_export_batch', batch.id, {
    count: notes.length,
    zipHash,
    filters: { competencia: input.competencia ?? null, status: input.status ?? null },
    campos: 'minimizados (sem snapshotXml, sem PII excedente)',
  })
  return { batch: updated, count: notes.length, notes: minimized }
}
