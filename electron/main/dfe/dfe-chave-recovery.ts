import os from 'node:os'
import path from 'node:path'
import { IPC } from '../../../shared/contracts'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { resolveDfeTransportsAsync } from './dfe-transport'
import { fetchCompleteXmlByChaveDetailed } from './dfe-sync'
import {
  competenciaFromChave,
  enqueue,
  listDue,
  parseChavesNfe,
  patchUnlessCancelled,
  resetStaleConsultando,
  type DfeChaveJob,
} from './repositories/dfe-chave-jobs'
import * as coverageRepo from './repositories/dfe-saida-coverage'
import * as portalJobsRepo from './repositories/dfe-portal-jobs'
import { sanitizeDfePortalError } from './dfe-error-sanitize'

/**
 * Orquestrador da recuperação de NF-e por chave de acesso.
 *
 * Fluxo por chave (durável, uma linha em `dfe_chave_jobs`):
 *  1. resolve o transporte mTLS da empresa (certificado e-CNPJ);
 *  2. consulta a distribuição por chave (consChNFe) e arquiva o XML completo;
 *  3. cStat 641 (nota EMITIDA pela empresa): a distribuição não entrega ao
 *     emitente (NT 2014.002) → a competência da própria chave entra na
 *     cobertura do portal DT-e e o worker de emitidas pede/baixa o mês;
 *  4. cStat 656 (consumo indevido): backoff e interrupção do lote;
 *  5. sem documento: tenta algumas vezes e encerra como "não encontrado";
 *  falha de uma chave nunca derruba as demais.
 */

export interface DfeChaveTransporte {
  cnpj: string
  fetchImpl: typeof fetch
}

export interface DfeChaveRecoveryDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  vault: unknown
  broadcast?: (channel: string, payload: unknown) => void
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  now?: () => number
  /** Máximo de chaves processadas por execução (default 5). */
  maxPerRun?: number
  /** Injetável em teste; default `resolveDfeTransportsAsync` do cofre. */
  resolveTransports?: (companyId: string) => Promise<DfeChaveTransporte[]>
  rootPath?: string
  /** Encaminha a competência da chave (641) para a cobertura do portal (default true). */
  autoCoverage?: boolean
}

export interface DfeChaveRecoveryResult {
  ran: boolean
  skipped?: string
  processed: number
  baixados: number
  portal: number
  naoEncontrados: number
  erros: number
  semCertificado: number
  outcomes: Array<{ id: string; chaveAcesso: string; status: string; detail?: string }>
}

let inFlight: Promise<DfeChaveRecoveryResult> | null = null

const HORA_MS = 60 * 60_000
const STALE_CONSULTANDO_MS = 10 * 60_000
const MAX_ATTEMPTS_NAO_ENCONTRADO = 3
const MAX_ATTEMPTS_ERRO = 5

function backoffMs(attempts: number): number {
  const table = [HORA_MS, 4 * HORA_MS, 12 * HORA_MS, 24 * HORA_MS, 72 * HORA_MS]
  return table[Math.min(Math.max(attempts - 1, 0), table.length - 1)]!
}

function vazio(skipped: string): DfeChaveRecoveryResult {
  return {
    ran: false,
    skipped,
    processed: 0,
    baixados: 0,
    portal: 0,
    naoEncontrados: 0,
    erros: 0,
    semCertificado: 0,
    outcomes: [],
  }
}

export function runChaveRecoveryTick(deps: DfeChaveRecoveryDeps): Promise<DfeChaveRecoveryResult> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      return await runChaveRecoveryInternal(deps)
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

