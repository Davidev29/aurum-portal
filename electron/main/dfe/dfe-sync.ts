import path from 'node:path'
import os from 'node:os'
import { consultarDistribuicao, consultarPorChave } from './dfe-distribuicao-client'
import { parseResNFe, parseProcNFe, parseEvento } from './dfe-parser'
import { saveRawXml, saveInboxRawXml, isCompleteDfeXml } from './dfe-storage'
import * as inboxRepo from './repositories/dfe-inbox'
import * as jobsRepo from './repositories/dfe-jobs'
import { enqueuePdfJob, processPdfJobs } from './dfe-pdf-queue'
import {
  certificateCnpjOf,
  listDfeCertificateCandidates,
  resolveDfeTransportsAsync,
  type DfeTransport,
} from './dfe-transport'
import { processarCiencia } from './dfe-manifestacao-job'
import * as nsuRepo from './repositories/dfe-nsu-control'
import * as docRepo from './repositories/dfe-documents'
import * as eventRepo from './repositories/dfe-events'
import * as logRepo from './repositories/dfe-sync-logs'
import type { AppDatabase } from '../db/database'
import { eq } from 'drizzle-orm'
import { clients, clientFolders } from '../db/schema'
import { CLIENT_FOLDER_NAMES } from '../../../shared/client-folders'
import { sanitizeFileName } from '../files/storage'

export interface SyncResult {
  cStat: string
  qtdDocumentos: number
  qtdEventos: number
  erro?: string
  /** XML bruto do último lote — apenas em memória/temporário, nunca em log. */
  raw?: string
  /** Contabilidade do inbox: recebidos = docsNovos+docsUpgrade+eventosNovos+duplicados+quarentena. */
  qtdRecebidos?: number
  qtdDocsNovos?: number
  qtdDocsUpgrade?: number
  qtdDuplicados?: number
  qtdQuarentena?: number
  /** `true` quando a fatia (`maxBatches`) terminou com lote cheio pendente. */
  hasMoreBatches?: boolean
  batchesProcessed?: number
}

/** Erro determinístico de classificação: o item vai para quarentena (raw preservado) e o NSU avança. */
export class DfeQuarantineError extends Error {
  readonly reasonCode: string
  readonly chaveAcesso: string | null
  constructor(reasonCode: string, message: string, chaveAcesso?: string | null) {
    super(message)
    this.name = 'DfeQuarantineError'
    this.reasonCode = reasonCode
    this.chaveAcesso = chaveAcesso ?? null
  }
}

export interface SyncOptions {
  sleep?: (ms: number) => Promise<void>
  now?: number | (() => number)
  intervalMs?: number
  backoffMs?: number
  onBatchLocated?: (count: number, cStat: string) => void
  onDocumentSaved?: (doc: docRepo.DfeDocument) => void
  onQuarantined?: (item: inboxRepo.DfeInboxItem, reasonCode: string) => void
  /** Teto de lotes `distNSU` nesta invocação (0/undefined = drenar tudo). Fatias permitem retomada justa. */
  maxBatches?: number
  /** Jobs de PDF processados ao fim do sync (default 100). */
  pdfJobsPerSync?: number
}

export interface DfeProgressEvent {
  phase: 'locating' | 'saving' | 'completed' | 'throttled' | 'error'
  locatedCount: number
  savedCount: number
  currentCompanyId?: string
  currentCompanyName: string
  currentCnpj: string
  processedCompanies: number
  totalCompanies: number
  currentCompanyIndex?: number
  cStat?: string
  message: string
}

export interface SyncAllCompanyItemResult {
  companyId: string
  companyName: string
  cnpj: string
  cStat: string
  qtdDocumentos: number
  qtdEventos: number
  status: 'completed' | 'throttled' | 'no_certificate' | 'error'
  erro?: string
}

export interface SyncAllResult {
  totalCompanies: number
  processedCompanies: number
  locatedCount: number
  savedCount: number
  eventosCount: number
  throttledCount: number
  results: SyncAllCompanyItemResult[]
}

export interface SyncAllOptions {
  companyId?: string | null
  ambiente?: 'producao' | 'homologacao'
  rootPath?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: number | (() => number)
  intervalMs?: number
  companyDelayMs?: number
  onProgress?: (event: DfeProgressEvent) => void
  onCompanyChanged?: (companyId: string) => void
  /** Test seam / vault-wide: resolve todos os transports por empresa. */
  resolveTransports?: (companyId: string) => DfeTransport[] | Promise<DfeTransport[]>
  /** Fatia por empresa nesta ronda (lotes `distNSU`); o restante continua nas rondas seguintes. */
  maxBatchesPerCompany?: number
  pdfJobsPerSync?: number
}

const RUNNING_LOCKS = new Set<string>()

function sanitizeError(err: unknown, cnpj: string): string {
  let msg = err instanceof Error ? err.message : String(err)
  const digits = (cnpj ?? '').replace(/\D/g, '')
  if (digits) msg = msg.split(digits).join('[REDACTED]')
  msg = msg.replace(/\b\d{14}\b/g, '[REDACTED]')
  return msg.slice(0, 1000)
}

const URLS = {
  producao: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  homologacao: 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
}

function nowMs(now: SyncOptions['now']): number {
  if (typeof now === 'function') return (now as () => number)()
  if (typeof now === 'number') return now
  return Date.now()
}

export function resolveClientFolder(db: AppDatabase, companyId: string): string {
  try {
    const row = db.select().from(clientFolders).where(eq(clientFolders.clientId, companyId)).get()
    if (row?.relativePath) return row.relativePath
  } catch {
    /* ignore */
  }
  try {
    const client = db.select().from(clients).where(eq(clients.id, companyId)).get()
    if (client?.name) return sanitizeFileName(client.name)
  } catch {
    /* ignore */
  }
  return companyId
}

export function buildDfeSubDir(
  clientFolder: string,
  modelo: string,
  dataEmissao: string | null,
  numero: string | null,
  ext: 'PDF' | 'XML',
): string {
  const year = (dataEmissao ?? new Date().toISOString()).slice(0, 4)
  const competencia = (dataEmissao ?? new Date().toISOString()).slice(0, 7)
  // NF-e/NFC-e mantêm o rótulo legado `NF <modelo>`; CT-e/MDF-e ganham o seu.
  const modeloLabel =
    modelo === '57'
      ? 'CT-e 57'
      : modelo === '67'
        ? 'CT-e OS 67'
        : modelo === '58'
          ? 'MDF-e 58'
          : modelo === '64'
            ? 'GTV-e 64'
            : `NF ${modelo || '55'}`
  return [
    clientFolder,
    'DEPARTAMENTOS',
    CLIENT_FOLDER_NAMES.fiscal,
    modeloLabel,
    year,
    competencia,
    ext,
  ].join('\\\\')
}

