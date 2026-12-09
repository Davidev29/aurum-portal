import { IPC } from '../../../shared/contracts'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { clients, dfeDocuments } from '../db/schema'
import { logger } from '../logger'
import {
  backoffMsForAttempt,
  coverageWindow,
  decideSaidaActions,
  SAIDA_DOWNLOAD_GRACE_MS,
  SAIDA_MAX_ATTEMPTS,
  type SaidaDecision,
} from './dfe-saida-intelligence'
import {
  beginSaidaPortalCollection,
  executeSaidaPortalStep,
  getPendingSaidaCollection,
  type SaidaPortalSessionsDep,
} from './dfe-saida-portal'
import { companySaidaCnpjSet, emitentePertenceAEmpresa } from './dfe-saida-ingest'
import { certificateCnpjOf, listDfeCertificateCandidates } from './dfe-transport'
import * as coverageRepo from './repositories/dfe-saida-coverage'

/**
 * Worker autônomo de notas EMITIDAS (SAÍDA) em segundo plano.
 *
 * Drena a cobertura fiscal por competência (`dfe_saida_coverage`): cria as
 * sondagens, solicita os XMLs no portal SEFAZ/DT-e, baixa após o
 * processamento, reconcilia pelo que já está arquivado e corrige estados
 * presos — sempre com mediação de erro: falha de portal vira backoff
 * progressivo por tentativa (nunca loop de martelamento), intervenção após
 * `SAIDA_MAX_ATTEMPTS`, e uma empresa falhando jamais bloqueia as demais.
 * A distribuição nacional nunca é usada para emitidas (NT 2014.002).
 */

export interface DfeSaidaWorkerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  broadcast?: (channel: string, payload: unknown) => void
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  sessions?: SaidaPortalSessionsDep
  now?: () => number
  tickMs?: number
  bootDelayMs?: number
  maxPortalPerTick?: number
  pollTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

export interface DfeSaidaTickOutcome {
  companyId: string
  cnpj: string
  competencia: string
  kind: string
  detail: string
}

export interface DfeSaidaTickResult {
  ok: boolean
  skipped?: string
  ranAt: string
  companies: number
  decisions: number
  executed: number
  repaired: number
  errors: string[]
  outcomes: DfeSaidaTickOutcome[]
}

let lastTickResult: DfeSaidaTickResult | null = null
export function getLastDfeSaidaTick(): DfeSaidaTickResult | null {
  return lastTickResult
}

function onlyDigits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

function sanitizePortalError(message: string): string {
  return message
    .replace(/\b\d{14}\b/g, '[REDACTED]')
    .replace(/\b\d{44}\b/g, '[REDACTED]')
    .slice(0, 240)
}

function anchorCnpjOf(db: AppDatabase, companyId: string, document: string | null): string {
  const doc = onlyDigits(document)
  if (doc.length === 14) return doc
  try {
    const candidates = listDfeCertificateCandidates(db, companyId)
    return certificateCnpjOf(candidates[0] ?? {}) || ''
  } catch {
    return ''
  }
}

