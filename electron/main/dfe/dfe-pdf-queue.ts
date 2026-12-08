import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppDatabase } from '../db/database'
import { logger } from '../logger'
import { generateDfePdf, DFE_PDF_LAYOUT_PRODUCER } from './dfe-pdf'
import { DFE_INBOX_PARSER_VERSION } from './repositories/dfe-inbox'
import * as docRepo from './repositories/dfe-documents'
import * as jobsRepo from './repositories/dfe-jobs'
import type { DfeVerifyExecutor } from './dfe-worker-client'
import {
  assertSafeDfeWritePath,
  isDfePathContained,
  pickDfeVerifyDocumentSnapshot,
  sanitizeDfeErrorMessage,
  writeDfeFileAtomicSafe,
  type DfeRenderPdfItemResult,
} from './dfe-worker-protocol'

/**
 * Fila durável de geração de PDF (DANFE/DACTE/DAMDFE). A geração saiu do
 * caminho crítico da ingestão: documentos novos nascem com `pdf_status=
 * 'pendente'` e um job aqui; o processamento é limitado por chamada e roda
 * ao fim do sync (preserva o contrato "PDF irmão logo após o sync" em
 * volumes pequenos) e nas rondas do Worker Bot.
 *
 * O render pode ser delegado ao pool de workers DF-e (`verifyExecutor`,
 * lote B): quem renderiza/escreve o arquivo é o worker; leases, conclusão
 * do job e `pdf_status` continuam no main, na ordem dos jobs reivindicados.
 * Sem executor (ou se o lote lançar), o render inline atual é o fallback.
 */

export function enqueuePdfJob(
  db: AppDatabase,
  doc: { id: string; companyId: string; chaveAcesso: string },
  options?: { priority?: number; service?: string; ambiente?: string },
): jobsRepo.DfeJob {
  return jobsRepo.enqueue(db, {
    jobType: 'pdf',
    companyId: doc.companyId,
    dedupeKey: jobsRepo.pdfJobDedupeKey(doc.companyId, doc.chaveAcesso, DFE_PDF_LAYOUT_PRODUCER),
    chaveAcesso: doc.chaveAcesso,
    dfeDocumentId: doc.id,
    service: options?.service ?? 'nfe',
    ambiente: options?.ambiente ?? 'producao',
    priority: options?.priority ?? 100,
    reopenTerminal: true,
  })
}

/** Deriva o caminho do PDF a partir do caminho estruturado do XML. */
export function derivePdfRelativePath(xmlRelativePath: string): string {
  const segments = xmlRelativePath.split(/[\\/]+/).filter(Boolean)
  const file = (segments.pop() ?? 'documento.xml').replace(/\.xml$/i, '.pdf')
  const xmlIdx = segments.lastIndexOf('XML')
  if (xmlIdx >= 0) segments[xmlIdx] = 'PDF'
  return path.join(...segments, file)
}

function sanitizeError(err: unknown, rootPath?: string): string {
  const msg = err instanceof Error ? err.message : String(err)
  return sanitizeDfeErrorMessage(msg, rootPath)
}

async function readDocXmlWithPath(
  rootPath: string,
  companyId: string,
  chaveAcesso: string,
  xmlPath: string | null,
): Promise<{ content: string; path: string } | null> {
  // Contenção: caminho relativo que escapa da raiz é ignorado; absoluto
  // legado (.xml) segue legível somente-leitura (comportamento histórico);
  // o candidato canônico estruturado só entra contido na raiz.
  const candidates: Array<{ path: string; legacyAbsolute: boolean }> = []
  if (xmlPath) {
    candidates.push(
      path.isAbsolute(xmlPath)
        ? { path: xmlPath, legacyAbsolute: /\.xml$/i.test(xmlPath) }
        : { path: path.join(rootPath, xmlPath), legacyAbsolute: false },
    )
  }
  candidates.push({
    path: path.join(rootPath, 'dfe', companyId, `${chaveAcesso}.xml`),
    legacyAbsolute: false,
  })
  for (const candidate of candidates) {
    if (!candidate.legacyAbsolute && !isDfePathContained(rootPath, candidate.path)) continue
    try {
      const content = await fs.readFile(candidate.path, 'utf8')
      if (content.trim().length > 0) return { content, path: candidate.path }
    } catch {
      /* próximo candidato */
    }
  }
  return null
}

export interface ProcessPdfJobsResult {
  claimed: number
  completed: number
  failed: number
  dead: number
}