export function buildDfeFileName(
  numero: string | null,
  ext: 'pdf' | 'xml',
  modelo?: string,
): string {
  const num = (numero ?? '0').replace(/\\D/g, '') || '0'
  const prefix =
    modelo === '57' || modelo === '67'
      ? 'CT-e'
      : modelo === '58'
        ? 'MDF-e'
        : modelo === '64'
          ? 'GTV-e'
          : 'NF'
  return `${prefix} N°${num}.${ext}`
}

/** Enfileira os follow-ups duráveis de um documento recém-aplicado (PDF/ciência/completude). */
export function enqueueFollowupJobs(
  db: AppDatabase,
  doc: docRepo.DfeDocument,
  ambiente: 'producao' | 'homologacao',
): void {
  enqueuePdfJob(db, doc, { service: 'nfe', ambiente, priority: 100 })
  const isResumoLike = doc.status === 'RESUMO' || doc.status === 'AGUARDANDO_CIENCIA'
  if (isResumoLike && (doc.modelo === '55' || doc.modelo === '65')) {
    jobsRepo.enqueue(db, {
      jobType: 'completude_chave',
      companyId: doc.companyId,
      dedupeKey: jobsRepo.completudeJobDedupeKey(doc.companyId, doc.chaveAcesso),
      chaveAcesso: doc.chaveAcesso,
      dfeDocumentId: doc.id,
      service: 'nfe',
      ambiente,
      priority: 60,
    })
  }
  if (doc.status === 'RESUMO' && doc.modelo === '55') {
    const issuedMs = doc.dataEmissao ? Date.parse(doc.dataEmissao) : NaN
    const ageDays = Number.isFinite(issuedMs)
      ? (Date.now() - issuedMs) / 86_400_000
      : Number.POSITIVE_INFINITY
    jobsRepo.enqueue(db, {
      jobType: 'ciencia',
      companyId: doc.companyId,
      dedupeKey: jobsRepo.cienciaJobDedupeKey(doc.companyId, doc.chaveAcesso, '210210'),
      chaveAcesso: doc.chaveAcesso,
      dfeDocumentId: doc.id,
      service: 'nfe',
      ambiente,
      // Dentro da janela de 10 dias a ciência libera o XML pela distribuição (barato).
      priority: ageDays <= 10 ? 10 : 50,
    })
  }
}

