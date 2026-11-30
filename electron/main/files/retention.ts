import type { AppSettings, FileProtocolStatus, FileStatus } from '../../../shared/types'

/**
 * Purga planejada, pura e sem I/O: esta função NUNCA apaga arquivos. A3
 * executa o plano com auditoria (`file.purged`) e `unlink` no Main.
 */
export type RetentionSettings = Pick<
  AppSettings,
  'filesRetentionDays' | 'filesMetadataRetentionDays'
>

export interface PurgeCandidate {
  id: string
  clientId: string
  obligationId: string | null
  status: FileStatus
  protocolStatus: FileProtocolStatus
  archivedAt: string | null
  createdAt: string
}

export type PurgeReason =
  | 'documents-retention'
  | 'metadata-retention'
  | 'protocol-registered'
  | 'within-retention'
  | 'status-excluded'
  | 'invalid-date'

export interface PurgeEntry extends PurgeCandidate {
  fileId: string
  /** Idade em dias, calculada a partir de `archivedAt` ou `createdAt`. */
  ageDays: number
  reason: PurgeReason
}

export interface PurgePlan {
  generatedAt: string
  retentionDays: number
  metadataRetentionDays: number
  /** Originais/OCR: > filesRetentionDays e <= filesMetadataRetentionDays. */
  documents: PurgeEntry[]
  /** Metadados/trilha: > filesMetadataRetentionDays (5 anos). */
  metadata: PurgeEntry[]
  /** Tudo que deve permanecer, com o motivo. */
  keep: PurgeEntry[]
}

const DAY_MS = 86_400_000

function toMillis(value: Date | string | number): number {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  return Date.parse(value)
}

/**
 * Separa documentos e metadados por idade. Um protocolo `registered` é prova
 * de entrega: permanece enquanto a retenção de metadados (5 anos) não expirar.
 * Ordem de avaliação: registered → metadata → documents → keep.
 */
export function planPurge(
  rows: readonly PurgeCandidate[],
  settings: RetentionSettings,
  now: Date | string | number = new Date(),
): PurgePlan {
  const nowMs = toMillis(now)
  const retentionDays = settings.filesRetentionDays
  const metadataRetentionDays = settings.filesMetadataRetentionDays
  const plan: PurgePlan = {
    generatedAt: new Date(nowMs).toISOString(),
    retentionDays,
    metadataRetentionDays,
    documents: [],
    metadata: [],
    keep: [],
  }

  for (const row of rows) {
    const timestamp = toMillis(row.archivedAt ?? row.createdAt)
    const ageDays = Number.isFinite(timestamp) ? Math.floor((nowMs - timestamp) / DAY_MS) : -1
    const entry: Omit<PurgeEntry, 'reason'> = { ...row, fileId: row.id, ageDays }

    if (!Number.isFinite(ageDays) || ageDays < 0 || !Number.isFinite(nowMs)) {
      plan.keep.push({ ...entry, ageDays: Math.max(ageDays, 0), reason: 'invalid-date' })
      continue
    }
    if (row.status !== 'staged' && row.status !== 'archived') {
      plan.keep.push({ ...entry, reason: 'status-excluded' })
      continue
    }
    if (row.protocolStatus === 'registered' && ageDays <= metadataRetentionDays) {
      plan.keep.push({ ...entry, reason: 'protocol-registered' })
      continue
    }
    if (ageDays > metadataRetentionDays) {
      plan.metadata.push({ ...entry, reason: 'metadata-retention' })
      continue
    }
    if (ageDays > retentionDays) {
      plan.documents.push({ ...entry, reason: 'documents-retention' })
      continue
    }
    plan.keep.push({ ...entry, reason: 'within-retention' })
  }

  return plan
}
