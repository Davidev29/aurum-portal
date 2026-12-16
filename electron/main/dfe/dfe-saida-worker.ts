import os from 'node:os'
import path from 'node:path'
import { sql } from 'drizzle-orm'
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
  clearSaidaPortalCollectionFor,
  executeSaidaPortalStep,
  getPendingSaidaCollection,
  type SaidaPortalSessionsDep,
} from './dfe-saida-portal'
import {
  companySaidaCnpjSet,
  emitentePertenceAEmpresa,
  ingestEmittedBatch,
} from './dfe-saida-ingest'
import type {
  ExecuteSaidaPortalNativeResult,
  SaidaPortalNativeDownload,
} from './dfe-saida-portal-native'
import { sanitizeDfePortalError } from './dfe-error-sanitize'
import { listDfeLinkedCertificateCandidates, resolveDfeAnchorCnpj } from './dfe-transport'
import { runChaveRecoveryTick, type DfeChaveRecoveryResult } from './dfe-chave-recovery'
import * as coverageRepo from './repositories/dfe-saida-coverage'
import * as saidaRunsRepo from './repositories/dfe-saida-runs'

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
  /**
   * Coleta nativa por HTTP (DT-e/SIGET), sem navegador. Quando presente, é o
   * caminho preferido; `certificado-indisponivel` cai no caminho de sessões.
   */
  nativePortal?: (input: {
    companyId: string
    competencia: string
    etapa: 'solicitar' | 'baixar'
  }) => Promise<ExecuteSaidaPortalNativeResult>
  /** Cofre para resolver o mTLS da recuperação por chave no mesmo tick. */
  vault?: unknown
  now?: () => number
  tickMs?: number
  bootDelayMs?: number
  maxPortalPerTick?: number
  pollTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Encerramento em andamento: a espera por download desiste e fecha a sessão. */
  shouldStop?: () => boolean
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

const sanitizePortalError = sanitizeDfePortalError

function anchorCnpjOf(db: AppDatabase, companyId: string, document: string | null): string {
  try {
    return resolveDfeAnchorCnpj(db, companyId, document)
  } catch {
    const doc = onlyDigits(document)
    return doc.length === 14 ? doc : ''
  }
}

/**
 * Justiça entre empresas: rodízio de uma ação por empresa, preservando a
 * prioridade interna de cada uma. Sem isso, uma empresa com 240 competências
 * históricas consome o teto do tick e as demais nunca são atendidas.
 */