export async function runDfeSaidaTick(deps: DfeSaidaWorkerDeps): Promise<DfeSaidaTickResult> {
  const nowMs = deps.now?.() ?? Date.now()
  const ranAt = new Date(nowMs).toISOString()
  const base: Omit<
    DfeSaidaTickResult,
    'ranAt' | 'companies' | 'decisions' | 'executed' | 'repaired' | 'errors' | 'outcomes'
  > & {
    ok: boolean
  } = { ok: true }
  const settings = deps.getSettings() as AppSettings & { dfeSaidaAutoEnabled?: boolean }
  if (settings.dfeModuleEnabled === false || settings.dfeSaidaAutoEnabled === false) {
    return {
      ...base,
      ok: false,
      skipped: 'desativado',
      ranAt,
      companies: 0,
      decisions: 0,
      executed: 0,
      repaired: 0,
      errors: [],
      outcomes: [],
    }
  }
  if (!deps.isVaultUnlocked()) {
    return {
      ...base,
      ok: false,
      skipped: 'cofre-bloqueado',
      ranAt,
      companies: 0,
      decisions: 0,
      executed: 0,
      repaired: 0,
      errors: [],
      outcomes: [],
    }
  }

  const db = deps.db
  const errors: string[] = []
  const outcomes: DfeSaidaTickOutcome[] = []
  let repaired = 0

  // Empresas ativas com seus fatos fiscais (âncora, certificado, emissora conhecida).
  const clientRows = db.select().from(clients).all()
  const windowMonths = coverageWindow(nowMs)

  const companySetById = new Map<string, Set<string>>()
  const companies = []
  for (const client of clientRows) {
    if (client.status !== 'active') continue
    const anchor = anchorCnpjOf(db, client.id, client.document)
    let hasCertificate = false
    try {
      hasCertificate = listDfeCertificateCandidates(db, client.id).length > 0
    } catch {
      hasCertificate = false
    }
    if (anchor) companySetById.set(client.id, companySaidaCnpjSet(db, client.id, anchor))
    companies.push({
      companyId: client.id,
      cnpj: anchor,
      active: true,
      hasCertificate,
      knownEmitter: false,
    })
  }

  // Documentos de SAÍDA já arquivados, por empresa × competência.
  const docsByCompanyMonth = new Map<string, number>()
  try {
    const rows = db
      .select({
        companyId: dfeDocuments.companyId,
        emitenteCnpj: dfeDocuments.emitenteCnpj,
        emissionYmd: dfeDocuments.emissionYmd,
      })
      .from(dfeDocuments)
      .all()
    for (const row of rows) {
      const mes = (row.emissionYmd ?? '').slice(0, 7)
      if (!mes) continue
      const set = companySetById.get(row.companyId)
      if (!set || set.size === 0) continue
      if (emitentePertenceAEmpresa(onlyDigits(row.emitenteCnpj), set)) {
        const key = `${row.companyId}|${mes}`
        docsByCompanyMonth.set(key, (docsByCompanyMonth.get(key) ?? 0) + 1)
      }
    }
  } catch {
    /* acervo ilegível neste tick: decisões seguem só pela cobertura */
  }
  for (const company of companies) {
    company.knownEmitter = windowMonths.some(
      (mes) => (docsByCompanyMonth.get(`${company.companyId}|${mes}`) ?? 0) > 0,
    )
  }

  // Garante a janela de cobertura e reconcilia pelo que já está arquivado.
  for (const company of companies) {
    if (!company.cnpj || !company.hasCertificate) continue
    try {
      coverageRepo.ensureCompetencias(db, company.companyId, company.cnpj, windowMonths)
      const perMonth = new Map<string, number>()
      for (const mes of windowMonths) {
        perMonth.set(mes, docsByCompanyMonth.get(`${company.companyId}|${mes}`) ?? 0)
      }
      repaired += coverageRepo.reconcileWithDocs(db, company.companyId, company.cnpj, perMonth)
    } catch (err) {
      errors.push(
        `cobertura:${company.companyId}:${sanitizePortalError(err instanceof Error ? err.message : String(err))}`,
      )
    }
  }

  const decisions = decideSaidaActions({
    companies,
    coverage: coverageRepo.listAll(db),
    docsByCompanyMonth,
    nowMs,
  })

  // Ações sem portal: transições de estado (autocorreção).
  for (const decision of decisions) {
    if (decision.kind === 'marcar-baixado') {
      const docs = docsByCompanyMonth.get(`${decision.companyId}|${decision.competencia}`) ?? 0
      coverageRepo.upsert(db, decision.companyId, decision.cnpj, decision.competencia, {
        status: 'baixado',
        docsCount: docs,
        downloadedAt: new Date(nowMs).toISOString(),
        nextRetryAt: null,
        lastOutcome: 'reconciliado-documentos',
      })
      repaired++
    } else if (decision.kind === 'marcar-sem-movimento') {
      coverageRepo.upsert(db, decision.companyId, decision.cnpj, decision.competencia, {
        status: 'sem-movimento',
        nextRetryAt: null,
        lastOutcome: 'sem-documentos',
      })
    }
  }

  // Ações de portal (solicitar/baixar), com teto por tick e mediação de erro.
  const portalDecisions = decisions.filter((d) => d.kind === 'solicitar' || d.kind === 'baixar')
  const maxPortal = deps.maxPortalPerTick ?? 2
  let executed = 0
  for (const decision of portalDecisions) {
    if (executed >= maxPortal) break
    if (getPendingSaidaCollection()) {
      outcomes.push({
        ...decision,
        kind: 'aguardar-retry',
        detail: 'coleta de portal anterior ainda pendente',
      })
      continue
    }
    const result = await executePortalDecision(deps, decision, nowMs, errors, outcomes)
    if (result) executed++
  }

  const tickResult: DfeSaidaTickResult = {
    ok: errors.length === 0,
    ranAt,
    companies: companies.length,
    decisions: decisions.length,
    executed,
    repaired,
    errors,
    outcomes,
  }
  lastTickResult = tickResult
  if (executed > 0 || repaired > 0 || errors.length > 0) {
    try {
      deps.audit?.('dfe.saida_worker.tick', 'dfe_saida_coverage', null, {
        companies: companies.length,
        executed,
        repaired,
        errors: errors.length,
      })
    } catch {
      /* auditoria nunca bloqueia o tick */
    }
    deps.broadcast?.(IPC.events.dfeProgress, {
      stage: errors.length > 0 ? 'error' : 'completed',
      message: `Worker de notas emitidas: ${executed} ação(ões) de portal · ${repaired} reconciliação(ões)${errors.length ? ` · ${errors.length} erro(s) mediados` : ''}.`,
    })
  }
  return tickResult
}

