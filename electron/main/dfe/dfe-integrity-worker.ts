import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { IPC } from '../../../shared/contracts'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { clients, dfeDocuments, dfeNsuControl, type DfeDocumentRow } from '../db/schema'
import { appendAuditEvent } from '../db/repositories/audit'
import { listCertificatesForClient } from '../db/repositories/certificates'
import { logger } from '../logger'
import {
  emitenteCnpjFromChave,
  numeroFromChave,
  parseProcNFe,
  parseResNFe,
  serieFromChave,
} from './dfe-parser'
import { isCompleteDfeXml, saveRawXml } from './dfe-storage'
import { syncCompany } from './dfe-sync'
import { processarCiencia } from './dfe-manifestacao-job'
import { resolveDfeTransport } from './dfe-transport'
import * as nsuRepo from './repositories/dfe-nsu-control'

/** Intervalo padrão entre varreduras locais do Worker Bot (60s). */
export const DEFAULT_DFE_WORKER_INTERVAL_MS = 60_000

/**
 * Cooldown mínimo obrigatório por CNPJ entre consultas automáticas à SEFAZ
 * (60 minutos conforme NT 2014.002 para evitar cStat 656 Consumo Indevido).
 */
export const SEFAZ_MIN_POLL_COOLDOWN_MS = 60 * 60 * 1000

/**
 * TTL máximo de um lock `status === 'running'` em `dfe_nsu_control` (10 minutos).
 * Passado esse prazo sem atualização, o lock é considerado órfão e restaurado para `'idle'`.
 */
export const ORPHAN_LOCK_TTL_MS = 10 * 60 * 1000

const EXTENDED_DFE_COLUMNS = [
  'cfop',
  'destinatario_cnpj',
  'destinatario_nome',
  'tomador_cnpj',
  'tomador_nome',
  'numero',
  'serie',
] as const

export interface DfeIntegrityWorkerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  broadcast?: (channel: string, payload?: unknown) => void
  vault?: unknown
  rootPath?: string
  intervalMs?: number
  sefazCooldownMs?: number
  orphanLockTtlMs?: number
  ambiente?: 'producao' | 'homologacao'
  now?: () => number
  resolveTransport?: (
    companyId: string,
  ) => { fetchImpl: typeof fetch; certificateId?: string } | undefined
  /** Se false, executa apenas os reparos locais sem consultar a SEFAZ. Default: true */
  enableAutoSync?: boolean
  /** Se false, não dispara manifestação automática de ciência 210210. Default: true */
  enableAutoCiencia?: boolean
}

export interface DfeIntegritySweepResult {
  ok: boolean
  ranAt: string
  executedAt: string
  durationMs: number
  orphanLocksHealed: number
  expiredBackoffsCleared: number
  documentsChecked: number
  checkedCount: number
  verifiedXmlCount: number
  xmlRepaired: number
  metadataBackfilled: number
  cienciaManifested: number
  cienciaTriggeredCount: number
  companiesSynced: number
  companiesSkippedCooldown: number
  throttledCompanies: number
  documentsCollected: number
  eventsCollected: number
  repairedCount: number
  totalRepairs: number
  message: string
  errors: string[]
}

export interface DfeWorkerStatus {
  active: boolean
  running: boolean
  state: 'idle' | 'running' | 'monitoring' | 'throttled'
  lastSweepAt: string | null
  nextSweepAt: string | null
  intervalMs: number
  sefazCooldownMs: number
  sweepCount: number
  totalDocuments: number
  documentsChecked: number
  checkedCount: number
  verifiedXmlCount: number
  xmlRepaired: number
  metadataBackfilled: number
  orphanLocksHealed: number
  expiredBackoffsCleared: number
  cienciaManifested: number
  pendingCienciaCount: number
  companiesSynced: number
  companiesSkippedCooldown: number
  throttledCompanies: number
  documentsCollected: number
  repairedCount: number
  totalRepairs: number
  anti656Protected: boolean
  lastMessage: string | null
  summaryText: string
  lastSweepResult: DfeIntegritySweepResult | null
}

interface WorkerRuntimeState {
  active: boolean
  running: boolean
  lastSweepAt: string | null
  nextSweepAt: string | null
  intervalMs: number
  sefazCooldownMs: number
  sweepCount: number
  totalDocuments: number
  documentsChecked: number
  verifiedXmlCount: number
  xmlRepaired: number
  metadataBackfilled: number
  orphanLocksHealed: number
  expiredBackoffsCleared: number
  cienciaManifested: number
  pendingCienciaCount: number
  companiesSynced: number
  companiesSkippedCooldown: number
  documentsCollected: number
  totalRepairs: number
  lastSweepResult: DfeIntegritySweepResult | null
  deps: DfeIntegrityWorkerDeps | null
  stopFn: (() => void) | null
}