export function interleaveSaidaDecisionsByCompany(
  decisions: readonly SaidaDecision[],
): SaidaDecision[] {
  const queues = new Map<string, SaidaDecision[]>()
  for (const decision of decisions) {
    const queue = queues.get(decision.companyId) ?? []
    queue.push(decision)
    queues.set(decision.companyId, queue)
  }
  const out: SaidaDecision[] = []
  let added = true
  while (added) {
    added = false
    for (const queue of queues.values()) {
      const next = queue.shift()
      if (next) {
        out.push(next)
        added = true
      }
    }
  }
  return out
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
      hasCertificate = listDfeLinkedCertificateCandidates(db, client.id).length > 0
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
  // Agregação no SQL (empresa × emitente × mês) em vez de varrer a tabela
  // inteira em memória a cada tick: o resultado por empresa/mês é idêntico.
  const docsByCompanyMonth = new Map<string, number>()
  try {
    const rows = db
      .select({
        companyId: dfeDocuments.companyId,
        emitenteCnpj: dfeDocuments.emitenteCnpj,
        month: sql<string>`substr(${dfeDocuments.emissionYmd}, 1, 7)`,
        n: sql<number>`count(*)`,
      })
      .from(dfeDocuments)
      .groupBy(
        dfeDocuments.companyId,
        dfeDocuments.emitenteCnpj,
        sql`substr(${dfeDocuments.emissionYmd}, 1, 7)`,
      )
      .all()
    for (const row of rows) {
      const mes = row.month ?? ''
      if (!mes) continue
      const set = companySetById.get(row.companyId)
      if (!set || set.size === 0) continue
      if (emitentePertenceAEmpresa(onlyDigits(row.emitenteCnpj), set)) {
        const key = `${row.companyId}|${mes}`
        docsByCompanyMonth.set(key, (docsByCompanyMonth.get(key) ?? 0) + (row.n ?? 0))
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
  const portalDecisions = interleaveSaidaDecisionsByCompany(
    decisions.filter((d) => d.kind === 'solicitar' || d.kind === 'baixar'),
  )
  const maxPortal = deps.maxPortalPerTick ?? 2
  let executed = 0
  for (const decision of portalDecisions) {
    if (executed >= maxPortal) break
    if (deps.shouldStop?.()) break
    if (getPendingSaidaCollection()) {
      outcomes.push({
        ...decision,
        kind: 'aguardar-retry',
        detail: 'coleta de portal anterior ainda pendente',
      })
      // Uma pendência vale para a fila inteira: não repete o mesmo aviso.
      break
    }
    try {
      const result = await executePortalDecision(deps, decision, nowMs, errors, outcomes)
      if (result) executed++
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`portal:${decision.companyId}:${decision.competencia}:${msg.slice(0, 200)}`)
      try {
        coverageRepo.upsert(db, decision.companyId, decision.cnpj, decision.competencia, {
          status: decision.kind === 'baixar' ? 'solicitado' : 'erro',
          lastError: msg.slice(0, 300),
          lastStep: decision.kind,
          lastOutcome: 'erro',
          nextRetryAt: new Date(nowMs + 60 * 60_000).toISOString(),
        })
      } catch {
        /* nunca derruba o tick */
      }
    }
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

const BACKGROUND_DOWNLOAD_GRACE_MS = 60_000

/**
 * Encerra a sessão headless aberta pelo worker. Quando um download foi
 * disparado, espera (com teto) a ingestão limpar a captura pendente antes de
 * fechar; no encerramento do app desiste na hora. Nunca lança.
 */
async function closeBackgroundSession(
  deps: DfeSaidaWorkerDeps,
  sessionId: string,
  waitForDownload: boolean,
): Promise<void> {
  if (waitForDownload) {
    const sleep =
      deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    // Contagem de tentativas em vez de relógio: em teste o sleep é no-op e o
    // laço precisa terminar rápido; em produção são 60 esperas de 1 s.
    const attempts = Math.ceil(BACKGROUND_DOWNLOAD_GRACE_MS / 1000)
    for (let i = 0; i < attempts && !deps.shouldStop?.(); i++) {
      if (getPendingSaidaCollection()?.sessionId !== sessionId) break
      await sleep(1000)
    }
  }
  clearSaidaPortalCollectionFor(sessionId)
  try {
    deps.sessions?.close?.(sessionId)
  } catch {
    /* sessão já encerrada */
  }
}

/**
 * Ingesta os arquivos baixados pelo caminho nativo (ZIP/XML do SIGET) no
 * mesmo acervo do caminho de navegador. Falha de ingestão nunca derruba o tick.
 */
async function ingestNativeDownloads(
  deps: DfeSaidaWorkerDeps,
  companyId: string,
  cnpj: string,
  competencia: string,
  files: SaidaPortalNativeDownload[],
): Promise<number> {
  if (files.length === 0) return 0
  const rootPath =
    deps.getSettings().filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
  try {
    const result = await ingestEmittedBatch(deps.db, rootPath, companyId, files, {
      consultaCnpj: cnpj,
    })
    const total = result.importados + result.atualizados
    try {
      saidaRunsRepo.recordDfeSaidaRun(deps.db, {
        companyId,
        cnpj,
        competencia,
        action: 'download_capture',
        origin: 'download',
        status: total > 0 ? 'ok' : result.rejeitados.length > 0 ? 'erro' : 'skipped',
        reasonCode:
          total > 0
            ? 'capturado_importado'
            : result.rejeitados.length > 0
              ? 'capturado_rejeitado'
              : 'capturado_sem_novidade',
        detail: `nativo importados=${result.importados} atualizados=${result.atualizados} rejeitados=${result.rejeitados.length}`,
        docsImported: result.importados,
        docsUpdated: result.atualizados,
        docsRejected: result.rejeitados.length,
      })
    } catch {
      /* rastreabilidade nunca bloqueia a coleta */
    }
    deps.broadcast?.(IPC.events.dfeProgress, {
      stage: 'completed',
      message: `Notas emitidas (${competencia}): ${total} XML(s) importados do SIGET.`,
    })
    return total
  } catch (err) {
    try {
      saidaRunsRepo.recordDfeSaidaRun(deps.db, {
        companyId,
        cnpj,
        competencia,
        action: 'download_capture',
        origin: 'download',
        status: 'erro',
        reasonCode: 'falha_processar_download',
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 300),
      })
    } catch {
      /* ignore */
    }
    return 0
  }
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
    // Intervenção humana não é falha do portal: não consome tentativa (senão
    // 5 logins manuais levariam a empresa a "intervenção" sem nunca ter havido
    // erro de coleta).
    const attempts = manual ? attemptsBefore : attemptsBefore + 1
    const exhausted = !manual && attempts >= SAIDA_MAX_ATTEMPTS
    const nextRetryAt = new Date(
      nowMs + backoffMsForAttempt(Math.max(attempts, 1), manual),
    ).toISOString()
    // Falha de "baixar" mantém o mês como solicitado: a inteligência tenta o
    // download de novo em vez de re-solicitar e reiniciar a espera de 48 h.
    const status =
      kind === 'baixar'
        ? 'solicitado'
        : manual
          ? row?.status === 'solicitado'
            ? 'solicitado'
            : 'pendente'
          : 'erro'
    coverageRepo.upsert(db, companyId, cnpj, competencia, {
      status,
      attempts,
      nextRetryAt: exhausted ? null : nextRetryAt,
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
      saidaRunsRepo.recordDfeSaidaRun(db, {
        companyId,
        cnpj,
        competencia,
        action: kind,
        origin: 'worker',
        status: manual ? 'manual' : 'erro',
        reasonCode: exhausted ? 'intervencao' : manual ? 'manual' : 'erro_portal',
        detail: sanitizePortalError(detail),
      })
    } catch {
      /* ignore */
    }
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

  if (!deps.sessions && !deps.nativePortal) {
    outcomes.push({ companyId, cnpj, competencia, kind, detail: 'sessoes-de-portal-indisponiveis' })
    return false
  }
  let certificateId = ''
  try {
    // Só certificado VINCULADO ao cliente pode abrir sessão; escolher por
    // CNPJ no cofre inteiro queimava tentativas com FORBIDDEN.
    certificateId = listDfeLinkedCertificateCandidates(db, companyId)[0]?.id ?? ''
  } catch {
    certificateId = ''
  }
  if (!deps.sessions && !deps.nativePortal && !certificateId) {
    return mediateFailure('nenhum e-CNPJ válido vinculado à empresa', true)
  }

  interface StepResult {
    ok: boolean
    stage: 'solicitado' | 'baixando' | 'manual' | 'erro' | 'ocupado'
    detail: string
    message: string
    sessionId: string
  }

  let openedSessionId = ''
  const rodarNavegador = async (): Promise<StepResult> => {
    if (!deps.sessions) {
      return {
        ok: false,
        stage: 'manual',
        detail: 'sessoes-de-portal-indisponiveis',
        message: 'Sessões de portal indisponíveis.',
        sessionId: '',
      }
    }
    if (!certificateId) {
      return {
        ok: false,
        stage: 'manual',
        detail: 'nenhum e-CNPJ válido vinculado à empresa',
        message: 'Nenhum e-CNPJ válido vinculado à empresa.',
        sessionId: '',
      }
    }
    return executeSaidaPortalStep({
      sessions: deps.sessions,
      companyId,
      certificateId,
      competencia,
      etapa: kind,
      // A receita pós-login pode levar 120 s; desistir em 90 s fechava a
      // sessão enquanto o login ainda progredia.
      pollTimeoutMs: deps.pollTimeoutMs ?? 150_000,
      sleep: deps.sleep,
      background: true,
      reveal: false,
      autonomous: true,
      // Nunca reusa a sessão visível do operador: o worker a fecharia ao fim
      // e dois scripts disputariam a mesma página.
      forceNew: true,
      onOpened: (sessionId) => {
        openedSessionId = sessionId
        beginSaidaPortalCollection({ companyId, cnpj, competencia, sessionId, etapa: kind })
      },
    })
  }

  let stepResult: StepResult
  let downloadsNativos: SaidaPortalNativeDownload[] = []
  try {
    const nativo = deps.nativePortal
      ? await deps.nativePortal({ companyId, competencia, etapa: kind })
      : null
    // Sem material no cofre, o caminho de sessões (certificado instalado no
    // Windows) ainda pode autenticar: só nesse caso caímos para ele.
    if (nativo && (nativo.detail !== 'certificado-indisponivel' || !deps.sessions)) {
      stepResult = {
        ok: nativo.ok,
        stage: nativo.stage,
        detail: nativo.detail,
        message: nativo.message,
        sessionId: '',
      }
      downloadsNativos = nativo.downloaded
    } else {
      stepResult = await rodarNavegador()
    }
  } catch (err) {
    // Falhou depois de abrir: fecha a sessão do worker antes de sair.
    if (openedSessionId) await closeBackgroundSession(deps, openedSessionId, false)
    return mediateFailure(err instanceof Error ? err.message : String(err), false)
  }

  const importadosNativos =
    downloadsNativos.length > 0
      ? await ingestNativeDownloads(deps, companyId, cnpj, competencia, downloadsNativos)
      : 0

  // Sessão do worker é headless: ninguém a fecharia na tela. Aguarda o
  // download (quando há um) e encerra para não vazar sessões a cada tick.
  // Sessão reutilizada que o operador abriu (background=false) nunca é fechada.
  if (stepResult.sessionId) {
    const current = deps.sessions?.list().find((item) => item.id === stepResult.sessionId)
    if (current?.background === true) {
      await closeBackgroundSession(deps, stepResult.sessionId, stepResult.ok && kind === 'baixar')
    } else {
      clearSaidaPortalCollectionFor(stepResult.sessionId)
    }
  }

  if (!stepResult.ok) {
    // Slot ocupado por outra coleta não é falha desta competência: não conta
    // tentativa nem aplica backoff.
    if (stepResult.stage === 'ocupado') return false
    return mediateFailure(stepResult.detail, stepResult.stage === 'manual')
  }

  // Mês sem documentos: nada a pedir/baixar; encerra a competência sem
  // consumir tentativas nem reabrir portal.
  if (stepResult.detail === 'sem-documentos') {
    coverageRepo.upsert(db, companyId, cnpj, competencia, {
      status: 'sem-movimento',
      nextRetryAt: null,
      lastStep: kind,
      lastOutcome: 'sem-documentos',
      lastError: null,
    })
    outcomes.push({ companyId, cnpj, competencia, kind, detail: 'sem-documentos' })
    return true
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
  } else if (importadosNativos > 0) {
    // Caminho nativo: o ZIP já foi ingerido nesta execução.
    coverageRepo.upsert(db, companyId, cnpj, competencia, {
      status: 'baixado',
      docsCount: importadosNativos,
      downloadedAt: new Date(nowMs).toISOString(),
      attempts,
      nextRetryAt: null,
      lastStep: 'baixar',
      lastOutcome: 'ok',
      lastError: null,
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
  try {
    saidaRunsRepo.recordDfeSaidaRun(db, {
      companyId,
      cnpj,
      competencia,
      action: kind,
      origin: 'worker',
      status: 'ok',
      reasonCode:
        kind === 'solicitar'
          ? 'solicitado'
          : importadosNativos > 0
            ? 'baixado_nativo'
            : 'download_iniciado',
      detail: stepResult.detail,
      sessionId: stepResult.sessionId || null,
      docsImported: importadosNativos,
    })
  } catch {
    /* ignore */
  }
  return true
}

export interface DfeSaidaRunOptions {
  /** Teto de ações no portal nesta execução (default do worker). */
  maxPortalPerTick?: number
  /** Máximo de chaves processadas nesta execução (default 3). */
  maxChaves?: number
}

export interface DfeSaidaRunResult {
  tick: DfeSaidaTickResult
  chaves: DfeChaveRecoveryResult | null
}

let activeTickRunner: ((options?: DfeSaidaRunOptions) => Promise<DfeSaidaRunResult | null>) | null =
  null

/**
 * Execução imediata (sob demanda) do worker de emitidas + recuperação por
 * chave. Null quando o worker não está ativo (módulo DF-e desligado).
 */
export function runDfeSaidaTickNow(
  options?: DfeSaidaRunOptions,
): Promise<DfeSaidaRunResult | null> {
  return activeTickRunner ? activeTickRunner(options) : Promise.resolve(null)
}

/**
 * Liga o worker autônomo de emitidas: primeiro tick após `bootDelayMs`
 * (nunca disputa o boot) e UM tick por dia (`tickMs`, default 24 h), além da
 * execução sob demanda via `runDfeSaidaTickNow`. Single-flight, com parada
 * limpa no before-quit.
 */
let activeWorkerStop: (() => Promise<void>) | null = null

export function startDfeSaidaWorker(deps: DfeSaidaWorkerDeps): () => Promise<void> {
  // Uma instância viva por vez: dois intervalos chamariam o mesmo tick.
  if (activeWorkerStop) void activeWorkerStop()
  const tickMs = deps.tickMs ?? 24 * 60 * 60 * 1000
  const bootDelayMs = deps.bootDelayMs ?? 30_000
  let stopped = false
  let inFlight: Promise<DfeSaidaRunResult | null> | null = null
  let interval: ReturnType<typeof setInterval> | null = null
  let bootTimer: ReturnType<typeof setTimeout> | null = null

  const runTick = (options?: DfeSaidaRunOptions): Promise<DfeSaidaRunResult | null> => {
    if (stopped) return Promise.resolve(null)
    if (inFlight) return inFlight
    inFlight = (async () => {
      try {
        const tick = await runDfeSaidaTick({
          ...deps,
          shouldStop: () => stopped,
          maxPortalPerTick: options?.maxPortalPerTick ?? deps.maxPortalPerTick,
        })
        let chaves: DfeChaveRecoveryResult | null = null
        try {
          chaves = await runChaveRecoveryTick({
            db: deps.db,
            getSettings: deps.getSettings,
            isVaultUnlocked: deps.isVaultUnlocked,
            vault: deps.vault,
            broadcast: deps.broadcast,
            audit: deps.audit,
            now: deps.now,
            maxPerRun: options?.maxChaves ?? 3,
          })
        } catch (err) {
          logger.warn('dfe.chave_recovery.tick_failed', {
            message: err instanceof Error ? err.message : String(err),
          })
        }
        return { tick, chaves }
      } catch (err) {
        logger.warn('dfe.saida_worker.tick_failed', {
          message: err instanceof Error ? err.message : String(err),
        })
        return null
      } finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  activeTickRunner = runTick
  bootTimer = setTimeout(() => {
    void runTick()
    interval = setInterval(() => void runTick(), tickMs)
    interval.unref?.()
  }, bootDelayMs)
  bootTimer.unref?.()

  const stop = async () => {
    stopped = true
    if (activeTickRunner === runTick) activeTickRunner = null
    if (bootTimer) clearTimeout(bootTimer)
    if (interval) clearInterval(interval)
    bootTimer = null
    interval = null
    lastTickResult = null
    if (activeWorkerStop === stop) activeWorkerStop = null
    if (inFlight) {
      try {
        await inFlight
      } catch {
        /* encerramento nunca lança */
      }
    }
  }
  activeWorkerStop = stop
  return stop
}
