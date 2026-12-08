import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppDatabase } from '../db/database'
import { generateDfePdf, DFE_PDF_LAYOUT_PRODUCER } from './dfe-pdf'
import { DFE_INBOX_PARSER_VERSION } from './repositories/dfe-inbox'
import * as docRepo from './repositories/dfe-documents'
import * as jobsRepo from './repositories/dfe-jobs'

/**
 * Fila durável de geração de PDF (DANFE/DACTE/DAMDFE). A geração saiu do
 * caminho crítico da ingestão: documentos novos nascem com `pdf_status=
 * 'pendente'` e um job aqui; o processamento é limitado por chamada e roda
 * ao fim do sync (preserva o contrato "PDF irmão logo após o sync" em
 * volumes pequenos) e nas rondas do Worker Bot.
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

function sanitizeError(err: unknown): string {
  let msg = err instanceof Error ? err.message : String(err)
  msg = msg.replace(/\b\d{44}\b/g, '[CHAVE]').replace(/\b\d{14}\b/g, '[REDACTED]')
  return msg.slice(0, 1000)
}

async function readDocXml(
  rootPath: string,
  companyId: string,
  chaveAcesso: string,
  xmlPath: string | null,
): Promise<string | null> {
  const candidates: string[] = []
  if (xmlPath) candidates.push(path.isAbsolute(xmlPath) ? xmlPath : path.join(rootPath, xmlPath))
  candidates.push(path.join(rootPath, 'dfe', companyId, `${chaveAcesso}.xml`))
  for (const candidate of candidates) {
    try {
      const content = await fs.readFile(candidate, 'utf8')
      if (content.trim().length > 0) return content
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
  options?: { companyId?: string | null; limit?: number; now?: Date | string },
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
  for (const job of jobs) {
    try {
      const doc = job.dfeDocumentId ? docRepo.getById(db, job.dfeDocumentId) : null
      if (!doc) {
        jobsRepo.complete(db, job.id)
        result.completed++
        continue
      }
      const xml = await readDocXml(rootPath, doc.companyId, doc.chaveAcesso, doc.xmlPath)
      if (!xml) {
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
      const pdfBytes = await generateDfePdf(doc, xml)
      const pdfRelPath = derivePdfRelativePath(
        doc.xmlPath ?? path.join('dfe', doc.companyId, `${doc.chaveAcesso}.xml`),
      )
      const pdfFullPath = path.isAbsolute(pdfRelPath) ? pdfRelPath : path.join(rootPath, pdfRelPath)
      await fs.mkdir(path.dirname(pdfFullPath), { recursive: true })
      await fs.writeFile(pdfFullPath, Buffer.from(pdfBytes))
      docRepo.updatePdfStatus(db, doc.id, 'ok', DFE_INBOX_PARSER_VERSION)
      jobsRepo.complete(db, job.id)
      result.completed++
    } catch (err) {
      const updated = jobsRepo.fail(db, job.id, {
        code: 'pdf_generation_failed',
        message: sanitizeError(err),
        retryDelayMs: Math.min(60_000 * 2 ** Math.min(job.attempts, 4), 15 * 60_000),
        now: options?.now,
      })
      result.failed++
      if (updated?.status === 'dead') result.dead++
    }
  }
  return result
}
