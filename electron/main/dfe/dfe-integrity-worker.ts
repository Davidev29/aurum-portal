import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { IPC } from '../../../shared/contracts'
import {
  emissionTimestamp,
  extractEmissionYmd,
  resolveDfeDirecao,
  resolveDfeDirecaoPasta,
} from '../../../shared/dfe-direcao'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import {
  clients,
  dfeDocuments,
  dfeNsuControl,
  dfeServiceNsuControl,
  type DfeDocumentRow,
} from '../db/schema'
import { appendAuditEvent } from '../db/repositories/audit'
import { runNfseColetaRound } from '../nfse/application/coleta-worker'
import { logger } from '../logger'
import {
  emitenteCnpjFromChave,
  modeloFromChave,
  numeroFromChave,
  serieFromChave,
} from './dfe-parser'
import {
  buildDfeFileName,
  buildDfeSubDir,
  fetchCompleteXmlByChave,
  resolveClientFolder,
  syncCompany,
} from './dfe-sync'
import { syncServiceCompany } from './dfe-sync-servico'
import { reconciliarEventosPendentesDfe } from './dfe-eventos'
import { reconcileDfeAcervoLayout } from './dfe-acervo-layout'
import { isCstatConsumoIndevido } from './dfe-servico-distribuicao'
import {
  classifySefazOutcome,
  formatOutcomeLog,
  type DfeSefazOutcomeCode,
  type DfeSefazOutcomeSeverity,
  type DfeSefazRetry,
} from './dfe-sync-outcome'
import { generateDfePdf, DFE_PDF_LAYOUT_PRODUCER } from './dfe-pdf'
import {
  assertSafeDfeWritePath,
  isDfePathContained,
  pickDfeVerifyDocumentSnapshot,
  sanitizeDfeErrorMessage,
  verifyDfeItemLocally,
  type DfeRenderPdfItemResult,
  type DfeRenderPdfJobItem,
  type DfeVerifyItemResult,
  type DfeVerifyJobItem,
} from './dfe-worker-protocol'
import {
  createDfeVerifyPool,
  resolveDfeWorkerPoolSize,
  type DfeVerifyExecutor,
} from './dfe-worker-client'
export { buildCanonicalResNFeXml } from './dfe-worker-protocol'
import { processarCiencia } from './dfe-manifestacao-job'
import {
  certificateCnpjOf,
  listDfeCertificateCandidates,
  resolveDfeTransportsAsync,
} from './dfe-transport'
import * as eventRepo from './repositories/dfe-events'
import * as inboxRepo from './repositories/dfe-inbox'
import * as jobsRepo from './repositories/dfe-jobs'
import { processPdfJobs, enqueuePdfJob, derivePdfRelativePath } from './dfe-pdf-queue'
import * as nsuRepo from './repositories/dfe-nsu-control'
import * as serviceNsuRepo from './repositories/dfe-service-nsu-control'
import { reconciliarColetaDfe, type DfeReconciliationKind } from './dfe-reconciliation'
import { loadDfeCompanyOwnership } from './dfe-ownership'
import { listClients } from '../db/repositories/clients'
import { recuperarArquivosFaltantes } from '../nfse/application/tomadas-service'
import { resolverStatusPersistido } from './dfe-status-policy'

/** Intervalo padrão entre varreduras locais do Worker Bot (60s). */
export const DEFAULT_DFE_WORKER_INTERVAL_MS = 60_000

/**
 * Cooldown mínimo obrigatório por CNPJ entre consultas automáticas à SEFAZ
 * (60 minutos conforme NT 2014.002 para evitar cStat 656 Consumo Indevido).
 */
export const SEFAZ_MIN_POLL_COOLDOWN_MS = 60 * 60 * 1000

/** Fatia de ingestão por empresa/serviço em cada ronda (lotes de 50). */
export const WORKER_MAX_BATCHES_PER_COMPANY = 40
/** Teto de PDFs gerados pela fila em cada ronda. */
export const WORKER_PDF_JOBS_PER_SWEEP = 500
/** Teto de PDFs gerados inline na varredura de integridade por ronda. */
export const WORKER_PDF_INLINE_BUDGET = 200
/** Documentos por lote despachado ao pool de verificação DF-e (Fase 2). */
export const DFE_VERIFY_CHUNK_SIZE = 50

/** Modo do pool DF-e: `off` inline, `shadow` compara sem aplicar, `on` pool vale. */
export type DfeVerifyWorkerMode = 'off' | 'shadow' | 'on'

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
  'remetente_cnpj',
  'remetente_nome',
  'expedidor_cnpj',
  'expedidor_nome',
  'recebedor_cnpj',
  'recebedor_nome',
  'consulta_cnpj',
] as const

export interface DfeIntegrityWorkerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  broadcast?: (channel: string, payload?: unknown) => void
  vault?: unknown
  rootPath?: string
  intervalMs?: number
  /** Se definido, usa agendamento diário ao final do dia (hora local, 0-23). Default 18. */
  runAtHour?: number
  /** Minuto da execução diária (0-59). Default 0. */
  runAtMinute?: number
  /** Força modo diário mesmo com intervalMs. Default: daily se intervalMs não informado. */
  dailyMode?: boolean
  sefazCooldownMs?: number
  /** Pacing entre consultas SEFAZ de empresas distintas (default 1500ms; 0 desliga — testes). */
  sefazPacingMs?: number
  orphanLockTtlMs?: number
  ambiente?: 'producao' | 'homologacao'
  /**
   * Origem da ronda p/ trilha das coletas (`syncCompany`): 'worker' nas
   * rondas agendadas, 'boot' no catch-up inicial. Quem chama decide;
   * ausente, a ronda usa 'worker'.
   */
  origem?: string
  now?: () => number
  resolveTransport?: (
    companyId: string,
  ) => { fetchImpl: typeof fetch; certificateId?: string } | undefined
  /** Se false, executa apenas os reparos locais sem consultar a SEFAZ. Default: true */
  enableAutoSync?: boolean
  /**
   * Atraso da ronda catch-up de boot (ms). O boot roda no processo principal
   * (o mesmo que responde todo IPC): dispará-la junto da abertura disputava
   * CPU/IO com a primeira pintura e congelava a interface. Default: 0
   * (imediato — preserva o comportamento/tests); o boot do app passa 20s.
   */
  bootDelayMs?: number
  /** Se false, não dispara manifestação automática de ciência 210210. Default: true */
  enableAutoCiencia?: boolean
  /**
   * Executor da fase local do sweep (Fase 2). Ausente + env
   * `AURUMBIT_DFE_WORKER_MODE` desligado = caminho inline atual.
   */
  verifyExecutor?: DfeVerifyExecutor
  /** Override do modo do pool; sem ele vale o env (default `off` sem executor). */
  verifyWorkerMode?: DfeVerifyWorkerMode
}

interface PreparedDfeVerifyDoc {
  row: DfeDocumentRow
  effectiveCompanyId: string
  ownershipChanged: boolean
  item: DfeVerifyJobItem
  prepError?: string
}

interface ApprovedPdfRender {
  prep: PreparedDfeVerifyDoc
  outdated: boolean
}

export interface DfeIntegritySweepResult {
  ok: boolean
  ranAt: string
  executedAt: string
  durationMs: number
  orphanLocksHealed: number
  expiredBackoffsCleared: number
  errorLocksCleared?: number
  /** XMLs migrados/arquivados para a pasta estruturada do cliente nesta ronda. */
  clientFoldersArchived?: number
  /** Documentos reatribuídos à empresa emitente/destinatária correta (ou duplicatas removidas). */
  ownershipRepaired?: number
  /** PDFs regerados porque o layout arquivado não é o atual (Producer diverge). */
  pdfsRegenerated?: number
  /** Documentos completados via consulta por chave (consChNFe) nesta ronda. */
  completosPorChave?: number
  /** Documentos ainda em resumo ao fim da ronda (pendentes de completude). */
  pendingCienciaCount?: number
  /** Itens do inbox durável aguardando aplicação (retry de infra). */
  inboxReceived?: number
  /** Itens em quarentena abertos (raw preservado, aguardando correção/replay). */
  quarantinedOpen?: number
  /**
   * Resumo aditivo da reconciliação NSU×persistidos ao fim da ronda
   * (Frente C2): `findings` é o total de achados; `porKind`/`porEmpresa`
   * agregam sem dump. Ausente quando a ronda não executou (early-return)
   * ou quando a reconciliação falhou isolada.
   */
  reconciliation?: {
    checked: number
    findings: number
    porKind: Partial<Record<DfeReconciliationKind, number>>
    porEmpresa: Record<string, number>
    generatedAtISO: string
  }
  /** Jobs de PDF concluídos pela fila nesta ronda. */
  pdfJobsProcessed?: number
  /**
   * Organização do acervo legado no disco (layout antigo sem ENTRADA/SAIDA ou
   * raiz dfe/<empresa>): arquivos movidos para quarentena ou restaurados no
   * caminho canônico. Nada é apagado.
   */
  acervoLayout?: {
    scanned: number
    quarantined: number
    restored: number
    skipped: number
    errors: number
  }
  /**
   * Resumo do passo NFS-e (coleta ADN) desta ronda. Ausente quando a ronda
   * não executou (early-return) ou o passo falhou isolado.
   */
  nfseCollection?: {
    ran: boolean
    reason?: string
    empresasConsultadas: number
    empresasPuladas: number
    empresasErro: number
    /** Empresas puladas por não terem certificado A1 com PFX no cofre. */
    empresasSemCertificado?: number
    encontradas: number
    novas: number
    atualizadas: number
    hasMore: number
  }
  /** Arquivos NFS-e ausentes recuperados pela varredura de integridade. */
  nfseFilesRecovered?: {
    xml: number
    pdf: number
    restantes: number
    falhas: number
  }
  /** Jobs mortos (DLQ) acumulados. */
  deadJobs?: number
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
  /** Coletados nesta ronda pelos serviços de distribuição CT-e/MDF-e. */
  documentsCollectedCte?: number
  documentsCollectedMdfe?: number
  eventsCollectedCte?: number
  eventsCollectedMdfe?: number
  repairedCount: number
  totalRepairs: number
  message: string
  errors: string[]
  /** Desfecho individual por CNPJ/serviço — fonte única para status e UI. */
  perCnpj?: DfeCnpjSweepResult[]
}

export interface DfeWorkerStatus {
  active: boolean
  running: boolean
  state: 'idle' | 'running' | 'monitoring' | 'throttled'
  lastSweepAt: string | null
  nextSweepAt: string | null
  /** Última consulta SEFAZ concluída (qualquer CNPJ) e próxima janela permitida. */
  lastConsultationAt: string | null
  nextConsultationAt: string | null
  /** CNPJs atualmente dentro do intervalo mínimo/backoff SEFAZ. */
  companiesInCooldown: number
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
  /** PDFs regerados com o layout atual (acumulado das rondas). */
  pdfsRegenerated: number
  anti656Protected: boolean
  /** Contadores operacionais do pipeline durável (inbox/quarentena/jobs). */
  inboxReceived?: number
  quarantinedOpen?: number
  pendingJobs?: number
  deadJobs?: number
  pdfPending?: number
  lastMessage: string | null
  summaryText: string
  lastSweepResult: DfeIntegritySweepResult | null
  /** Última ronda: desfecho de cada CNPJ consultado/adiado. */
  lastSweepPerCnpj?: DfeCnpjSweepResult[]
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
  pdfsRegenerated: number
  totalRepairs: number
  lastSweepResult: DfeIntegritySweepResult | null
  lastSweepPerCnpj: DfeCnpjSweepResult[]
  deps: DfeIntegrityWorkerDeps | null
  stopFn: (() => Promise<void>) | null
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
  pdfsRegenerated: 0,
  totalRepairs: 0,
  lastSweepResult: null,
  lastSweepPerCnpj: [],
  deps: null,
  stopFn: null,
}

let sweepInFlightPromise: Promise<DfeIntegritySweepResult> | null = null

function onlyDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

function pickStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/** Polos reais do resumo persistido (fallback quando a coluna está nula). */
function polosFromRawResumo(raw: string | null | undefined): {
  emitenteCnpj: string | null
  destinatarioCnpj: string | null
  tomadorCnpj: string | null
  autXmlCnpjs: string[]
} {
  const empty = {
    emitenteCnpj: null,
    destinatarioCnpj: null,
    tomadorCnpj: null,
    autXmlCnpjs: [] as string[],
  }
  if (!raw) return empty
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>
    const autXmlCnpjs: string[] = []
    for (const key of ['autXmlCnpjs', 'autorizadosCnpj']) {
      const value = obj[key]
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string' && item.trim()) autXmlCnpjs.push(item.trim())
        }
      }
    }
    return {
      emitenteCnpj: pickStr(obj.cnpj),
      destinatarioCnpj: pickStr(obj.destinatarioCnpj),
      tomadorCnpj: pickStr(obj.tomadorCnpj),
      autXmlCnpjs,
    }
  } catch {
    return empty
  }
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

// ---------------------------------------------------------------------------
// Fase 2 — pool de verificação DF-e: modo, pool default e fallback inline
// ---------------------------------------------------------------------------

let defaultDfeVerifyExecutor: DfeVerifyExecutor | null = null

function getDefaultDfeVerifyExecutor(): DfeVerifyExecutor {
  if (!defaultDfeVerifyExecutor) {
    defaultDfeVerifyExecutor = createDfeVerifyPool()
  }
  return defaultDfeVerifyExecutor
}

function forgetDefaultDfeVerifyExecutor(executor: DfeVerifyExecutor): void {
  if (defaultDfeVerifyExecutor === executor) defaultDfeVerifyExecutor = null
}

/**
 * Modo efetivo: `verifyWorkerMode` > env `AURUMBIT_DFE_WORKER_MODE` >
 * `on` quando um executor foi injetado, `off` caso contrário (comportamento
 * atual byte a byte sem executor e sem env).
 */
export function resolveDfeVerifyWorkerMode(
  deps: Pick<DfeIntegrityWorkerDeps, 'verifyExecutor' | 'verifyWorkerMode'>,
): DfeVerifyWorkerMode {
  if (deps.verifyWorkerMode) return deps.verifyWorkerMode
  const raw = (process.env.AURUMBIT_DFE_WORKER_MODE ?? '').trim().toLowerCase()
  if (raw === 'off' || raw === 'shadow' || raw === 'on') return raw
  return deps.verifyExecutor ? 'on' : 'off'
}

async function runInlineDfeVerifyBatch(
  items: DfeVerifyJobItem[],
  writes: boolean,
  isStopped: () => boolean,
): Promise<DfeVerifyItemResult[]> {
  const results: DfeVerifyItemResult[] = []
  for (const item of items) {
    if (isStopped()) break
    results.push(await verifyDfeItemLocally(item, { writes }))
  }
  return results
}

/** Campos comparados no modo shadow (projeção dry-run dos dois lados). */
function dfeShadowDivergedFields(
  worker: DfeVerifyItemResult,
  inline: DfeVerifyItemResult,
): string[] {
  const fields: Array<[string, unknown, unknown]> = [
    ['diskHash', worker.diskHash, inline.diskHash],
    ['intacto', worker.intacto, inline.intacto],
    ['parseable', worker.parseable, inline.parseable],
    ['completo', worker.completo, inline.completo],
    ['parsed', worker.parsed, inline.parsed],
    ['resParseable', worker.resParseable ?? false, inline.resParseable ?? false],
    ['verified', worker.verified ?? false, inline.verified ?? false],
    ['wouldRepair', worker.wouldRepair ?? false, inline.wouldRepair ?? false],
    ['wouldArchive', worker.wouldArchive ?? false, inline.wouldArchive ?? false],
    ['missingServico', worker.missingServico ?? false, inline.missingServico ?? false],
    ['currentXmlPath', worker.currentXmlPath, inline.currentXmlPath],
    ['currentXmlHash', worker.currentXmlHash, inline.currentXmlHash],
    ['pdf.state', worker.pdf.state, inline.pdf.state],
  ]
  return fields
    .filter(([, a, b]) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null))
    .map(([name]) => name)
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
    errorLocksCleared: 0,
    clientFoldersArchived: 0,
    ownershipRepaired: 0,
    pdfsRegenerated: 0,
    completosPorChave: 0,
    pendingCienciaCount: 0,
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
    perCnpj: [],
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
/**
 * Desfecho de UM par (empresa, CNPJ consultado, serviço) na ronda.
 * Cada CNPJ é tratado individualmente: falha, pulo local e sucesso nunca são
 * agregados antes de serem registrados — a UI não precisa inferir resultado.
 */
