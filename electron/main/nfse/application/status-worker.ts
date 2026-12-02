import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { appendAuditEvent } from '../../db/repositories/audit'
import {
  listForStatusCheck,
  markVerified,
  addEvent,
  nextEventSeq,
} from '../../db/repositories/nfse-notes'
import { createGateway, type SefinAmbiente } from '../infrastructure/sefin-adapter'

export interface NfseStatusWorkerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  broadcast?: (channel: string, payload?: unknown) => void
  intervalMs?: number
  ambiente?: SefinAmbiente
}

const DEFAULT_INTERVAL_MS = 45_000

/**
 * Worker de consulta de status (idempotente, single-flight).
 * - Usa códigos do Anexo II (101101 cancelamento, emit para emissão); nunca tipo 'status'.
 * - seq = max+1 por (noteId,tipo), sem UNIQUE violation.
 * - Gateway com ambiente explícito; falhas de rede não interrompem o ciclo.
 */
export function startNfseStatusWorker(deps: NfseStatusWorkerDeps): () => void {
  let stopped = false
  let running = false
  const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS

  const tick = async () => {
    if (stopped || running) return
    if (deps.getSettings().nfseModuleEnabled !== true) return
    if (!deps.isVaultUnlocked()) return
    running = true
    try {
      const notes = listForStatusCheck(deps.db, 50)
      if (notes.length === 0) return
      const gateway = createGateway(deps.ambiente ?? 'homologacao')
      let updated = 0
      for (const note of notes) {
        if (!note.chaveAcesso) continue
        if (
          note.chaveAcesso.startsWith('SIM-') ||
          note.chaveAcesso.startsWith('MOCK-') ||
          note.chaveAcesso.startsWith('IMPORT-')
        ) {
          continue
        }
        try {
          const response = await gateway.consultarStatus(note.chaveAcesso)
          if (response.status === 429) continue // throttle: tenta no próximo ciclo
          const situacao =
            typeof response.raw === 'object' && response.raw !== null
              ? String((response.raw as Record<string, unknown>).status ?? '').toLowerCase()
              : ''
          const next =
            situacao === 'cancelada' || situacao === 'canceled'
              ? 'cancelada'
              : situacao === 'autorizada' || situacao === 'authorized' || response.status === 200
                ? 'autorizada'
                : (note.situacao ?? 'processando')
          if (next !== note.situacao) {
            markVerified(deps.db, note.id, next, situacao || null)
            const tipo = next === 'cancelada' ? '101101' : 'emit'
            addEvent(deps.db, note.id, tipo, nextEventSeq(deps.db, note.id, tipo), { status: next })
            appendAuditEvent(deps.db, {
              type: 'nfse.status_updated',
              entity: 'nfse_note',
              entityId: note.id,
              metadata: { situacao: next, clientId: note.clientId },
            })
            updated += 1
          } else {
            markVerified(deps.db, note.id, next, situacao || note.situacaoEvento)
          }
        } catch {
          // falha de rede/portal não interrompe o ciclo
        }
      }
      if (updated > 0) deps.broadcast?.('nfse:changed', { updated })
    } finally {
      running = false
    }
  }

  const timer = setInterval(() => void tick(), intervalMs)
  void tick()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
