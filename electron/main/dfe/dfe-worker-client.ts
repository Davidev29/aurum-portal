import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { logger } from '../logger'
import type {
  DfeRenderPdfItemResult,
  DfeRenderPdfJobItem,
  DfeVerifyItemResult,
  DfeVerifyJobItem,
  DfeWorkerBatchMode,
  DfeWorkerMessage,
} from './dfe-worker-protocol'

/**
 * Executor injetável da fase local do sweep DF-e + pool real de
 * `worker_threads`. O sweep (`dfe-integrity-worker.ts`) depende apenas
 * desta interface — testes injetam fakes/inline; produção usa o pool.
 *
 * O pool é supervisionado: spawn lazy (só na primeira chamada), timeout por
 * lote com `terminate()`, respawn e reexecução 1× de crash/timeout, e
 * degradação para o chamador lançar (o sweep cai para o inline e loga
 * `dfe.worker_pool.fallback`). Nunca recebe segredos/banco — só DTOs/caminhos.
 */
export interface DfeVerifyExecutor {
  verifyBatch(
    items: DfeVerifyJobItem[],
    opts: { isStopped: () => boolean },
  ): Promise<DfeVerifyItemResult[]>
  renderPdfs?(
    items: DfeRenderPdfJobItem[],
    opts: { isStopped: () => boolean },
  ): Promise<DfeRenderPdfItemResult[]>
  /** `true` após `stop()` iniciado — o chamador trata como cancelamento, não como falha a repetir em fallback. */
  isStopping?(): boolean
  stop(): Promise<void>
}

/** Superfície mínima de `Worker` (permite fakes determinísticos em testes). */
export interface DfeWorkerLike {
  postMessage(value: unknown): void
  terminate(): Promise<unknown>
  on(event: string, listener: (...args: unknown[]) => void): void
  removeListener?(event: string, listener: (...args: unknown[]) => void): void
}

export type DfeVerifyWorkerFactory = (workerPath: string) => DfeWorkerLike

export interface DfeVerifyPoolOptions {
  /** Tamanho explícito (1–4). Default: `clamp(cpus-1, 1, 4)` / env. */
  size?: number
  /** Override de `AURUMBIT_DFE_WORKERS` (`0` desliga). */
  env?: NodeJS.ProcessEnv
  workerPath?: string
  workerFactory?: DfeVerifyWorkerFactory
  /** Timeout por lote (default 120 s, como o worker de assinatura PDF). */
  timeoutMs?: number
}

export const DFE_WORKER_BATCH_TIMEOUT_MS = 120_000
const SHUTDOWN_GRACE_MS = 500
const CANCEL_POLL_MS = 50
const CANCEL_GRACE_MS = 1_000

function clampPoolSize(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(1, Math.min(4, Math.floor(value)))
}

/**
 * Resolve o tamanho do pool: env `AURUMBIT_DFE_WORKERS` manda
 * (`0` = desligado, negativo/ inválido tratado como desligado/clamp);
 * sem env, `clamp(cpus - 1, 1, 4)`.
 */
export function resolveDfeWorkerPoolSize(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AURUMBIT_DFE_WORKERS
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number.parseInt(raw.trim(), 10)
    if (Number.isNaN(parsed) || parsed <= 0) return 0
    return clampPoolSize(parsed)
  }
  return clampPoolSize(os.cpus().length - 1)
}

function defaultWorkerPath(): string {
  return path.join(__dirname, 'dfe-verify-worker.cjs')
}

function isCancelledError(error: unknown): boolean {
  return error instanceof Error && error.message === 'cancelled'
}

interface PoolSlot {
  worker: DfeWorkerLike | null
  dead: boolean
  queue: Promise<void>
}

export class DfeVerifyWorkerPool implements DfeVerifyExecutor {
  private readonly slots: PoolSlot[]
  private readonly timeoutMs: number
  private readonly workerPath: string
  private readonly workerFactory: DfeVerifyWorkerFactory
  private stopping = false
  private stopPromise: Promise<void> | null = null

  constructor(options: DfeVerifyPoolOptions = {}) {
    const size =
      options.size !== undefined
        ? options.size <= 0
          ? 0
          : clampPoolSize(options.size)
        : resolveDfeWorkerPoolSize(options.env ?? process.env)
    this.timeoutMs =
      options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DFE_WORKER_BATCH_TIMEOUT_MS
    this.workerPath = options.workerPath ?? defaultWorkerPath()
    this.workerFactory =
      options.workerFactory ??
      ((workerPath: string) => new Worker(workerPath) as unknown as DfeWorkerLike)
    this.slots = Array.from({ length: size }, () => ({
      worker: null,
      dead: true,
      queue: Promise.resolve(),
    }))
  }