async function executePortalDecision(
  deps: DfeSaidaWorkerDeps,
  decision: SaidaDecision,
  nowMs: number,
  errors: string[],
  outcomes: DfeSaidaTickOutcome[],
): Promise<boolean> {
  const db = deps.db
  const { companyId, cnpj, competencia, kind } = decision
  if (kind !== 'solicitar' && kind !== 'baixar') return false
  const row = coverageRepo.get(db, companyId, cnpj, competencia)
  const attemptsBefore = row?.attempts ?? 0

  const mediateFailure = (detail: string, manual: boolean): boolean => {
    const attempts = attemptsBefore + 1
    const exhausted = attempts >= SAIDA_MAX_ATTEMPTS
    const nextRetryAt = exhausted
      ? null
      : new Date(nowMs + backoffMsForAttempt(attempts, manual)).toISOString()
    coverageRepo.upsert(db, companyId, cnpj, competencia, {
      status: 'erro',
      attempts,
      nextRetryAt,
      lastError: sanitizePortalError(detail),
      lastStep: kind,
      lastOutcome: manual ? 'manual' : 'erro',
    })
    errors.push(`portal:${companyId}:${competencia}:${sanitizePortalError(detail)}`)
    outcomes.push({
      companyId,
      cnpj,
      competencia,
      kind: exhausted ? 'intervencao' : kind,
      detail: sanitizePortalError(detail),
    })
    try {
      deps.audit?.(`dfe.saida_worker_${kind}`, 'client', companyId, {
        competencia,
        outcome: exhausted ? 'intervencao' : manual ? 'manual' : 'erro',
        attempts,
        nextRetryAt,
      })
    } catch {
      /* ignore */
    }
    deps.broadcast?.(IPC.events.dfeProgress, {
      stage: 'error',
      companyId,
      cnpj,
      service: 'nfe',
      outcome: exhausted ? 'intervencao' : 'erro-portal',
      message: `Notas emitidas (${competencia}): ${sanitizePortalError(detail)}${nextRetryAt ? ` Nova tentativa ${new Date(nextRetryAt).toLocaleString('pt-BR')}.` : ' Intervenção manual necessária.'}`,
    })
    return true
  }

  if (!deps.sessions) {
    outcomes.push({ companyId, cnpj, competencia, kind, detail: 'sessoes-de-portal-indisponiveis' })
    return false
  }
  let certificateId = ''
  try {
    certificateId = listDfeCertificateCandidates(db, companyId)[0]?.id ?? ''
  } catch {
    certificateId = ''
  }
  if (!certificateId) {
    return mediateFailure('nenhum e-CNPJ válido vinculado à empresa', true)
  }

  let stepResult: Awaited<ReturnType<typeof executeSaidaPortalStep>>
  try {
    stepResult = await executeSaidaPortalStep({
      sessions: deps.sessions,
      companyId,
      certificateId,
      competencia,
      etapa: kind,
      pollTimeoutMs: deps.pollTimeoutMs ?? 90_000,
      sleep: deps.sleep,
      onOpened: (sessionId) =>
        beginSaidaPortalCollection({ companyId, cnpj, competencia, sessionId, etapa: kind }),
    })
  } catch (err) {
    return mediateFailure(err instanceof Error ? err.message : String(err), false)
  }

  if (!stepResult.ok) {
    return mediateFailure(stepResult.detail, stepResult.stage === 'manual')
  }

  const attempts = attemptsBefore + 1
  if (kind === 'solicitar') {
    coverageRepo.upsert(db, companyId, cnpj, competencia, {
      status: 'solicitado',
      requestedAt: new Date(nowMs).toISOString(),
      attempts,
      nextRetryAt: null,
      lastError: null,
      lastStep: 'solicitar',
      lastOutcome: 'ok',
    })
  } else {
    // Download disparado: o watcher reconcilia para "baixado" ao ingerir;
    // sem documentos após a graça, a inteligência decide reparo/fim.
    coverageRepo.upsert(db, companyId, cnpj, competencia, {
      attempts,
      nextRetryAt: new Date(nowMs + SAIDA_DOWNLOAD_GRACE_MS).toISOString(),
      lastStep: 'baixar',
      lastOutcome: 'ok',
      lastError: null,
    })
  }
  outcomes.push({ companyId, cnpj, competencia, kind, detail: stepResult.detail })
  try {
    deps.audit?.(`dfe.saida_worker_${kind}`, 'client', companyId, {
      competencia,
      outcome: 'ok',
      attempts,
    })
  } catch {
    /* ignore */
  }
  return true
}

/**
 * Liga o worker autônomo de emitidas: primeiro tick após `bootDelayMs`
 * (nunca disputa o boot) e ticks periódicos de `tickMs` (default 15 min),
 * single-flight, com parada limpa no before-quit.
 */
export function startDfeSaidaWorker(deps: DfeSaidaWorkerDeps): () => Promise<void> {
  const tickMs = deps.tickMs ?? 15 * 60 * 1000
  const bootDelayMs = deps.bootDelayMs ?? 30_000
  let stopped = false
  let inFlight: Promise<void> | null = null
  let interval: ReturnType<typeof setInterval> | null = null
  let bootTimer: ReturnType<typeof setTimeout> | null = null

  const runTick = async (): Promise<void> => {
    if (stopped) return
    if (inFlight) return inFlight
    inFlight = (async () => {
      try {
        await runDfeSaidaTick(deps)
      } catch (err) {
        logger.warn('dfe.saida_worker.tick_failed', {
          message: err instanceof Error ? err.message : String(err),
        })
      } finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  bootTimer = setTimeout(() => {
    void runTick()
    interval = setInterval(() => void runTick(), tickMs)
    interval.unref?.()
  }, bootDelayMs)
  bootTimer.unref?.()

  return async () => {
    stopped = true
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
}
