import { executarTick, type DespachanteDeps, type TickResumo } from './despachante'

/**
 * Worker do orquestrador: tick periódico, single-flight e parada limpa.
 *
 * A decisão de o que rodar é do ledger; este worker só garante que o
 * despachante seja executado um por vez enquanto o cofre está destravado e o
 * módulo ligado. Cofre bloqueado é precondição: pula sem consumir tentativa.
 */

export interface OrquestradorWorkerDeps extends DespachanteDeps {
  getSettings: () => { dfeModuleEnabled?: boolean }
  isVaultUnlocked: () => boolean
  tickMs?: number
  bootDelayMs?: number
  shouldStop?: () => boolean
}

export type OrquestradorTickResultado = TickResumo | { skipped: string; ranAt: string }

export async function runOrquestradorTick(
  deps: OrquestradorWorkerDeps,
): Promise<OrquestradorTickResultado> {
  const ranAt = deps.agora().toISOString()
  if (deps.getSettings().dfeModuleEnabled === false) return { skipped: 'desativado', ranAt }
  if (!deps.isVaultUnlocked()) return { skipped: 'cofre-bloqueado', ranAt }
  return executarTick(deps)
}

let activeStop: (() => Promise<void>) | null = null

export function startOrquestradorWorker(deps: OrquestradorWorkerDeps): () => Promise<void> {
  if (activeStop) void activeStop()
  const tickMs = deps.tickMs ?? 60_000
  const bootDelayMs = deps.bootDelayMs ?? 30_000
  let parado = false
  let emVoo: Promise<OrquestradorTickResultado> | null = null
  let interval: ReturnType<typeof setInterval> | null = null
  let bootTimer: ReturnType<typeof setTimeout> | null = null

  const run = (): Promise<OrquestradorTickResultado> => {
    if (emVoo) return emVoo
    emVoo = runOrquestradorTick({ ...deps, shouldStop: () => parado }).finally(() => {
      emVoo = null
    })
    return emVoo
  }

  bootTimer = setTimeout(() => {
    void run()
    interval = setInterval(() => void run(), tickMs)
    interval.unref?.()
  }, bootDelayMs)
  bootTimer.unref?.()

  const stop = async () => {
    parado = true
    if (bootTimer) clearTimeout(bootTimer)
    if (interval) clearInterval(interval)
    bootTimer = null
    interval = null
    if (emVoo) {
      try {
        await emVoo
      } catch {
        /* encerramento nunca lança */
      }
    }
    if (activeStop === stop) activeStop = null
  }
  activeStop = stop
  return stop
}