export interface DfeCnpjSweepResult {
  companyId: string
  companyName: string
  cnpj: string
  service: 'nfe' | 'cte' | 'mdfe'
  ambiente: string
  outcome: DfeSefazOutcomeCode
  severity: DfeSefazOutcomeSeverity
  message: string
  action: string
  retry: DfeSefazRetry
  /** null quando a SEFAZ não chegou a ser chamada (pulo local/sem certificado). */
  cStat: string | null
  /** Motivo curto e sanitizado (sem CNPJ/CPF/chave). */
  reason?: string
  /** true quando houve chamada real à SEFAZ neste item. */
  consultouSefaz: boolean
  documentos: number
  eventos: number
  nextRetryAt: string | null
}

export interface DfeCasUpdateResult {
  status: string
  /** true quando o CAS no status da leitura venceu (sem corrida). */
  casAplicado: boolean
}

/**
 * Reparo de documento com CAS no status (D2): o patch foi calculado sobre uma
 * leitura antiga (`row.status`); se outra lane gravou um terminal nesse meio
 * tempo, um UPDATE cego sobrescreveria CANCELADO com o status velho. O UPDATE
 * condiciona-se ao status lido; perdendo o CAS, relê o valor ATUAL e reaplica a
 * política (terminal nunca regride) antes de gravar o restante do patch.
 */
