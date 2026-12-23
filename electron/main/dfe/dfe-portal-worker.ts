import { IPC } from '../../../shared/contracts'
import { withCompanyLease } from './dfe-company-lease'
import {
  processarJobPortal,
  PORTAL_LEASE_MS,
  type DfePortalDownloadDeps,
  type DfePortalJobOutcome,
} from './dfe-portal-download'
import * as jobRepo from './repositories/dfe-portal-jobs'
import * as chaveJobRepo from './repositories/dfe-chave-jobs'
import {
  runChaveRecoveryTick,
  backfillPortalJobsToChaves,
  backfillDocumentosResumoToChaves,
  reaperDocumentosColetandoSemJob,
  type DfeChaveRecoveryResult,
  type ReaperDocumentosResultado,
} from './dfe-chave-recovery'
import { runDfeStatusTick, type DfeStatusRunnerResult } from './dfe-status-runner'
import type { MandatoRuntime } from './dfe-saida-status'
import {
  reconciliarVinculoXml,
  type ReconciliacaoVinculoResultado,
} from './dfe-vinculo-reconciliacao'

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
  /**
   * Lanes aditivas no mesmo worker serial (mesmo certificado, nunca em
   * paralelo): fila de NF-e por chave e verificação de status. Desligadas por
   * padrão para não mudar o comportamento de testes/chamadores existentes.
   */
  enableChaveRecovery?: boolean
  maxChavesPerTick?: number
  enableStatusCheck?: boolean
  maxStatusPerTick?: number
  /**
   * Processa a fila do portal NF-e-CE (captcha). Default true; a decisão de
   * 18/dez/2026 é manter a saída só por SIGA + SVRS, então o app passa false.
   * Os jobs antigos continuam no banco e são migrados para `dfe_chave_jobs`.
   */
  enablePortalCe?: boolean
  /**
   * Mandato em runtime (pausa global/por empresa e modo efetivo), compartilhado
   * com as lanes de chave e status. Empresa bloqueada não é reivindicada.
   */
  mandato?: MandatoRuntime
}

export interface DfePortalTickResult {
  ranAt: string
  skipped?: string
  processed: number
  recovered: number
  /** Jobs antigos estacionados como requer-humano (portal desligado). */
  estacionados: number
  /** Jobs adiados (15 min) por pausa global/empresa ou mandato ilegível. */
  pausadas: number
  /** Jobs pulados por modo `on`/`off` (linha intocada: dono é outro). */
  bloqueadasPorModo: number
  outcomes: DfePortalJobOutcome[]
  errors: string[]
  /** Resumo da lane de recuperação por chave (quando habilitada). */
  chaves?: DfeChaveRecoveryResult
  /** Reaper de documentos COLETANDO sem job (retomada ou estacionamento). */
  documentos?: ReaperDocumentosResultado
  /** Resumo da lane de verificação de status (quando habilitada). */
  status?: DfeStatusRunnerResult
  /** Reparo de vínculo documento × arquivo já baixado. */
  vinculo?: ReconciliacaoVinculoResultado
  /** Jobs legados do portal aposentados por já estarem na fila de chaves. */
  legadoAposentado?: number
}