const runtimeState: WorkerRuntimeState = {
  active: false,
  running: false,
  lastSweepAt: null,
  nextSweepAt: null,
  intervalMs: DEFAULT_DFE_WORKER_INTERVAL_MS,
  sefazCooldownMs: SEFAZ_MIN_POLL_COOLDOWN_MS,
  sweepCount: 0,
  totalDocuments: 0,
  documentsChecked: 0,
  verifiedXmlCount: 0,
  xmlRepaired: 0,
  metadataBackfilled: 0,
  orphanLocksHealed: 0,
  expiredBackoffsCleared: 0,
  cienciaManifested: 0,
  pendingCienciaCount: 0,
  companiesSynced: 0,
  companiesSkippedCooldown: 0,
  documentsCollected: 0,
  totalRepairs: 0,
  lastSweepResult: null,
  deps: null,
  stopFn: null,
}

let sweepInFlightPromise: Promise<DfeIntegritySweepResult> | null = null

function onlyDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

function escapeXml(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function pickStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/**
 * Garante idempotentemente que as colunas estendidas de metadados existam em `dfe_documents`.
 */
export function ensureDfeMetadataColumns(db: AppDatabase): Set<string> {
  const existing = new Set<string>()
  try {
    const cols = db.all<{ name: string }>(sql.raw('PRAGMA table_info(dfe_documents)'))
    for (const c of cols) {
      if (c?.name) existing.add(c.name)
    }
    for (const col of EXTENDED_DFE_COLUMNS) {
      if (!existing.has(col)) {
        try {
          db.run(sql.raw(`ALTER TABLE dfe_documents ADD COLUMN ${col} TEXT`))
          existing.add(col)
        } catch {
          existing.add(col)
        }
      }
    }
  } catch {
    // Tabela pode não existir em banco parcialmente inicializado
  }
  return existing
}

/**
 * Reconstrói um XML canônico `<resNFe>...</resNFe>` a partir de `rawResumoJson`
 * e/ou das colunas persistidas no banco quando o arquivo no disco está ausente ou corrompido.
 */
export function buildCanonicalResNFeXml(doc: {
  chaveAcesso: string
  emitenteCnpj?: string | null
  emitenteNome?: string | null
  valorTotal?: string | null
  dataEmissao?: string | null
  status?: string | null
  rawResumoJson?: string | null
}): string {
  let rawObj: Record<string, unknown> | null = null
  if (doc.rawResumoJson) {
    const trimmed = doc.rawResumoJson.trim()
    if (trimmed.startsWith('<') && (parseProcNFe(trimmed) || parseResNFe(trimmed))) {
      return trimmed
    }
    try {
      rawObj = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      rawObj = null
    }
  }

  const chNFe =
    pickStr(rawObj?.chNFe) ??
    pickStr(rawObj?.chaveAcesso) ??
    doc.chaveAcesso
  const cnpj =
    pickStr(rawObj?.cnpj) ??
    pickStr(rawObj?.CNPJ) ??
    pickStr(rawObj?.emitenteCnpj) ??
    doc.emitenteCnpj ??
    emitenteCnpjFromChave(chNFe)
  const xNome =
    pickStr(rawObj?.xNome) ??
    pickStr(rawObj?.emitenteNome) ??
    doc.emitenteNome ??
    'EMITENTE NAO IDENTIFICADO'
  const dhEmi =
    pickStr(rawObj?.dhEmi) ??
    pickStr(rawObj?.dEmi) ??
    pickStr(rawObj?.dataEmissao) ??
    doc.dataEmissao ??
    new Date().toISOString()
  const vNF =
    pickStr(rawObj?.vNF) ??
    pickStr(rawObj?.valorTotal) ??
    doc.valorTotal ??
    '0.00'
  const tpNF = pickStr(rawObj?.tpNF) ?? '1'
  const cSit =
    pickStr(rawObj?.cSitNFe) ??
    pickStr(rawObj?.cSit) ??
    (doc.status === 'CANCELADO' ? '3' : '1')

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">',
    `  <chNFe>${escapeXml(chNFe)}</chNFe>`,
    cnpj ? `  <CNPJ>${escapeXml(onlyDigits(cnpj) || cnpj)}</CNPJ>` : null,
    xNome ? `  <xNome>${escapeXml(xNome)}</xNome>` : null,
    dhEmi ? `  <dhEmi>${escapeXml(dhEmi)}</dhEmi>` : null,
    `  <tpNF>${escapeXml(tpNF)}</tpNF>`,
    vNF ? `  <vNF>${escapeXml(vNF)}</vNF>` : null,
    `  <cSitNFe>${escapeXml(cSit)}</cSitNFe>`,
    '</resNFe>',
  ].filter((line): line is string => Boolean(line))

  return lines.join('\n')
}

function resolveValidCompanyTransport(
  db: AppDatabase,
  vault: unknown,
  companyId: string,
  nowMs: number,
): { fetchImpl: typeof fetch; certificateId: string } | undefined {
  try {
    const certs = listCertificatesForClient(db, companyId)
    const hasValidCert = (certs ?? []).some((c) => {
      if (!c?.id) return false
      if (c.status === 'expired') return false
      if (c.validTo) {
        const expMs = Date.parse(c.validTo)
        if (Number.isFinite(expMs) && expMs <= nowMs) return false
      }
      return true
    })
    if (!hasValidCert) return undefined
  } catch {
    return undefined
  }
  return resolveDfeTransport(db, vault, companyId)
}