export function aplicarPatchDocumentoComCas(
  db: AppDatabase,
  row: Pick<DfeDocumentRow, 'id' | 'status'>,
  patch: Partial<DfeDocumentRow>,
  statusDesejado: string,
): DfeCasUpdateResult {
  const statusCas = resolverStatusPersistido(row.status, statusDesejado)
  const res = db
    .update(dfeDocuments)
    .set({ ...patch, status: statusCas })
    .where(and(eq(dfeDocuments.id, row.id), eq(dfeDocuments.status, row.status)))
    .run()
  if (Number(res.changes) > 0) return { status: statusCas, casAplicado: true }
  const atual = db
    .select({ status: dfeDocuments.status })
    .from(dfeDocuments)
    .where(eq(dfeDocuments.id, row.id))
    .get()
  const final = resolverStatusPersistido(atual?.status, statusDesejado)
  db.update(dfeDocuments)
    .set({ ...patch, status: final })
    .where(eq(dfeDocuments.id, row.id))
    .run()
  return { status: final, casAplicado: false }
}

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
  // Sem pasta base de salvamento (nem rootPath explícito) a coleta/integridade
  // não pode arquivar nem verificar arquivos: a ronda aguarda a configuração em
  // vez de cair no diretório padrão ~/AurumBit/dfe-storage.
  if (!(deps.rootPath ?? settings.filesRoot?.path)) {
    return emptySweepResult(startedMs, 'Pasta de arquivos não configurada')
  }

  if (sweepInFlightPromise) {
    return sweepInFlightPromise
  }

  const execute = async (): Promise<DfeIntegritySweepResult> => {
    runtimeState.running = true
    const db = deps.db
    const sefazCooldownMs = deps.sefazCooldownMs ?? SEFAZ_MIN_POLL_COOLDOWN_MS
    const orphanLockTtlMs = deps.orphanLockTtlMs ?? ORPHAN_LOCK_TTL_MS
    const ambiente = deps.ambiente ?? 'producao'
    const origemColeta = deps.origem ?? 'worker'
    const rootPath =
      deps.rootPath ??
      settings.filesRoot?.path ??
      path.join(os.homedir(), 'AurumBit', 'dfe-storage')

    let orphanLocksHealed = 0
    let expiredBackoffsCleared = 0
    let errorLocksCleared = 0
    let clientFoldersArchived = 0
    let ownershipRepaired = 0
    // Reset de NSU por migração de titularidade: registrado por par
    // (companyId, cnpj, serviço) efetivamente migrado logo abaixo (após o
    // companyMap) — nunca por empresa inteira como efeito colateral.
    let documentsChecked = 0
    let verifiedXmlCount = 0
    let xmlRepaired = 0
    let metadataBackfilled = 0
    let cienciaManifested = 0
    let companiesSynced = 0
    const consultasPorServico = new Map<string, number>()
    let companiesSkippedCooldown = 0
    let documentsCollected = 0
    let eventsCollected = 0
    let documentsCollectedCte = 0
    let documentsCollectedMdfe = 0
    let eventsCollectedCte = 0
    let eventsCollectedMdfe = 0
    let pdfsRegenerated = 0
    let pdfInlineGenerated = 0
    let pdfJobsProcessed = 0
    let completosPorChave = 0
    const errors: string[] = []
    const perCnpj: DfeCnpjSweepResult[] = []

    /**
     * Registra o desfecho individual e devolve o texto a ser exibido/logado.
     * Só erros reais entram em `errors`; pulo local é informação, não falha.
     */
    const recordCnpj = (
      item: Omit<DfeCnpjSweepResult, 'message' | 'action' | 'severity' | 'retry'> &
        Partial<Pick<DfeCnpjSweepResult, 'message' | 'action' | 'severity' | 'retry'>> & {
          detalhe?: string
          classificacao?: ReturnType<typeof classifySefazOutcome>
        },
    ): DfeSefazOutcomeCode => {
      const { detalhe, classificacao, ...base } = item
      const outcome: ReturnType<typeof classifySefazOutcome> =
        classificacao ??
        (item.severity
          ? {
              code: item.outcome,
              severity: item.severity,
              message: item.message ?? item.outcome,
              action: item.action ?? '',
              retry: item.retry ?? 'nao',
              cStat: item.cStat,
            }
          : classifySefazOutcome({
              cStat: item.cStat,
              erro: detalhe,
              puloLocal: item.cStat === null,
            }))
      const entry: DfeCnpjSweepResult = {
        companyId: base.companyId,
        companyName: base.companyName,
        cnpj: base.cnpj,
        service: base.service,
        ambiente: base.ambiente,
        outcome: base.outcome,
        cStat: base.cStat,
        consultouSefaz: base.consultouSefaz,
        documentos: base.documentos,
        eventos: base.eventos,
        nextRetryAt: base.nextRetryAt,
        reason: base.reason,
        severity: outcome.severity,
        message: outcome.message,
        action: outcome.action,
        retry: outcome.retry,
      }
      perCnpj.push(entry)
      if (outcome.severity === 'erro') {
        errors.push(
          formatOutcomeLog({
            companyId: entry.companyId,
            cnpj: entry.cnpj,
            servico: entry.service,
            outcome,
            detalhe,
          }),
        )
        if (detalhe) entry.reason = detalhe.slice(0, 240)
      } else if (detalhe) {
        entry.reason = detalhe.slice(0, 240)
      }
      deps.broadcast?.(IPC.events.dfeProgress, {
        stage: outcome.severity === 'erro' ? 'error' : 'completed',
        companyId: entry.companyId,
        companyName: entry.companyName,
        cnpj: entry.cnpj,
        service: entry.service,
        outcome: entry.outcome,
        cStat: entry.cStat,
        message: `${entry.companyName}: ${entry.message}`,
        action: entry.action,
      })
      return entry.outcome
    }

    try {
      ensureDfeMetadataColumns(db)

      // -----------------------------------------------------------------------
      // 1A & 1B. Auto-Healing de `dfe_nsu_control` (locks órfãos, backoffs,
      //          erros transitórios e linhas de CNPJ da AC / não vinculadas)
      // -----------------------------------------------------------------------
      const currentMs = nowFn()
      const currentIso = new Date(currentMs).toISOString()
      // Healing por LINHA (companyId+cnpj+ambiente): sem o ambiente no WHERE,
      // um update afetaria o cursor do outro ambiente do mesmo CNPJ.
      const nsuRows = db.select().from(dfeNsuControl).all()

      for (const nsuRow of nsuRows) {
        if (isStopped()) break

        // Remove registros espúrios em dfe_nsu_control cujo CNPJ não pertence
        // à empresa nem a nenhum certificado válido dela (ex.: CNPJ da AC extraído
        // antes do fix de cnpjFromSubjectDn).
        const validCertCnpjs = new Set(
          listDfeCertificateCandidates(db, nsuRow.companyId, currentMs)
            .map((c) => certificateCnpjOf(c))
            .filter((d) => d.length === 14),
        )
        const companyRow = db
          .select({ document: clients.document })
          .from(clients)
          .where(eq(clients.id, nsuRow.companyId))
          .get()
        const companyDocDigits = onlyDigits(companyRow?.document)
        const isOwnedCnpj = nsuRow.cnpj === companyDocDigits || validCertCnpjs.has(nsuRow.cnpj)
        if (!isOwnedCnpj && validCertCnpjs.size > 0) {
          db.delete(dfeNsuControl)
            .where(
              and(
                eq(dfeNsuControl.companyId, nsuRow.companyId),
                eq(dfeNsuControl.cnpj, nsuRow.cnpj),
                eq(dfeNsuControl.ambiente, nsuRow.ambiente),
              ),
            )
            .run()
          continue
        }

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
                  eq(dfeNsuControl.ambiente, nsuRow.ambiente),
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
          if (
            !nsuRow.backoffUntil ||
            !Number.isFinite(backoffUntilMs) ||
            backoffUntilMs <= currentMs
          ) {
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
                  eq(dfeNsuControl.ambiente, nsuRow.ambiente),
                ),
              )
              .run()
            expiredBackoffsCleared += 1
          }
        } else if (nsuRow.status === 'error') {
          // Reconciliação: erro anterior não pode bloquear a coleta para sempre.
          // Volta para 'idle' para a próxima ronda tentar novamente (com NSU preservado).
          db.update(dfeNsuControl)
            .set({
              status: 'idle',
              lastError: 'Reconciliado pelo worker (retry na próxima ronda)',
              updatedAt: currentIso,
            })
            .where(
              and(
                eq(dfeNsuControl.companyId, nsuRow.companyId),
                eq(dfeNsuControl.cnpj, nsuRow.cnpj),
                eq(dfeNsuControl.ambiente, nsuRow.ambiente),
              ),
            )
            .run()
          errorLocksCleared += 1
        }
      }

      // 1A (serviços CT-e/MDF-e): mesmo healing sobre dfe_service_nsu_control —
      // nunca toca nas linhas da NF-e nem mistura cursores entre serviços.
      try {
        const svcRows = serviceNsuRepo.listAll(db)
        for (const svcRow of svcRows) {
          if (isStopped()) break
          const svcWhere = and(
            eq(dfeServiceNsuControl.companyId, svcRow.companyId),
            eq(dfeServiceNsuControl.cnpj, svcRow.cnpj),
            eq(dfeServiceNsuControl.service, svcRow.service),
            eq(dfeServiceNsuControl.ambiente, svcRow.ambiente),
          )
          const validCertCnpjs = new Set(
            listDfeCertificateCandidates(db, svcRow.companyId, currentMs)
              .map((c) => certificateCnpjOf(c))
              .filter((d) => d.length === 14),
          )
          const companyRow = db
            .select({ document: clients.document })
            .from(clients)
            .where(eq(clients.id, svcRow.companyId))
            .get()
          const companyDocDigits = onlyDigits(companyRow?.document)
          const isOwnedCnpj = svcRow.cnpj === companyDocDigits || validCertCnpjs.has(svcRow.cnpj)
          if (!isOwnedCnpj && validCertCnpjs.size > 0) {
            db.delete(dfeServiceNsuControl).where(svcWhere).run()
            continue
          }
          if (svcRow.status === 'running') {
            const updatedMs = Date.parse(svcRow.updatedAt)
            if (!Number.isFinite(updatedMs) || currentMs - updatedMs >= orphanLockTtlMs) {
              db.update(dfeServiceNsuControl)
                .set({
                  status: 'idle',
                  lastError: 'Lock orfao destravado automaticamente pelo worker',
                  updatedAt: currentIso,
                })
                .where(svcWhere)
                .run()
              orphanLocksHealed += 1
            }
          } else if (svcRow.status === 'backoff') {
            const backoffUntilMs = svcRow.backoffUntil ? Date.parse(svcRow.backoffUntil) : 0
            if (
              !svcRow.backoffUntil ||
              !Number.isFinite(backoffUntilMs) ||
              backoffUntilMs <= currentMs
            ) {
              db.update(dfeServiceNsuControl)
                .set({ status: 'idle', backoffUntil: null, updatedAt: currentIso })
                .where(svcWhere)
                .run()
              expiredBackoffsCleared += 1
            }
          } else if (svcRow.status === 'error') {
            db.update(dfeServiceNsuControl)
              .set({
                status: 'idle',
                lastError: 'Reconciliado pelo worker (retry na próxima ronda)',
                updatedAt: currentIso,
              })
              .where(svcWhere)
              .run()
            errorLocksCleared += 1
          }
        }
      } catch {
        // Banco pré-v33 (sem a tabela de serviço): healing da NF-e já ocorreu.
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
      // Propriedade por empresa (fonte única): cadastro + certificados com
      // vínculo explícito (matriz/filial). autXML e raiz-8 sem vínculo NÃO
      // tornam um CNPJ da empresa. Cacheado por ronda/empresa.
      // -----------------------------------------------------------------------
      const ownership = loadDfeCompanyOwnership(db)
      const companyCnpjSetCache = new Map<string, Set<string>>()
      const companyCnpjSetFor = (companyId: string): Set<string> => {
        const cached = companyCnpjSetCache.get(companyId)
        if (cached) return cached
        const set = new Set(ownership.byCompany.get(companyId) ?? [])
        companyCnpjSetCache.set(companyId, set)
        return set
      }
      const cnpjInCompanySet = (digits: string, set: Set<string>): boolean =>
        Boolean(digits) && set.has(digits)
      const companyIdByDocumentCnpj = new Map(ownership.byDocument)
      const findCompanyIdByCnpj = (digits: string): string | undefined => {
        if (!digits) return undefined
        return ownership.byDocument.get(digits) ?? ownership.byCnpj.get(digits)
      }

      // Migrações de titularidade que autorizam reset de NSU: chaveadas pelo
      // par (companyId, cnpj, serviço) EFETIVAMENTE migrado. O reset (seção
      // 1D3) só toca esses pares — nunca outra empresa/CNPJ/serviço.
      type NsuResetService = 'nfe' | 'cte' | 'mdfe'
      interface NsuResetMigration {
        companyId: string
        cnpj: string
        service: NsuResetService
        toCnpjs: Set<string>
        toCompanyIds: Set<string>
        reasons: Set<string>
      }
      const nsuResetMigrations = new Map<string, NsuResetMigration>()
      const recordNsuResetMigration = (args: {
        fromCompanyId: string
        fromCnpj: string
        toCompanyId: string
        toCnpj: string
        service: NsuResetService
        reason: string
      }): void => {
        if (!args.fromCompanyId || !args.fromCnpj) return
        const key = `${args.fromCompanyId}|${args.fromCnpj}|${args.service}`
        let mig = nsuResetMigrations.get(key)
        if (!mig) {
          mig = {
            companyId: args.fromCompanyId,
            cnpj: args.fromCnpj,
            service: args.service,
            toCnpjs: new Set<string>(),
            toCompanyIds: new Set<string>(),
            reasons: new Set<string>(),
          }
          nsuResetMigrations.set(key, mig)
        }
        if (args.toCnpj) mig.toCnpjs.add(args.toCnpj)
        if (args.toCompanyId) mig.toCompanyIds.add(args.toCompanyId)
        if (args.reason) mig.reasons.add(args.reason)
      }

      // -----------------------------------------------------------------------
      // 1F. Coleta Automática Nativa com Throttling SEFAZ (anti-656: 60 min)
      // -----------------------------------------------------------------------
      if (deps.enableAutoSync !== false && !isStopped()) {
        const activePjCompanies = clientRows.filter((c) => {
          if (c.status !== 'active') return false
          const d = onlyDigits(c.document)
          if (c.type === 'PJ' || d.length === 14) return true
          return listDfeCertificateCandidates(db, c.id, nowFn()).length > 0
        })

        // Priorização justa no round-robin entre empresas:
        // 1) empresas com lotes pendentes na SEFAZ (ultNsu < maxNsu);
        // 2) empresas que nunca sincronizaram (sem linha em dfe_nsu_control);
        // 3) empresas com lastSyncAt mais antigo.
        const nsuSnapshot = db.select().from(dfeNsuControl).all()
        const serviceSnapshot: Array<{
          companyId: string
          ultNsu: string
          maxNsu: string
          lastSyncAt: string | null
        }> = (() => {
          try {
            return serviceNsuRepo.listAll(db)
          } catch {
            return []
          }
        })()
        const nsuByCompany = new Map<
          string,
          Array<(typeof nsuSnapshot)[number] | (typeof serviceSnapshot)[number]>
        >()
        for (const r of [...nsuSnapshot, ...serviceSnapshot]) {
          const list = nsuByCompany.get(r.companyId) ?? []
          list.push(r)
          nsuByCompany.set(r.companyId, list)
        }
        const priorityScore = (companyId: string): number => {
          const rows = nsuByCompany.get(companyId) ?? []
          if (rows.length === 0) return -2_000_000_000_000
          const hasPending = rows.some(
            (r) => r.maxNsu && r.maxNsu !== '000000000000000' && r.ultNsu < r.maxNsu,
          )
          if (hasPending) return -3_000_000_000_000
          const oldestSync = Math.min(
            ...rows.map((r) => (r.lastSyncAt ? Date.parse(r.lastSyncAt) || 0 : 0)),
          )
          return oldestSync
        }
        activePjCompanies.sort((a, b) => priorityScore(a.id) - priorityScore(b.id))

        for (const company of activePjCompanies) {
          if (isStopped()) break
          const rawCompanyDigits = onlyDigits(company.document)
          const certCandidatesPre = listDfeCertificateCandidates(db, company.id, nowFn())
          const companyCnpj =
            rawCompanyDigits.length === 14
              ? rawCompanyDigits
              : certificateCnpjOf(certCandidatesPre[0] ?? {}) || rawCompanyDigits

          // Pré-checagem barata (somente banco, sem PowerShell): se TODOS os
          // pares CNPJ×serviço desta empresa estão inelegíveis (lock em
          // andamento, backoff, cooldown de 1 h, recuo pós-656 ou limite de
          // sessão), registra exatamente os mesmos skips do laço interno e
          // NÃO resolve transportes — resolver exporta o PFX de cada
          // certificado via `powershell.exe`, custo pago hoje inclusive por
          // empresas que seriam ignoradas logo em seguida. Quando qualquer
          // par está elegível (ou há candidato de CNPJ desconhecido), o fluxo
          // segue idêntico ao anterior, com as checagens autoritativas no laço.
          if (!deps.resolveTransport && certCandidatesPre.length > 0) {
            const servicosPreCheck: Array<'nfe' | 'cte' | 'mdfe'> = [
              'nfe',
              ...(settings.dfeCteEnabled === true ? (['cte'] as const) : []),
              ...(settings.dfeMdfeEnabled === true ? (['mdfe'] as const) : []),
            ]
            const candidateCnpjs = [
              ...new Set(
                certCandidatesPre.map((c) => certificateCnpjOf(c)).filter((v) => v.length === 14),
              ),
            ]
            const hasUnknownCandidate = certCandidatesPre.some(
              (c) => certificateCnpjOf(c).length !== 14,
            )
            if (!hasUnknownCandidate && candidateCnpjs.length > 0) {
              type PreSkip = {
                cnpj: string
                servico: 'nfe' | 'cte' | 'mdfe'
                kind: 'running' | 'skip'
                classificacao?: ReturnType<typeof classifySefazOutcome>
                reason: string
                nextRetryAt: string | null
              }
              const preSkips: PreSkip[] = []
              let anyEligible = false
              const pollNowPreMs = nowFn()
              outerPreCheck: for (const cnpjPre of candidateCnpjs) {
                for (const servicoPre of servicosPreCheck) {
                  const ctrlPre =
                    servicoPre === 'nfe'
                      ? nsuRepo.get(db, company.id, cnpjPre, ambiente)
                      : serviceNsuRepo.get(db, company.id, cnpjPre, servicoPre, ambiente)
                  if (ctrlPre) {
                    if (ctrlPre.status === 'running') {
                      preSkips.push({
                        cnpj: cnpjPre,
                        servico: servicoPre,
                        kind: 'running',
                        reason: 'lock-running',
                        nextRetryAt: null,
                      })
                      continue
                    }
                    const backoffPreMs = ctrlPre.backoffUntil ? Date.parse(ctrlPre.backoffUntil) : 0
                    if (
                      ctrlPre.backoffUntil &&
                      Number.isFinite(backoffPreMs) &&
                      backoffPreMs > pollNowPreMs
                    ) {
                      preSkips.push({
                        cnpj: cnpjPre,
                        servico: servicoPre,
                        kind: 'skip',
                        classificacao: classifySefazOutcome({ erro: 'throttled: backoff' }),
                        reason: 'backoff-656',
                        nextRetryAt: ctrlPre.backoffUntil,
                      })
                      continue
                    }
                    const hasPendingPre =
                      Boolean(ctrlPre.maxNsu) &&
                      ctrlPre.maxNsu !== '000000000000000' &&
                      ctrlPre.ultNsu < ctrlPre.maxNsu
                    const lastSyncPreMs = ctrlPre.lastSyncAt ? Date.parse(ctrlPre.lastSyncAt) : 0
                    if (
                      !hasPendingPre &&
                      ctrlPre.lastSyncAt &&
                      Number.isFinite(lastSyncPreMs) &&
                      pollNowPreMs - lastSyncPreMs < sefazCooldownMs
                    ) {
                      preSkips.push({
                        cnpj: cnpjPre,
                        servico: servicoPre,
                        kind: 'skip',
                        classificacao: classifySefazOutcome({ erro: 'throttled: cooldown-1h' }),
                        reason: 'intervalo-1h',
                        nextRetryAt: new Date(lastSyncPreMs + sefazCooldownMs).toISOString(),
                      })
                      continue
                    }
                    if (!hasPendingPre && ctrlPre.lastError && ctrlPre.lastError.includes('656')) {
                      const errUpdatedPreMs = Date.parse(ctrlPre.updatedAt)
                      if (
                        Number.isFinite(errUpdatedPreMs) &&
                        pollNowPreMs - errUpdatedPreMs < sefazCooldownMs
                      ) {
                        preSkips.push({
                          cnpj: cnpjPre,
                          servico: servicoPre,
                          kind: 'skip',
                          classificacao: classifySefazOutcome({ erro: 'throttled: backoff' }),
                          reason: 'recuo-apos-656',
                          nextRetryAt: new Date(errUpdatedPreMs + sefazCooldownMs).toISOString(),
                        })
                        continue
                      }
                    }
                  }
                  if ((consultasPorServico.get(servicoPre) ?? 0) >= 19) {
                    preSkips.push({
                      cnpj: cnpjPre,
                      servico: servicoPre,
                      kind: 'skip',
                      classificacao: classifySefazOutcome({ erro: 'session-limit' }),
                      reason: 'orcamento-sessao',
                      nextRetryAt: null,
                    })
                    continue
                  }
                  anyEligible = true
                  break outerPreCheck
                }
              }
              if (!anyEligible) {
                for (const pre of preSkips) {
                  const basePre = {
                    companyId: company.id,
                    companyName: company.name,
                    cnpj: pre.cnpj,
                    service: pre.servico,
                    ambiente,
                    consultouSefaz: false,
                    documentos: 0,
                    eventos: 0,
                  }
                  if (pre.kind === 'running') {
                    recordCnpj({
                      ...basePre,
                      outcome: 'concorrencia',
                      severity: 'atencao',
                      message: 'Já existe uma consulta em andamento para este CNPJ.',
                      action: 'Aguardar a consulta atual; o resultado será reaproveitado.',
                      retry: 'proxima-janela',
                      cStat: null,
                      nextRetryAt: null,
                      reason: 'lock-running',
                    })
                  } else if (pre.classificacao) {
                    companiesSkippedCooldown += 1
                    recordCnpj({
                      ...basePre,
                      outcome: pre.classificacao.code,
                      severity: pre.classificacao.severity,
                      message: pre.classificacao.message,
                      action: pre.classificacao.action,
                      retry: pre.classificacao.retry,
                      cStat: pre.classificacao.cStat ?? null,
                      nextRetryAt: pre.nextRetryAt,
                      reason: pre.reason,
                    })
                  }
                }
                continue
              }
            }
          }

          // Resolve TODOS os e-CNPJ (certificados) desta empresa.
          let transports: Array<{ fetchImpl: typeof fetch; certificateId: string; cnpj: string }>
          try {
            transports = deps.resolveTransport
              ? [deps.resolveTransport(company.id)].filter(Boolean).map((t) => ({
                  fetchImpl: (t as { fetchImpl: typeof fetch }).fetchImpl,
                  certificateId: (t as { certificateId?: string }).certificateId ?? 'injected',
                  cnpj: companyCnpj,
                }))
              : await resolveDfeTransportsAsync(db, deps.vault, company.id, nowFn())
          } catch (err) {
            // Isolamento: falha de resolução de UMA empresa nunca para as demais.
            const msg = err instanceof Error ? err.message : String(err)
            recordCnpj({
              companyId: company.id,
              companyName: company.name,
              cnpj: companyCnpj,
              service: 'nfe',
              ambiente,
              outcome: 'sem-certificado',
              severity: 'erro',
              message: 'Não foi possível preparar o certificado digital desta empresa.',
              action: 'Verificar cofre/cadeia do certificado antes de repetir a consulta.',
              retry: 'proxima-janela',
              cStat: null,
              consultouSefaz: false,
              documentos: 0,
              eventos: 0,
              nextRetryAt: null,
              detalhe: msg.slice(0, 240),
            })
            continue
          }
          if (transports.length === 0) {
            // Visibilidade: empresa sem e-CNPJ válido no cofre não pode sumir em silêncio.
            recordCnpj({
              companyId: company.id,
              companyName: company.name,
              cnpj: companyCnpj,
              service: 'nfe',
              ambiente,
              outcome: 'sem-certificado',
              severity: 'erro',
              message: 'Não há certificado digital válido para este CNPJ.',
              action: 'Vincular um e-CNPJ ativo ao cliente no cofre e refazer a consulta.',
              retry: 'intervencao',
              cStat: null,
              consultouSefaz: false,
              documentos: 0,
              eventos: 0,
              nextRetryAt: null,
            })
            continue
          }

          // Serviços habilitados nesta ronda: NF-e sempre; CT-e/MDF-e só com
          // flag explícita. Orçamento de consultas é POR serviço (19/sessão
          // cada Ambiente Nacional), serializado pelo pacing existente.
          const servicosSweep: Array<'nfe' | 'cte' | 'mdfe'> = [
            'nfe',
            ...(settings.dfeCteEnabled === true ? (['cte'] as const) : []),
            ...(settings.dfeMdfeEnabled === true ? (['mdfe'] as const) : []),
          ]
          for (const transport of transports) {
            if (isStopped()) break
            const transportCnpj = transport.cnpj || companyCnpj
            for (const servicoSweep of servicosSweep) {
              if (isStopped()) break
              const ctrl =
                servicoSweep === 'nfe'
                  ? nsuRepo.get(db, company.id, transportCnpj, ambiente)
                  : serviceNsuRepo.get(db, company.id, transportCnpj, servicoSweep, ambiente)
              const pollNowMs = nowFn()

              const baseCnpjItem = {
                companyId: company.id,
                companyName: company.name,
                cnpj: transportCnpj,
                service: servicoSweep,
                ambiente,
                consultouSefaz: false,
                documentos: 0,
                eventos: 0,
              }
              const skip = (
                classificacao: ReturnType<typeof classifySefazOutcome>,
                reason: string,
                nextRetryAt: string | null = null,
              ): void => {
                companiesSkippedCooldown += 1
                recordCnpj({
                  ...baseCnpjItem,
                  outcome: classificacao.code,
                  severity: classificacao.severity,
                  message: classificacao.message,
                  action: classificacao.action,
                  retry: classificacao.retry,
                  cStat: classificacao.cStat,
                  nextRetryAt,
                  reason,
                })
              }

              if (ctrl) {
                if (ctrl.status === 'running') {
                  recordCnpj({
                    ...baseCnpjItem,
                    outcome: 'concorrencia',
                    severity: 'atencao',
                    message: 'Já existe uma consulta em andamento para este CNPJ.',
                    action: 'Aguardar a consulta atual; o resultado será reaproveitado.',
                    retry: 'proxima-janela',
                    cStat: null,
                    nextRetryAt: null,
                    reason: 'lock-running',
                  })
                  continue
                }
                const backoffMs = ctrl.backoffUntil ? Date.parse(ctrl.backoffUntil) : 0
                if (ctrl.backoffUntil && Number.isFinite(backoffMs) && backoffMs > pollNowMs) {
                  const classificacao = classifySefazOutcome({ erro: 'throttled: backoff' })
                  skip(classificacao, 'backoff-656', ctrl.backoffUntil)
                  continue
                }
                const hasPendingBatches =
                  Boolean(ctrl.maxNsu) &&
                  ctrl.maxNsu !== '000000000000000' &&
                  ctrl.ultNsu < ctrl.maxNsu
                const lastSyncMs = ctrl.lastSyncAt ? Date.parse(ctrl.lastSyncAt) : 0
                if (
                  !hasPendingBatches &&
                  ctrl.lastSyncAt &&
                  Number.isFinite(lastSyncMs) &&
                  pollNowMs - lastSyncMs < sefazCooldownMs
                ) {
                  const classificacao = classifySefazOutcome({ erro: 'throttled: cooldown-1h' })
                  skip(
                    classificacao,
                    'intervalo-1h',
                    new Date(lastSyncMs + sefazCooldownMs).toISOString(),
                  )
                  continue
                }
                if (!hasPendingBatches && ctrl.lastError && ctrl.lastError.includes('656')) {
                  const errUpdatedMs = Date.parse(ctrl.updatedAt)
                  if (Number.isFinite(errUpdatedMs) && pollNowMs - errUpdatedMs < sefazCooldownMs) {
                    const classificacao = classifySefazOutcome({ erro: 'throttled: backoff' })
                    skip(
                      classificacao,
                      'recuo-apos-656',
                      new Date(errUpdatedMs + sefazCooldownMs).toISOString(),
                    )
                    continue
                  }
                }
              }

              // Limite anti-656 por sessão POR SERVIÇO (~20 consultas reais):
              // o excedente fica para a próxima ronda, sem martelar a SEFAZ.
              const consultasServico = consultasPorServico.get(servicoSweep) ?? 0
              if (consultasServico >= 19) {
                skip(classifySefazOutcome({ erro: 'session-limit' }), 'orcamento-sessao')
                continue
              }
              consultasPorServico.set(servicoSweep, consultasServico + 1)

              // Pacing entre consultas SEFAZ (somente antes de disparar consulta real).
              if ((deps.sefazPacingMs ?? 2000) > 0) {
                await new Promise((resolve) => setTimeout(resolve, deps.sefazPacingMs ?? 2000))
              }
              if (isStopped()) break

              try {
                deps.broadcast?.(IPC.events.dfeProgress, {
                  stage: 'fetching',
                  companyId: company.id,
                  companyName: company.name,
                  cnpj: transportCnpj,
                  service: servicoSweep,
                  message: `Worker Bot: consultando distribuição DF-e${servicoSweep === 'nfe' ? '' : ` (${servicoSweep.toUpperCase()})`} para ${company.name}...`,
                })

                const syncRes =
                  servicoSweep === 'nfe'
                    ? await syncCompany(
                        db,
                        company.id,
                        transportCnpj,
                        ambiente,
                        transport.fetchImpl,
                        rootPath,
                        {
                          now: () => nowFn(),
                          maxBatches: WORKER_MAX_BATCHES_PER_COMPANY,
                          pdfJobsPerSync: 100,
                          verifyExecutor: deps.verifyExecutor,
                          origem: origemColeta,
                        },
                      )
                    : await syncServiceCompany(
                        db,
                        company.id,
                        transportCnpj,
                        servicoSweep,
                        ambiente,
                        transport.fetchImpl,
                        rootPath,
                        {
                          now: () => nowFn(),
                          maxBatches: WORKER_MAX_BATCHES_PER_COMPANY,
                          pdfJobsPerSync: 100,
                          verifyExecutor: deps.verifyExecutor,
                          cUF: (company as { uf?: string }).uf,
                        },
                      )

                if (isStopped()) break

                const throttled =
                  servicoSweep === 'nfe'
                    ? syncRes.cStat === '656'
                    : isCstatConsumoIndevido(servicoSweep, syncRes.cStat)
                if (throttled) {
                  const cooldownUntilIso = new Date(nowFn() + sefazCooldownMs).toISOString()
                  const motivo = syncRes.erro ?? `${syncRes.cStat} consumo indevido`
                  if (servicoSweep === 'nfe') {
                    nsuRepo.upsert(
                      db,
                      company.id,
                      transportCnpj,
                      {
                        status: 'backoff',
                        lastError: motivo,
                        // Não sobrescrever lastSyncAt: 656 NÃO é sincronização
                        // concluída. Fazia a UI mostrar a empresa como "atualizada".
                        backoffUntil: cooldownUntilIso,
                      },
                      ambiente,
                    )
                  } else {
                    serviceNsuRepo.upsert(db, company.id, transportCnpj, servicoSweep, ambiente, {
                      status: 'backoff',
                      lastError: motivo,
                      backoffUntil: cooldownUntilIso,
                    })
                  }
                  companiesSkippedCooldown += 1
                  recordCnpj({
                    ...baseCnpjItem,
                    outcome: 'consumo-indevido-656',
                    severity: 'erro',
                    message: 'A SEFAZ rejeitou a consulta por consumo indevido (cStat 656).',
                    action:
                      'Não reenviar manualmente: aguardar o backoff; o cursor do CNPJ foi preservado.',
                    retry: 'proxima-janela',
                    cStat: syncRes.cStat,
                    consultouSefaz: true,
                    documentos: 0,
                    eventos: 0,
                    nextRetryAt: cooldownUntilIso,
                    detalhe: motivo.slice(0, 240),
                  })
                } else if (!syncRes.erro) {
                  companiesSynced += 1
                  documentsCollected += syncRes.qtdDocumentos
                  eventsCollected += syncRes.qtdEventos
                  if (servicoSweep === 'cte') {
                    documentsCollectedCte += syncRes.qtdDocumentos
                    eventsCollectedCte += syncRes.qtdEventos
                  } else if (servicoSweep === 'mdfe') {
                    documentsCollectedMdfe += syncRes.qtdDocumentos
                    eventsCollectedMdfe += syncRes.qtdEventos
                  }
                  const classificacao = classifySefazOutcome({
                    cStat: syncRes.cStat,
                    qtdDocumentos: syncRes.qtdDocumentos,
                    quarentena: syncRes.qtdQuarentena,
                    qtdEntradas: 'qtdEntradas' in syncRes ? syncRes.qtdEntradas : undefined,
                    qtdSaidas: 'qtdSaidas' in syncRes ? syncRes.qtdSaidas : undefined,
                    hasMoreBatches: syncRes.hasMoreBatches,
                  })
                  recordCnpj({
                    ...baseCnpjItem,
                    outcome: classificacao.code,
                    severity: classificacao.severity,
                    message: classificacao.message,
                    action: classificacao.action,
                    retry: classificacao.retry,
                    cStat: classificacao.cStat,
                    consultouSefaz: true,
                    documentos: syncRes.qtdDocumentos,
                    eventos: syncRes.qtdEventos,
                    nextRetryAt:
                      classificacao.retry === 'imediatamente'
                        ? new Date(nowFn() + 2 * 60_000).toISOString()
                        : classificacao.retry === 'proxima-janela'
                          ? new Date(nowFn() + sefazCooldownMs).toISOString()
                          : null,
                  })
                } else {
                  const classificacao = classifySefazOutcome({
                    cStat: syncRes.cStat,
                    erro: syncRes.erro,
                    qtdDocumentos: syncRes.qtdDocumentos,
                    quarentena: syncRes.qtdQuarentena,
                  })
                  recordCnpj({
                    ...baseCnpjItem,
                    outcome: classificacao.code,
                    severity: classificacao.severity,
                    message: classificacao.message,
                    action: classificacao.action,
                    retry: classificacao.retry,
                    cStat: classificacao.cStat,
                    consultouSefaz: true,
                    documentos: syncRes.qtdDocumentos,
                    eventos: syncRes.qtdEventos,
                    nextRetryAt: new Date(nowFn() + sefazCooldownMs).toISOString(),
                    detalhe: syncRes.erro.slice(0, 240),
                  })
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                const classificacao = classifySefazOutcome({ erro: msg })
                recordCnpj({
                  ...baseCnpjItem,
                  outcome: classificacao.code,
                  severity: 'erro',
                  message: classificacao.message,
                  action: classificacao.action,
                  retry: classificacao.retry,
                  cStat: null,
                  consultouSefaz: true,
                  documentos: 0,
                  eventos: 0,
                  nextRetryAt: new Date(nowFn() + sefazCooldownMs).toISOString(),
                  detalhe: msg.slice(0, 240),
                })
              }
            }
          }
        }
      }

      // Fase 2: executor/modo do pool de verificação. Sem executor injetado
      // e sem env (`AURUMBIT_DFE_WORKER_MODE`) o modo é `off` (inline atual).
      // Declarado no escopo da ronda: a fila de PDF (1D2) reutiliza o executor.
      let verifyMode: DfeVerifyWorkerMode = resolveDfeVerifyWorkerMode(deps)
      let verifyExecutor: DfeVerifyExecutor | null = deps.verifyExecutor ?? null
      if (!verifyExecutor && verifyMode !== 'off') {
        if (resolveDfeWorkerPoolSize(process.env) === 0) {
          verifyMode = 'off'
        } else {
          verifyExecutor = getDefaultDfeVerifyExecutor()
        }
      }
      if (!verifyExecutor) verifyMode = 'off'
      // Pool desligado por env (AURUMBIT_DFE_WORKERS=0) vence até executor
      // injetado: sem workers não há fallback ruidoso por lote.
      if (resolveDfeWorkerPoolSize(process.env) === 0) verifyMode = 'off'
      // Falha repetida do pool degrada a ronda inteira para o inline.
      let workerDegraded = false

      // -----------------------------------------------------------------------
      // 1C & 1D. Verificação de Integridade de XML no Disco + Autorreparo + Backfill
      // -----------------------------------------------------------------------
      if (!isStopped()) {
        // companyIdByCnpj/certCnpjs: ver helpers de conjunto da empresa acima
        // (`companyCnpjSetFor`/`findCompanyIdByCnpj`, cacheados por ronda).
        const docRows = db.select().from(dfeDocuments).all()

        const resultsByIdOrThrow = (
          results: DfeVerifyItemResult[],
          preparedDocs: PreparedDfeVerifyDoc[],
        ): Map<string, DfeVerifyItemResult> => {
          const map = new Map(results.map((r) => [r.id, r]))
          for (const prep of preparedDocs) {
            if (!map.has(prep.row.id)) {
              throw new Error(`Resultado ausente do worker DF-e para ${prep.row.id}`)
            }
          }
          return map
        }

        /**
         * Lote A do chunk: `on` usa o worker (com fallback inline logado em
         * caso de falha); `shadow` roda worker em dry-run e o inline seco só
         * para comparar — quem aplica é sempre o inline; `off` é o inline.
         */
        const fetchChunkResults = async (
          preparedDocs: PreparedDfeVerifyDoc[],
        ): Promise<Map<string, DfeVerifyItemResult>> => {
          const items = preparedDocs.map((p) => p.item)
          if (verifyMode === 'off' || !verifyExecutor || workerDegraded) {
            const results = await runInlineDfeVerifyBatch(items, true, isStopped)
            return new Map(results.map((r) => [r.id, r]))
          }
          if (verifyMode === 'shadow') {
            try {
              const dryItems = items.map((item) => ({ ...item, writes: false }))
              const workerResults = await verifyExecutor.verifyBatch(dryItems, {
                isStopped,
              })
              const workerById = resultsByIdOrThrow(workerResults, preparedDocs)
              const inlineDry = await runInlineDfeVerifyBatch(items, false, isStopped)
              const inlineDryById = new Map(inlineDry.map((r) => [r.id, r]))
              for (const prep of preparedDocs) {
                const workerResult = workerById.get(prep.row.id)
                const inlineResult = inlineDryById.get(prep.row.id)
                if (!workerResult || !inlineResult) continue
                const diverged = dfeShadowDivergedFields(workerResult, inlineResult)
                if (diverged.length > 0) {
                  logger.warn('dfe.worker_shadow_divergence', {
                    documentId: prep.row.id,
                    fields: diverged,
                  })
                }
              }
              const applied = await runInlineDfeVerifyBatch(items, true, isStopped)
              return new Map(applied.map((r) => [r.id, r]))
            } catch (err) {
              // Pool encerrando (stop aguardado no before-quit): abandona o
              // chunk sem fallback inline — nada escreve durante o shutdown.
              if (isStopped() || verifyExecutor?.isStopping?.()) return new Map()
              workerDegraded = true
              logger.warn('dfe.worker_pool.fallback', {
                message: sanitizeDfeErrorMessage(
                  err instanceof Error ? err.message : String(err),
                  rootPath,
                ).slice(0, 300),
                mode: verifyMode,
              })
              const applied = await runInlineDfeVerifyBatch(items, true, isStopped)
              return new Map(applied.map((r) => [r.id, r]))
            }
          }
          try {
            const workerResults = await verifyExecutor.verifyBatch(items, { isStopped })
            return resultsByIdOrThrow(workerResults, preparedDocs)
          } catch (err) {
            if (isStopped() || verifyExecutor?.isStopping?.()) return new Map()
            workerDegraded = true
            logger.warn('dfe.worker_pool.fallback', {
              message: sanitizeDfeErrorMessage(
                err instanceof Error ? err.message : String(err),
                rootPath,
              ).slice(0, 300),
              mode: verifyMode,
              chunkSize: items.length,
            })
            const applied = await runInlineDfeVerifyBatch(items, true, isStopped)
            return new Map(applied.map((r) => [r.id, r]))
          }
        }

        // Chunks: ownership+DTO no main → lote A → aplicação em ordem →
        // lote B (PDF aprovado) → yield cooperativo entre chunks.
        for (let chunkStart = 0; chunkStart < docRows.length; chunkStart += DFE_VERIFY_CHUNK_SIZE) {
          if (isStopped()) break
          const prepared: PreparedDfeVerifyDoc[] = []
          for (const row of docRows.slice(chunkStart, chunkStart + DFE_VERIFY_CHUNK_SIZE)) {
            if (isStopped()) break
            documentsChecked += 1

            // Reconciliação de propriedade PRESERVANDO cópias por empresa
            // (unique é companyId+chave): uma linha por empresa quando cada
            // polo pertence a um cliente cadastrado. Nunca apagar a cópia do
            // destinatário ao atribuir ao emitente (ou vice-versa): cria-se
            // cópia (registro + arquivo XML) na empresa do polo oposto e a
            // origem só sai quando comprovadamente errônea (nenhum polo ∈
            // conjunto da empresa de origem), com motivo no log/auditoria.
            let effectiveCompanyId = row.companyId
            let ownershipChanged = false
            {
              const emitD = onlyDigits(row.emitenteCnpj)
              const destD = onlyDigits(row.destinatarioCnpj)
              const tomD = onlyDigits(row.tomadorCnpj)
              const remD = onlyDigits(row.remetenteCnpj)
              const expedD = onlyDigits(row.expedidorCnpj)
              const recebD = onlyDigits(row.recebedorCnpj)
              const currentCnpj = onlyDigits(companyMap.get(row.companyId)?.document)
              const originSet = companyCnpjSetFor(row.companyId)
              // Proveniência da distribuição: se o CNPJ que consultou o documento
              // pertence à empresa arquivada (cadastro ou certificado com vínculo
              // explícito), o documento é dela por definição. autXML/raiz-8 sem
              // vínculo não protegem nada nesta reconciliação.
              const consultaD = onlyDigits(row.consultaCnpj)
              // Legado CT-e/MDF-e sem proveniência: fail-closed (não mover).
              const modeloRow = modeloFromChave(row.chaveAcesso) || row.modelo
              const legadoProtegido =
                (modeloRow === '57' ||
                  modeloRow === '67' ||
                  modeloRow === '58' ||
                  modeloRow === '64') &&
                !consultaD
              // Consultar (mesmo com certificado da própria empresa) não prova
              // posse: autXML não protege o documento da origem. Só a presença
              // de um polo real no conjunto da empresa mantém a linha aqui.
              const protectedByProvenance = legadoProtegido
              const originHasPole =
                protectedByProvenance ||
                [emitD, destD, tomD, remD, expedD, recebD].some(
                  (d) => d && cnpjInCompanySet(d, originSet),
                )
              const serviceOfModelo: NsuResetService =
                modeloRow === '57' || modeloRow === '67'
                  ? 'cte'
                  : modeloRow === '58' || modeloRow === '64'
                    ? 'mdfe'
                    : 'nfe'
              const sourceXmlAbs = (): string =>
                row.xmlPath
                  ? path.isAbsolute(row.xmlPath)
                    ? row.xmlPath
                    : path.join(rootPath, row.xmlPath)
                  : path.join(rootPath, 'dfe', row.companyId, `${row.chaveAcesso}.xml`)
              // Cópia preservadora para outra empresa: insere registro novo
              // (companyId distinto) com cópia física do XML quando possível;
              // se já existe linha na empresa de destino, mantém AMBAS.
              const ensureCopyForCompany = async (
                targetId: string,
                action: string,
                reason: string,
              ): Promise<boolean> => {
                const dup = db
                  .select({ id: dfeDocuments.id })
                  .from(dfeDocuments)
                  .where(
                    and(
                      eq(dfeDocuments.companyId, targetId),
                      eq(dfeDocuments.chaveAcesso, row.chaveAcesso),
                    ),
                  )
                  .get()
                if (dup) return false
                const targetRelPath = path.join('dfe', targetId, `${row.chaveAcesso}.xml`)
                const targetAbsPath = path.join(rootPath, targetRelPath)
                let copiedXmlRelPath = row.xmlPath ?? null
                if (row.xmlPath && isDfePathContained(rootPath, targetAbsPath)) {
                  try {
                    await fs.mkdir(path.dirname(targetAbsPath), { recursive: true })
                    await fs.copyFile(sourceXmlAbs(), targetAbsPath)
                    copiedXmlRelPath = targetRelPath
                  } catch {
                    copiedXmlRelPath = row.xmlPath ?? null
                  }
                }
                try {
                  db.insert(dfeDocuments)
                    .values({
                      ...row,
                      id: randomUUID(),
                      companyId: targetId,
                      xmlPath: copiedXmlRelPath,
                      updatedAt: currentIso,
                    })
                    .run()
                } catch {
                  return false
                }
                ownershipRepaired += 1
                try {
                  appendAuditEvent(db, {
                    type: 'dfe.worker.ownership_repaired',
                    entity: 'dfe_document',
                    entityId: row.id,
                    metadata: {
                      chave_hash: createHash('sha256').update(row.chaveAcesso).digest('hex'),
                      from_company_id: row.companyId,
                      to_company_id: targetId,
                      action,
                      reason,
                    },
                  })
                } catch {
                  /* auditoria não bloqueia o reparo */
                }
                logger.warn('dfe.worker.ownership_repaired', {
                  documentId: row.id,
                  fromCompanyId: row.companyId,
                  toCompanyId: targetId,
                  action,
                  reason,
                })
                return true
              }
              if (!protectedByProvenance && (emitD || destD || tomD)) {
                // Empresas cadastradas dos polos emitente/destinatário-tomador
                // (únicas, na ordem emitente → destinatário/tomador), ≠ origem.
                const poleCompanyIds: string[] = []
                const addPoleCompany = (digits: string): void => {
                  if (!digits) return
                  const cid = findCompanyIdByCnpj(digits)
                  if (cid && cid !== row.companyId && !poleCompanyIds.includes(cid)) {
                    poleCompanyIds.push(cid)
                  }
                }
                addPoleCompany(emitD)
                addPoleCompany(destD)
                if (!destD) addPoleCompany(tomD)
                if (originHasPole && poleCompanyIds.length > 0) {
                  // Origem tem polo válido (ex.: cópia do destinatário) e o polo
                  // oposto também é cliente: PRESERVA a origem e garante cópia
                  // na outra empresa. Se já existe lá, mantém ambas as linhas
                  // (nunca deleta linha/XML do polo válido).
                  for (const targetId of poleCompanyIds) {
                    await ensureCopyForCompany(
                      targetId,
                      'copy_preserve_origin',
                      'polo_oposto_empresa_cadastrada',
                    )
                  }
                } else if (!originHasPole && poleCompanyIds.length > 0) {
                  // Erro de atribuição comprovado: nenhum polo ∈ origem.
                  const targetId = poleCompanyIds[0]!
                  const toCnpjForRecord =
                    onlyDigits(companyMap.get(targetId)?.document) || emitD || destD || tomD
                  // Par (empresa, CNPJ) cujo cursor NSU foi efetivamente
                  // avançado pela consulta errônea: a proveniência quando ela
                  // é da origem; sem proveniência (legado), o documento da
                  // origem. Nunca outra empresa/CNPJ como efeito colateral.
                  const migratedCnpj = consultaD
                    ? cnpjInCompanySet(consultaD, originSet)
                      ? consultaD
                      : ''
                    : currentCnpj
                  let dupFull = db
                    .select()
                    .from(dfeDocuments)
                    .where(
                      and(
                        eq(dfeDocuments.companyId, targetId),
                        eq(dfeDocuments.chaveAcesso, row.chaveAcesso),
                      ),
                    )
                    .get()
                  if (dupFull) {
                    // Duplicata exata no destino + origem sem polo válido:
                    // deduplica removendo SÓ a origem (motivo no log), após
                    // garantir referência de XML no destino quando faltar.
                    if (!dupFull.xmlPath && row.xmlPath) {
                      const targetRelPath = path.join('dfe', targetId, `${row.chaveAcesso}.xml`)
                      const targetAbsPath = path.join(rootPath, targetRelPath)
                      if (isDfePathContained(rootPath, targetAbsPath)) {
                        try {
                          await fs.mkdir(path.dirname(targetAbsPath), { recursive: true })
                          await fs.copyFile(sourceXmlAbs(), targetAbsPath)
                          db.update(dfeDocuments)
                            .set({
                              xmlPath: targetRelPath,
                              xmlHash: row.xmlHash ?? dupFull.xmlHash,
                              updatedAt: currentIso,
                            })
                            .where(eq(dfeDocuments.id, dupFull.id))
                            .run()
                          dupFull = { ...dupFull, xmlPath: targetRelPath }
                        } catch {
                          // Sem garantia de cópia no destino: mantém o arquivo da origem.
                        }
                      }
                    }
                    try {
                      appendAuditEvent(db, {
                        type: 'dfe.worker.duplicate_removed',
                        entity: 'dfe_document',
                        entityId: row.id,
                        metadata: {
                          chave_hash: createHash('sha256').update(row.chaveAcesso).digest('hex'),
                          from_company_id: row.companyId,
                          to_company_id: targetId,
                          action: 'duplicate_removed_erroneous_origin',
                          reason: 'origem_sem_polo_valido_duplicata_no_destino',
                        },
                      })
                    } catch {
                      /* auditoria não bloqueia o reparo */
                    }
                    logger.warn('dfe.worker.duplicate_removed', {
                      documentId: row.id,
                      fromCompanyId: row.companyId,
                      toCompanyId: targetId,
                      reason: 'origem_sem_polo_valido_duplicata_no_destino',
                    })
                    db.delete(dfeDocuments).where(eq(dfeDocuments.id, row.id)).run()
                    ownershipRepaired += 1
                    recordNsuResetMigration({
                      fromCompanyId: row.companyId,
                      fromCnpj: migratedCnpj,
                      toCompanyId: targetId,
                      toCnpj: toCnpjForRecord,
                      service: serviceOfModelo,
                      reason: 'origem_sem_polo_valido_duplicata_no_destino',
                    })
                    if (row.xmlPath && dupFull.xmlPath) {
                      const dupAbs = path.isAbsolute(dupFull.xmlPath)
                        ? dupFull.xmlPath
                        : path.join(rootPath, dupFull.xmlPath)
                      if (sourceXmlAbs() !== dupAbs) {
                        await fs.unlink(sourceXmlAbs()).catch(() => undefined)
                      }
                    }
                    continue
                  }
                  db.update(dfeDocuments)
                    .set({ companyId: targetId, updatedAt: currentIso })
                    .where(eq(dfeDocuments.id, row.id))
                    .run()
                  effectiveCompanyId = targetId
                  ownershipChanged = true
                  recordNsuResetMigration({
                    fromCompanyId: row.companyId,
                    fromCnpj: migratedCnpj,
                    toCompanyId: targetId,
                    toCnpj: toCnpjForRecord,
                    service: serviceOfModelo,
                    reason: 'origem_sem_polo_valido',
                  })
                  ownershipRepaired += 1
                  try {
                    appendAuditEvent(db, {
                      type: 'dfe.worker.ownership_repaired',
                      entity: 'dfe_document',
                      entityId: row.id,
                      metadata: {
                        chave_hash: createHash('sha256').update(row.chaveAcesso).digest('hex'),
                        from_company_id: row.companyId,
                        to_company_id: targetId,
                        action: 'move_erroneous_origin',
                        reason: 'origem_sem_polo_valido',
                      },
                    })
                  } catch {
                    /* auditoria não bloqueia o reparo */
                  }
                  logger.warn('dfe.worker.ownership_repaired', {
                    documentId: row.id,
                    fromCompanyId: row.companyId,
                    toCompanyId: targetId,
                    action: 'move_erroneous_origin',
                    reason: 'origem_sem_polo_valido',
                  })
                  // Polo oposto também cliente: cópia preservadora na mesma
                  // ronda (o arquivo-fonte ainda existe; a fase DTO arquiva a
                  // linha movida e só então remove a cópia antiga).
                  for (const otherId of poleCompanyIds.slice(1)) {
                    await ensureCopyForCompany(
                      otherId,
                      'copy_other_pole_after_move',
                      'ambos_polos_empresas_cadastradas_origem_invalida',
                    )
                  }
                }
              }
            }

            // DTO do lote A: caminhos absolutos já resolvidos no main com os
            // helpers atuais (pasta do cliente, subdir/arquivo estruturados).
            const canonicalRelPath = path.join('dfe', row.companyId, `${row.chaveAcesso}.xml`)
            const targetRelPath = row.xmlPath || canonicalRelPath
            const xmlPathAbsoluto = path.isAbsolute(targetRelPath)
              ? targetRelPath
              : path.join(rootPath, targetRelPath)
            const fallbackAbsoluto = path.join(rootPath, canonicalRelPath)
            const migModelo = modeloFromChave(row.chaveAcesso) || row.modelo
            const migNumero = row.numero ?? numeroFromChave(row.chaveAcesso)

            let item: DfeVerifyJobItem
            let prepError: string | undefined
            try {
              const migFolder = resolveClientFolder(db, effectiveCompanyId)
              // Data estável do destino: nunca o relógio do dia (linha sem
              // dataEmissão não pode "andar" de competência a cada ronda).
              const migData = row.dataEmissao ?? row.emissionYmd ?? row.createdAt
              // Direção da pasta (ENTRADA/SAIDA) pela perspectiva da empresa
              // dona do arquivo: recebida (tomador/destinatária) × emitida.
              const migCompany = companyMap.get(effectiveCompanyId) ?? companyMap.get(row.companyId)
              const migRaw = polosFromRawResumo(row.rawResumoJson)
              const migDirecao = resolveDfeDirecaoPasta(
                {
                  chaveAcesso: row.chaveAcesso,
                  emitenteCnpj: row.emitenteCnpj ?? migRaw.emitenteCnpj,
                  destinatarioCnpj: row.destinatarioCnpj ?? migRaw.destinatarioCnpj,
                  tomadorCnpj: row.tomadorCnpj ?? migRaw.tomadorCnpj,
                  companyCnpj: onlyDigits(migCompany?.document),
                  consultaCnpj: row.consultaCnpj,
                  autXmlCnpjs: migRaw.autXmlCnpjs,
                },
                companyIdByDocumentCnpj.keys(),
                companyCnpjSetFor(effectiveCompanyId),
              )
              const migXmlSubDir = buildDfeSubDir(
                migFolder,
                migModelo,
                migData,
                migNumero,
                'XML',
                migDirecao,
              )
              const migPdfSubDir = buildDfeSubDir(
                migFolder,
                migModelo,
                migData,
                migNumero,
                'PDF',
                migDirecao,
              )
              const desiredXmlRelPath = path.join(
                migXmlSubDir,
                buildDfeFileName(migNumero, 'xml', migModelo),
              )
              item = {
                id: row.id,
                rootPath,
                chaveAcesso: row.chaveAcesso,
                xmlPathAbsoluto,
                fallbackAbsoluto,
                canonicalRelPath,
                xmlHashEsperado: row.xmlHash,
                modelo: migModelo || null,
                currentXmlPath: row.xmlPath,
                desiredXmlAbsoluto: path.join(rootPath, desiredXmlRelPath),
                desiredXmlRelPath,
                desiredPdfAbsoluto: path.join(
                  rootPath,
                  migPdfSubDir,
                  buildDfeFileName(migNumero, 'pdf', migModelo),
                ),
                ownerFolderRel: migFolder,
                repairSubDirRelPath: migXmlSubDir,
                repairFileName: buildDfeFileName(migNumero, 'xml', migModelo),
                storageCompanyId: row.companyId,
                ownershipChanged,
                document: pickDfeVerifyDocumentSnapshot(row as unknown as Record<string, unknown>),
                canonicalDoc: {
                  chaveAcesso: row.chaveAcesso,
                  emitenteCnpj: row.emitenteCnpj,
                  emitenteNome: row.emitenteNome,
                  valorTotal: row.valorTotal,
                  dataEmissao: row.dataEmissao,
                  status: row.status,
                  rawResumoJson: row.rawResumoJson,
                },
              }
            } catch (err) {
              prepError = sanitizeDfeErrorMessage(
                err instanceof Error ? err.message : String(err),
                rootPath,
              ).slice(0, 160)
              item = {
                id: row.id,
                rootPath,
                chaveAcesso: row.chaveAcesso,
                xmlPathAbsoluto,
                fallbackAbsoluto,
                canonicalRelPath,
                xmlHashEsperado: row.xmlHash,
                modelo: migModelo || null,
                currentXmlPath: row.xmlPath,
                desiredXmlAbsoluto: null,
                desiredXmlRelPath: null,
                desiredPdfAbsoluto: null,
                ownerFolderRel: null,
                repairSubDirRelPath: null,
                repairFileName: null,
                storageCompanyId: row.companyId,
                ownershipChanged,
                document: pickDfeVerifyDocumentSnapshot(row as unknown as Record<string, unknown>),
                canonicalDoc: {
                  chaveAcesso: row.chaveAcesso,
                  emitenteCnpj: row.emitenteCnpj,
                  emitenteNome: row.emitenteNome,
                  valorTotal: row.valorTotal,
                  dataEmissao: row.dataEmissao,
                  status: row.status,
                  rawResumoJson: row.rawResumoJson,
                },
              }
            }
            // Contenção (defesa em profundidade com o worker): destino de
            // escrita fora da raiz (segmento envenenado em pasta do cliente/
            // competência/modelo) nunca é escrito; leitura relativa que
            // escapa da raiz cai para o caminho canônico contido.
            if (item.desiredXmlAbsoluto && !isDfePathContained(rootPath, item.desiredXmlAbsoluto)) {
              item.desiredXmlAbsoluto = null
            }
            if (item.desiredPdfAbsoluto && !isDfePathContained(rootPath, item.desiredPdfAbsoluto)) {
              item.desiredPdfAbsoluto = null
            }
            if (item.fallbackAbsoluto && !isDfePathContained(rootPath, item.fallbackAbsoluto)) {
              item.fallbackAbsoluto = null
            }
            if (
              !path.isAbsolute(targetRelPath) &&
              !isDfePathContained(rootPath, item.xmlPathAbsoluto)
            ) {
              item.xmlPathAbsoluto = path.join(rootPath, canonicalRelPath)
            }
            prepared.push({ row, effectiveCompanyId, ownershipChanged, item, prepError })
          } // fecha a preparação (ownership+DTO) do chunk

          // Um destino estruturado por chunk (dois documentos com mesmo
          // número/modelo/competência/empresa colidem no nome): só a última
          // ocorrência escreve — determinístico como no loop sequencial.
          {
            const lastXmlDest = new Map<string, number>()
            const lastPdfDest = new Map<string, number>()
            prepared.forEach((prep, idx) => {
              if (prep.item.desiredXmlAbsoluto) lastXmlDest.set(prep.item.desiredXmlAbsoluto, idx)
              if (prep.item.desiredPdfAbsoluto) lastPdfDest.set(prep.item.desiredPdfAbsoluto, idx)
            })
            prepared.forEach((prep, idx) => {
              if (
                prep.item.desiredXmlAbsoluto &&
                lastXmlDest.get(prep.item.desiredXmlAbsoluto) !== idx
              ) {
                prep.item.desiredXmlAbsoluto = null
              }
              if (
                prep.item.desiredPdfAbsoluto &&
                lastPdfDest.get(prep.item.desiredPdfAbsoluto) !== idx
              ) {
                prep.item.desiredPdfAbsoluto = null
              }
            })
          }

          if (isStopped()) break

          // Lote A (verify) — worker, shadow seco+inline ou inline puro.
          const resultsById = await fetchChunkResults(prepared)
          const approvedPdfs: ApprovedPdfRender[] = []

          // Aplicação na ordem do envio: contadores, auditoria, enqueue e
          // UPDATEs continuam no main, com os mesmos prefixos de erro.
          for (const prep of prepared) {
            if (isStopped()) break
            const row = prep.row
            const result = resultsById.get(row.id)
            if (!result) {
              // Um resultado ausente (pool encerrado/chunk parcial) não pode
              // interromper a aplicação de TODOS os documentos seguintes.
              errors.push(`missing-result:${row.companyId}:${row.id}`)
              continue
            }
            const repairedThisDoc = result.repaired === true
            const currentXmlPath = result.currentXmlPath
            const currentXmlHash = result.currentXmlHash

            if (repairedThisDoc) {
              xmlRepaired += 1
              verifiedXmlCount += 1
              try {
                appendAuditEvent(db, {
                  type: 'dfe.worker.xml_repaired',
                  entity: 'dfe_document',
                  entityId: row.id,
                  metadata: {
                    companyId: row.companyId,
                    xmlHash: result.currentXmlHash,
                    reason: 'missing_or_corrupted_on_disk',
                  },
                })
              } catch {
                // Auditoria não bloqueia autorreparo
              }
            } else if (result.errorStage === 'repair') {
              errors.push(`xml-repair:${row.id}:${(result.errorMessage ?? '').slice(0, 160)}`)
            } else if (result.missingServico) {
              errors.push(`xml-missing-servico:${row.id}`)
            } else if (result.verified) {
              verifiedXmlCount += 1
            }

            if (result.archived) {
              clientFoldersArchived += 1
            }
            if (prep.prepError) {
              errors.push(`archive:${row.id}:${prep.prepError}`)
            } else if (result.errorStage === 'archive') {
              errors.push(`archive:${row.id}:${(result.errorMessage ?? '').slice(0, 160)}`)
            }

            // PDF irmão em duas fases: aqui só decide gerar (lote B) ou
            // enfileirar, contando `pdfInlineGenerated` na ordem — o render
            // aprovado acontece após o lote, com o mesmo teto da ronda.
            if (
              !prep.prepError &&
              result.errorStage !== 'archive' &&
              (result.pdf.state === 'ausente' || result.pdf.state === 'desatualizado')
            ) {
              if (pdfInlineGenerated + approvedPdfs.length >= WORKER_PDF_INLINE_BUDGET) {
                enqueuePdfJob(
                  db,
                  { id: row.id, companyId: prep.effectiveCompanyId, chaveAcesso: row.chaveAcesso },
                  { priority: 100 },
                )
              } else {
                approvedPdfs.push({
                  prep,
                  outdated: result.pdf.state === 'desatualizado',
                })
              }
            }

            // -------------------------------------------------------------------
            // 1D. Backfill Inteligente de Metadados (CFOP, Destinatário, Tomador, Número, Série)
            // -------------------------------------------------------------------
            const company = companyMap.get(prep.effectiveCompanyId) ?? companyMap.get(row.companyId)
            const needsMetadataBackfill =
              !row.modelo ||
              modeloFromChave(row.chaveAcesso) !== row.modelo ||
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
            let nextModelo = row.modelo

            if (needsMetadataBackfill || repairedThisDoc) {
              // Parse do lote A (mesma seleção do loop original sobre o XML final).
              const parsed = result.parsed

              let rawObj: Record<string, unknown> | null = null
              if (row.rawResumoJson) {
                try {
                  rawObj = JSON.parse(row.rawResumoJson) as Record<string, unknown>
                } catch {
                  rawObj = null
                }
              }

              nextModelo = modeloFromChave(row.chaveAcesso) || nextModelo

              nextEmitenteCnpj =
                nextEmitenteCnpj ||
                parsed?.emitenteCnpj ||
                pickStr(rawObj?.cnpj) ||
                emitenteCnpjFromChave(row.chaveAcesso)
              nextEmitenteNome = nextEmitenteNome || parsed?.emitenteNome || pickStr(rawObj?.xNome)
              nextDestinatarioCnpj =
                nextDestinatarioCnpj ||
                parsed?.destinatarioCnpj ||
                pickStr(rawObj?.destinatarioCnpj)
              nextDestinatarioNome =
                nextDestinatarioNome ||
                parsed?.destinatarioNome ||
                pickStr(rawObj?.destinatarioNome)
              nextTomadorCnpj =
                nextTomadorCnpj || parsed?.tomadorCnpj || pickStr(rawObj?.tomadorCnpj)
              nextTomadorNome =
                nextTomadorNome || parsed?.tomadorNome || pickStr(rawObj?.tomadorNome)
              nextCfop = nextCfop || parsed?.cfop || pickStr(rawObj?.cfop) || pickStr(rawObj?.CFOP)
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
              nextValorTotal = nextValorTotal || parsed?.valorTotal || pickStr(rawObj?.vNF)
              nextDataEmissao = nextDataEmissao || parsed?.dataEmissao || pickStr(rawObj?.dhEmi)

              if (
                result.hasFinalXml &&
                result.completo &&
                (nextStatus === 'RESUMO' || nextStatus === 'AGUARDANDO_CIENCIA')
              ) {
                nextStatus = parsed?.status ?? 'COMPLETO'
              } else if (
                nextStatus === 'COMPLETO' &&
                result.hasFinalXml &&
                !result.completo &&
                result.resParseable === true
              ) {
                // Se o disco contém apenas um <resNFe> (sem XML completo), o status
                // não pode ficar como COMPLETO. Se já tem ciência/confirmação registrada
                // em dfe_events, fica em AGUARDANDO_CIENCIA; senão, volta para RESUMO.
                const hasManifestacao =
                  eventRepo.getByChaveAndTipo(db, row.chaveAcesso, '210210') !== null ||
                  eventRepo.getByChaveAndTipo(db, row.chaveAcesso, '210200') !== null
                nextStatus = hasManifestacao ? 'AGUARDANDO_CIENCIA' : 'RESUMO'
              }

              // Direção pela regra compartilhada (shared/dfe-direcao.ts):
              // NUNCA fabricar destinatarioCnpj a partir do cliente. Emitente
              // ∈ {cadastro, certificado com vínculo explícito} da empresa OU
              // emitente == consultaCnpj ⇒ SAÍDA (não preencher);
              // dest/tomador ∈ conjunto ⇒ ENTRADA já representada pelo campo
              // real; sem polo da empresa e sem dest ⇒ deixa null (a leitura
              // infere com consultaCnpj/companyCnpj). Só se completa o NOME
              // quando o destinatário real já é exatamente o documento do
              // cliente. `consultaCnpj` é passado defensivamente: a frente de
              // direção pode ainda não tê-lo na input compartilhada.
              if (company) {
                const clientDocDigits = onlyDigits(company.document)
                const companySet = companyCnpjSetFor(prep.effectiveCompanyId)
                const consultaD = onlyDigits(row.consultaCnpj)
                const direcaoInput = {
                  chaveAcesso: row.chaveAcesso,
                  emitenteCnpj: nextEmitenteCnpj,
                  destinatarioCnpj: nextDestinatarioCnpj,
                  tomadorCnpj: nextTomadorCnpj,
                  companyCnpj: clientDocDigits || null,
                  ...(consultaD ? { consultaCnpj: consultaD } : {}),
                } as Parameters<typeof resolveDfeDirecao>[0] & { consultaCnpj?: string }
                const resolved = resolveDfeDirecao(
                  direcaoInput,
                  companyIdByDocumentCnpj.keys(),
                  companySet,
                )
                const emitDigits = onlyDigits(resolved.emitenteCnpj)
                const emitenteEhEmpresa = Boolean(
                  emitDigits &&
                  (cnpjInCompanySet(emitDigits, companySet) || emitDigits === consultaD),
                )
                const entradaEhEmpresa = Boolean(
                  (onlyDigits(nextDestinatarioCnpj) &&
                    cnpjInCompanySet(onlyDigits(nextDestinatarioCnpj), companySet)) ||
                  (onlyDigits(nextTomadorCnpj) &&
                    cnpjInCompanySet(onlyDigits(nextTomadorCnpj), companySet)),
                )
                if (emitenteEhEmpresa || entradaEhEmpresa) {
                  // SAÍDA (emitente da empresa) ou ENTRADA com campo real:
                  // não fabrica CNPJ; só nomeia o destinatário já existente
                  // quando ele é exatamente o documento do cliente.
                  if (
                    clientDocDigits &&
                    onlyDigits(nextDestinatarioCnpj) === clientDocDigits &&
                    !nextDestinatarioNome
                  ) {
                    nextDestinatarioNome = company.name
                  }
                }
                // Sem polo da empresa no dest/tomador (e sem dest real):
                // destinatarioCnpj permanece null — nada é fabricado aqui.
              }

              if (!nextTomadorCnpj && nextDestinatarioCnpj) {
                nextTomadorCnpj = nextDestinatarioCnpj
              }
              if (!nextTomadorNome && nextDestinatarioNome) {
                nextTomadorNome = nextDestinatarioNome
              }
            }

            // Política de status: o reparo nunca regride terminal nem rebaixa
            // completude (mesma regra do upsert/updateStatus).
            const nextStatusPersistido = resolverStatusPersistido(row.status, nextStatus)
            const metadataChanged =
              nextModelo !== row.modelo ||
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
              nextStatusPersistido !== row.status

            const pathOrHashChanged =
              currentXmlPath !== row.xmlPath || currentXmlHash !== row.xmlHash

            if ((metadataChanged || pathOrHashChanged || repairedThisDoc) && !isStopped()) {
              const updatePatch: Partial<DfeDocumentRow> = {
                modelo: nextModelo,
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
                xmlPath: currentXmlPath,
                xmlHash: currentXmlHash,
                // Metadados materializados da paginação: uma correção de
                // dataEmissao feita pelo worker não pode deixar `emission_ymd`
                // de ontem (ou nulo) — era o caso da nota "sumir" no filtro Hoje.
                sortTs: emissionTimestamp({
                  dataEmissao: nextDataEmissao,
                  createdAt: row.createdAt,
                  updatedAt: row.updatedAt,
                }),
                emissionYmd:
                  extractEmissionYmd(nextDataEmissao) ??
                  extractEmissionYmd(row.createdAt) ??
                  extractEmissionYmd(row.updatedAt),
                updatedAt: new Date(nowFn()).toISOString(),
              }
              // CAS: nunca regrava um status antigo sobre terminal escrito
              // por outra lane entre a leitura e este ponto (D2).
              aplicarPatchDocumentoComCas(db, row, updatePatch, nextStatusPersistido)

              // Cópia na pasta antiga: removida só DEPOIS do UPDATE persistir
              // (nunca antes — janela FS≠BD do worker) e apenas quando nenhuma
              // outra linha do mesmo documento ainda referencia o arquivo.
              if (result.archivedFromAbs) {
                try {
                  await assertSafeDfeWritePath(rootPath, result.archivedFromAbs)
                  const oldAbs = path.resolve(result.archivedFromAbs)
                  // Windows: comparação de caminho é case-insensitive.
                  const norm = (p: string): string => {
                    const r = path.resolve(p)
                    return process.platform === 'win32' ? r.toLowerCase() : r
                  }
                  const oldNorm = norm(oldAbs)
                  const stillReferenced = db
                    .select({ id: dfeDocuments.id, xmlPath: dfeDocuments.xmlPath })
                    .from(dfeDocuments)
                    .where(eq(dfeDocuments.chaveAcesso, row.chaveAcesso))
                    .all()
                    .some((r) => {
                      if (r.id === row.id || !r.xmlPath) return false
                      const abs = path.isAbsolute(r.xmlPath)
                        ? r.xmlPath
                        : path.join(rootPath, r.xmlPath)
                      return norm(abs) === oldNorm
                    })
                  if (!stillReferenced) await fs.unlink(oldAbs)
                } catch {
                  /* residual não bloqueia a ronda */
                }
              }

              // PDF irmão do layout antigo: acompanha o XML realocado para o
              // destino estruturado (nunca fica órfão na pasta antiga). Se o
              // destino já tem PDF, a cópia antiga é removida. Cobre também o
              // PDF canônico `dfe/<empresa>/<chave>.pdf` quando xmlPath é nulo.
              if (row.xmlPath !== currentXmlPath && prep.item.desiredPdfAbsoluto) {
                const oldPdfRels = new Set<string>()
                if (row.xmlPath) oldPdfRels.add(derivePdfRelativePath(row.xmlPath))
                oldPdfRels.add(path.join('dfe', row.companyId, `${row.chaveAcesso}.pdf`))
                for (const oldPdfRel of oldPdfRels) {
                  const oldPdfAbs = path.isAbsolute(oldPdfRel)
                    ? oldPdfRel
                    : path.join(rootPath, oldPdfRel)
                  const newPdfAbs = prep.item.desiredPdfAbsoluto
                  if (oldPdfAbs === newPdfAbs) continue
                  try {
                    await assertSafeDfeWritePath(rootPath, oldPdfAbs)
                    await fs.access(oldPdfAbs)
                    await fs.mkdir(path.dirname(newPdfAbs), { recursive: true })
                    try {
                      await fs.access(newPdfAbs)
                      await fs.unlink(oldPdfAbs)
                    } catch {
                      await fs.rename(oldPdfAbs, newPdfAbs)
                    }
                  } catch {
                    /* PDF antigo ausente/inacessível não bloqueia a ronda */
                  }
                }
              }

              if (metadataChanged) {
                metadataBackfilled += 1
              }
            }
          } // fecha a aplicação do chunk

          // -------------------------------------------------------------------
          // Lote B: render dos PDFs aprovados (subconjunto dentro do teto
          // inline). No modo `on` com executor, quem gera/escreve é o worker;
          // a conclusão do job continua no main. Falha de lote inteiro cai
          // para o render inline dos aprovados (log `dfe.worker_pool.fallback`).
          // -------------------------------------------------------------------
          if (approvedPdfs.length > 0 && !isStopped()) {
            let renderedById: Map<string, DfeRenderPdfItemResult> | null = null
            if (verifyMode === 'on' && verifyExecutor?.renderPdfs && !workerDegraded) {
              try {
                const renderItems: DfeRenderPdfJobItem[] = approvedPdfs.map((a) => ({
                  id: a.prep.row.id,
                  rootPath,
                  chaveAcesso: a.prep.row.chaveAcesso,
                  modelo: a.prep.item.modelo,
                  xmlPathAbsoluto: a.prep.item.desiredXmlAbsoluto ?? '',
                  pdfPathAbsoluto: a.prep.item.desiredPdfAbsoluto ?? '',
                  document: a.prep.item.document,
                }))
                const rendered = await verifyExecutor.renderPdfs(renderItems, { isStopped })
                renderedById = new Map(rendered.map((r) => [r.id, r]))
              } catch (err) {
                if (!isStopped()) {
                  workerDegraded = true
                  logger.warn('dfe.worker_pool.fallback', {
                    message: (err instanceof Error ? err.message : String(err)).slice(0, 300),
                    mode: 'render-pdf',
                  })
                }
                renderedById = null
              }
            }
            for (const approved of approvedPdfs) {
              if (isStopped()) break
              const approvedRow = approved.prep.row
              try {
                if (renderedById) {
                  const rendered = renderedById.get(approvedRow.id)
                  if (!rendered?.generated) {
                    throw new Error(rendered?.errorMessage ?? 'Render do PDF nao concluido')
                  }
                } else {
                  const xmlContent = await fs.readFile(
                    approved.prep.item.desiredXmlAbsoluto ?? '',
                    'utf8',
                  )
                  const pdfBytes = await generateDfePdf(
                    approvedRow as unknown as Parameters<typeof generateDfePdf>[0],
                    xmlContent,
                  )
                  await fs.mkdir(path.dirname(approved.prep.item.desiredPdfAbsoluto ?? ''), {
                    recursive: true,
                  })
                  await fs.writeFile(
                    approved.prep.item.desiredPdfAbsoluto ?? '',
                    Buffer.from(pdfBytes),
                  )
                }
                pdfInlineGenerated += 1
                if (approved.outdated) pdfsRegenerated += 1
                jobsRepo.completeByDedupeKey(
                  db,
                  jobsRepo.pdfJobDedupeKey(
                    approved.prep.effectiveCompanyId,
                    approvedRow.chaveAcesso,
                    DFE_PDF_LAYOUT_PRODUCER,
                  ),
                )
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err)
                errors.push(`archive:${approvedRow.id}:${msg.slice(0, 160)}`)
              }
            }
          }

          // Cooperativo: cede o event loop entre chunks (a fase pesada já
          // saiu para os workers no modo `on`; no inline, leitura/parse por
          // documento já intercala awaits e isto mantém o IPC responsivo).
          await new Promise<void>((resolve) => setImmediate(resolve))
        } // fecha o loop de chunks
      }

      // -----------------------------------------------------------------------
      // 1D2. Fila durável de PDFs: drena com teto por ronda (o excedente dos
      //      syncs em massa fica pendente e visível, sem bloquear a ingestão).
      // -----------------------------------------------------------------------
      if (!isStopped()) {
        try {
          const pdfRun = await processPdfJobs(db, rootPath, {
            limit: WORKER_PDF_JOBS_PER_SWEEP,
            verifyExecutor:
              verifyMode === 'on' && !workerDegraded && verifyExecutor ? verifyExecutor : undefined,
            isStopped,
          })
          pdfJobsProcessed = pdfRun.completed
        } catch {
          /* fila de PDF não bloqueia a ronda */
        }
      }

      // Reset de NSU por migração de titularidade RESTRITO: só o par
      // (companyId, cnpj, serviço) efetivamente migrado na reconciliação
      // (registrado em `nsuResetMigrations`) e só quando a empresa de origem
      // ficou sem documentos (gate histórico: cursor avançado por documentos
      // alheios; com documentos próprios restantes o cursor é legítimo).
      // Nunca zera cursor de outra empresa/CNPJ/serviço como efeito colateral,
      // e o lastError estruturado traz motivo + CNPJs anterior/novo — sem
      // chave completa ou segredo.
      for (const mig of nsuResetMigrations.values()) {
        try {
          const remaining = db
            .select({ id: dfeDocuments.id })
            .from(dfeDocuments)
            .where(eq(dfeDocuments.companyId, mig.companyId))
            .all().length
          if (remaining !== 0) continue
          const lastError =
            `NSU resetado: migracao_titularidade ` +
            `de_empresa=${mig.companyId} de_cnpj=${mig.cnpj} ` +
            `para_empresa=${[...mig.toCompanyIds].join(',')} ` +
            `para_cnpj=${[...mig.toCnpjs].join(',')} ` +
            `motivo=${[...mig.reasons].join(',')}`
          let resetDone = false
          const ambientesResetados: Array<'producao' | 'homologacao'> = []
          if (mig.service === 'nfe') {
            // NF-e: zera TODAS as linhas de ambiente existentes DESTE par
            // (companyId, cnpj). Linha presente basta como critério (mesmo
            // com ultNsu/lastSyncAt ainda zerados, o reset carimba o
            // lastError estruturado no ambiente certo); ambiente sem linha
            // NÃO é criado como efeito colateral. CT-e/MDF-e ficam no ramo
            // de serviço abaixo, intocados por esta lógica.
            for (const ambienteReset of ['producao', 'homologacao'] as const) {
              if (!nsuRepo.get(db, mig.companyId, mig.cnpj, ambienteReset)) continue
              nsuRepo.upsert(
                db,
                mig.companyId,
                mig.cnpj,
                {
                  ultNsu: '000000000000000',
                  status: 'idle',
                  backoffUntil: null,
                  lastError: `${lastError} ambiente=${ambienteReset}`,
                },
                ambienteReset,
              )
              ambientesResetados.push(ambienteReset)
              resetDone = true
            }
          } else {
            let svcRows: ReturnType<typeof serviceNsuRepo.listAll> = []
            try {
              svcRows = serviceNsuRepo.listAll(db)
            } catch {
              svcRows = []
            }
            for (const r of svcRows) {
              if (
                r.companyId !== mig.companyId ||
                r.cnpj !== mig.cnpj ||
                r.service !== mig.service
              ) {
                continue
              }
              serviceNsuRepo.upsert(
                db,
                mig.companyId,
                r.cnpj,
                r.service as 'cte' | 'mdfe',
                r.ambiente as 'producao' | 'homologacao',
                {
                  ultNsu: '000000000000000',
                  status: 'idle',
                  backoffUntil: null,
                  lastError,
                },
              )
              resetDone = true
            }
          }
          if (resetDone) {
            logger.warn('dfe.worker.nsu_reset_ownership_migration', {
              companyId: mig.companyId,
              cnpj: mig.cnpj,
              service: mig.service,
              ambientes: [...ambientesResetados],
              toCnpjs: [...mig.toCnpjs],
              reasons: [...mig.reasons],
            })
            // Auditoria por LINHA resetada: na NF-e, 1 evento por ambiente
            // (com `ambiente=` também no metadata, espelhando o lastError);
            // nos serviços, mantém o evento único histórico.
            const ambientesParaAuditoria: Array<string | null> =
              mig.service === 'nfe' ? [...ambientesResetados] : [null]
            for (const ambienteAudit of ambientesParaAuditoria) {
              try {
                appendAuditEvent(db, {
                  type: 'dfe.worker.nsu_reset_ownership_migration',
                  entity: 'dfe_nsu_control',
                  entityId: mig.companyId,
                  metadata: {
                    company_id: mig.companyId,
                    cnpj: mig.cnpj,
                    service: mig.service,
                    ambiente: ambienteAudit,
                    to_company_ids: [...mig.toCompanyIds],
                    to_cnpjs: [...mig.toCnpjs],
                    reasons: [...mig.reasons],
                  },
                })
              } catch {
                /* auditoria não bloqueia a reconciliação */
              }
            }
          }
        } catch {
          // Reconciliação não deve bloquear a ronda
        }
      }

      // -----------------------------------------------------------------------
      // 1E. Manifestação Automática de Ciência da Operação (210210) +
      //     COMPLETUDE OBRIGATÓRIA: recoleta pós-ciência e, para os resumos
      //     que permanecerem (ex.: ciência fora do prazo de 10 dias), baixa
      //     do XML completo pela chave (consChNFe, NF-e). Resumo é
      //     transitório — nunca o estado final arquivado/exibido.
      // -----------------------------------------------------------------------
      if (deps.enableAutoCiencia !== false && !isStopped()) {
        const resumoRows = db
          .select({
            id: dfeDocuments.id,
            companyId: dfeDocuments.companyId,
            status: dfeDocuments.status,
            modelo: dfeDocuments.modelo,
            chaveAcesso: dfeDocuments.chaveAcesso,
          })
          .from(dfeDocuments)
          .all()
          .filter(
            (r) =>
              (r.status === 'RESUMO' || r.status === 'AGUARDANDO_CIENCIA') &&
              (modeloFromChave(r.chaveAcesso) === '55' || r.modelo === '55'),
          )

        const companiesWithResumo = new Set(resumoRows.map((r) => r.companyId))
        const pacingMs = deps.sefazPacingMs ?? 2000
        // teto de consultas por chave por empresa/ronda (anti-656): o excedente
        // é drenado nas rondas seguintes.
        const MAX_POR_CHAVE_POR_EMPRESA = 20
        for (const companyId of companiesWithResumo) {
          if (isStopped()) break
          const company = companyMap.get(companyId)
          const rawCnpj = onlyDigits(company?.document)
          const cnpj =
            rawCnpj.length === 14
              ? rawCnpj
              : certificateCnpjOf(listDfeCertificateCandidates(db, companyId, nowFn())[0] ?? {}) ||
                rawCnpj
          if (cnpj.length !== 14) continue

          type CienciaT = {
            fetchImpl: typeof fetch
            cnpj?: string
            pfx?: Buffer
            passphrase?: string
          }
          let transportsC: CienciaT[] = []
          try {
            if (deps.resolveTransport) {
              const t = deps.resolveTransport(companyId)
              if (t) transportsC = [t]
            } else {
              transportsC = await resolveDfeTransportsAsync(db, deps.vault, companyId, nowFn())
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            errors.push(`ciencia-transport:${companyId}:${msg.slice(0, 160)}`)
            continue
          }
          if (transportsC.length === 0) continue

          let companyCienciaCount = 0
          for (const t of transportsC) {
            if (isStopped()) break
            try {
              companyCienciaCount += await processarCiencia(
                db,
                companyId,
                t.cnpj || cnpj,
                ambiente,
                t,
              )
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              errors.push(`ciencia:${companyId}:${msg.slice(0, 160)}`)
            }
          }
          cienciaManifested += companyCienciaCount

          if (companyCienciaCount > 0 && !isStopped()) {
            // Para notas recém-manifestadas nesta ronda: só dispara syncCompany
            // se o CNPJ ainda não esgotou a fila na SEFAZ (ultNsu < maxNsu) ou se
            // já se passou o cooldown de 1h — evitando cStat 656 logo após 137.
            for (const t of transportsC) {
              if (isStopped()) break
              const tCnpj = t.cnpj || cnpj
              const ctrlNow = nsuRepo.get(db, companyId, tCnpj, ambiente)
              const hasPendingBatches =
                Boolean(ctrlNow?.maxNsu) &&
                ctrlNow!.maxNsu !== '000000000000000' &&
                ctrlNow!.ultNsu < ctrlNow!.maxNsu
              const lastMs = ctrlNow?.lastSyncAt ? Date.parse(ctrlNow.lastSyncAt) : 0
              const inCooldown =
                !hasPendingBatches &&
                Boolean(ctrlNow?.lastSyncAt) &&
                Number.isFinite(lastMs) &&
                nowFn() - lastMs < sefazCooldownMs
              if (inCooldown) continue
              try {
                const again = await syncCompany(
                  db,
                  companyId,
                  tCnpj,
                  ambiente,
                  t.fetchImpl,
                  rootPath,
                  {
                    now: () => nowFn(),
                    maxBatches: WORKER_MAX_BATCHES_PER_COMPANY,
                    pdfJobsPerSync: 100,
                    origem: origemColeta,
                  },
                )
                documentsCollected += again.qtdDocumentos
                eventsCollected += again.qtdEventos
              } catch {
                // rodada extra não bloqueia a ronda
              }
            }
            for (const t of transportsC) {
              if (isStopped()) break
              try {
                cienciaManifested += await processarCiencia(
                  db,
                  companyId,
                  t.cnpj || cnpj,
                  ambiente,
                  t,
                )
              } catch {
                // idem
              }
            }
          }

          // Fallback por chave para os resumos remanescentes (NF-e):
          // consChNFe baixa o XML completo autorizado diretamente pela chave.
          if (isStopped()) break
          const remaining = db
            .select()
            .from(dfeDocuments)
            .where(eq(dfeDocuments.companyId, companyId))
            .all()
            .filter(
              (r) =>
                (r.status === 'RESUMO' || r.status === 'AGUARDANDO_CIENCIA') &&
                (modeloFromChave(r.chaveAcesso) || r.modelo) === '55',
            )
            // Anti-starvation: menos tentados recentemente primeiro (updatedAt asc).
            .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))
          let porChaveDone = 0
          for (const doc of remaining) {
            if (isStopped() || porChaveDone >= MAX_POR_CHAVE_POR_EMPRESA) break
            // Transporte escolhido PELO POLO (nunca `transports[0]` cego):
            // saída ⇒ certificado do emitente; entrada ⇒ dest/tomador/
            // proveniência (consulta/autXML). Transporte sem CNPJ explícito
            // vale o CNPJ principal da empresa (mesmo fallback dos demais
            // loops desta ronda). Sem match por polo/raiz: falha nomeada no
            // canal de erros da ronda + log — nunca sucesso silencioso.
            const companySetCompleto = companyCnpjSetFor(companyId)
            const emitDCompleto =
              onlyDigits(doc.emitenteCnpj) || onlyDigits(emitenteCnpjFromChave(doc.chaveAcesso))
            const destDCompleto = onlyDigits(doc.destinatarioCnpj)
            const tomDCompleto = onlyDigits(doc.tomadorCnpj)
            const consultaDCompleto = onlyDigits(doc.consultaCnpj)
            const emitenteEhEmpresaCompleto = Boolean(
              emitDCompleto &&
              (cnpjInCompanySet(emitDCompleto, companySetCompleto) ||
                emitDCompleto === consultaDCompleto),
            )
            const entradaEhEmpresaCompleto = Boolean(
              (destDCompleto && cnpjInCompanySet(destDCompleto, companySetCompleto)) ||
              (tomDCompleto && cnpjInCompanySet(tomDCompleto, companySetCompleto)) ||
              (consultaDCompleto && cnpjInCompanySet(consultaDCompleto, companySetCompleto)),
            )
            const preferredPolesCompleto = (
              emitenteEhEmpresaCompleto && !entradaEhEmpresaCompleto
                ? [emitDCompleto]
                : entradaEhEmpresaCompleto && !emitenteEhEmpresaCompleto
                  ? [destDCompleto, tomDCompleto, consultaDCompleto]
                  : [emitDCompleto, destDCompleto, tomDCompleto, consultaDCompleto]
            ).filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
            const effectiveTransportCnpj = (t: CienciaT): string => onlyDigits(t.cnpj) || cnpj
            const chosenTransport = preferredPolesCompleto
              .map((pole) => transportsC.find((t) => effectiveTransportCnpj(t) === pole))
              .find((t) => t !== undefined)
            if (!chosenTransport) {
              errors.push(`completude-por-chave-sem-transporte-polo:${doc.id}`)
              logger.warn('dfe.worker.completude_sem_transporte_polo', {
                documentId: doc.id,
                companyId,
                emitenteEhEmpresa: emitenteEhEmpresaCompleto,
                entradaEhEmpresa: entradaEhEmpresaCompleto,
              })
              continue
            }
            const chosenCnpj = effectiveTransportCnpj(chosenTransport)
            // Proteção anti-656: se o CNPJ está em backoff ativo, interrompe.
            const ctrlNow = nsuRepo.get(db, companyId, chosenCnpj, ambiente)
            if (ctrlNow?.backoffUntil) {
              const untilMs = Date.parse(ctrlNow.backoffUntil)
              if (Number.isFinite(untilMs) && untilMs > nowFn()) break
            }
            if (pacingMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, pacingMs))
            }
            if (isStopped()) break
            try {
              const saved = await fetchCompleteXmlByChave(
                db,
                companyId,
                chosenCnpj,
                doc.chaveAcesso,
                ambiente,
                chosenTransport.fetchImpl,
                rootPath,
              )
              porChaveDone += 1
              if (saved) {
                completosPorChave += 1
                documentsCollected += 1
              } else {
                // Gira a fila: marca a tentativa para não repetir sempre os mesmos 20.
                db.update(dfeDocuments)
                  .set({ updatedAt: new Date(nowFn()).toISOString() })
                  .where(eq(dfeDocuments.id, doc.id))
                  .run()
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              errors.push(`completude-por-chave:${doc.id}:${msg.slice(0, 160)}`)
            }
          }
        }
      }

      const pendingResumoAfter = isStopped()
        ? 0
        : db
            .select({
              id: dfeDocuments.id,
              status: dfeDocuments.status,
              modelo: dfeDocuments.modelo,
              chaveAcesso: dfeDocuments.chaveAcesso,
            })
            .from(dfeDocuments)
            .all()
            .filter(
              (d) =>
                (d.status === 'RESUMO' || d.status === 'AGUARDANDO_CIENCIA') &&
                (modeloFromChave(d.chaveAcesso) === '55' || d.modelo === '55'),
            ).length

      const finishedMs = nowFn()
      const finishedIso = new Date(finishedMs).toISOString()
      const totalRepairs = orphanLocksHealed + xmlRepaired + metadataBackfilled + pdfsRegenerated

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
      runtimeState.lastSweepPerCnpj = perCnpj
      runtimeState.documentsCollected += documentsCollected
      runtimeState.pdfsRegenerated += pdfsRegenerated
      runtimeState.totalRepairs += totalRepairs

      if (errors.length > 0) {
        logger.warn('dfe.worker.sweep_errors', { errors: errors.slice(0, 20) })
      }
      const cnpjsComErro = perCnpj.filter((item) => item.severity === 'erro')
      const cnpjsAdiados = perCnpj.filter((item) => item.severity === 'atencao')
      const summaryMessage = `${verifiedXmlCount} XML(s) íntegro(s) no disco · ${totalRepairs} autorreparo(s)${pdfsRegenerated > 0 ? ` (incl. ${pdfsRegenerated} PDF(s) regerado(s) no layout atual)` : ''} · Proteção anti-656 SEFAZ ativa.${documentsCollectedCte > 0 ? ` · CT-e: ${documentsCollectedCte} doc(s).` : ''}${documentsCollectedMdfe > 0 ? ` · MDF-e: ${documentsCollectedMdfe} doc(s).` : ''}${cnpjsAdiados.length > 0 ? ` · ${cnpjsAdiados.length} CNPJ(s) adiado(s) por janela/orçamento (não é falha da SEFAZ)` : ''}${cnpjsComErro.length > 0 ? ` · ${cnpjsComErro.length} CNPJ(s) com falha real (ver detalhe por CNPJ)` : ''}`

      let inboxReceivedCount = 0
      let quarantinedOpenCount = 0
      let deadJobsCount = 0
      try {
        const inboxCounts = inboxRepo.counts(db)
        inboxReceivedCount = inboxCounts.received
        quarantinedOpenCount = inboxCounts.quarantined
        deadJobsCount = jobsRepo.counts(db).dead
      } catch {
        /* banco pré-v34 em testes parciais: contadores opcionais */
      }

      // Reconciliação NSU×persistidos (Frente C2): leitura pura ao fim da
      // ronda, isolada em try/catch — observabilidade nunca derruba o sweep.
      // Com achados: UM logger.warn agregado (totais por kind/empresa, sem
      // dump de findings) + UM evento de auditoria agregado.
      let reconciliationSummary: DfeIntegritySweepResult['reconciliation']
      try {
        const reconciliationReport = reconciliarColetaDfe(db, { nowMs: finishedMs })
        const porKind: Partial<Record<DfeReconciliationKind, number>> = {}
        const porEmpresa: Record<string, number> = {}
        for (const finding of reconciliationReport.findings) {
          porKind[finding.kind] = (porKind[finding.kind] ?? 0) + 1
          porEmpresa[finding.companyId] = (porEmpresa[finding.companyId] ?? 0) + 1
        }
        reconciliationSummary = {
          checked: reconciliationReport.checked,
          findings: reconciliationReport.findings.length,
          porKind,
          porEmpresa,
          generatedAtISO: reconciliationReport.generatedAtISO,
        }
        if (reconciliationReport.findings.length > 0) {
          logger.warn('dfe.reconciliation.findings', {
            checked: reconciliationReport.checked,
            findings: reconciliationReport.findings.length,
            porKind,
            porEmpresa,
          })
          try {
            appendAuditEvent(db, {
              type: 'dfe.reconciliation.findings',
              entity: 'dfe_reconciliation',
              entityId: null,
              metadata: {
                checked: reconciliationReport.checked,
                findings: reconciliationReport.findings.length,
                porKind,
                porEmpresa,
                generatedAtISO: reconciliationReport.generatedAtISO,
              },
            })
          } catch {
            // Auditoria é evidência, mas nunca bloqueia o retorno da ronda.
          }
        }
      } catch {
        // Reconciliação falhou (ex.: banco parcial): ronda segue sem o resumo.
      }

      // Eventos DF-e pendentes (chegaram antes da nota): converge o status
      // dos documentos antes do passo NFS-e. Isolado: falha nunca derruba.
      try {
        reconciliarEventosPendentesDfe(db, 500)
      } catch {
        /* reconciliação é acessória à ronda */
      }

      // Passo NFS-e (coleta ADN) da mesma ronda: o Worker orquestra o serviço
      // NFS-e existente, que continua sendo o dono único do cursor. Falha do
      // passo nunca derruba a ronda DF-e.
      let nfseCollection: DfeIntegritySweepResult['nfseCollection']
      let nfseFilesRecovered: DfeIntegritySweepResult['nfseFilesRecovered']
      try {
        const nfseRound = await runNfseColetaRound(
          {
            db,
            getSettings: deps.getSettings,
            isVaultUnlocked: deps.isVaultUnlocked,
            broadcast: deps.broadcast,
            vault: deps.vault,
            audit: (type, entity, entityId, metadata) =>
              appendAuditEvent(db, { type, entity, entityId, metadata: metadata ?? {} }),
            now: nowFn,
          },
          isStopped,
        )
        nfseCollection = {
          ran: nfseRound.ran,
          reason: nfseRound.reason,
          empresasConsultadas: nfseRound.empresasConsultadas,
          empresasPuladas: nfseRound.empresasPuladas,
          empresasErro: nfseRound.empresasErro,
          empresasSemCertificado: nfseRound.empresasSemCertificado,
          encontradas: nfseRound.encontradas,
          novas: nfseRound.novas,
          atualizadas: nfseRound.atualizadas,
          hasMore: nfseRound.hasMore,
        }
      } catch {
        // O passo NFS-e é acessório à ronda DF-e: falha isolada nunca derruba.
      }

      // Recuperação de arquivos NFS-e ausentes (paths nulos ou arquivo ausente
      // no disco): repagina o ADN por empresa e recompõe o par XML/PDF sem
      // mover o cursor da coleta normal. Idempotente e isolada.
      if (!isStopped()) {
        try {
          const nfseClients = listClients(db, { status: 'active' })
          let xml = 0
          let pdf = 0
          let restantes = 0
          let falhas = 0
          for (const client of nfseClients) {
            if (isStopped()) break
            try {
              const res = await recuperarArquivosFaltantes(
                db,
                {
                  getSettings: deps.getSettings,
                  isVaultUnlocked: deps.isVaultUnlocked,
                  audit: (type, entity, entityId, metadata) =>
                    appendAuditEvent(db, { type, entity, entityId, metadata: metadata ?? {} }),
                  vault: deps.vault,
                },
                { clientId: client.id },
              )
              xml += res.xmlRecuperados
              pdf += res.pdfRecuperados
              restantes += res.restantes
              falhas += res.falhas
            } catch {
              // isolado por empresa
            }
          }
          nfseFilesRecovered = { xml, pdf, restantes, falhas }
        } catch {
          // isolado: nunca derruba a ronda
        }
      }

      // Organização do acervo no disco: tira do acervo visível os arquivos do
      // layout antigo (sem ENTRADA/SAIDA ou raiz dfe/<empresa>), restaurando o
      // canônico ausente e preservando o resto em quarentena. Isolado: nunca
      // derruba a ronda.
      let acervoLayout: DfeIntegritySweepResult['acervoLayout']
      if (!isStopped()) {
        try {
          acervoLayout = await reconcileDfeAcervoLayout({ db, rootPath, isStopped })
        } catch (err) {
          logger.warn('dfe.acervo_layout.failed', {
            message: err instanceof Error ? err.message : String(err),
          })
        }
      }

      const result: DfeIntegritySweepResult = {
        ok: true,
        ranAt: finishedIso,
        executedAt: finishedIso,
        durationMs: Math.max(0, finishedMs - startedMs),
        orphanLocksHealed,
        expiredBackoffsCleared,
        errorLocksCleared,
        clientFoldersArchived,
        ownershipRepaired,
        pdfsRegenerated,
        completosPorChave,
        pendingCienciaCount: pendingResumoAfter,
        inboxReceived: inboxReceivedCount,
        quarantinedOpen: quarantinedOpenCount,
        reconciliation: reconciliationSummary,
        pdfJobsProcessed,
        acervoLayout,
        deadJobs: deadJobsCount,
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
        nfseCollection,
        nfseFilesRecovered,
        documentsCollectedCte,
        documentsCollectedMdfe,
        eventsCollectedCte,
        eventsCollectedMdfe,
        repairedCount: totalRepairs,
        totalRepairs,
        message:
          acervoLayout && (acervoLayout.quarantined > 0 || acervoLayout.restored > 0)
            ? `${summaryMessage} · Acervo: ${acervoLayout.restored} restaurado(s), ${acervoLayout.quarantined} em quarentena.`
            : summaryMessage,
        errors,
        perCnpj,
      }

      runtimeState.lastSweepResult = result

      if (
        !isStopped() &&
        (totalRepairs > 0 ||
          documentsCollected > 0 ||
          eventsCollected > 0 ||
          cienciaManifested > 0 ||
          completosPorChave > 0)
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
          pdfsRegenerated,
          completosPorChave,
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
  let lastConsultationAt: string | null = null
  let nextConsultationAt: string | null = runtimeState.nextSweepAt
  let companiesInCooldown = 0

  if (targetDb) {
    try {
      const allDocs = targetDb
        .select({
          id: dfeDocuments.id,
          status: dfeDocuments.status,
          modelo: dfeDocuments.modelo,
          chaveAcesso: dfeDocuments.chaveAcesso,
        })
        .from(dfeDocuments)
        .all()
      totalDocuments = allDocs.length
      pendingCienciaCount = allDocs.filter(
        (d) =>
          (d.status === 'RESUMO' || d.status === 'AGUARDANDO_CIENCIA') &&
          (modeloFromChave(d.chaveAcesso) === '55' || d.modelo === '55'),
      ).length

      const nsuRows: Array<{
        companyId: string
        cnpj: string
        status: string
        backoffUntil: string | null
        lastSyncAt: string | null
      }> = [
        ...targetDb.select().from(dfeNsuControl).all(),
        ...(() => {
          try {
            return serviceNsuRepo.listAll(targetDb)
          } catch {
            return []
          }
        })(),
      ]
      const nowMs = runtimeState.deps?.now ? runtimeState.deps.now() : Date.now()
      hasActiveBackoff = nsuRows.some((r) => {
        if (r.status === 'backoff' && r.backoffUntil) {
          const until = Date.parse(r.backoffUntil)
          if (Number.isFinite(until) && until > nowMs) return true
        }
        return false
      })

      // Última consulta SEFAZ + próxima janela permitida (intervalo de 1h por CNPJ
      // e backoffs 656 ativos) — base para a contagem regressiva na UI.
      let maxLastSyncMs = 0
      let nextAllowedMs: number | null = null
      const cooldownMs = runtimeState.sefazCooldownMs || SEFAZ_MIN_POLL_COOLDOWN_MS
      for (const r of nsuRows) {
        const lastSyncMs = r.lastSyncAt ? Date.parse(r.lastSyncAt) : NaN
        if (Number.isFinite(lastSyncMs)) {
          if (lastSyncMs > maxLastSyncMs) maxLastSyncMs = lastSyncMs
          const allowedAt = lastSyncMs + cooldownMs
          if (allowedAt > nowMs && (nextAllowedMs === null || allowedAt < nextAllowedMs)) {
            nextAllowedMs = allowedAt
          }
        }
        if (r.status === 'backoff' && r.backoffUntil) {
          const until = Date.parse(r.backoffUntil)
          if (
            Number.isFinite(until) &&
            until > nowMs &&
            (nextAllowedMs === null || until < nextAllowedMs)
          ) {
            nextAllowedMs = until
          }
        }
      }
      if (maxLastSyncMs > 0) lastConsultationAt = new Date(maxLastSyncMs).toISOString()
      companiesInCooldown = new Set(
        nsuRows
          .filter((r) => {
            if (r.status === 'backoff' && r.backoffUntil) {
              const until = Date.parse(r.backoffUntil)
              if (Number.isFinite(until) && until > nowMs) return true
            }
            if (r.lastSyncAt) {
              const lastSyncMs = Date.parse(r.lastSyncAt)
              if (Number.isFinite(lastSyncMs) && nowMs - lastSyncMs < cooldownMs) return true
            }
            return false
          })
          .map((r) => `${r.companyId}::${r.cnpj}`),
      ).size
      if (nextAllowedMs !== null) {
        nextConsultationAt = new Date(nextAllowedMs).toISOString()
      }
    } catch {
      // Banco pode já ter sido fechado durante shutdown
    }
  }

  let statusInboxReceived = 0
  let statusQuarantinedOpen = 0
  let statusPendingJobs = 0
  let statusDeadJobs = 0
  let statusPdfPending = 0
  if (targetDb) {
    try {
      const ic = inboxRepo.counts(targetDb)
      statusInboxReceived = ic.received
      statusQuarantinedOpen = ic.quarantined
      const jc = jobsRepo.counts(targetDb)
      statusPendingJobs = jc.pending + jc.retry + jc.running
      statusDeadJobs = jc.dead
      statusPdfPending = jc.pdfPending
    } catch {
      /* banco pré-v34: campos opcionais ficam zerados */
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
    lastConsultationAt,
    nextConsultationAt,
    companiesInCooldown,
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
    pdfsRegenerated: runtimeState.pdfsRegenerated,
    anti656Protected: true,
    inboxReceived: statusInboxReceived,
    quarantinedOpen: statusQuarantinedOpen,
    pendingJobs: statusPendingJobs,
    deadJobs: statusDeadJobs,
    pdfPending: statusPdfPending,
    lastMessage: summaryText,
    summaryText,
    lastSweepResult: runtimeState.lastSweepResult,
    lastSweepPerCnpj: runtimeState.lastSweepPerCnpj,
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
  const mergedDeps = (
    overrideDeps ? { ...baseDeps, ...overrideDeps } : baseDeps
  ) as DfeIntegrityWorkerDeps | null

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
export function startDfeIntegrityWorker(deps: DfeIntegrityWorkerDeps): () => Promise<void> {
  if (runtimeState.stopFn) {
    runtimeState.stopFn()
  }

  let stopped = false
  const sefazCooldownMs = deps.sefazCooldownMs ?? SEFAZ_MIN_POLL_COOLDOWN_MS
  const nowFn = deps.now ?? (() => Date.now())
  const useDaily = deps.dailyMode ?? deps.intervalMs === undefined

  const runAtHour = Math.max(0, Math.min(23, deps.runAtHour ?? 18))
  const runAtMinute = Math.max(0, Math.min(59, deps.runAtMinute ?? 0))

  function msUntilNextRun(): number {
    const now = new Date(nowFn())
    const target = new Date(now)
    target.setHours(runAtHour, runAtMinute, 0, 0)
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1)
    }
    return Math.max(1000, target.getTime() - now.getTime())
  }

  const intervalMs = useDaily
    ? msUntilNextRun()
    : (deps.intervalMs ?? DEFAULT_DFE_WORKER_INTERVAL_MS)

  runtimeState.active = true
  runtimeState.intervalMs = useDaily ? 24 * 60 * 60 * 1000 : intervalMs
  runtimeState.sefazCooldownMs = sefazCooldownMs
  runtimeState.deps = deps
  runtimeState.nextSweepAt = new Date(nowFn() + intervalMs).toISOString()

  let timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval> | null = null

  const scheduleNext = (delayMs?: number) => {
    if (stopped) return
    if (timer) {
      clearTimeout(timer as ReturnType<typeof setTimeout>)
      clearInterval(timer as ReturnType<typeof setInterval>)
      timer = null
    }
    if (useDaily) {
      const delay = delayMs ?? msUntilNextRun()
      runtimeState.nextSweepAt = new Date(nowFn() + delay).toISOString()
      timer = setTimeout(() => {
        void tick()
      }, delay)
    } else {
      runtimeState.nextSweepAt = new Date(nowFn() + intervalMs).toISOString()
      timer = setInterval(() => {
        void tick()
      }, intervalMs)
    }
  }

  /**
   * Calcula o atraso (ms) ideal para a próxima ronda inteligente:
   * - se há empresas com lotes pendentes (ultNsu < maxNsu) fora de backoff,
   *   agenda um follow-up curto (~2 min) para continuar drenando;
   * - se há resumos/ciências pendentes (RESUMO / AGUARDANDO_CIENCIA) ou empresas
   *   em cooldown/backoff, agenda para o instante exato em que a menor janela
   *   de 1h/backoff do CNPJ pendente expirar (+5s de margem);
   * - caso contrário, aguarda a janela diária configurada (runAtHour:runAtMinute).
   */
  function computeAdaptiveFollowUpMs(r: DfeIntegritySweepResult | undefined): number {
    const dailyDelay = msUntilNextRun()
    if (!r) return dailyDelay
    const now = nowFn()
    let candidate = dailyDelay

    try {
      const nsuRows: Array<{
        companyId: string
        ultNsu: string
        maxNsu: string
        status: string
        backoffUntil: string | null
        lastSyncAt: string | null
      }> = [
        ...deps.db.select().from(dfeNsuControl).all(),
        ...(() => {
          try {
            return serviceNsuRepo.listAll(deps.db)
          } catch {
            return []
          }
        })(),
      ]
      const pendingCompanyIds = new Set(
        deps.db
          .select({
            companyId: dfeDocuments.companyId,
            status: dfeDocuments.status,
            modelo: dfeDocuments.modelo,
            chaveAcesso: dfeDocuments.chaveAcesso,
          })
          .from(dfeDocuments)
          .all()
          .filter(
            (d) =>
              (d.status === 'RESUMO' || d.status === 'AGUARDANDO_CIENCIA') &&
              (modeloFromChave(d.chaveAcesso) === '55' || d.modelo === '55'),
          )
          .map((d) => d.companyId),
      )

      let earliestReadyMs: number | null = null
      for (const row of nsuRows) {
        const hasPendingBatches =
          Boolean(row.maxNsu) && row.maxNsu !== '000000000000000' && row.ultNsu < row.maxNsu
        const hasPendingResumo = pendingCompanyIds.has(row.companyId)

        if (row.status === 'backoff' && row.backoffUntil) {
          const until = Date.parse(row.backoffUntil)
          if (Number.isFinite(until) && until > now) {
            earliestReadyMs = earliestReadyMs === null ? until : Math.min(earliestReadyMs, until)
            continue
          }
        }
        if (hasPendingBatches) {
          // Lotes pendentes fora de backoff: continua drenando em ~2 min
          earliestReadyMs =
            earliestReadyMs === null
              ? now + 2 * 60_000
              : Math.min(earliestReadyMs, now + 2 * 60_000)
        } else if (hasPendingResumo || r.companiesSkippedCooldown > 0) {
          const lastMs = row.lastSyncAt ? Date.parse(row.lastSyncAt) : NaN
          if (Number.isFinite(lastMs)) {
            const readyAt = lastMs + sefazCooldownMs
            const targetAt = readyAt > now ? readyAt : now + 5 * 60_000
            earliestReadyMs =
              earliestReadyMs === null ? targetAt : Math.min(earliestReadyMs, targetAt)
          } else if (hasPendingResumo) {
            earliestReadyMs =
              earliestReadyMs === null
                ? now + 5 * 60_000
                : Math.min(earliestReadyMs, now + 5 * 60_000)
          }
        }
      }
      if (earliestReadyMs !== null) {
        const waitMs = Math.max(30_000, earliestReadyMs - now + 5_000)
        candidate = Math.min(candidate, waitMs)
      } else if (
        r.companiesSkippedCooldown > 0 ||
        r.documentsCollected > 0 ||
        (r.pendingCienciaCount ?? 0) > 0 ||
        r.cienciaManifested > 0
      ) {
        candidate = Math.min(candidate, 62 * 60_000)
      }
    } catch {
      candidate = Math.min(candidate, 62 * 60_000)
    }

    return Math.max(1000, candidate)
  }

  const needsFollowUp = (r: DfeIntegritySweepResult | undefined): boolean =>
    !!r &&
    (r.companiesSkippedCooldown > 0 ||
      r.documentsCollected > 0 ||
      r.cienciaManifested > 0 ||
      (r.inboxReceived ?? 0) > 0 ||
      (r.pdfJobsProcessed ?? 0) > 0 ||
      (r.pendingCienciaCount ?? 0) > 0)

  const tick = async () => {
    if (stopped) return
    let sweepResult: DfeIntegritySweepResult | undefined
    try {
      sweepResult = await runDfeIntegritySweep(deps, () => stopped)
    } catch (error) {
      logger.warn('dfe.worker.sweep_failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      if (!stopped) {
        if (useDaily) {
          scheduleNext(
            needsFollowUp(sweepResult) ? computeAdaptiveFollowUpMs(sweepResult) : msUntilNextRun(),
          )
        } else {
          runtimeState.nextSweepAt = new Date(nowFn() + intervalMs).toISOString()
        }
      }
    }
  }

  // Ronda inicial (catch-up no boot): coleta completa respeitando o cooldown
  // anti-656 de 60 min por CNPJ — recupera dias perdidos (app fechado na
  // janela diária) sem martelar a SEFAZ. A coleta agendada diária segue às 18h.
  // `bootDelayMs` adia a ronda para depois da primeira pintura/interação: a
  // ronda roda neste processo e nenhum trabalho de fundo pode disputar o
  // boot com a interface.
  const bootDelayMs = Math.max(0, deps.bootDelayMs ?? 0)
  const bootTimer =
    bootDelayMs > 0
      ? setTimeout(() => {
          void runBootSweep()
        }, bootDelayMs)
      : null
  async function runBootSweep(): Promise<void> {
    if (stopped) return
    try {
      const bootResult = await runDfeIntegritySweep({ ...deps, origem: 'boot' }, () => stopped)
      if (!stopped && useDaily && needsFollowUp(bootResult)) {
        scheduleNext(computeAdaptiveFollowUpMs(bootResult))
      }
    } catch (error) {
      logger.warn('dfe.worker.sweep_failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (bootDelayMs === 0) void runBootSweep()

  scheduleNext()

  // Pool DF-e sob posse deste start: executor injetado ou pool default criado
  // pelo modo env. O `stop()` abaixo o encerra (antes do fechamento do banco
  // no `before-quit`, ordem já existente em index.ts).
  const ownedVerifyExecutor: DfeVerifyExecutor | null =
    deps.verifyExecutor ??
    (resolveDfeVerifyWorkerMode(deps) !== 'off' && resolveDfeWorkerPoolSize(process.env) > 0
      ? getDefaultDfeVerifyExecutor()
      : null)

  let stopPromise: Promise<void> | null = null
  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise
    stopped = true
    if (bootTimer) clearTimeout(bootTimer)
    if (timer) {
      clearTimeout(timer as ReturnType<typeof setTimeout>)
      clearInterval(timer as ReturnType<typeof setInterval>)
    }
    runtimeState.active = false
    runtimeState.running = false
    runtimeState.nextSweepAt = null
    if (runtimeState.stopFn === stop) {
      runtimeState.stopFn = null
      runtimeState.deps = null
    }
    // Aguardável: o chamador (before-quit) só fecha o banco depois desta
    // promise — sweep em voo termina/cancela e o pool encerra de vez.
    stopPromise = (async () => {
      if (sweepInFlightPromise) {
        await sweepInFlightPromise.catch(() => undefined)
      }
      if (ownedVerifyExecutor) {
        await ownedVerifyExecutor.stop().catch(() => undefined)
        forgetDefaultDfeVerifyExecutor(ownedVerifyExecutor)
      }
    })()
    return stopPromise
  }

  runtimeState.stopFn = stop
  return stop
}
