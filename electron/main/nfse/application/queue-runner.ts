import type { AppDatabase } from '../../db/database'
import * as jobsRepo from '../../db/repositories/nfse-jobs'

export interface QueueRunnerDeps {
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
}

export function listFila(db: AppDatabase) {
  return jobsRepo.list(db, {})
}

export function retryFila(db: AppDatabase, id: string) {
  return jobsRepo.retry(db, id)
}

export function cancelFila(db: AppDatabase, id: string) {
  return jobsRepo.cancel(db, id)
}

export function statusFila(db: AppDatabase, id: string) {
  return jobsRepo.status(db, id)
}

export function acquireNext(db: AppDatabase, id: string, options?: { leaseMs?: number }) {
  return jobsRepo.acquire(db, id, options)
}

export function completeJob(
  db: AppDatabase,
  id: string,
  resultJson?: Record<string, unknown> | null,
) {
  return jobsRepo.complete(db, id, resultJson)
}

export function failJob(db: AppDatabase, id: string, error: string, options?: { dead?: boolean }) {
  return jobsRepo.fail(db, id, error, options)
}
