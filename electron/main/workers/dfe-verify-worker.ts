import { parentPort } from 'node:worker_threads'
import {
  renderDfePdfLocally,
  verifyDfeItemLocally,
  type DfeRenderPdfItemResult,
  type DfeVerifyItemResult,
  type DfeWorkerMainMessage,
} from '../dfe/dfe-worker-protocol'

/**
 * Entry do worker de verificação DF-e (Fase 2). Loop de mensagens por lote:
 * processa itens sequencialmente (a thread é o isolamento), respeita
 * `cancel` entre itens e nunca lança sem responder — erro por item já volta
 * como resultado com erro no processor compartilhado; erro de lote volta
 * como mensagem `error` com o `batchId`.
 *
 * Sem segredos: só caminhos absolutos já resolvidos pelo main e DTOs.
 */

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1000)
}

export function startDfeVerifyWorkerLoop(): void {
  if (!parentPort) return

  let activeBatchId: string | null = null
  let cancelActive = false
  const cancelledBatchIds = new Set<string>()

  parentPort.on('message', (raw: unknown) => {
    void (async () => {
      const msg = raw as DfeWorkerMainMessage
      try {
        if (!msg || typeof msg !== 'object') return

        if (msg.type === 'ping') {
          parentPort?.postMessage({ type: 'pong', batchId: msg.batchId })
          return
        }

        if (msg.type === 'shutdown') {
          if (activeBatchId) {
            // Termina o lote em curso entre itens; o cliente ainda faz
            // `terminate()` após o timeout curto de shutdown.
            cancelActive = true
            cancelledBatchIds.add(activeBatchId)
          } else {
            process.exit(0)
          }
          return
        }

        if (msg.type === 'cancel') {
          cancelledBatchIds.add(msg.batchId)
          if (msg.batchId === activeBatchId) cancelActive = true
          return
        }

        if (msg.type === 'batch') {
          // Validação de entrada: o worker nunca confia no formato da
          // mensagem além do contrato — lote sem batchId/itens válidos é
          // ignorado sem derrubar o loop.
          if (typeof msg.batchId !== 'string' || msg.batchId.length === 0) return
          if (!Array.isArray(msg.items)) return
          if (msg.mode !== undefined && msg.mode !== 'verify' && msg.mode !== 'render-pdf') return
          const batchId = msg.batchId
          if (activeBatchId) {
            parentPort?.postMessage({
              type: 'error',
              batchId,
              message: 'Worker ocupado com outro lote',
            })
            return
          }
          activeBatchId = batchId
          cancelActive = cancelledBatchIds.has(batchId)
          try {
            const items = (msg.items ?? []).filter(
              (candidate: unknown): candidate is { id: string } =>
                !!candidate &&
                typeof candidate === 'object' &&
                typeof (candidate as { id?: unknown }).id === 'string',
            )
            const mode = msg.mode ?? 'verify'
            const verifyResults: DfeVerifyItemResult[] = []
            const renderResults: DfeRenderPdfItemResult[] = []
            for (let i = 0; i < items.length; i += 1) {
              if (cancelActive || cancelledBatchIds.has(batchId)) break
              const item = items[i] as never
              if (mode === 'render-pdf') {
                renderResults.push(await renderDfePdfLocally(item))
              } else {
                verifyResults.push(await verifyDfeItemLocally(item))
              }
              parentPort?.postMessage({
                type: 'progress',
                batchId,
                done: i + 1,
                total: items.length,
              })
            }
            if (cancelActive || cancelledBatchIds.has(batchId)) {
              parentPort?.postMessage({
                type: 'error',
                batchId,
                message: 'cancelled',
              })
              return
            }
            if (mode === 'render-pdf') {
              parentPort?.postMessage({
                type: 'result',
                batchId,
                mode: 'render-pdf',
                results: renderResults,
              })
            } else {
              parentPort?.postMessage({
                type: 'result',
                batchId,
                mode: 'verify',
                results: verifyResults,
              })
            }
          } catch (error) {
            parentPort?.postMessage({
              type: 'error',
              batchId,
              message: messageOf(error),
            })
          } finally {
            if (activeBatchId === batchId) activeBatchId = null
            cancelActive = false
            cancelledBatchIds.delete(batchId)
          }
          return
        }
      } catch (error) {
        // Última linha: um lote nunca derruba o worker em silêncio.
        try {
          const batchId =
            raw && typeof raw === 'object' && 'batchId' in raw
              ? String((raw as { batchId?: unknown }).batchId ?? '')
              : ''
          parentPort?.postMessage({ type: 'error', batchId, message: messageOf(error) })
        } catch {
          /* canal fechado: nada a fazer */
        }
      }
    })()
  })
}

startDfeVerifyWorkerLoop()