export async function runDfePortalTick(deps: DfePortalWorkerDeps): Promise<DfePortalTickResult> {
  const nowMs = deps.now?.() ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const base: DfePortalTickResult = {
    ranAt: nowIso,
    processed: 0,
    recovered: 0,
    estacionados: 0,
    pausadas: 0,
    bloqueadasPorModo: 0,
    outcomes: [],
    errors: [],
  }
  const settings = deps.getSettings()
  if (settings.dfeModuleEnabled === false) return { ...base, skipped: 'desativado' }
  if (!deps.isVaultUnlocked()) return { ...base, skipped: 'cofre-bloqueado' }

  let recovered = 0
  let estacionados = 0
  try {
    recovered = jobRepo.recoverStale(deps.db, nowIso)
    // Fila por chave presa em `consultando` (queda durante a consulta) é
    // recuperada mesmo com a lane legada desligada: retoma ou estaciona com
    // motivo no teto, nunca fica no limbo.
    recovered += chaveJobRepo.resetStaleConsultando(
      deps.db,
      // 30 min: uma consulta SIGA longa não pode ser dada como morta; queda
      // real fica parada muito mais tempo que isso.
      new Date(nowMs - 30 * 60_000).toISOString(),
    )
    if (deps.enablePortalCe === false) {
      // Lane do portal desligada: jobs antigos sem saída automática não podem
      // ficar "pendentes" para sempre sem motivo nem prazo.
      estacionados = jobRepo.estacionarSemPortal(
        deps.db,
        nowIso,
        'portal CE desativado (captcha): requer decisão humana ou rota por chave',
        100,
      )
    }
  } catch (err) {
    base.errors.push(`recover:${err instanceof Error ? err.message : String(err)}`.slice(0, 200))
  }

  let jobs
  try {
    jobs =
      deps.enablePortalCe === false
        ? []
        : jobRepo.listDue(deps.db, nowIso, Math.max(1, Math.min(deps.maxPerTick ?? 10, 50)))
  } catch (err) {
    base.errors.push(`list:${err instanceof Error ? err.message : String(err)}`.slice(0, 200))
    return { ...base, recovered }
  }

  for (const job of jobs) {
    if (deps.shouldStop?.()) break
    // Mandato: a empresa não é reivindicada. Pausa adia o job 15 min sem
    // tentativa, sem lease e sem portal; modo `on`/`off` só pula (o job é do
    // orquestrador ou está desligado, não se mexe nele).
    const estado = deps.mandato?.estado(job.companyId)
    if (estado?.pausada) {
      try {
        jobRepo.release(deps.db, job.id, {
          status: job.status,
          nextRetryAt: deps.mandato!.recheckEm(nowMs),
        })
      } catch {
        /* adiamento nunca derruba o tick */
      }
      base.pausadas += 1
      continue
    }
    if (estado && estado.modo !== 'shadow') {
      base.bloqueadasPorModo += 1
      continue
    }
    try {
      // Lease por empresa: SIGA e portal nunca usam o mesmo A1 juntos.
      const outcome = await withCompanyLease(deps.db, job.companyId, async () => {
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

  // ---------------------------------------------------------------------
  // Lanes aditivas no mesmo worker serial: a fila de NF-e por chave e a
  // verificação de status usam o MESMO certificado do portal, então rodam
  // depois (nunca em paralelo) e compartilham o breaker anti-656.
  // ---------------------------------------------------------------------
  let chaves: DfeChaveRecoveryResult | undefined
  let documentos: ReaperDocumentosResultado | undefined
  if (!deps.shouldStop?.() && deps.enableChaveRecovery) {
    try {
      // Migra aos poucos o limbo do portal (captcha) para o caminho DF-e.
      backfillPortalJobsToChaves(deps.db, 50)
      // Aposenta o legado já migrado: a fila durável de chaves é a única dona
      // dessas linhas (a lane do portal está desligada).
      base.legadoAposentado = jobRepo.aposentarMigradosParaChaves(deps.db, 500).aposentados
      // Devolve à fila documentos próprios presos com apenas resumo no acervo.
      backfillDocumentosResumoToChaves(deps.db, 50)
      // Nenhum documento fica "Em coleta" sem job: retoma ou estaciona com motivo.
      documentos = reaperDocumentosColetandoSemJob(deps.db, nowIso, 20)
      chaves = await runChaveRecoveryTick({
        db: deps.db,
        getSettings: deps.getSettings,
        isVaultUnlocked: deps.isVaultUnlocked,
        vault: deps.vault,
        broadcast: deps.broadcast,
        audit: deps.audit,
        rootPath: settings.filesRoot?.path,
        maxPerRun: deps.maxChavesPerTick ?? 5,
        pacingMs: 1_500,
        now: deps.now,
        mandato: deps.mandato,
      })
    } catch (err) {
      base.errors.push(`chaves:${err instanceof Error ? err.message : String(err)}`.slice(0, 200))
    }
  }

  let vinculo: ReconciliacaoVinculoResultado | undefined
  if (!deps.shouldStop?.() && deps.enableChaveRecovery) {
    try {
      vinculo = await reconciliarVinculoXml(deps.db, settings.filesRoot?.path, 20)
    } catch {
      /* reparo de vínculo nunca derruba o tick */
    }
  }

  let status: DfeStatusRunnerResult | undefined
  if (!deps.shouldStop?.() && deps.enableStatusCheck) {
    try {
      status = await runDfeStatusTick({
        db: deps.db,
        getSettings: deps.getSettings,
        isVaultUnlocked: deps.isVaultUnlocked,
        vault: deps.vault,
        now: deps.now,
        maxPerTick: deps.maxStatusPerTick ?? 20,
        rootPath: settings.filesRoot?.path,
        mandato: deps.mandato,
      })
    } catch (err) {
      base.errors.push(`status:${err instanceof Error ? err.message : String(err)}`.slice(0, 200))
    }
  }

  if (
    base.processed > 0 ||
    recovered > 0 ||
    estacionados > 0 ||
    base.pausadas > 0 ||
    base.errors.length > 0
  ) {
    deps.broadcast?.(IPC.events.dfeProgress, {
      stage: base.errors.length > 0 ? 'error' : 'completed',
      message: `Fila do portal: ${base.processed} processado(s) · ${recovered} recuperado(s) · ${base.pausadas} adiado(s) pelo mandato${base.errors.length ? ` · ${base.errors.length} erro(s)` : ''}.`,
    })
  }
  return { ...base, recovered, estacionados, chaves, documentos, status, vinculo }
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
