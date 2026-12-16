import { IPC } from '../../../shared/contracts'
import { withCompanyLease } from './dfe-company-lease'
import {
  processarJobPortal,
  PORTAL_LEASE_MS,
  type DfePortalDownloadDeps,
  type DfePortalJobOutcome,
} from './dfe-portal-download'
import * as jobRepo from './repositories/dfe-portal-jobs'

/**
 * Worker da fila do portal (SEFAZ-CE): drena `dfe_portal_jobs` uma chave após
 * a outra por empresa, com lease por empresa e sem martelar o portal.
 *
 * - falha de uma empresa/chave nunca derruba o tick;
 * - cofre bloqueado ou módulo desligado = skip explícito (fail-closed);
 * - jobs presos por crash são recuperados no início de cada tick.
 */

export interface DfePortalWorkerDeps extends DfePortalDownloadDeps {
  maxPerTick?: number
  tickMs?: number
  bootDelayMs?: number
  shouldStop?: () => boolean
}

export interface DfePortalTickResult {
  ranAt: string
  skipped?: string
  processed: number
  recovered: number
  outcomes: DfePortalJobOutcome[]
  errors: string[]
}

export async function runDfePortalTick(deps: DfePortalWorkerDeps): Promise<DfePortalTickResult> {
  const nowMs = deps.now?.() ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const base: DfePortalTickResult = {
    ranAt: nowIso,
    processed: 0,
    recovered: 0,
    outcomes: [],
    errors: [],
  }
  const settings = deps.getSettings()
  if (settings.dfeModuleEnabled === false) return { ...base, skipped: 'desativado' }
  if (!deps.isVaultUnlocked()) return { ...base, skipped: 'cofre-bloqueado' }

  let recovered = 0
  try {
    recovered = jobRepo.recoverStale(deps.db, nowIso)
  } catch (err) {
    base.errors.push(`recover:${err instanceof Error ? err.message : String(err)}`.slice(0, 200))
  }

  let jobs
  try {
    jobs = jobRepo.listDue(deps.db, nowIso, Math.max(1, Math.min(deps.maxPerTick ?? 10, 50)))
  } catch (err) {
    base.errors.push(`list:${err instanceof Error ? err.message : String(err)}`.slice(0, 200))
    return { ...base, recovered }
  }

  for (const job of jobs) {
    if (deps.shouldStop?.()) break
    try {
      // Lease por empresa: SIGA e portal nunca usam o mesmo A1 juntos.
      const outcome = await withCompanyLease(job.companyId, async () => {
        if (!jobRepo.claim(deps.db, job.id, nowIso, PORTAL_LEASE_MS)) return null
        return processarJobPortal(deps, job)
      })
      if (outcome) {
        base.outcomes.push(outcome)
        base.processed++
      } else {
        base.outcomes.push({
          jobId: job.id,
          companyId: job.companyId,
          chaveAcesso: job.chaveAcesso,
          status: 'ocupado',
          detail: 'empresa-com-outra-lane',
          imported: 0,
        })
      }
    } catch (err) {
      // processarJobPortal nunca deveria lançar; se lançar, libera o job.
      base.errors.push(
        `job:${job.id}:${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
      )
      try {
        jobRepo.release(deps.db, job.id, {
          status: 'pendente',
          nextRetryAt: new Date(nowMs + 60 * 60_000).toISOString(),
          lastError: 'falha inesperada no worker',
        })
      } catch {
        /* ignore */
      }
    }
  }

  if (base.processed > 0 || recovered > 0 || base.errors.length > 0) {
    deps.broadcast?.(IPC.events.dfeProgress, {
      stage: base.errors.length > 0 ? 'error' : 'completed',
      message: `Fila do portal: ${base.processed} processado(s) · ${recovered} recuperado(s)${base.errors.length ? ` · ${base.errors.length} erro(s)` : ''}.`,
    })
  }
  return { ...base, recovered }
}

let activeStop: (() => Promise<void>) | null = null

/** Liga o worker (tick periódico + single-flight + parada limpa). */
export function startDfePortalWorker(deps: DfePortalWorkerDeps): () => Promise<void> {
  if (activeStop) void activeStop()
  const tickMs = deps.tickMs ?? 2 * 60_000
  const bootDelayMs = deps.bootDelayMs ?? 45_000
  let stopped = false
  let inFlight: Promise<DfePortalTickResult> | null = null
  let interval: ReturnType<typeof setInterval> | null = null
  let bootTimer: ReturnType<typeof setTimeout> | null = null

  const run = (): Promise<DfePortalTickResult> => {
    if (inFlight) return inFlight
    inFlight = runDfePortalTick({ ...deps, shouldStop: () => stopped }).finally(() => {
      inFlight = null
    })
    return inFlight
  }

  bootTimer = setTimeout(() => {
    void run()
    interval = setInterval(() => void run(), tickMs)
    interval.unref?.()
  }, bootDelayMs)
  bootTimer.unref?.()

  const stop = async () => {
    stopped = true
    if (bootTimer) clearTimeout(bootTimer)
    if (interval) clearInterval(interval)
    bootTimer = null
    interval = null
    if (inFlight) {
      try {
        await inFlight
      } catch {
        /* encerramento nunca lança */
      }
    }
    if (activeStop === stop) activeStop = null
  }
  activeStop = stop
  return stop
}