function buildSummaryText(state: WorkerRuntimeState): string {
  if (!state.active) {
    return `Bot Inativo · ${state.documentsChecked} notas verificadas · ${state.totalRepairs} reparos automáticos`
  }
  const nextLabel = state.nextSweepAt
    ? `Próxima ronda às ${state.nextSweepAt.slice(11, 19)}`
    : 'Próxima ronda agendada'
  return `Bot Ativo · ${state.documentsChecked} notas verificadas · ${state.totalRepairs} reparos automáticos · ${nextLabel}`
}

function emptySweepResult(nowMs: number, message = 'Varredura ignorada'): DfeIntegritySweepResult {
  const iso = new Date(nowMs).toISOString()
  return {
    ok: true,
    ranAt: iso,
    executedAt: iso,
    durationMs: 0,
    orphanLocksHealed: 0,
    expiredBackoffsCleared: 0,
    documentsChecked: 0,
    checkedCount: 0,
    verifiedXmlCount: 0,
    xmlRepaired: 0,
    metadataBackfilled: 0,
    cienciaManifested: 0,
    cienciaTriggeredCount: 0,
    companiesSynced: 0,
    companiesSkippedCooldown: 0,
    throttledCompanies: 0,
    documentsCollected: 0,
    eventsCollected: 0,
    repairedCount: 0,
    totalRepairs: 0,
    message,
    errors: [],
  }
}

/**
 * Executa uma ronda completa e idempotente do Worker Bot de Coleta e Integridade DF-e:
 * 1. Destrava locks `running` órfãos (> 10 min) em `dfe_nsu_control`.
 * 2. Limpa status `backoff` expirados (`backoff_until <= now`) em `dfe_nsu_control`.
 * 3. Executa coleta automática nativa por CNPJ com proteção anti-656 (cooldown mínimo de 60 min).
 * 4. Verifica integridade física + hash SHA-256 de todos os XMLs em `dfe_documents` e autorrepara ausentes/corrompidos.
 * 5. Faz backfill inteligente de metadados (`cfop`, `destinatario_cnpj`, `destinatario_nome`, `tomador_cnpj`, `tomador_nome`, `numero`, `serie`).
 * 6. Dispara manifestação automática de Ciência da Operação (`210210`) para notas em `RESUMO`.
 */
