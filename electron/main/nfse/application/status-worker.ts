import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { normalizePortalError } from '@shared/nfse-emissao'
import { appendAuditEvent } from '../../db/repositories/audit'
import {
  listForStatusCheck,
  markVerified,
  addEvent,
  nextEventSeq,
  markRejected,
} from '../../db/repositories/nfse-notes'
import { listCertificatesForClient } from '../../db/repositories/certificates'
import {
  createGateway,
  resolveRealTransportFetch,
  type SefinAmbiente,
} from '../infrastructure/sefin-adapter'

export interface NfseStatusWorkerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  broadcast?: (channel: string, payload?: unknown) => void
  intervalMs?: number
  ambiente?: SefinAmbiente
  /**
   * Fiação do transporte real (Fase 2, opcional). O polling é multi-cliente e
   * hoje não resolve certificado por nota — sem `certificateId` o worker segue
   * simulado (GAP F0+2; ver runbook). Quando informado + flag ligada, usa mTLS.
   */
  vault?: unknown
  certificateId?: string | null
  /**
   * Atraso do primeiro ciclo (ms) para não disputar o boot com a interface.
   * Default: 0 (primeiro ciclo imediato, como antes).
   */
  bootDelayMs?: number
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
      // Transporte real quando a flag está ligada E há certificado resolvido;
      // default (sem fiação) = simulado explícito, idêntico ao atual.
      const ambienteEfetivo = deps.ambiente ?? 'homologacao'
      // Trava dupla de produção (Fase 5, sem go-live): polling em `producao`
      // exige AMBAS as flags; rollback = desligar qualquer uma (fail-closed
      // silencioso, sem I/O — o ciclo seguinte tenta de novo).
      if (
        ambienteEfetivo === 'producao' &&
        (deps.getSettings().nfseRealTransportEnabled !== true ||
          deps.getSettings().nfseProductionEnabled !== true)
      ) {
        return
      }
      const gatewayCache = new Map<string, ReturnType<typeof createGateway>>()
      function gatewayForCert(certId: string | null): ReturnType<typeof createGateway> {
        const key = certId ?? '__simulado__'
        const cached = gatewayCache.get(key)
        if (cached) return cached
        const gw = createGateway(
          ambienteEfetivo,
          resolveRealTransportFetch({
            db: deps.db,
            vault: deps.vault ?? null,
            certificateId: certId,
            realTransportEnabled: deps.getSettings().nfseRealTransportEnabled === true,
          }),
        )
        gatewayCache.set(key, gw)
        return gw
      }
      let updated = 0
      for (const note of notes) {
        if (!note.chaveAcesso) continue
        // Resolve certificado por nota (cliente -> certificado válido), com
        // fallback para o certificado global informado nas deps (compat).
        let certId = deps.certificateId ?? null
        if (!certId) {
          try {
            const certs = listCertificatesForClient(deps.db, note.clientId)
            const valid = certs.find((c) => c.status !== 'expired') ?? certs[0]
            certId = valid?.id ?? null
          } catch {
            certId = null
          }
        }
        const gateway = gatewayForCert(certId)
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
          const rawObj =
            typeof response.raw === 'object' && response.raw !== null
              ? (response.raw as Record<string, unknown>)
              : {}
          const situacao = String(rawObj.status ?? rawObj.situacao ?? '').toLowerCase()
          const erro = normalizePortalError({
            codigo: response.codigo ?? rawObj.codigo ?? `HTTP_${response.status}`,
            mensagem: response.mensagem ?? rawObj.xMotivo ?? 'Nota rejeitada pelo portal',
            campo: rawObj.campo,
          })
          const isRejected =
            situacao === 'rejeitada' ||
            situacao === 'rejected' ||
            response.status === 400 ||
            response.status === 422
          const next = isRejected
            ? 'rejeitada'
            : situacao === 'cancelada' || situacao === 'canceled'
              ? 'cancelada'
              : situacao === 'autorizada' || situacao === 'authorized' || response.status === 200
                ? 'autorizada'
                : (note.situacao ?? 'processando')
          if (next === 'rejeitada') {
            markRejected(deps.db, note.id, erro as unknown as Record<string, unknown>)
            addEvent(
              deps.db,
              note.id,
              'rejeicao',
              nextEventSeq(deps.db, note.id, 'rejeicao'),
              erro as unknown as Record<string, unknown>,
            )
            appendAuditEvent(deps.db, {
              type: 'nfse.rejected',
              entity: 'nfse_note',
              entityId: note.id,
              metadata: { codigo: erro.codigo, campo: erro.campo, clientId: note.clientId },
            })
            updated += 1
            continue
          }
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
  const bootDelayMs = Math.max(0, deps.bootDelayMs ?? 0)
  const bootTimer =
    bootDelayMs > 0
      ? setTimeout(() => {
          void tick()
        }, bootDelayMs)
      : null
  if (bootDelayMs === 0) void tick()
  return () => {
    stopped = true
    clearInterval(timer)
    if (bootTimer) clearTimeout(bootTimer)
  }
}
