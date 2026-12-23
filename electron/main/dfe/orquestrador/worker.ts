import { executarTick, type DespachanteDeps, type TickResumo } from './despachante'
import { reconciliarNoBoot, type ReconciliacaoResumo } from './reconciliacao-boot'

/**
 * Worker do orquestrador: tick periódico, single-flight e parada limpa.
 *
 * A decisão de o que rodar é do ledger; este worker só garante que o
 * despachante seja executado um por vez enquanto o cofre está destravado e o
 * módulo ligado. Cofre bloqueado é precondição: pula sem consumir tentativa.
 *
 * No início de cada worker (boot/resume) a reconciliação do ledger contra as
 * filas roda UMA vez, de forma idempotente. Ela não é um especialista: é
 * função chamável, para o boot nunca depender de a política escolhê-la.
 */

export interface OrquestradorWorkerDeps extends DespachanteDeps {
  getSettings: () => { dfeModuleEnabled?: boolean }
  isVaultUnlocked: () => boolean
  tickMs?: number
  bootDelayMs?: number
  shouldStop?: () => boolean
  /** Desliga a reconciliação de boot (default: ligada). */
  reconciliarNoInicio?: boolean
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

/**
 * Reconciliação de boot/resume, idempotente. Pula (sem escrever) quando o
 * módulo está desligado ou o cofre está bloqueado; o wiring do chamador não
 * precisa saber disso.
 */
export async function runOrquestradorBoot(
  deps: OrquestradorWorkerDeps,
): Promise<ReconciliacaoResumo | null> {
  if (deps.getSettings().dfeModuleEnabled === false) return null
  if (!deps.isVaultUnlocked()) return null
  const reconciliar = deps.reconciliarBoot ?? reconciliarNoBoot
  const resultado = reconciliar(deps.db, deps.agora().toISOString())
  return {
    casosAnalisados: resultado.casosAnalisados ?? 0,
    divergencias: resultado.divergencias,
    corrigidas: resultado.corrigidas,
    estacionadas: resultado.estacionadas,
  }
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
  const parada = new AbortController()
  const sinalAborto = deps.sinalAborto
    ? AbortSignal.any([deps.sinalAborto, parada.signal])
    : parada.signal

  const run = (): Promise<OrquestradorTickResultado> => {
    if (emVoo) return emVoo
    emVoo = runOrquestradorTick({
      ...deps,
      sinalAborto,
      shouldStop: () => parado,
    }).finally(() => {
      emVoo = null
    })
    return emVoo
  }

  bootTimer = setTimeout(() => {
    void (async () => {
      if (deps.reconciliarNoInicio !== false) {
        try {
          await runOrquestradorBoot(deps)
        } catch (erro) {
          // O boot não engole a falha: audita e segue para o tick.
          deps.audit?.('dfe.orquestrador.boot.reconciliacao', 'dfe_coleta_casos', null, {
            erro: erro instanceof Error ? erro.message : String(erro),
          })
        }
      }
      if (parado) return
      void run()
      interval = setInterval(() => void run(), tickMs)
      interval.unref?.()
    })()
  }, bootDelayMs)
  bootTimer.unref?.()

  const stop = async () => {
    parado = true
    parada.abort(new Error('worker-parado'))
    if (bootTimer) clearTimeout(bootTimer)
    if (interval) clearInterval(interval)
    bootTimer = null
    interval = null
    if (emVoo) {
      try {
        await emVoo
      } catch (erro) {
        // Encerramento nunca lança; o erro do tick em voo vai para a auditoria.
        deps.audit?.('dfe.orquestrador.worker.erro', 'orquestrador', null, {
          erro: erro instanceof Error ? erro.message : String(erro),
        })
      }
    }
    if (activeStop === stop) activeStop = null
  }
  activeStop = stop
  return stop
}