export async function syncCompany(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao',
  fetchImpl: typeof fetch,
  rootPath: string,
  options?: SyncOptions,
): Promise<SyncResult> {
  const sleep =
    options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const intervalMs = options?.intervalMs ?? 1000
  const backoffMs = options?.backoffMs ?? 60 * 60_000
  const now = () => nowMs(options?.now)
  const key = `${companyId}::${cnpj}`

  if (RUNNING_LOCKS.has(key)) {
    return {
      cStat: '999',
      qtdDocumentos: 0,
      qtdEventos: 0,
      erro: 'sync already running for this cnpj',
    }
  }
  RUNNING_LOCKS.add(key)
  try {
    await Promise.resolve()
    const started = now()
    // Garante a linha de controle antes de tentar o claim atômico.
    if (!nsuRepo.get(db, companyId, cnpj)) {
      nsuRepo.upsert(db, companyId, cnpj, { status: 'idle' })
    }
    const ctrl = nsuRepo.get(db, companyId, cnpj)!
    if (ctrl.status === 'running') {
      // Cura lock preso se estiver velho (TTL 10 min) — antes de desistir.
      const updatedMs = Date.parse(ctrl.updatedAt)
      const ttl = 10 * 60 * 1000
      if (!Number.isFinite(updatedMs) || now() - updatedMs >= ttl) {
        nsuRepo.upsert(db, companyId, cnpj, {
          status: 'idle',
          lastError: 'lock orfao curado no syncCompany',
        })
      } else {
        return {
          cStat: '999',
          qtdDocumentos: 0,
          qtdEventos: 0,
          erro: 'sync already running for this cnpj',
        }
      }
    }
    if (ctrl.status === 'backoff') {
      const until = ctrl.backoffUntil ? Date.parse(ctrl.backoffUntil) : 0
      if (ctrl.backoffUntil && Number.isFinite(until) && until > now()) {
        return { cStat: '', qtdDocumentos: 0, qtdEventos: 0, erro: 'backoff' }
      }
    }

    nsuRepo.upsert(db, companyId, cnpj, { status: 'running' })

    const ultInicio = ctrl.ultNsu
    let ultNsu = ctrl.ultNsu
    let maxNsu = ctrl.maxNsu
    let qtdDocs = 0
    let qtdEv = 0
    let failedDocs = 0
    let qtdRecebidos = 0
    let qtdDocsNovos = 0
    let qtdDocsUpgrade = 0
    let qtdDuplicados = 0
    let qtdQuarentena = 0
    let batchesProcessed = 0
    let hasMoreBatches = false
    let infraError: string | undefined
    let lastCStat = ''
    let lastRaw: string | undefined
    let erro: string | undefined
    const accounting = () => ({
      recebidos: qtdRecebidos,
      docsNovos: qtdDocsNovos,
      docsUpgrade: qtdDocsUpgrade,
      duplicados: qtdDuplicados,
      quarentena: qtdQuarentena,
    })
    const syncResultAccounting = () => ({
      qtdRecebidos,
      qtdDocsNovos,
      qtdDocsUpgrade,
      qtdDuplicados,
      qtdQuarentena,
      hasMoreBatches,
      batchesProcessed,
    })

    // Pasta do cliente resolvida uma vez por invocação (caminho quente por documento).
    const clientFolderCached = resolveClientFolder(db, companyId)
    try {
      let loop = true
      while (loop) {
        const res = await consultarDistribuicao(
          URLS[ambiente],
          cnpj,
          ultNsu,
          fetchImpl,
          ambiente === 'producao' ? '1' : '2',
        )
        lastCStat = res.cStat
        lastRaw = res.raw
        if (res.cStat === '656') {
          // consumo indevido -> backoff (padrão NT 2014.002: 60 min), não avançar
          nsuRepo.upsert(db, companyId, cnpj, {
            lastError: '656 consumo indevido',
            status: 'backoff',
            backoffUntil: new Date(now() + backoffMs).toISOString(),
          })
          logRepo.create(db, {
            companyId,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...accounting(),
            cstat: res.cStat,
            erro: '656 consumo indevido',
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: '656',
            ...syncResultAccounting(),
          }
        }
        if (res.cStat === '137') {
          // sem documentos
          nsuRepo.upsert(db, companyId, cnpj, {
            ultNsu: res.ultNsu,
            maxNsu: res.maxNsu,
            lastSyncAt: new Date(now()).toISOString(),
            lastError: null,
            status: 'idle',
            backoffUntil: null,
          })
          logRepo.create(db, {
            companyId,
            ultNsuInicio: ultInicio,
            ultNsuFim: res.ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...accounting(),
            cstat: res.cStat,
            erro: null,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            raw: lastRaw,
            ...syncResultAccounting(),
          }
        }

        if (res.cStat !== '138' && res.documentos.length === 0) {
          // Rejeição da SEFAZ (ex.: 472 certificado divergente) NÃO é sucesso:
          // não avança o NSU, registra o erro e permite retry na próxima ronda.
          const msg = `SEFAZ rejeitou a consulta (cStat ${res.cStat || 'sem-cStat'}): ${res.xMotivo || 'sem detalhe'}`
          nsuRepo.upsert(db, companyId, cnpj, { lastError: msg, status: 'error' })
          logRepo.create(db, {
            companyId,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...accounting(),
            cstat: res.cStat,
            erro: msg,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: msg,
            ...syncResultAccounting(),
          }
        }

        if (res.ultNsu && ultNsu && res.ultNsu < ultNsu) {
          // NSU regressivo/poison da SEFAZ: nunca retroceder o cursor (espelha o serviço).
          const msg = `ultNSU regressivo ignorado (${res.ultNsu} < ${ultNsu}) na consulta NF-e`
          nsuRepo.upsert(db, companyId, cnpj, { lastError: msg, status: 'error' })
          logRepo.create(db, {
            companyId,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...accounting(),
            cstat: res.cStat,
            erro: msg,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: msg,
            qtdRecebidos,
            qtdDocsNovos,
            qtdDocsUpgrade,
            qtdDuplicados,
            qtdQuarentena,
            hasMoreBatches,
            batchesProcessed,
          }
        }

        if (res.documentos.length > 0) {
          options?.onBatchLocated?.(res.documentos.length, res.cStat)
        }

        // Inbox durável: grava o raw de cada item e registra ANTES de aplicar.
        // Falha aqui é de infra (disco/DB) e segura o cursor; a reentrega do
        // lote reutiliza os itens já registrados (idempotente por NSU+hash).
        const stagedItems: inboxRepo.DfeInboxItem[] = []
        for (const d of res.documentos) {
          const stored = await saveInboxRawXml(rootPath, {
            companyId,
            service: 'nfe',
            ambiente,
            cnpjConsulta: cnpj,
            nsu: d.nsu || null,
            xml: d.xml,
          })
          stagedItems.push(
            inboxRepo.stage(db, {
              companyId,
              cnpjConsulta: cnpj.replace(/\D/g, ''),
              service: 'nfe',
              ambiente,
              nsu: d.nsu || null,
              schemaName: d.schema || null,
              xmlHash: stored.hash,
              xmlPath: stored.relativePath,
            }),
          )
        }

        // cStat 138 ou docs
        qtdRecebidos += res.documentos.length
        for (let docIdx = 0; docIdx < res.documentos.length; docIdx++) {
          const d = res.documentos[docIdx]!
          const inboxItem = stagedItems[docIdx]!
          if (inboxItem.status === 'applied') {
            qtdDuplicados++
            continue
          }
          if (
            inboxItem.status === 'quarantined' &&
            inboxItem.parserVersion === inboxRepo.DFE_INBOX_PARSER_VERSION
          ) {
            qtdDuplicados++
            continue
          }
          try {
            const nsuDoc = d.nsu
            // Classificação robusta: schema do docZip OU conteúdo do XML.
            // Schema vazio/desconhecido NÃO pode descartar o documento em silêncio.
            const isEventSchema =
              /evento/i.test(d.schema) || /<(?:\w+:)?(?:procEvento|resEvento)\b/i.test(d.xml)
            const isProcSchema =
              /^(?:procNFe|nfeProc|procCTe|cteProc|procCTeOS|cteOSProc|procMDFe|mdfeProc)/i.test(
                d.schema,
              ) || isCompleteDfeXml(d.xml)
            const isResumoSchema = /^(?:resNFe|resNFCe|resCTe|resCTeOS|resMDFe)/i.test(d.schema)
            if (
              !isEventSchema &&
              (isResumoSchema || (!isProcSchema && parseResNFe(d.xml) !== null))
            ) {
              const parsed = parseResNFe(d.xml)
              if (!parsed) {
                throw new DfeQuarantineError(
                  'parse_resumo_null',
                  'resumo ilegível (parse nulo)',
                  null,
                )
              }
              if (parsed) {
                // Guarda de atribuição: resumo recebido não traz <dest> no XML
                // (aceito pela confiança na consulta por CNPJ do certificado);
                // com destinatário presente, emitente/destinatário/tomador precisa
                // ser o CNPJ consultado — senão é vazamento de outro contribuinte.
                const consultedDigits = cnpj.replace(/\D/g, '')
                const emitD = (parsed.emitenteCnpj ?? '').replace(/\D/g, '')
                const destD = (parsed.destinatarioCnpj ?? '').replace(/\D/g, '')
                const tomD = (parsed.tomadorCnpj ?? '').replace(/\D/g, '')
                if (
                  destD &&
                  emitD !== consultedDigits &&
                  destD !== consultedDigits &&
                  tomD !== consultedDigits
                ) {
                  throw new DfeQuarantineError(
                    'attribution_mismatch',
                    'documento sem vínculo com o CNPJ consultado (resumo)',
                    parsed.chaveAcesso,
                  )
                }
                const clientFolder = clientFolderCached
                const xmlSubDir = buildDfeSubDir(
                  clientFolder,
                  parsed.modelo,
                  parsed.dataEmissao,
                  parsed.numero,
                  'XML',
                )
                const xmlFileName = buildDfeFileName(parsed.numero, 'xml')
                const stored = await saveRawXml(rootPath, companyId, parsed.chaveAcesso, d.xml, {
                  subDir: xmlSubDir,
                  fileName: xmlFileName,
                })
                // PDF fora do caminho crítico: enfileirado para a fila de PDF
                // (processada ao fim do sync com limite e nas rondas do worker).
                const existedBefore = docRepo.getByChaveRaw(db, companyId, parsed.chaveAcesso)
                const savedDoc = docRepo.upsert(
                  db,
                  {
                    companyId,
                    chaveAcesso: parsed.chaveAcesso,
                    modelo: parsed.modelo,
                    tipo: parsed.tipo,
                    nsu: nsuDoc,
                    status: parsed.status,
                    emitenteCnpj: parsed.emitenteCnpj,
                    emitenteNome: parsed.emitenteNome,
                    destinatarioCnpj: parsed.destinatarioCnpj,
                    destinatarioNome: parsed.destinatarioNome,
                    tomadorCnpj: parsed.tomadorCnpj,
                    tomadorNome: parsed.tomadorNome,
                    cfop: parsed.cfop,
                    numero: parsed.numero,
                    serie: parsed.serie,
                    valorTotal: parsed.valorTotal,
                    dataEmissao: parsed.dataEmissao,
                    xmlPath: stored.relativePath,
                    xmlHash: stored.hash,
                    consultaCnpj: consultedDigits,
                    parserVersion: inboxRepo.DFE_INBOX_PARSER_VERSION,
                    pdfStatus: existedBefore?.pdfStatus === 'ok' ? 'ok' : 'pendente',
                    rawResumoJson: JSON.stringify(parsed.raw),
                  },
                  { fast: true },
                )
                inboxRepo.markApplied(db, inboxItem.id)
                qtdDocs++
                if (existedBefore) qtdDocsUpgrade++
                else qtdDocsNovos++
                enqueueFollowupJobs(db, savedDoc, ambiente)
                options?.onDocumentSaved?.(savedDoc)
              }
            } else if (!isEventSchema && isProcSchema) {
              const parsed = parseProcNFe(d.xml)
              if (!parsed) {
                throw new DfeQuarantineError(
                  'parse_completo_null',
                  'documento completo ilegível (parse nulo)',
                  null,
                )
              }
              if (parsed) {
                // Guarda de atribuição (completo): algum dos polos precisa ser o
                // CNPJ consultado; senão o documento é de outro contribuinte e
                // NÃO pode ser arquivado na empresa consultada.
                const consultedDigits = cnpj.replace(/\D/g, '')
                const emitD = (parsed.emitenteCnpj ?? '').replace(/\D/g, '')
                const destD = (parsed.destinatarioCnpj ?? '').replace(/\D/g, '')
                const tomD = (parsed.tomadorCnpj ?? '').replace(/\D/g, '')
                if (
                  emitD !== consultedDigits &&
                  destD !== consultedDigits &&
                  tomD !== consultedDigits
                ) {
                  throw new DfeQuarantineError(
                    'attribution_mismatch',
                    'documento sem vínculo com o CNPJ consultado (completo)',
                    parsed.chaveAcesso,
                  )
                }
                const clientFolder2 = clientFolderCached
                const xmlSubDir2 = buildDfeSubDir(
                  clientFolder2,
                  parsed.modelo,
                  parsed.dataEmissao,
                  parsed.numero,
                  'XML',
                )
                const xmlFileName2 = buildDfeFileName(parsed.numero, 'xml')
                const stored = await saveRawXml(rootPath, companyId, parsed.chaveAcesso, d.xml, {
                  overwriteIfComplete: true,
                  subDir: xmlSubDir2,
                  fileName: xmlFileName2,
                })
                // PDF fora do caminho crítico: fila de PDF ao fim do sync/worker.
                const existing = docRepo.getByChaveRaw(db, companyId, parsed.chaveAcesso)
                const savedDoc = docRepo.upsert(
                  db,
                  {
                    companyId,
                    chaveAcesso: parsed.chaveAcesso,
                    modelo: parsed.modelo,
                    tipo: parsed.tipo,
                    nsu: nsuDoc,
                    status: parsed.status === 'CANCELADO' ? 'CANCELADO' : 'COMPLETO',
                    emitenteCnpj: parsed.emitenteCnpj,
                    emitenteNome: parsed.emitenteNome,
                    destinatarioCnpj: parsed.destinatarioCnpj,
                    destinatarioNome: parsed.destinatarioNome,
                    tomadorCnpj: parsed.tomadorCnpj,
                    tomadorNome: parsed.tomadorNome,
                    cfop: parsed.cfop,
                    numero: parsed.numero,
                    serie: parsed.serie,
                    valorTotal: parsed.valorTotal,
                    dataEmissao: parsed.dataEmissao,
                    xmlPath: stored.relativePath,
                    xmlHash: stored.hash,
                    consultaCnpj: consultedDigits,
                    parserVersion: inboxRepo.DFE_INBOX_PARSER_VERSION,
                    pdfStatus: existing?.pdfStatus === 'ok' ? 'ok' : 'pendente',
                    rawResumoJson: existing?.rawResumoJson ?? JSON.stringify(parsed.raw),
                  },
                  { fast: true },
                )
                inboxRepo.markApplied(db, inboxItem.id)
                qtdDocs++
                if (existing) qtdDocsUpgrade++
                else qtdDocsNovos++
                enqueueFollowupJobs(db, savedDoc, ambiente)
                options?.onDocumentSaved?.(savedDoc)
              }
            } else if (isEventSchema) {
              const ev = parseEvento(d.xml)
              if (!ev) {
                throw new DfeQuarantineError(
                  'parse_evento_null',
                  'evento ilegível (parse nulo)',
                  null,
                )
              }
              if (ev) {
                const safeEvName = `${ev.chaveAcesso}-ev-${ev.tpEvento}-${(nsuDoc || '1').replace(/\D/g, '') || '1'}`
                const stored = await saveRawXml(rootPath, companyId, safeEvName, d.xml)
                const ddoc = docRepo.getByChave(db, companyId, ev.chaveAcesso)
                const already = eventRepo
                  .listByChave(db, ev.chaveAcesso)
                  .some((e) => e.tpEvento === ev.tpEvento && (e.nsu ?? '') === (nsuDoc ?? ''))
                if (already) {
                  qtdDuplicados++
                } else {
                  eventRepo.create(db, {
                    dfeDocumentId: ddoc?.id ?? null,
                    chaveAcesso: ev.chaveAcesso,
                    tpEvento: ev.tpEvento,
                    descricaoEvento: ev.descricao,
                    nsu: nsuDoc,
                    xmlPath: stored.relativePath,
                    dataEvento: null,
                  })
                  qtdEv++
                }
                inboxRepo.markApplied(db, inboxItem.id)
              }
            } else {
              // Documento não classificável (schema/XML desconhecidos): quarentena
              // com o raw preservado no inbox — nunca descartar em silêncio nem
              // travar a fila inteira atrás de um item ilegível.
              throw new DfeQuarantineError(
                'unclassified_document',
                `documento não classificável (schema=${d.schema || 'vazio'})`,
                null,
              )
            }
          } catch (err) {
            if (err instanceof DfeQuarantineError) {
              inboxRepo.markQuarantined(db, inboxItem, {
                reasonCode: err.reasonCode,
                reasonMessage: err.message,
                chaveAcesso: err.chaveAcesso,
              })
              qtdQuarentena++
              options?.onQuarantined?.(inboxItem, err.reasonCode)
            } else {
              // Falha de infra (disco/DB): NÃO quarentena silenciosa — o item
              // fica `received` no inbox, o NSU é retido e a reentrega do lote
              // reaplica apenas o que faltou.
              failedDocs++
              infraError = sanitizeError(err, cnpj)
              inboxRepo.recordAttemptFailure(db, inboxItem.id, infraError)
            }
          }
        }

        // Avançar NSU apenas após o lote aplicado (ou em quarentena com raw
        // preservado). Falha de infra retém o cursor para a reentrega reaplicar
        // somente os itens ainda `received` no inbox.
        if (failedDocs > 0) {
          infraError =
            infraError ?? `${failedDocs} documento(s) falharam (infra); NSU mantido para retry`
          nsuRepo.upsert(db, companyId, cnpj, {
            lastError: infraError,
            status: 'error',
          })
          loop = false
        } else {
          ultNsu = res.ultNsu || ultNsu
          maxNsu = res.maxNsu || maxNsu
          nsuRepo.upsert(db, companyId, cnpj, {
            ultNsu,
            maxNsu,
          })
          batchesProcessed++

          // controle de requisição: pequeno intervalo para não sobrecarregar SEFAZ
          await sleep(intervalMs)
          // continuar se recebeu 50 docs (respeitando a fatia da invocação)
          if (res.documentos.length < 50) {
            loop = false
          } else if (
            (options?.maxBatches ?? 0) > 0 &&
            batchesProcessed >= (options?.maxBatches ?? 0)
          ) {
            hasMoreBatches = true
            loop = false
          }
        }
      }

      if (failedDocs > 0) {
        infraError =
          infraError ?? `${failedDocs} documento(s) falharam (infra); NSU mantido para retry`
        nsuRepo.upsert(db, companyId, cnpj, {
          lastError: infraError,
          status: 'error',
        })
      } else {
        nsuRepo.upsert(db, companyId, cnpj, {
          ultNsu,
          maxNsu,
          lastSyncAt: new Date(now()).toISOString(),
          lastError: null,
          status: 'idle',
          backoffUntil: null,
        })
      }
      logRepo.create(db, {
        companyId,
        ultNsuInicio: ultInicio,
        ultNsuFim: ultNsu,
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        ...accounting(),
        cstat: lastCStat || '138',
        erro: failedDocs > 0 ? (infraError ?? 'failed_docs') : null,
        duracaoMs: now() - started,
      })
      if (failedDocs === 0) {
        // PDF é fila separada: processa um lote limitado ao fim do sync
        // (contrato de volumes pequenos) sem bloquear a ingestão em massa.
        try {
          await processPdfJobs(db, rootPath, {
            companyId,
            limit: options?.pdfJobsPerSync ?? 100,
          })
        } catch {
          /* jobs pendentes são drenados pelo Worker Bot */
        }
      }
      return {
        cStat: lastCStat || '138',
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        ...(failedDocs > 0 ? { erro: infraError ?? 'failed_docs' } : {}),
        raw: lastRaw,
        qtdRecebidos,
        qtdDocsNovos,
        qtdDocsUpgrade,
        qtdDuplicados,
        qtdQuarentena,
        hasMoreBatches,
        batchesProcessed,
      }
    } catch (e) {
      erro = sanitizeError(e, cnpj)
      try {
        nsuRepo.upsert(db, companyId, cnpj, { lastError: erro, status: 'error' })
      } catch {
        /* ignore */
      }
      try {
        logRepo.create(db, {
          companyId,
          ultNsuInicio: ultInicio,
          ultNsuFim: ultNsu,
          qtdDocumentos: qtdDocs,
          qtdEventos: qtdEv,
          ...accounting(),
          cstat: lastCStat,
          erro,
          duracaoMs: now() - started,
        })
      } catch {
        /* ignore */
      }
      return {
        cStat: lastCStat,
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        erro,
        qtdRecebidos,
        qtdDocsNovos,
        qtdDocsUpgrade,
        qtdDuplicados,
        qtdQuarentena,
        hasMoreBatches,
        batchesProcessed,
      }
    }
  } finally {
    RUNNING_LOCKS.delete(key)
  }
}

/**
 * Baixa o XML COMPLETO de um documento pela chave (consChNFe) e o arquiva na
 * pasta estruturada do cliente (XML + PDF). Usado para notas ainda em resumo
 * (ex.: ciência fora do prazo de 10 dias, onde a distribuição só entrega resumo).
 * Retorna true se salvou/atualizou um documento completo.
 */
export async function fetchCompleteXmlByChave(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  chaveAcesso: string,
  ambiente: 'producao' | 'homologacao',
  fetchImpl: typeof fetch,
  rootPath: string,
): Promise<boolean> {
  const res = await consultarPorChave(
    URLS[ambiente],
    cnpj,
    chaveAcesso,
    fetchImpl,
    ambiente === 'producao' ? '1' : '2',
  )
  if (res.cStat === '656') {
    // Consumo indevido também na consulta por chave: backoff de 1h por CNPJ
    // (o worker interrompe o laço de completude ao ver o backoff ativo).
    try {
      nsuRepo.upsert(db, companyId, cnpj, {
        lastError: '656 consumo indevido (consulta por chave)',
        status: 'backoff',
        backoffUntil: new Date(Date.now() + 60 * 60_000).toISOString(),
      })
    } catch {
      // proteção anti-656 não deve bloquear o retorno
    }
    return false
  }
  if (res.documentos.length === 0) return false
  const consulted = cnpj.replace(/\D/g, '')
  let saved = false
  for (const d of res.documentos) {
    try {
      // NUNCA promover um <resNFe> devolvido por consChNFe para status COMPLETO:
      // somente documentos com XML completo real (nfeProc/procNFe/cteProc/mdfeProc)
      // são aceitos aqui.
      if (!isCompleteDfeXml(d.xml)) continue
      const parsed = parseProcNFe(d.xml)
      if (!parsed) continue
      const emitD = (parsed.emitenteCnpj ?? '').replace(/\D/g, '')
      const destD = (parsed.destinatarioCnpj ?? '').replace(/\D/g, '')
      const tomD = (parsed.tomadorCnpj ?? '').replace(/\D/g, '')
      if (emitD !== consulted && destD !== consulted && tomD !== consulted) continue
      const clientFolder = resolveClientFolder(db, companyId)
      const xmlSubDir = buildDfeSubDir(
        clientFolder,
        parsed.modelo,
        parsed.dataEmissao,
        parsed.numero,
        'XML',
      )
      const xmlFileName = buildDfeFileName(parsed.numero, 'xml')
      const stored = await saveRawXml(rootPath, companyId, parsed.chaveAcesso, d.xml, {
        overwriteIfComplete: true,
        subDir: xmlSubDir,
        fileName: xmlFileName,
      })
      const existing = docRepo.getByChave(db, companyId, parsed.chaveAcesso)
      const savedDoc = docRepo.upsert(
        db,
        {
          companyId,
          chaveAcesso: parsed.chaveAcesso,
          modelo: parsed.modelo,
          tipo: parsed.tipo,
          nsu: d.nsu || existing?.nsu || null,
          status:
            parsed.status === 'CANCELADO'
              ? 'CANCELADO'
              : parsed.status === 'DENEGADO'
                ? 'DENEGADO'
                : 'COMPLETO',
          emitenteCnpj: parsed.emitenteCnpj,
          emitenteNome: parsed.emitenteNome,
          destinatarioCnpj: parsed.destinatarioCnpj,
          destinatarioNome: parsed.destinatarioNome,
          tomadorCnpj: parsed.tomadorCnpj,
          tomadorNome: parsed.tomadorNome,
          cfop: parsed.cfop,
          numero: parsed.numero,
          serie: parsed.serie,
          valorTotal: parsed.valorTotal,
          dataEmissao: parsed.dataEmissao,
          xmlPath: stored.relativePath,
          xmlHash: stored.hash,
          consultaCnpj: consulted,
          parserVersion: inboxRepo.DFE_INBOX_PARSER_VERSION,
          pdfStatus: existing?.pdfStatus === 'ok' ? 'ok' : 'pendente',
          rawResumoJson: existing?.rawResumoJson ?? JSON.stringify(parsed.raw),
        },
        { fast: true },
      )
      // PDF pela fila (prioridade alta: foi busca dirigida) + completude concluída.
      enqueuePdfJob(db, savedDoc, { service: 'nfe', ambiente, priority: 10 })
      jobsRepo.completeByDedupeKey(
        db,
        jobsRepo.completudeJobDedupeKey(companyId, parsed.chaveAcesso),
      )
      try {
        await processPdfJobs(db, rootPath, { companyId, limit: 5 })
      } catch {
        /* PDF pendente é drenado pelo Worker Bot */
      }
      saved = true
    } catch {
      continue
    }
  }
  return saved
}

export async function syncAllCompanies(
  db: AppDatabase,
  vault: unknown,
  options?: SyncAllOptions,
): Promise<SyncAllResult> {
  const sleep =
    options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = () => nowMs(options?.now)
  const ambiente = options?.ambiente ?? 'producao'
  const rootPath = options?.rootPath ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
  const intervalMs = options?.intervalMs ?? 1000
  const companyDelayMs = options?.companyDelayMs ?? 2000

  const allClients = db
    .select()
    .from(clients)
    .all()
    .filter((c) => {
      if (c.status !== 'active') return false
      if (options?.companyId && options.companyId !== 'all') {
        return c.id === options.companyId
      }
      return true
    })

  // Resolve TODOS os transportes (certificados e-CNPJ) de cada empresa ativa
  // (inclui PJ de 14 dígitos e MEI/Empresário Individual cadastrado como PF
  // cujo certificado e-CNPJ possui CNPJ de 14 dígitos no CN).
  // NUNCA descartar empresas PJ sem certificado resolvido: elas continuam no lote e
  // são reportadas com status 'no_certificate'.
  const resolveTransports =
    options?.resolveTransports ??
    ((cid: string) => resolveDfeTransportsAsync(db, vault, cid, now()))
  const evaluated: Array<{
    client: (typeof allClients)[number]
    cnpj: string
    transports: DfeTransport[]
  }> = []
  for (const client of allClients) {
    const rawDigits = (client.document ?? '').replace(/\D/g, '')
    let transports: DfeTransport[] = []
    if (options?.fetchImpl) {
      if (rawDigits.length === 14) {
        transports = [{ fetchImpl: options.fetchImpl, certificateId: 'injected', cnpj: rawDigits }]
      }
    } else if (
      client.type === 'PJ' ||
      rawDigits.length === 14 ||
      listDfeCertificateCandidates(db, client.id, now()).length > 0
    ) {
      try {
        transports = await resolveTransports(client.id)
      } catch {
        transports = []
      }
    }
    const cnpj =
      rawDigits.length === 14
        ? rawDigits
        : (transports[0]?.cnpj ??
          certificateCnpjOf(listDfeCertificateCandidates(db, client.id, now())[0] ?? {}) ??
          rawDigits)
    evaluated.push({ client, cnpj, transports })
  }

  // Inclui SEMPRE todas as empresas PJ ativas com CNPJ de 14 dígitos (mesmo as
  // que não possuem certificado resolvido no cofre) e clientes com e-CNPJ vinculado.
  const targets = evaluated.filter((item) => item.cnpj.length === 14 || item.transports.length > 0)

  const totalCompanies = targets.length
  // Limite anti-consumo-indevido da SEFAZ: ~20 consultas por sessão.
  // Excedente fica para a próxima ronda/manual (sem martelar a SEFAZ).
  const MAX_CONSULTAS_SESSAO = 19
  let consultasSessao = 0
  let processedCompanies = 0
  let locatedCount = 0
  let savedCount = 0
  let eventosCount = 0
  let throttledCount = 0
  const results: SyncAllCompanyItemResult[] = []

  if (totalCompanies === 0) {
    options?.onProgress?.({
      phase: 'completed',
      locatedCount: 0,
      savedCount: 0,
      currentCompanyName: '',
      currentCnpj: '',
      processedCompanies: 0,
      totalCompanies: 0,
      message: 'Nenhuma empresa PJ ativa com e-CNPJ encontrada para consulta.',
    })
    return {
      totalCompanies: 0,
      processedCompanies: 0,
      locatedCount: 0,
      savedCount: 0,
      eventosCount: 0,
      throttledCount: 0,
      results: [],
    }
  }

  for (let idx = 0; idx < targets.length; idx++) {
    const { client, cnpj, transports } = targets[idx]!
    const consultationCnpjs = transports.length > 0 ? transports.map((t) => t.cnpj) : [cnpj]
    const primaryCnpj = consultationCnpjs[0] ?? cnpj

    let companySaved = 0
    let companyEvents = 0
    let companyThrottled = false
    let companyHadError = false
    let companyLastError: string | undefined
    let companyCStat = ''
    let companyNoCert = transports.length === 0
    let anyCompleted = false

    // Consulta TODOS os e-CNPJ (certificados) desta empresa — emitidos e recebidos.
    for (let ti = 0; ti < transports.length; ti++) {
      const transport = transports[ti]!
      const transportCnpj = transport.cnpj
      const ctrl = nsuRepo.get(db, client.id, transportCnpj)
      if (ctrl?.status === 'backoff' && ctrl.backoffUntil) {
        const until = Date.parse(ctrl.backoffUntil)
        if (Number.isFinite(until) && until > now()) {
          companyThrottled = true
          companyCStat = '656'
          companyLastError = 'backoff'
          continue
        }
      }
      // Intervalo mínimo de 1h por CNPJ (NT 2014.002): só bloqueia se a última
      // consulta já esgotou a fila na SEFAZ (ultNsu >= maxNsu). Quando há lotes
      // pendentes (ultNsu < maxNsu), a SEFAZ permite continuar drenando imediatamente.
      if (!options?.fetchImpl && ctrl?.lastSyncAt) {
        const lastSyncMs = Date.parse(ctrl.lastSyncAt)
        const hasPendingBatches =
          Boolean(ctrl.maxNsu) && ctrl.maxNsu !== '000000000000000' && ctrl.ultNsu < ctrl.maxNsu
        if (!hasPendingBatches && Number.isFinite(lastSyncMs) && now() - lastSyncMs < 60 * 60_000) {
          companyThrottled = true
          companyCStat = ''
          companyLastError = 'cooldown-1h (intervalo mínimo SEFAZ entre consultas ao mesmo CNPJ)'
          continue
        }
      }

      if (!options?.fetchImpl && consultasSessao >= MAX_CONSULTAS_SESSAO) {
        companyThrottled = true
        companyCStat = ''
        companyLastError =
          'session-limit (máx. 19 consultas por sessão SEFAZ — restante na próxima ronda)'
        continue
      }
      consultasSessao++

      options?.onProgress?.({
        phase: 'locating',
        locatedCount,
        savedCount,
        currentCompanyId: client.id,
        currentCompanyName: client.name,
        currentCnpj: transportCnpj,
        currentCompanyIndex: idx + 1,
        processedCompanies,
        totalCompanies,
        message: `Consultando SEFAZ (${idx + 1}/${totalCompanies}) · e-CNPJ ${transportCnpj}: ${client.name}...`,
      })

      const res = await syncCompany(
        db,
        client.id,
        transportCnpj,
        ambiente,
        transport.fetchImpl,
        rootPath,
        {
          sleep,
          now,
          intervalMs,
          maxBatches: options?.maxBatchesPerCompany ?? 0,
          pdfJobsPerSync: options?.pdfJobsPerSync ?? 100,
          onBatchLocated: (batchCount, cStat) => {
            locatedCount += batchCount
            options?.onProgress?.({
              phase: 'locating',
              locatedCount,
              savedCount,
              currentCompanyId: client.id,
              currentCompanyName: client.name,
              currentCnpj: transportCnpj,
              currentCompanyIndex: idx + 1,
              processedCompanies,
              totalCompanies,
              cStat,
              message: `Localizando notas: ${locatedCount} localizada(s) (${client.name})...`,
            })
          },
          onDocumentSaved: () => {
            savedCount++
            companySaved++
            if (locatedCount < savedCount) locatedCount = savedCount
            options?.onProgress?.({
              phase: 'saving',
              locatedCount,
              savedCount,
              currentCompanyId: client.id,
              currentCompanyName: client.name,
              currentCnpj: transportCnpj,
              currentCompanyIndex: idx + 1,
              processedCompanies,
              totalCompanies,
              message: `Localizando notas: ${locatedCount} | Salvando: ${savedCount} nota(s)...`,
            })
            options?.onCompanyChanged?.(client.id)
          },
        },
      )

      companyEvents += res.qtdEventos

      if (res.cStat === '656' || res.erro === '656' || res.erro === 'backoff') {
        companyThrottled = true
        companyCStat = '656'
        companyLastError = res.erro
      } else if (res.erro) {
        companyHadError = true
        companyCStat = res.cStat
        companyLastError = res.erro
      } else {
        anyCompleted = true
        companyCStat = res.cStat
      }
    }

    if (transports.length === 0) {
      companyNoCert = true
    }

    // Ciência automática quando há resumos pendentes nesta empresa — mesmo que
    // a consulta DistDFe desta sessão tenha retornado 137 (0 novos) ou estivesse
    // em cooldown, pois pode haver resumos de coletas anteriores ainda pendentes!
    if (transports.length > 0) {
      const pendingResumos = docRepo
        .listAllOrFiltered(db, { companyId: client.id })
        .filter((d) => d.status === 'RESUMO')
      if (pendingResumos.length > 0) {
        let cienciaCount = 0
        for (const cienciaTransport of transports) {
          try {
            cienciaCount += await processarCiencia(
              db,
              client.id,
              cienciaTransport.cnpj,
              ambiente,
              cienciaTransport,
            )
          } catch {
            // Ciência automática não deve bloquear o lote
          }
        }
        if (cienciaCount > 0) {
          // Completude obrigatória: se o CNPJ ainda tem lotes pendentes (ultNsu < maxNsu),
          // recoleta imediata busca os XMLs completos. Se já bateu em 137 (ultNsu >= maxNsu),
          // o fallback por chave consChNFe logo abaixo faz a tentativa direcionada.
          for (const t of transports) {
            const ctrlNow = nsuRepo.get(db, client.id, t.cnpj)
            const hasPendingBatches =
              Boolean(ctrlNow?.maxNsu) &&
              ctrlNow!.maxNsu !== '000000000000000' &&
              ctrlNow!.ultNsu < ctrlNow!.maxNsu
            if (!hasPendingBatches && !options?.fetchImpl) continue
            try {
              const again = await syncCompany(
                db,
                client.id,
                t.cnpj,
                ambiente,
                t.fetchImpl,
                rootPath,
                {
                  sleep,
                  now,
                  intervalMs,
                },
              )
              companySaved += again.qtdDocumentos
              savedCount += again.qtdDocumentos
              companyEvents += again.qtdEventos
              if (again.qtdDocumentos > 0) options?.onCompanyChanged?.(client.id)
            } catch {
              // rodada extra não bloqueia o lote
            }
          }
          for (const t of transports) {
            try {
              await processarCiencia(db, client.id, t.cnpj, ambiente, t)
            } catch {
              // idem
            }
          }
        }
      }
    }

    // Completude obrigatória (fallback por chave consChNFe): todo documento de
    // NF-e/NFC-e ainda em RESUMO ou AGUARDANDO_CIENCIA é completado pela chave.
    // A consulta por chave é direcionada e independente da fila de NSU.
    if (transports.length > 0) {
      const remaining = docRepo
        .listAllOrFiltered(db, { companyId: client.id })
        .filter(
          (d) =>
            (d.status === 'RESUMO' || d.status === 'AGUARDANDO_CIENCIA') &&
            (d.modelo === '55' || d.modelo === '65'),
        )
        // Anti-starvation: menos tentados recentemente primeiro.
        .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))
        .slice(0, 20)
      for (const doc of remaining) {
        const poles = new Set(
          [doc.emitenteCnpj, doc.destinatarioCnpj, doc.tomadorCnpj]
            .map((v) => (v ?? '').replace(/\D/g, ''))
            .filter(Boolean),
        )
        const porChaveTransport =
          transports.find((t) => poles.has((t.cnpj ?? '').replace(/\D/g, ''))) ?? transports[0]!
        // Respeita backoff 656 se a SEFAZ sinalizou consumo indevido para este CNPJ.
        const ctrlNow = nsuRepo.get(db, client.id, porChaveTransport.cnpj)
        if (ctrlNow?.status === 'backoff' && ctrlNow.backoffUntil) {
          const untilMs = Date.parse(ctrlNow.backoffUntil)
          if (Number.isFinite(untilMs) && untilMs > now()) break
        }
        if (companyDelayMs > 0) await sleep(Math.min(1000, companyDelayMs))
        try {
          const saved = await fetchCompleteXmlByChave(
            db,
            client.id,
            porChaveTransport.cnpj,
            doc.chaveAcesso,
            ambiente,
            porChaveTransport.fetchImpl,
            rootPath,
          )
          if (saved) {
            companySaved++
            savedCount++
            options?.onCompanyChanged?.(client.id)
          }
        } catch {
          // por-chave é best-effort por documento; worker retenta
        }
      }
    }
    if (companySaved > 0) options?.onCompanyChanged?.(client.id)

    processedCompanies++
    eventosCount += companyEvents
    locatedCount += 0 // já acumulado
    // garantir locatedCount >= savedCount
    if (locatedCount < savedCount) locatedCount = savedCount

    if (companyNoCert) {
      results.push({
        companyId: client.id,
        companyName: client.name,
        cnpj: primaryCnpj,
        cStat: '',
        qtdDocumentos: 0,
        qtdEventos: 0,
        status: 'no_certificate',
        erro: 'Certificado A1 (e-CNPJ) nao disponivel no cofre para esta empresa',
      })
    } else if (companyThrottled && !anyCompleted) {
      throttledCount++
      options?.onProgress?.({
        phase: 'throttled',
        locatedCount,
        savedCount,
        currentCompanyId: client.id,
        currentCompanyName: client.name,
        currentCnpj: primaryCnpj,
        currentCompanyIndex: idx + 1,
        processedCompanies,
        totalCompanies,
        cStat: '656',
        message: `${client.name}: SEFAZ solicitou intervalo (cStat 656). Cooldown ativado.`,
      })
      results.push({
        companyId: client.id,
        companyName: client.name,
        cnpj: primaryCnpj,
        cStat: companyCStat || '656',
        qtdDocumentos: companySaved,
        qtdEventos: companyEvents,
        status: 'throttled',
        erro: companyLastError,
      })
    } else if (companyHadError && !anyCompleted) {
      results.push({
        companyId: client.id,
        companyName: client.name,
        cnpj: primaryCnpj,
        cStat: companyCStat,
        qtdDocumentos: companySaved,
        qtdEventos: companyEvents,
        status: 'error',
        erro: companyLastError,
      })
    } else {
      results.push({
        companyId: client.id,
        companyName: client.name,
        cnpj: primaryCnpj,
        cStat: companyCStat || '138',
        qtdDocumentos: companySaved,
        qtdEventos: companyEvents,
        status: 'completed',
      })
    }

    if (idx < targets.length - 1 && companyDelayMs > 0) {
      await sleep(companyDelayMs)
    }
  }

  const finalMessage =
    savedCount > 0
      ? `Consulta concluída: ${savedCount} nota(s) localizada(s) e salva(s) em ${processedCompanies} empresa(s).`
      : throttledCount > 0
        ? `Consulta concluída: ${throttledCount} CNPJ(s) em cooldown temporário da SEFAZ (cStat 656).`
        : `Consulta concluída em ${processedCompanies} empresa(s): nenhum novo documento pendente na SEFAZ.`

  options?.onProgress?.({
    phase: 'completed',
    locatedCount,
    savedCount,
    currentCompanyName: '',
    currentCnpj: '',
    processedCompanies,
    totalCompanies,
    message: finalMessage,
  })

  return {
    totalCompanies,
    processedCompanies,
    locatedCount,
    savedCount,
    eventosCount,
    throttledCount,
    results,
  }
}