async function runChaveRecoveryInternal(
  deps: DfeChaveRecoveryDeps,
): Promise<DfeChaveRecoveryResult> {
  const settings = deps.getSettings()
  if (settings.dfeModuleEnabled === false) return vazio('desativado')
  if (!deps.isVaultUnlocked()) return vazio('cofre-bloqueado')

  const nowMs = deps.now?.() ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const db = deps.db
  const maxPerRun = Math.max(1, Math.min(deps.maxPerRun ?? 5, 50))

  resetStaleConsultando(db, new Date(nowMs - STALE_CONSULTANDO_MS).toISOString())

  const jobs = listDue(db, nowIso, maxPerRun, MAX_ATTEMPTS_ERRO)
  const result: DfeChaveRecoveryResult = {
    ran: true,
    processed: 0,
    baixados: 0,
    portal: 0,
    naoEncontrados: 0,
    erros: 0,
    semCertificado: 0,
    outcomes: [],
  }
  if (jobs.length === 0) {
    result.ran = false
    result.skipped = 'sem-chaves-pendentes'
    return result
  }

  const resolverTransportes =
    deps.resolveTransports ??
    ((companyId: string) => resolveDfeTransportsAsync(db, deps.vault, companyId))

  const rootPath =
    deps.rootPath ?? settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')

  for (const job of jobs) {
    const done = await processarJob(deps, job, resolverTransportes, rootPath, nowMs)
    result.processed += 1
    if (done.status === 'baixado') result.baixados += 1
    else if (done.status === 'portal') result.portal += 1
    else if (done.status === 'nao_encontrado') result.naoEncontrados += 1
    else if (done.status === 'erro') result.erros += 1
    if (done.semCertificado) result.semCertificado += 1
    result.outcomes.push({
      id: job.id,
      chaveAcesso: job.chaveAcesso,
      status: done.status,
      detail: done.detail,
    })
    // 656 interrompe o lote: continuar só pioraria o consumo indevido.
    if (done.stopBatch) break
  }

  try {
    deps.audit?.('dfe.chaves_recovery_tick', 'dfe_chave_jobs', null, {
      processed: result.processed,
      baixados: result.baixados,
      portal: result.portal,
      naoEncontrados: result.naoEncontrados,
      erros: result.erros,
    })
  } catch {
    /* auditoria nunca bloqueia */
  }
  deps.broadcast?.(IPC.events.dfeProgress, {
    stage: result.erros > 0 ? 'error' : 'completed',
    message: `Recuperação por chave: ${result.baixados} baixada(s) · ${result.portal} encaminhada(s) ao portal · ${result.naoEncontrados} não encontrada(s) · ${result.erros} erro(s).`,
  })
  return result
}

interface ProcessarJobOutcome {
  status: string
  detail?: string
  saved?: boolean
  semCertificado?: boolean
  stopBatch?: boolean
}