export async function processPdfJobs(
  db: AppDatabase,
  rootPath: string,
  options?: {
    companyId?: string | null
    limit?: number
    now?: Date | string
    /** Executor do pool DF-e: quando presente, o render vai para o worker. */
    verifyExecutor?: DfeVerifyExecutor
    isStopped?: () => boolean
  },
): Promise<ProcessPdfJobsResult> {
  const limit = options?.limit ?? 100
  if (limit <= 0) return { claimed: 0, completed: 0, failed: 0, dead: 0 }
  const jobs = jobsRepo.claimDue(db, {
    jobTypes: ['pdf'],
    limit,
    companyId: options?.companyId ?? null,
    now: options?.now,
    claimedBy: 'dfe-pdf-queue',
  })
  const result: ProcessPdfJobsResult = { claimed: jobs.length, completed: 0, failed: 0, dead: 0 }

  interface PreparedJob {
    job: (typeof jobs)[number]
    doc: NonNullable<ReturnType<typeof docRepo.getById>>
    xml: string
    xmlPathAbs: string
    pdfFullPath: string
  }
  const prepared: PreparedJob[] = []

  const failPdfGeneration = (job: (typeof jobs)[number], err: unknown) => {
    const updated = jobsRepo.fail(db, job.id, {
      code: 'pdf_generation_failed',
      message: sanitizeError(err, rootPath),
      retryDelayMs: Math.min(60_000 * 2 ** Math.min(job.attempts, 4), 15 * 60_000),
      now: options?.now,
    })
    result.failed++
    if (updated?.status === 'dead') result.dead++
  }

  // Fase 1: preparação (documento + XML) na ordem dos jobs reivindicados.
  for (const job of jobs) {
    try {
      const doc = job.dfeDocumentId ? docRepo.getById(db, job.dfeDocumentId) : null
      if (!doc) {
        jobsRepo.complete(db, job.id)
        result.completed++
        continue
      }
      const xmlInfo = await readDocXmlWithPath(
        rootPath,
        doc.companyId,
        doc.chaveAcesso,
        doc.xmlPath,
      )
      if (!xmlInfo) {
        const updated = jobsRepo.fail(db, job.id, {
          code: 'xml_missing',
          message: 'XML do documento não encontrado para gerar o PDF',
          retryDelayMs: 5 * 60_000,
          now: options?.now,
        })
        result.failed++
        if (updated?.status === 'dead') result.dead++
        continue
      }
      const pdfRelPath = derivePdfRelativePath(
        doc.xmlPath ?? path.join('dfe', doc.companyId, `${doc.chaveAcesso}.xml`),
      )
      const pdfFullPath = path.isAbsolute(pdfRelPath) ? pdfRelPath : path.join(rootPath, pdfRelPath)
      // Destino de escrita contido (deriva de xmlPath persistido): fora da
      // raiz, o job falha com erro sanitizado em vez de escrever fora.
      if (!isDfePathContained(rootPath, pdfFullPath)) {
        throw new Error('Destino do PDF fora da raiz de armazenamento DF-e')
      }
      prepared.push({ job, doc, xml: xmlInfo.content, xmlPathAbs: xmlInfo.path, pdfFullPath })
    } catch (err) {
      failPdfGeneration(job, err)
    }
  }

  if (prepared.length === 0) return result

  // Fase 2: render — lote B no pool quando há executor; inline é o fallback.
  let renderedById: Map<string, DfeRenderPdfItemResult> | null = null
  let renderAborted = false
  if (options?.verifyExecutor?.renderPdfs) {
    const executor = options.verifyExecutor
    try {
      // Chamada de método (não extrair a função: o pool real depende de `this`).
      const results = await executor.renderPdfs!(
        prepared.map((entry) => ({
          id: entry.doc.id,
          rootPath,
          chaveAcesso: entry.doc.chaveAcesso,
          modelo: entry.doc.modelo,
          xmlPathAbsoluto: entry.xmlPathAbs,
          pdfPathAbsoluto: entry.pdfFullPath,
          document: pickDfeVerifyDocumentSnapshot(entry.doc as unknown as Record<string, unknown>),
        })),
        { isStopped: options.isStopped ?? (() => false) },
      )
      renderedById = new Map(results.map((r) => [r.id, r]))
    } catch (err) {
      if (options.isStopped?.()) {
        renderAborted = true
      } else {
        logger.warn('dfe.worker_pool.fallback', {
          message: `pdf-queue: ${sanitizeError(err, rootPath).slice(0, 300)}`,
        })
        renderedById = null
      }
    }
  }

  if (renderAborted) return result

  // Fase 3: conclusão/falha por job, na ordem reivindicada (leases no main).
  for (const entry of prepared) {
    if (options?.isStopped?.()) break
    try {
      if (renderedById) {
        const rendered = renderedById.get(entry.doc.id)
        if (!rendered?.generated) {
          throw new Error(rendered?.errorMessage ?? 'Render do PDF nao concluido')
        }
      } else {
        const pdfBytes = await generateDfePdf(entry.doc, entry.xml)
        await assertSafeDfeWritePath(rootPath, entry.pdfFullPath)
        await writeDfeFileAtomicSafe(rootPath, entry.pdfFullPath, Buffer.from(pdfBytes))
      }
      docRepo.updatePdfStatus(db, entry.doc.id, 'ok', DFE_INBOX_PARSER_VERSION)
      jobsRepo.complete(db, entry.job.id)
      result.completed++
    } catch (err) {
      failPdfGeneration(entry.job, err)
    }
  }
  return result
}