  get size(): number {
    return this.slots.length
  }

  isStopping(): boolean {
    return this.stopping
  }

  async verifyBatch(
    items: DfeVerifyJobItem[],
    opts: { isStopped: () => boolean },
  ): Promise<DfeVerifyItemResult[]> {
    const results = await this.runBatches('verify', items, opts)
    return results as DfeVerifyItemResult[]
  }

  async renderPdfs(
    items: DfeRenderPdfJobItem[],
    opts: { isStopped: () => boolean },
  ): Promise<DfeRenderPdfItemResult[]> {
    const results = await this.runBatches('render-pdf', items, opts)
    return results as DfeRenderPdfItemResult[]
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise
    this.stopping = true
    this.stopPromise = (async () => {
      await Promise.all(
        this.slots.map(async (slot) => {
          const worker = slot.worker
          if (!worker) return
          slot.worker = null
          slot.dead = true
          try {
            worker.postMessage({ type: 'shutdown' })
          } catch {
            /* canal fechado */
          }
          await Promise.race([
            this.waitForExit(worker),
            new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, SHUTDOWN_GRACE_MS)
              timer.unref?.()
            }),
          ])
          try {
            await worker.terminate()
          } catch {
            /* já encerrado */
          }
        }),
      )
    })()
    return this.stopPromise
  }

  private waitForExit(worker: DfeWorkerLike): Promise<void> {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      try {
        worker.on('exit', finish)
      } catch {
        finish()
      }
    })
  }

  private async runBatches<TItem extends { id: string }, TResult extends { id: string }>(
    mode: DfeWorkerBatchMode,
    items: TItem[],
    opts: { isStopped: () => boolean },
  ): Promise<TResult[]> {
    if (this.slots.length === 0) {
      throw new Error('Pool de workers DF-e desabilitado (AURUMBIT_DFE_WORKERS=0)')
    }
    if (this.stopping) throw new Error('Pool de workers DF-e encerrado')
    if (items.length === 0) return []
    if (opts.isStopped()) throw new Error('cancelled')

    const workerCount = Math.min(this.slots.length, items.length)
    const chunkSize = Math.ceil(items.length / workerCount)
    const slices: TItem[][] = []
    for (let i = 0; i < items.length; i += chunkSize) {
      slices.push(items.slice(i, i + chunkSize))
    }

    const sliceResults = await Promise.all(
      slices.map((slice, index) => {
        const slot = this.slots[index % this.slots.length]!
        return this.enqueueOnSlot(slot, () => this.runBatchWithRetry(slot, mode, slice, opts))
      }),
    )
    const flat = sliceResults.flat() as TResult[]
    if (flat.length !== items.length) {
      throw new Error('Resultados do pool DF-e em quantidade inesperada')
    }
    return flat
  }

  private enqueueOnSlot<T>(slot: PoolSlot, task: () => Promise<T>): Promise<T> {
    const run = slot.queue.then(task, task)
    slot.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private ensureWorker(slot: PoolSlot): DfeWorkerLike {
    if (slot.worker && !slot.dead) return slot.worker
    const worker = this.workerFactory(this.workerPath)
    slot.worker = worker
    slot.dead = false
    const markDead = () => {
      slot.dead = true
      if (slot.worker === worker) slot.worker = null
    }
    worker.on('exit', markDead)
    worker.on('error', markDead)
    return worker
  }

  private async terminateWorker(slot: PoolSlot, worker: DfeWorkerLike): Promise<void> {
    if (slot.worker === worker) slot.worker = null
    slot.dead = true
    try {
      await worker.terminate()
    } catch {
      /* já encerrado */
    }
  }

  private async runBatchWithRetry<TItem extends { id: string }, TResult extends { id: string }>(
    slot: PoolSlot,
    mode: DfeWorkerBatchMode,
    items: TItem[],
    opts: { isStopped: () => boolean },
  ): Promise<TResult[]> {
    let lastError: Error | null = null
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (this.stopping) throw new Error('Pool de workers DF-e encerrado')
      if (opts.isStopped()) throw new Error('cancelled')
      let worker: DfeWorkerLike
      try {
        worker = this.ensureWorker(slot)
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        logger.warn('dfe.worker_pool.spawn_failed', {
          message: lastError.message.slice(0, 300),
        })
        continue
      }
      try {
        return await this.runBatchOnce<TResult>(worker, mode, items, opts)
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        await this.terminateWorker(slot, worker)
        if (this.stopping || isCancelledError(lastError) || opts.isStopped()) {
          throw lastError
        }
        if (attempt === 0) {
          logger.warn('dfe.worker_pool.retry', {
            mode,
            message: lastError.message.slice(0, 300),
          })
        }
      }
    }
    throw lastError ?? new Error('Lote DF-e falhou no pool de workers')
  }

  private runBatchOnce<TResult extends { id: string }>(
    worker: DfeWorkerLike,
    mode: DfeWorkerBatchMode,
    items: Array<{ id: string }>,
    opts: { isStopped: () => boolean },
  ): Promise<TResult[]> {
    const batchId = `dfe-${randomUUID()}`
    return new Promise<TResult[]>((resolve, reject) => {
      let settled = false
      let cancelTimer: ReturnType<typeof setTimeout> | null = null

      const cleanup = () => {
        clearTimeout(timer)
        if (pollTimer) clearInterval(pollTimer)
        if (cancelTimer) clearTimeout(cancelTimer)
        worker.removeListener?.('message', onMessage as never)
        worker.removeListener?.('error', onError as never)
        worker.removeListener?.('exit', onExit as never)
      }
      const fail = (error: Error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const succeed = (results: TResult[]) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(results)
      }

      const onMessage = (...args: unknown[]) => {
        const msg = args[0] as DfeWorkerMessage | undefined
        if (!msg || typeof msg !== 'object') return
        if ('batchId' in msg && msg.batchId !== batchId) return
        if (msg.type === 'progress' || msg.type === 'pong') return
        if (msg.type === 'error') {
          fail(new Error(msg.message || 'Erro no worker DF-e'))
          return
        }
        if (msg.type === 'result') {
          if (msg.mode && msg.mode !== mode) {
            fail(new Error('Modo de resultado inesperado no worker DF-e'))
            return
          }
          const results = msg.results as unknown as TResult[]
          if (!Array.isArray(results) || results.length !== items.length) {
            fail(new Error('Quantidade de resultados inesperada no worker DF-e'))
            return
          }
          // Não basta a quantidade: cada resultado precisa ser objeto com
          // id pertencente ao lote enviado (protege contra respostas
          // adulteradas/trocadas entre lotes do mesmo worker).
          const expectedIds = new Set(items.map((item) => item.id))
          const idsValid =
            results.every(
              (r) =>
                !!r &&
                typeof r === 'object' &&
                typeof (r as { id?: unknown }).id === 'string' &&
                expectedIds.has((r as { id: string }).id),
            ) && new Set(results.map((r) => r.id)).size === results.length
          if (!idsValid) {
            fail(new Error('Resultados do worker DF-e com ids inesperados'))
            return
          }
          succeed(results)
        }
      }
      const onError = (...args: unknown[]) => {
        const raw = args[0]
        fail(
          raw instanceof Error
            ? raw
            : new Error(raw ? String(raw).slice(0, 300) : 'Erro no worker DF-e'),
        )
      }
      const onExit = (...args: unknown[]) => {
        const code = args[0]
        fail(new Error(`Worker DF-e encerrou inesperadamente (codigo ${String(code)})`))
      }

      const timer = setTimeout(() => {
        fail(new Error(`Tempo esgotado no lote DF-e em segundo plano (${this.timeoutMs}ms)`))
      }, this.timeoutMs)
      timer.unref?.()

      const pollTimer = setInterval(() => {
        if (settled || (!opts.isStopped() && !this.stopping)) return
        try {
          worker.postMessage({ type: 'cancel', batchId })
        } catch {
          /* canal fechado */
        }
        if (!cancelTimer) {
          cancelTimer = setTimeout(() => {
            fail(new Error('cancelled'))
          }, CANCEL_GRACE_MS)
          cancelTimer.unref?.()
        }
      }, CANCEL_POLL_MS)
      pollTimer.unref?.()

      worker.on('message', onMessage)
      worker.on('error', onError)
      worker.on('exit', onExit)
      try {
        worker.postMessage({ type: 'batch', batchId, mode, items })
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }
}

/** Cria o pool real (lazy: nenhum worker nasce até a primeira chamada). */

export function createDfeVerifyPool(options: DfeVerifyPoolOptions = {}): DfeVerifyExecutor {
  return new DfeVerifyWorkerPool(options)
}