async function processarJob(
  deps: DfeChaveRecoveryDeps,
  job: DfeChaveJob,
  resolverTransportes: (companyId: string) => Promise<DfeChaveTransporte[]>,
  rootPath: string,
  nowMs: number,
): Promise<ProcessarJobOutcome> {
  const db = deps.db
  let transports: DfeChaveTransporte[] = []
  try {
    transports = await resolverTransportes(job.companyId)
  } catch {
    transports = []
  }
  const transport = transports[0]
  if (!transport) {
    const attempts = job.attempts + 1
    patchUnlessCancelled(db, job.id, {
      status: 'erro',
      attempts,
      nextRetryAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
      lastError: 'Nenhum certificado e-CNPJ com PFX disponível para esta empresa.',
    })
    return {
      status: 'erro',
      detail: 'sem certificado e-CNPJ',
      semCertificado: true,
    }
  }

  patchUnlessCancelled(db, job.id, { status: 'consultando', cnpj: transport.cnpj })

  let res: Awaited<ReturnType<typeof fetchCompleteXmlByChaveDetailed>>
  try {
    res = await fetchCompleteXmlByChaveDetailed(
      db,
      job.companyId,
      transport.cnpj,
      job.chaveAcesso,
      'producao',
      transport.fetchImpl,
      rootPath,
    )
  } catch (err) {
    const attempts = job.attempts + 1
    const terminal = attempts >= MAX_ATTEMPTS_ERRO
    patchUnlessCancelled(db, job.id, {
      status: 'erro',
      attempts,
      nextRetryAt: terminal ? null : new Date(nowMs + backoffMs(attempts)).toISOString(),
      lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 500),
    })
    return { status: 'erro', detail: 'falha na consulta por chave' }
  }

  if (res.saved) {
    patchUnlessCancelled(db, job.id, {
      status: 'baixado',
      attempts: job.attempts + 1,
      cstat: res.cStat,
      documentId: res.documentId ?? null,
      lastError: null,
      nextRetryAt: null,
    })
    return { status: 'baixado', saved: true }
  }

  if (res.cStat === '656') {
    const attempts = job.attempts + 1
    patchUnlessCancelled(db, job.id, {
      status: 'erro',
      attempts,
      cstat: res.cStat,
      nextRetryAt: new Date(nowMs + HORA_MS).toISOString(),
      lastError: 'Consumo indevido (656) na SEFAZ: aguardando janela de 1h.',
    })
    return { status: 'erro', detail: 'consumo indevido (656)', stopBatch: true }
  }

  if (res.cStat === '641') {
    // Nota emitida pela própria empresa: a distribuição não entrega ao
    // emitente. Encaminha a competência da chave para o portal DT-e e a chave
    // para a fila dedicada do portal (download por chave com o certificado).
    const competencia = competenciaFromChave(job.chaveAcesso)
    try {
      portalJobsRepo.enqueue(db, {
        companyId: job.companyId,
        cnpj: transport.cnpj,
        chaveAcesso: job.chaveAcesso,
        origem: 'distribuicao-641',
      })
    } catch {
      /* fila do portal nunca bloqueia a distribuição */
    }
    let coverage = 'sem-competencia'
    if (competencia && deps.autoCoverage !== false) {
      try {
        coverageRepo.ensureCompetencias(db, job.companyId, transport.cnpj, [competencia])
        coverage = competencia
      } catch {
        coverage = 'falha-cobertura'
      }
    }
    patchUnlessCancelled(db, job.id, {
      status: 'portal',
      attempts: job.attempts + 1,
      cstat: res.cStat,
      nextRetryAt: null,
      lastError: `Nota emitida pela empresa (641): recupere pelo portal DT-e${competencia ? ` na competência ${competencia}` : ''}.`,
    })
    return { status: 'portal', detail: `portal:${coverage}` }
  }

  if (res.cStat === '137' || res.cStat === '138') {
    const attempts = job.attempts + 1
    if (attempts >= MAX_ATTEMPTS_NAO_ENCONTRADO) {
      patchUnlessCancelled(db, job.id, {
        status: 'nao_encontrado',
        attempts,
        cstat: res.cStat,
        nextRetryAt: null,
        lastError: res.reason ?? 'Documento não localizado na distribuição.',
      })
      return { status: 'nao_encontrado', detail: res.reason }
    }
    patchUnlessCancelled(db, job.id, {
      status: 'erro',
      attempts,
      cstat: res.cStat,
      nextRetryAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
      lastError: res.reason ?? 'Documento não localizado na distribuição.',
    })
    return { status: 'erro', detail: res.reason }
  }

  const attempts = job.attempts + 1
  const terminal = attempts >= MAX_ATTEMPTS_ERRO
  patchUnlessCancelled(db, job.id, {
    status: 'erro',
    attempts,
    cstat: res.cStat,
    nextRetryAt: terminal ? null : new Date(nowMs + backoffMs(attempts)).toISOString(),
    lastError: sanitizeDfePortalError(
      res.reason ?? res.xMotivo ?? 'Falha na consulta por chave',
      500,
    ),
  })
  return { status: 'erro', detail: res.reason ?? res.xMotivo }
}

export interface EnqueueChavesTextResult {
  enfileiradas: number
  reabertas: number
  duplicadas: number
  invalidas: string[]
  /** Chaves válidas além do teto por chamada (não enfileiradas). */
  excedentes?: number
}

/** Teto por chamada: um paste de 2 MB não pode congelar o processo principal. */
export const MAX_CHAVES_PER_ENQUEUE = 5000

/** Enfileira chaves coladas/importadas para uma empresa (idempotente). */
export function enqueueChavesText(
  db: AppDatabase,
  input: { companyId: string; cnpj: string; text: string; origem?: string },
): EnqueueChavesTextResult {
  const { validas, invalidas } = parseChavesNfe(input.text)
  const aceitas = validas.slice(0, MAX_CHAVES_PER_ENQUEUE)
  const excedentes = validas.length - aceitas.length
  const result = enqueue(db, {
    companyId: input.companyId,
    cnpj: input.cnpj,
    chaves: aceitas,
    origem: input.origem ?? 'lote',
  })
  return { ...result, invalidas: [...invalidas, ...result.invalidas], excedentes }
}
