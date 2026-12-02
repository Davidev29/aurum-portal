import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { appendAuditEvent } from '../../db/repositories/audit'
import { listForStatusCheck, markVerified, addEvent } from '../../db/repositories/nfse-notes'
import { createGateway } from '../infrastructure/sefin-adapter'

export interface NfseStatusWorkerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  broadcast?: (channel: string, payload?: unknown) => void
  intervalMs?: number
}

const DEFAULT_INTERVAL_MS = 45_000

/**
 * Worker de consulta de status em tempo real.
 *
 * - single-flight: nunca roda duas varreduras concorrentes;
 * - fail-closed: exige módulo ligado + cofre desbloqueado;
 * - no máximo 50 notas por ciclo, priorizando as nunca verificadas;
 * - atualiza `nfse_notes.situacao` e registra evento quando muda;
 * - não loga chave de acesso/PII: apenas contadores e id interno.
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
      const gateway = createGateway()
      let updated = 0
      for (const note of notes) {
        if (!note.chaveAcesso) continue
        try {
          const response = await gateway.consultarStatus(note.chaveAcesso)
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
            addEvent(deps.db, note.id, next === 'cancelada' ? '101101' : 'status', 1, {
              status: next,
            })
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
          // falha de rede/portal não interrompe o ciclo; a próxima varredura tenta novamente.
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
