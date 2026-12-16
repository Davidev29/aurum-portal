import type { AppDatabase } from '../db/database'
import * as jobsRepo from './repositories/dfe-portal-jobs'
import * as scansRepo from './repositories/dfe-portal-scans'

/**
 * Varredura de chaves no SIGA (SEFAZ-CE) alimentando a fila do portal.
 *
 * A SESSÃO do SIGA é fornecida por quem chama (SessionManager/Electron): este
 * módulo é puro e testável, com cursor durável por empresa. A fonte de chaves
 * é injetada de propósito: o endpoint interno da SPA do SIGA é não documentado
 * e SÓ deve ser ligado depois de calibrado numa sessão real (falha fechada
 * enquanto `listarChaves` não existir).
 */

export interface SigaKeysPage {
  chaves: string[]
  /** Cursor opaco da próxima página (null = terminou). */
  cursor: string | null
}

export interface SigaScanDeps {
  db: AppDatabase
  /** Ausente = fonte ainda não calibrada: scan registra erro e não enfileira. */
  listarChaves?: (input: {
    companyId: string
    cnpj: string
    cursor: string | null
  }) => Promise<SigaKeysPage | null>
  now?: () => number
  maxPerTick?: number
  scanIntervalMs?: number
  maxKeysPerScan?: number
}

export interface SigaScanTickResult {
  ranAt: string
  skipped?: string
  companies: number
  enqueued: number
  errors: string[]
}

const DEFAULT_INTERVAL_MS = 6 * 60 * 60_000
const MAX_KEYS_PER_SCAN = 500

export async function runSigaScanTick(deps: SigaScanDeps): Promise<SigaScanTickResult> {
  const nowMs = deps.now?.() ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const result: SigaScanTickResult = {
    ranAt: nowIso,
    companies: 0,
    enqueued: 0,
    errors: [],
  }
  if (!deps.listarChaves) {
    return { ...result, skipped: 'fonte-de-chaves-do-siga-nao-calibrada' }
  }
  const interval = deps.scanIntervalMs ?? DEFAULT_INTERVAL_MS
  const maxKeys = Math.max(1, Math.min(deps.maxKeysPerScan ?? MAX_KEYS_PER_SCAN, MAX_KEYS_PER_SCAN))
  const due = scansRepo.listDue(deps.db, nowIso, Math.max(1, deps.maxPerTick ?? 3))

  for (const scan of due) {
    if (!scan.cnpj) {
      scansRepo.markError(deps.db, scan.companyId, 'empresa sem CNPJ', nowIso)
      continue
    }
    scansRepo.markRunning(deps.db, scan.companyId)
    result.companies++
    try {
      const page = await deps.listarChaves({
        companyId: scan.companyId,
        cnpj: scan.cnpj,
        cursor: scan.cursor,
      })
      if (!page) {
        scansRepo.markError(
          deps.db,
          scan.companyId,
          'fonte de chaves do SIGA não calibrada',
          new Date(nowMs + interval).toISOString(),
        )
        continue
      }
      let enqueued = 0
      for (const chave of page.chaves.slice(0, maxKeys)) {
        if (!/^\d{44}$/.test(chave)) continue
        const { inserted } = jobsRepo.enqueue(deps.db, {
          companyId: scan.companyId,
          cnpj: scan.cnpj,
          chaveAcesso: chave,
          origem: 'siga',
        })
        if (inserted) enqueued++
      }
      result.enqueued += enqueued
      scansRepo.markDone(deps.db, scan.companyId, {
        cursor: page.cursor,
        nextScanAt: new Date(nowMs + interval).toISOString(),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      result.errors.push(`${scan.companyId}:${message}`.slice(0, 200))
      scansRepo.markError(
        deps.db,
        scan.companyId,
        message.slice(0, 300),
        new Date(nowMs + interval).toISOString(),
      )
    }
  }
  return result
}
