import { and, desc, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeSaidaRuns } from '../../db/schema'

export type DfeSaidaRunAction =
  'solicitar' | 'baixar' | 'importar' | 'download_capture' | 'worker_tick' | 'reconcile' | 'siga'

export type DfeSaidaRunOrigin = 'manual' | 'worker' | 'download' | 'import'
export type DfeSaidaRunStatus = 'ok' | 'erro' | 'manual' | 'ocupado' | 'skipped'

export interface DfeSaidaRunInput {
  companyId: string
  cnpj?: string | null
  competencia?: string | null
  action: DfeSaidaRunAction
  origin: DfeSaidaRunOrigin
  status: DfeSaidaRunStatus
  reasonCode?: string | null
  detail?: string | null
  sessionId?: string | null
  docsImported?: number
  docsUpdated?: number
  docsRejected?: number
  createdAt?: string
}

export function recordDfeSaidaRun(db: AppDatabase, input: DfeSaidaRunInput) {
  const row = {
    id: randomUUID(),
    companyId: input.companyId,
    cnpj: input.cnpj ?? null,
    competencia: input.competencia ?? null,
    action: input.action,
    origin: input.origin,
    status: input.status,
    reasonCode: input.reasonCode ?? null,
    detail: input.detail ? input.detail.slice(0, 500) : null,
    sessionId: input.sessionId ?? null,
    docsImported: input.docsImported ?? 0,
    docsUpdated: input.docsUpdated ?? 0,
    docsRejected: input.docsRejected ?? 0,
    createdAt: input.createdAt ?? new Date().toISOString(),
  }
  db.insert(dfeSaidaRuns).values(row).run()
  return row
}

export function listDfeSaidaRuns(
  db: AppDatabase,
  input: { companyId: string; competencia?: string | null; limit?: number },
) {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
  const where = input.competencia
    ? and(
        eq(dfeSaidaRuns.companyId, input.companyId),
        eq(dfeSaidaRuns.competencia, input.competencia),
      )
    : eq(dfeSaidaRuns.companyId, input.companyId)
  return db
    .select()
    .from(dfeSaidaRuns)
    .where(where)
    .orderBy(desc(dfeSaidaRuns.createdAt))
    .limit(limit)
    .all()
}