export async function runDfeIntegritySweep(
  deps: DfeIntegrityWorkerDeps,
  isStopped: () => boolean = () => false,
): Promise<DfeIntegritySweepResult> {
  const nowFn = deps.now ?? (() => Date.now())
  const startedMs = nowFn()

  if (isStopped()) {
    return emptySweepResult(startedMs, 'Worker encerrado')
  }

  const settings = deps.getSettings()
  if (settings.dfeModuleEnabled === false) {
    return emptySweepResult(startedMs, 'Módulo DF-e desativado')
  }
  if (!deps.isVaultUnlocked()) {
    return emptySweepResult(startedMs, 'Cofre bloqueado')
  }

  if (sweepInFlightPromise) {
    return sweepInFlightPromise
  }

  const execute = async (): Promise<DfeIntegritySweepResult> => {
    runtimeState.running = true
    const db = deps.db
    const sefazCooldownMs = deps.sefazCooldownMs ?? SEFAZ_MIN_POLL_COOLDOWN_MS
    const orphanLockTtlMs = deps.orphanLockTtlMs ?? ORPHAN_LOCK_TTL_MS
    const ambiente = deps.ambiente ?? 'homologacao'
    const rootPath =
      deps.rootPath ??
      settings.filesRoot?.path ??
      path.join(os.homedir(), 'AurumBit', 'dfe-storage')

    let orphanLocksHealed = 0
    let expiredBackoffsCleared = 0
    let documentsChecked = 0
    let verifiedXmlCount = 0
    let xmlRepaired = 0
    let metadataBackfilled = 0
    let cienciaManifested = 0
    let companiesSynced = 0
    let companiesSkippedCooldown = 0
    let documentsCollected = 0
    let eventsCollected = 0
    const errors: string[] = []

    try {
      ensureDfeMetadataColumns(db)

      // -----------------------------------------------------------------------
      // 1A & 1B. Auto-Healing de `dfe_nsu_control` (locks órfãos e backoffs)
      // -----------------------------------------------------------------------
      const currentMs = nowFn()
      const currentIso = new Date(currentMs).toISOString()
      const nsuRows = db.select().from(dfeNsuControl).all()

      for (const nsuRow of nsuRows) {
        if (isStopped()) break

        if (nsuRow.status === 'running') {
          const updatedMs = Date.parse(nsuRow.updatedAt)
          if (!Number.isFinite(updatedMs) || currentMs - updatedMs >= orphanLockTtlMs) {
            db.update(dfeNsuControl)
              .set({
                status: 'idle',
                lastError: 'Lock orfao destravado automaticamente pelo worker',
                updatedAt: currentIso,
              })
              .where(
                and(
                  eq(dfeNsuControl.companyId, nsuRow.companyId),
                  eq(dfeNsuControl.cnpj, nsuRow.cnpj),
                ),
              )
              .run()
            orphanLocksHealed += 1
            logger.warn('dfe.worker.orphan_lock_healed', {
              companyId: nsuRow.companyId,
              staleUpdatedAt: nsuRow.updatedAt,
            })
            try {
              appendAuditEvent(db, {
                type: 'dfe.worker.orphan_lock_healed',
                entity: 'dfe_nsu_control',
                entityId: nsuRow.companyId,
                metadata: {
                  companyId: nsuRow.companyId,
                  previousUpdatedAt: nsuRow.updatedAt,
                  healedAt: currentIso,
                },
              })
            } catch {
              // Auditoria não bloqueia autorreparo
            }
          }
        } else if (nsuRow.status === 'backoff') {
          const backoffUntilMs = nsuRow.backoffUntil ? Date.parse(nsuRow.backoffUntil) : 0
          if (!nsuRow.backoffUntil || !Number.isFinite(backoffUntilMs) || backoffUntilMs <= currentMs) {
            db.update(dfeNsuControl)
              .set({
                status: 'idle',
                backoffUntil: null,
                updatedAt: currentIso,
              })
              .where(
                and(
                  eq(dfeNsuControl.companyId, nsuRow.companyId),
                  eq(dfeNsuControl.cnpj, nsuRow.cnpj),
                ),
              )
              .run()
            expiredBackoffsCleared += 1
          }
        }
      }

      // Mapa de empresas cadastradas para enriquecimento e coleta
      const clientRows = db.select().from(clients).all()
      const companyMap = new Map<
        string,
        { id: string; name: string; document: string; type: string; status: string }
      >()
      for (const c of clientRows) {
        companyMap.set(c.id, {
          id: c.id,
          name: c.name,
          document: c.document,
          type: c.type,
          status: c.status,
        })
      }

      // -----------------------------------------------------------------------
      // 1F. Coleta Automática Nativa com Throttling SEFAZ (anti-656: 60 min)
      // -----------------------------------------------------------------------
      if (deps.enableAutoSync !== false && !isStopped()) {
        const activePjCompanies = clientRows.filter(
          (c) =>
            c.status === 'active' &&
            c.type === 'PJ' &&
            onlyDigits(c.document).length === 14,
        )

        for (const company of activePjCompanies) {
          if (isStopped()) break
          const cnpj = onlyDigits(company.document)
          const transport = deps.resolveTransport
            ? deps.resolveTransport(company.id)
            : resolveValidCompanyTransport(db, deps.vault, company.id, nowFn())
          if (!transport) continue

          const ctrl = nsuRepo.get(db, company.id, cnpj)
          const pollNowMs = nowFn()

          if (ctrl) {
            if (ctrl.status === 'running') {
              continue
            }
            const backoffMs = ctrl.backoffUntil ? Date.parse(ctrl.backoffUntil) : 0
            if (ctrl.backoffUntil && Number.isFinite(backoffMs) && backoffMs > pollNowMs) {
              companiesSkippedCooldown += 1
              continue
            }
            const lastSyncMs = ctrl.lastSyncAt ? Date.parse(ctrl.lastSyncAt) : 0
            if (ctrl.lastSyncAt && Number.isFinite(lastSyncMs) && pollNowMs - lastSyncMs < sefazCooldownMs) {
              companiesSkippedCooldown += 1
              continue
            }
            if (ctrl.lastError && ctrl.lastError.includes('656')) {
              const errUpdatedMs = Date.parse(ctrl.updatedAt)
              if (Number.isFinite(errUpdatedMs) && pollNowMs - errUpdatedMs < sefazCooldownMs) {
                companiesSkippedCooldown += 1
                continue
              }
            }
          }

          try {
            deps.broadcast?.(IPC.events.dfeProgress, {
              stage: 'fetching',
              companyId: company.id,
              companyName: company.name,
              cnpj,
              message: `Worker Bot: consultando distribuição DF-e para ${company.name}...`,
            })

            const syncRes = await syncCompany(
              db,
              company.id,
              cnpj,
              ambiente,
              transport.fetchImpl,
              rootPath,
              { now: () => nowFn() },
            )

            if (isStopped()) break

            if (syncRes.cStat === '656') {
              // Reforça cooldown mínimo de 60 minutos em caso de cStat 656
              const cooldownUntilIso = new Date(nowFn() + sefazCooldownMs).toISOString()
              nsuRepo.upsert(db, company.id, cnpj, {
                status: 'backoff',
                lastError: '656 consumo indevido',
                lastSyncAt: new Date(nowFn()).toISOString(),
                backoffUntil: cooldownUntilIso,
              })
              companiesSkippedCooldown += 1
            } else if (!syncRes.erro) {
              companiesSynced += 1
              documentsCollected += syncRes.qtdDocumentos
              eventsCollected += syncRes.qtdEventos
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            errors.push(`sync:${company.id}:${msg.slice(0, 160)}`)
          }
        }
      }

      // -----------------------------------------------------------------------
      // 1C & 1D. Verificação de Integridade de XML no Disco + Autorreparo + Backfill
      // -----------------------------------------------------------------------
      if (!isStopped()) {
        const docRows = db.select().from(dfeDocuments).all()

        for (const row of docRows) {
          if (isStopped()) break
          documentsChecked += 1

          const canonicalRelPath = path.join('dfe', row.companyId, `${row.chaveAcesso}.xml`)
          const targetRelPath = row.xmlPath || canonicalRelPath
          const fullPath = path.isAbsolute(targetRelPath)
            ? targetRelPath
            : path.join(rootPath, targetRelPath)

          let diskXml: string | null = null
          try {
            diskXml = await fs.readFile(fullPath, 'utf8')
          } catch {
            // Tenta caminho canônico caso xmlPath estivesse apontando para outro local
            const fallbackFull = path.join(rootPath, canonicalRelPath)
            if (fallbackFull !== fullPath) {
              try {
                diskXml = await fs.readFile(fallbackFull, 'utf8')
              } catch {
                diskXml = null
              }
            }
          }

          let diskHash =
            diskXml !== null && diskXml.trim().length > 0
              ? createHash('sha256').update(diskXml).digest('hex')
              : null

          const isParseableXml =
            diskXml !== null &&
            diskXml.trim().length > 0 &&
            Boolean(parseProcNFe(diskXml) || parseResNFe(diskXml))

          const hashMatches = !row.xmlHash || (diskHash !== null && diskHash === row.xmlHash)
          const isXmlIntact = diskXml !== null && isParseableXml && hashMatches

          let currentXmlPath = row.xmlPath
          let currentXmlHash = row.xmlHash
          let repairedThisDoc = false

          if (!isXmlIntact) {
            try {
              const reconstructedXml = buildCanonicalResNFeXml(row)
              // Se existir um arquivo corrompido no destino, remove antes de saveRawXml
              // pois saveRawXml preserva arquivos existentes não-vazios.
              const canonicalFull = path.join(rootPath, canonicalRelPath)
              await fs.unlink(fullPath).catch(() => undefined)
              if (canonicalFull !== fullPath) {
                await fs.unlink(canonicalFull).catch(() => undefined)
              }

              const stored = await saveRawXml(
                rootPath,
                row.companyId,
                row.chaveAcesso,
                reconstructedXml,
              )
              diskXml = reconstructedXml
              diskHash = stored.hash
              currentXmlPath = stored.relativePath
              currentXmlHash = stored.hash
              repairedThisDoc = true
              xmlRepaired += 1
              verifiedXmlCount += 1

              try {
                appendAuditEvent(db, {
                  type: 'dfe.worker.xml_repaired',
                  entity: 'dfe_document',
                  entityId: row.id,
                  metadata: {
                    companyId: row.companyId,
                    xmlHash: stored.hash,
                    reason: diskXml === null ? 'missing_on_disk' : 'hash_mismatch_or_corrupted',
                  },
                })
              } catch {
                // Auditoria não bloqueia autorreparo
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              errors.push(`xml-repair:${row.id}:${msg.slice(0, 160)}`)
            }
          } else {
            verifiedXmlCount += 1
            if (!currentXmlPath) currentXmlPath = canonicalRelPath
            if (!currentXmlHash && diskHash) currentXmlHash = diskHash
          }

          // -------------------------------------------------------------------
          // 1D. Backfill Inteligente de Metadados (CFOP, Destinatário, Tomador, Número, Série)
          // -------------------------------------------------------------------
          const company = companyMap.get(row.companyId)
          const needsMetadataBackfill =
            !row.cfop ||
            !row.destinatarioCnpj ||
            !row.destinatarioNome ||
            !row.tomadorCnpj ||
            !row.tomadorNome ||
            !row.numero ||
            !row.serie ||
            !row.emitenteCnpj ||
            !row.emitenteNome ||
            !row.valorTotal ||
            !row.dataEmissao

          let nextEmitenteCnpj = row.emitenteCnpj
          let nextEmitenteNome = row.emitenteNome
          let nextDestinatarioCnpj = row.destinatarioCnpj
          let nextDestinatarioNome = row.destinatarioNome
          let nextTomadorCnpj = row.tomadorCnpj
          let nextTomadorNome = row.tomadorNome
          let nextCfop = row.cfop
          let nextNumero = row.numero
          let nextSerie = row.serie
          let nextValorTotal = row.valorTotal
          let nextDataEmissao = row.dataEmissao
          let nextStatus = row.status

          if (needsMetadataBackfill || repairedThisDoc) {
            const parsed =
              diskXml
                ? (isCompleteDfeXml(diskXml) ? parseProcNFe(diskXml) : parseResNFe(diskXml)) ??
                  parseProcNFe(diskXml) ??
                  parseResNFe(diskXml)
                : null

            let rawObj: Record<string, unknown> | null = null
            if (row.rawResumoJson) {
              try {
                rawObj = JSON.parse(row.rawResumoJson) as Record<string, unknown>
              } catch {
                rawObj = null
              }
            }

            nextEmitenteCnpj =
              nextEmitenteCnpj ||
              parsed?.emitenteCnpj ||
              pickStr(rawObj?.cnpj) ||
              emitenteCnpjFromChave(row.chaveAcesso)
            nextEmitenteNome =
              nextEmitenteNome ||
              parsed?.emitenteNome ||
              pickStr(rawObj?.xNome)
            nextDestinatarioCnpj =
              nextDestinatarioCnpj ||
              parsed?.destinatarioCnpj ||
              pickStr(rawObj?.destinatarioCnpj)
            nextDestinatarioNome =
              nextDestinatarioNome ||
              parsed?.destinatarioNome ||
              pickStr(rawObj?.destinatarioNome)
            nextTomadorCnpj =
              nextTomadorCnpj ||
              parsed?.tomadorCnpj ||
              pickStr(rawObj?.tomadorCnpj)
            nextTomadorNome =
              nextTomadorNome ||
              parsed?.tomadorNome ||
              pickStr(rawObj?.tomadorNome)
            nextCfop =
              nextCfop ||
              parsed?.cfop ||
              pickStr(rawObj?.cfop) ||
              pickStr(rawObj?.CFOP)
            nextNumero =
              nextNumero ||
              parsed?.numero ||
              pickStr(rawObj?.numero) ||
              numeroFromChave(row.chaveAcesso)
            nextSerie =
              nextSerie ||
              parsed?.serie ||
              pickStr(rawObj?.serie) ||
              serieFromChave(row.chaveAcesso)
            nextValorTotal =
              nextValorTotal ||
              parsed?.valorTotal ||
              pickStr(rawObj?.vNF)
            nextDataEmissao =
              nextDataEmissao ||
              parsed?.dataEmissao ||
              pickStr(rawObj?.dhEmi)

            if (diskXml && isCompleteDfeXml(diskXml) && (nextStatus === 'RESUMO' || nextStatus === 'AGUARDANDO_CIENCIA')) {
              nextStatus = parsed?.status ?? 'COMPLETO'
            }

            // Se o destinatário ainda estiver vazio em uma nota de entrada
            // (onde emitenteCnpj !== client.document), preenche com os dados do cliente.
            if (company) {
              const clientDocDigits = onlyDigits(company.document)
              const emitDigits = onlyDigits(nextEmitenteCnpj)
              const isIncomingNote = Boolean(
                clientDocDigits && (!emitDigits || emitDigits !== clientDocDigits),
              )
              if (isIncomingNote) {
                if (!nextDestinatarioCnpj) {
                  nextDestinatarioCnpj = clientDocDigits || company.document
                }
                if (!nextDestinatarioNome) {
                  nextDestinatarioNome = company.name
                }
              } else if (
                clientDocDigits &&
                onlyDigits(nextDestinatarioCnpj) === clientDocDigits &&
                !nextDestinatarioNome
              ) {
                nextDestinatarioNome = company.name
              }
            }

            if (!nextTomadorCnpj && nextDestinatarioCnpj) {
              nextTomadorCnpj = nextDestinatarioCnpj
            }
            if (!nextTomadorNome && nextDestinatarioNome) {
              nextTomadorNome = nextDestinatarioNome
            }
          }

          const metadataChanged =
            nextEmitenteCnpj !== row.emitenteCnpj ||
            nextEmitenteNome !== row.emitenteNome ||
            nextDestinatarioCnpj !== row.destinatarioCnpj ||
            nextDestinatarioNome !== row.destinatarioNome ||
            nextTomadorCnpj !== row.tomadorCnpj ||
            nextTomadorNome !== row.tomadorNome ||
            nextCfop !== row.cfop ||
            nextNumero !== row.numero ||
            nextSerie !== row.serie ||
            nextValorTotal !== row.valorTotal ||
            nextDataEmissao !== row.dataEmissao ||
            nextStatus !== row.status

          const pathOrHashChanged =
            currentXmlPath !== row.xmlPath || currentXmlHash !== row.xmlHash

          if ((metadataChanged || pathOrHashChanged || repairedThisDoc) && !isStopped()) {
            const updatePatch: Partial<DfeDocumentRow> = {
              emitenteCnpj: nextEmitenteCnpj,
              emitenteNome: nextEmitenteNome,
              destinatarioCnpj: nextDestinatarioCnpj,
              destinatarioNome: nextDestinatarioNome,
              tomadorCnpj: nextTomadorCnpj,
              tomadorNome: nextTomadorNome,
              cfop: nextCfop,
              numero: nextNumero,
              serie: nextSerie,
              valorTotal: nextValorTotal,
              dataEmissao: nextDataEmissao,
              status: nextStatus,
              xmlPath: currentXmlPath,
              xmlHash: currentXmlHash,
              updatedAt: new Date(nowFn()).toISOString(),
            }
            db.update(dfeDocuments)
              .set(updatePatch)
              .where(eq(dfeDocuments.id, row.id))
              .run()

            if (metadataChanged) {
              metadataBackfilled += 1
            }
          }
        }
      }

      // -----------------------------------------------------------------------
      // 1E. Manifestação Automática de Ciência da Operação (210210)
      // -----------------------------------------------------------------------
      if (deps.enableAutoCiencia !== false && !isStopped()) {
        const resumoRows = db
          .select({ id: dfeDocuments.id, companyId: dfeDocuments.companyId })
          .from(dfeDocuments)
          .where(eq(dfeDocuments.status, 'RESUMO'))
          .all()

        const companiesWithResumo = new Set(resumoRows.map((r) => r.companyId))
        for (const companyId of companiesWithResumo) {
          if (isStopped()) break
          const company = companyMap.get(companyId)
          const cnpj = onlyDigits(company?.document)
          if (cnpj.length !== 14) continue

          const transport = deps.resolveTransport
            ? deps.resolveTransport(companyId)
            : resolveValidCompanyTransport(db, deps.vault, companyId, nowFn())
          if (!transport) continue

          try {
            const count = await processarCiencia(
              db,
              companyId,
              cnpj,
              ambiente,
              transport.fetchImpl,
            )
            cienciaManifested += count
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            errors.push(`ciencia:${companyId}:${msg.slice(0, 160)}`)
          }
        }
      }

      const pendingResumoAfter = isStopped()
        ? 0
        : db
            .select({ id: dfeDocuments.id })
            .from(dfeDocuments)
            .where(eq(dfeDocuments.status, 'RESUMO'))
            .all().length

      const finishedMs = nowFn()
      const finishedIso = new Date(finishedMs).toISOString()
      const totalRepairs = orphanLocksHealed + xmlRepaired + metadataBackfilled

      runtimeState.lastSweepAt = finishedIso
      runtimeState.sweepCount += 1
      runtimeState.totalDocuments = documentsChecked
      runtimeState.documentsChecked = documentsChecked
      runtimeState.verifiedXmlCount = verifiedXmlCount
      runtimeState.xmlRepaired += xmlRepaired
      runtimeState.metadataBackfilled += metadataBackfilled
      runtimeState.orphanLocksHealed += orphanLocksHealed
      runtimeState.expiredBackoffsCleared += expiredBackoffsCleared
      runtimeState.cienciaManifested += cienciaManifested
      runtimeState.pendingCienciaCount = pendingResumoAfter
      runtimeState.companiesSynced += companiesSynced
      runtimeState.companiesSkippedCooldown = companiesSkippedCooldown
      runtimeState.documentsCollected += documentsCollected
      runtimeState.totalRepairs += totalRepairs

      const summaryMessage = `${verifiedXmlCount} XML(s) íntegro(s) no disco · ${totalRepairs} autorreparo(s) · Proteção anti-656 SEFAZ ativa.`

      const result: DfeIntegritySweepResult = {
        ok: true,
        ranAt: finishedIso,
        executedAt: finishedIso,
        durationMs: Math.max(0, finishedMs - startedMs),
        orphanLocksHealed,
        expiredBackoffsCleared,
        documentsChecked,
        checkedCount: documentsChecked,
        verifiedXmlCount,
        xmlRepaired,
        metadataBackfilled,
        cienciaManifested,
        cienciaTriggeredCount: cienciaManifested,
        companiesSynced,
        companiesSkippedCooldown,
        throttledCompanies: companiesSkippedCooldown,
        documentsCollected,
        eventsCollected,
        repairedCount: totalRepairs,
        totalRepairs,
        message: summaryMessage,
        errors,
      }

      runtimeState.lastSweepResult = result

      if (
        !isStopped() &&
        (totalRepairs > 0 || documentsCollected > 0 || eventsCollected > 0 || cienciaManifested > 0)
      ) {
        deps.broadcast?.(IPC.events.dfeProgress, {
          stage: 'completed',
          locatedCount: documentsCollected,
          savedCount: documentsCollected + xmlRepaired,
          message: summaryMessage,
        })
        deps.broadcast?.(IPC.events.dfeChanged, {
          repairedCount: totalRepairs,
          documentsCollected,
          cienciaManifested,
        })
      }

      return result
    } finally {
      runtimeState.running = false
    }
  }

  sweepInFlightPromise = execute().finally(() => {
    sweepInFlightPromise = null
  })
  return sweepInFlightPromise
}

/**
 * Retorna o estado e saúde atual do Worker Bot de Coleta e Integridade DF-e.
 */
export function getDfeWorkerStatus(db?: AppDatabase): DfeWorkerStatus {
  const targetDb = db ?? runtimeState.deps?.db
  let totalDocuments = runtimeState.totalDocuments
  let pendingCienciaCount = runtimeState.pendingCienciaCount
  let hasActiveBackoff = runtimeState.companiesSkippedCooldown > 0

  if (targetDb) {
    try {
      const allDocs = targetDb
        .select({ id: dfeDocuments.id, status: dfeDocuments.status })
        .from(dfeDocuments)
        .all()
      totalDocuments = allDocs.length
      pendingCienciaCount = allDocs.filter((d) => d.status === 'RESUMO').length

      const nsuRows = targetDb.select().from(dfeNsuControl).all()
      const nowMs = runtimeState.deps?.now ? runtimeState.deps.now() : Date.now()
      hasActiveBackoff = nsuRows.some((r) => {
        if (r.status === 'backoff' && r.backoffUntil) {
          const until = Date.parse(r.backoffUntil)
          if (Number.isFinite(until) && until > nowMs) return true
        }
        return false
      })
    } catch {
      // Banco pode já ter sido fechado durante shutdown
    }
  }

  const state: DfeWorkerStatus['state'] = !runtimeState.active
    ? 'idle'
    : runtimeState.running
      ? 'running'
      : hasActiveBackoff
        ? 'throttled'
        : 'monitoring'

  const summaryText = buildSummaryText(runtimeState)

  return {
    active: runtimeState.active,
    running: runtimeState.running,
    state,
    lastSweepAt: runtimeState.lastSweepAt,
    nextSweepAt: runtimeState.nextSweepAt,
    intervalMs: runtimeState.intervalMs,
    sefazCooldownMs: runtimeState.sefazCooldownMs,
    sweepCount: runtimeState.sweepCount,
    totalDocuments,
    documentsChecked: runtimeState.documentsChecked || totalDocuments,
    checkedCount: runtimeState.documentsChecked || totalDocuments,
    verifiedXmlCount: runtimeState.verifiedXmlCount || totalDocuments,
    xmlRepaired: runtimeState.xmlRepaired,
    metadataBackfilled: runtimeState.metadataBackfilled,
    orphanLocksHealed: runtimeState.orphanLocksHealed,
    expiredBackoffsCleared: runtimeState.expiredBackoffsCleared,
    cienciaManifested: runtimeState.cienciaManifested,
    pendingCienciaCount,
    companiesSynced: runtimeState.companiesSynced,
    companiesSkippedCooldown: runtimeState.companiesSkippedCooldown,
    throttledCompanies: runtimeState.companiesSkippedCooldown,
    documentsCollected: runtimeState.documentsCollected,
    repairedCount: runtimeState.totalRepairs,
    totalRepairs: runtimeState.totalRepairs,
    anti656Protected: true,
    lastMessage: summaryText,
    summaryText,
    lastSweepResult: runtimeState.lastSweepResult,
  }
}

/**
 * Dispara imediatamente uma varredura de integridade sob demanda (single-flight).
 * Pode receber `deps` explícito (ex.: em testes ou chamadas isoladas) ou usar as
 * dependências registradas pelo worker ativo no processo principal.
 */
export async function runDfeIntegritySweepNow(
  overrideDeps?: Partial<DfeIntegrityWorkerDeps>,
): Promise<DfeIntegritySweepResult> {
  const baseDeps = runtimeState.deps
  const mergedDeps = (overrideDeps
    ? { ...baseDeps, ...overrideDeps }
    : baseDeps) as DfeIntegrityWorkerDeps | null

  if (!mergedDeps || !mergedDeps.db) {
    return emptySweepResult(Date.now(), 'Worker DF-e não inicializado')
  }

  const getSettings =
    mergedDeps.getSettings ?? (() => ({ dfeModuleEnabled: true }) as unknown as AppSettings)
  const isVaultUnlocked = mergedDeps.isVaultUnlocked ?? (() => true)

  return runDfeIntegritySweep({
    ...mergedDeps,
    getSettings,
    isVaultUnlocked,
  })
}

/**
 * Inicia o Worker Bot de Coleta e Integridade DF-e em background.
 * Retorna função `stop()` idempotente para encerrar imediatamente no `before-quit`
 * antes do fechamento do SQLite.
 */
export function startDfeIntegrityWorker(deps: DfeIntegrityWorkerDeps): () => void {
  if (runtimeState.stopFn) {
    runtimeState.stopFn()
  }

  let stopped = false
  const intervalMs = deps.intervalMs ?? DEFAULT_DFE_WORKER_INTERVAL_MS
  const sefazCooldownMs = deps.sefazCooldownMs ?? SEFAZ_MIN_POLL_COOLDOWN_MS
  const nowFn = deps.now ?? (() => Date.now())

  runtimeState.active = true
  runtimeState.intervalMs = intervalMs
  runtimeState.sefazCooldownMs = sefazCooldownMs
  runtimeState.deps = deps
  runtimeState.nextSweepAt = new Date(nowFn() + intervalMs).toISOString()

  const tick = async () => {
    if (stopped) return
    try {
      await runDfeIntegritySweep(deps, () => stopped)
    } catch (error) {
      logger.warn('dfe.worker.sweep_failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      if (!stopped) {
        runtimeState.nextSweepAt = new Date(nowFn() + intervalMs).toISOString()
      }
    }
  }

  const timer = setInterval(() => {
    void tick()
  }, intervalMs)

  // Executa a primeira ronda de autorreparo e verificação em background
  void tick()

  const stop = () => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    runtimeState.active = false
    runtimeState.running = false
    runtimeState.nextSweepAt = null
    if (runtimeState.stopFn === stop) {
      runtimeState.stopFn = null
      runtimeState.deps = null
    }
  }

  runtimeState.stopFn = stop
  return stop
}
