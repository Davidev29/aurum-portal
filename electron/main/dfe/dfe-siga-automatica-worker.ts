import type { AppDatabase } from '../db/database'
import { runSigaAutomaticoTick } from './dfe-siga-automatica'
import type { SigaXlsxFonte } from './dfe-siga-coleta'
import { createSigaSessaoFonte, type SigaSessaoManager } from './dfe-siga-sessao-fonte'
import { listDfeLinkedCertificateCandidates } from './dfe-transport'

/**
 * Worker da coleta automática de chaves de saída (SAÍDA/EMISSOR) do SIGA.
 *
 * Roda em background (tick periódico, sem UI): por empresa elegível
 * (PJ ativa, UF=CE, e-CNPJ vinculado), executa a coleta via `fonte` injetável
 * e marca os documentos como COLETANDO/DENEGADO conforme a situação.
 *
 * A fonte padrão usa a sessão invisível do app (SessionManager): sem sessões
 * nem fonte injetada, o tick não faz nada (fail-closed).
 */

export interface DfeSigaAutomaticaWorkerDeps {
  db: AppDatabase
  getSettings: () => { dfeModuleEnabled: boolean }
  isVaultUnlocked: () => boolean
  /** Fonte SIGA; ausente = derivada de `sessions` ou não calibrada. */
  fonte?: SigaXlsxFonte
  /** Gerenciador de sessões Electron (fonte SIGA invisível). */
  sessions?: SigaSessaoManager
  tickMs?: number
  bootDelayMs?: number
  shouldStop?: () => boolean
}

let activeStop: (() => Promise<void>) | null = null

export function startDfeSigaAutomatico(deps: DfeSigaAutomaticaWorkerDeps): () => Promise<void> {
  if (activeStop) void activeStop()
  const tickMs = deps.tickMs ?? 6 * 60 * 60_000
  const bootDelayMs = deps.bootDelayMs ?? 60_000
  let inFlight: Promise<unknown> | null = null
  let interval: ReturnType<typeof setInterval> | null = null
  let bootTimer: ReturnType<typeof setTimeout> | null = null

  const fonte: SigaXlsxFonte | undefined =
    deps.fonte ??
    (deps.sessions
      ? createSigaSessaoFonte({
          sessions: deps.sessions,
          resolveCertificateId: (companyId) =>
            listDfeLinkedCertificateCandidates(deps.db, companyId)[0]?.id ?? null,
        })
      : undefined)

  const run = (): Promise<unknown> => {
    if (inFlight) return inFlight
    inFlight = Promise.resolve()
      .then(async () => {
        const settings = deps.getSettings()
        if (settings.dfeModuleEnabled === false) return 'desativado'
        if (!deps.isVaultUnlocked()) return 'cofre-bloqueado'
        return runSigaAutomaticoTick({ db: deps.db, fonte })
      })
      .catch((err: unknown) => {
        // Falha por tick não derruba o loop.
        return `erro:${err instanceof Error ? err.message : String(err)}`
      })
      .finally(() => {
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
  }

  activeStop = stop
  return stop
}
