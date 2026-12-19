import { promises as fs } from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  FILES_MAX_BYTES,
  FILES_MAX_DECOMPRESSED_BYTES,
  FILES_MAX_PAGES,
  FILES_MAX_PIXELS,
  FILES_WORKER_TIMEOUT_MS,
  type FileErrorCode,
} from '../../../shared/constants'
import type { AnchorHit, AnchorSuggestion, DocumentAnchor } from '../../../shared/types'
import { AppError, fileAppError } from '../errors'
import { resolveVerified, sha256Hex } from '../files/storage'
import type { PageText } from './anchor-suggestions'

/** Entrada/saída do worker isolado — apenas Buffer e dados já validados. */
export interface DocumentExtractWorkerInput {
  bytes: Buffer
  anchors: DocumentAnchor[]
  mode: 'extract' | 'suggest' | 'metadata'
  page?: number
  maxBytes?: number
  maxDecompressedBytes?: number
  maxPages?: number
  maxPixels?: number
}

export interface DocumentExtractWorkerSuccess {
  type: 'result'
  ok: true
  pages: PageText[]
  hits: AnchorHit[]
  suggestions: AnchorSuggestion[]
  pageCount: number
  warnings: string[]
  sha256: string
}

export type DocumentExtractWorkerResult =
  | DocumentExtractWorkerSuccess
  | { type: 'result'; ok: false; errorCode: FileErrorCode; message: string }

/** Superfície mínima de `Worker` para injetar um fake nos testes. */
export interface WorkerLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  postMessage(value: unknown): void
  terminate(): Promise<number>
}

export type DocumentWorkerFactory = (
  workerPath: string,
  workerData: DocumentExtractWorkerInput,
) => WorkerLike

export interface ExtractionRun {
  promise: Promise<DocumentExtractWorkerSuccess>
  cancel(): void
}

export interface WorkerClientOptions {
  workerPath?: string
  workerFactory?: DocumentWorkerFactory
  timeoutMs?: number
}

function defaultWorkerPath(): string {
  return path.join(__dirname, 'document-extract-worker.cjs')
}

/**
 * Lifecycle do worker: timeout, cancelamento, `terminate()` e wipe dos buffers
 * no `finally`. Nenhum fallback permissivo: qualquer falha devolve erro.
 */
export function startDocumentExtraction(
  input: DocumentExtractWorkerInput,
  options: WorkerClientOptions = {},
): ExtractionRun {
  const timeoutMs = options.timeoutMs ?? FILES_WORKER_TIMEOUT_MS
  const factory =
    options.workerFactory ??
    ((workerPath: string, data: DocumentExtractWorkerInput) =>
      new Worker(workerPath, { workerData: data }) as unknown as WorkerLike)
  let worker: WorkerLike
  try {
    worker = factory(options.workerPath ?? defaultWorkerPath(), input)
  } catch (error) {
    input.bytes.fill(0)
    throw error
  }

  let settled = false
  let resolveRun!: (value: DocumentExtractWorkerSuccess) => void
  let rejectRun!: (error: Error) => void
  const promise = new Promise<DocumentExtractWorkerSuccess>((resolve, reject) => {
    resolveRun = resolve
    rejectRun = reject
  })

  const finish = () => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    void worker.terminate().catch(() => undefined)
    input.bytes.fill(0)
  }

  const fail = (error: Error) => {
    if (settled) return
    finish()
    rejectRun(error)
  }

  const succeed = (message: DocumentExtractWorkerResult) => {
    if (settled) return
    finish()
    if (message?.type !== 'result' || !message.ok) {
      const code = message && !message.ok ? message.errorCode : 'INVALID_PDF'
      const text = message && !message.ok ? message.message : 'Resposta inválida do extrator'
      rejectRun(fileAppError(code, text, text))
      return
    }
    resolveRun(message)
  }

  const timer = setTimeout(() => {
    fail(fileAppError('WORKER_TIMEOUT', 'Tempo esgotado na extração do documento'))
  }, timeoutMs)
  timer.unref?.()

  worker.on('message', (raw: unknown) => succeed(raw as DocumentExtractWorkerResult))
  worker.on('error', (raw: unknown) => {
    const message = raw instanceof Error ? raw.message : 'Falha no worker de extração'
    fail(new AppError('UNAVAILABLE', message.slice(0, 300)))
  })
  worker.on('exit', (code: unknown) => {
    if (settled) return
    fail(new AppError('UNAVAILABLE', `Worker de extração encerrou (${String(code)})`))
  })
  return {
    promise,
    cancel: () => fail(new AppError('UNAVAILABLE', 'Extração cancelada')),
  }
}

export function extractDocumentInWorker(
  input: DocumentExtractWorkerInput,
  options: WorkerClientOptions = {},
): Promise<DocumentExtractWorkerSuccess> {
  return startDocumentExtraction(input, options).promise
}

export type SupportedMagic = 'pdf' | 'png' | 'jpeg' | 'tiff'

/** Magic bytes antes de qualquer parsing (D17 / F-11). */
export function detectMagic(bytes: Buffer): SupportedMagic {
  if (bytes.length < 4)
    throw fileAppError('INVALID_PDF', 'Arquivo muito curto para ser um documento')
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png'
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (
    bytes.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00])) ||
    bytes.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a]))
  ) {
    return 'tiff'
  }
  throw fileAppError('INVALID_PDF', 'Formato de arquivo não suportado')
}

/** PDF criptografado é recusado antes de tentar parser permissivo. */
export function assertNotEncrypted(bytes: Buffer): void {
  if (detectMagic(bytes) !== 'pdf') return
  // `/Encrypt` no dicionário trailer/catalog do PDF.
  if (
    /\/Encrypt\b/.test(bytes.subarray(0, Math.min(bytes.length, 256 * 1024)).toString('latin1'))
  ) {
    throw fileAppError('ENCRYPTED_PDF', 'PDF criptografado não pode ser processado')
  }
}

export interface ExtractInput {
  /** Relativo ao root configurado — nunca absoluto. */
  stagingPath: string
  anchors: DocumentAnchor[]
  page?: number
}

export interface SuggestInput {
  stagingPath: string
  page?: number
  textQuery?: string
}

/** Seam determinístico: o pipeline nunca depende de PDF real nos testes. */
export interface ExtractionAdapter {
  extract(input: ExtractInput): Promise<AnchorHit[]>
  /** Páginas já extraídas (sem âncoras) — usado pelo cache de passada única. */
  extractPages?(input: { stagingPath: string }): Promise<PageText[]>
  /** Extração completa devolvendo hits E páginas (usado pelo cache). */
  extractWithPages?(input: ExtractInput): Promise<{ hits: AnchorHit[]; pages: PageText[] }>
  suggest?(input: SuggestInput): Promise<AnchorSuggestion[]>
  inspect?(input: { stagingPath: string }): Promise<{ pageCount: number }>
  /** Invalidação do cache de passada única (cancelar/descartar). */
  invalidate?(stagingPath?: string): void
  /** Cancela extrações em andamento. */
  cancelAll?(): void
}

export type FakeBehavior = 'success' | 'low-confidence' | 'timeout' | 'encrypted'

export function fakeBehaviorHash(behavior: FakeBehavior): string {
  return sha256Hex(`files:fake:${behavior}`)
}

export interface FakeExtractionAdapterOptions {
  /** SHA-256 do stagingPath → comportamento. Built-ins inclusos por padrão. */
  behaviorByHash?: Record<string, FakeBehavior>
  /** SHA-256 do stagingPath → hits exatos. */
  hitsByHash?: Record<string, AnchorHit[]>
  /** Permite substituir a função de hash (padrão: sha256Hex do caminho). */
  hash?: (stagingPath: string) => string
  /** Duração do comportamento `timeout` (padrão: 1000 ms). */
  timeoutMs?: number
  suggestionsByHash?: Record<string, AnchorSuggestion[]>
}

/** Adaptador determinístico por SHA-256 — sucesso/baixa/timeout/criptografado. */
export class FakeExtractionAdapter implements ExtractionAdapter {
  private readonly behaviorByHash: Record<string, FakeBehavior>
  private readonly hitsByHash: Record<string, AnchorHit[]>
  private readonly suggestionsByHash: Record<string, AnchorSuggestion[]>
  private readonly hash: (stagingPath: string) => string
  private readonly timeoutMs: number

  constructor(options: FakeExtractionAdapterOptions = {}) {
    this.behaviorByHash = {
      [fakeBehaviorHash('success')]: 'success',
      [fakeBehaviorHash('low-confidence')]: 'low-confidence',
      [fakeBehaviorHash('timeout')]: 'timeout',
      [fakeBehaviorHash('encrypted')]: 'encrypted',
      ...options.behaviorByHash,
    }
    this.hitsByHash = options.hitsByHash ?? {}
    this.suggestionsByHash = options.suggestionsByHash ?? {}
    this.hash = options.hash ?? sha256Hex
    this.timeoutMs = options.timeoutMs ?? 1000
  }

  private behaviorOf(stagingPath: string): FakeBehavior {
    return this.behaviorByHash[this.hash(stagingPath)] ?? 'success'
  }

  private defaultHits(anchors: DocumentAnchor[], confidence: number): AnchorHit[] {
    return anchors.map((anchor) => ({
      fieldName: anchor.fieldName,
      value:
        anchor.type === 'competence'
          ? '11/2026'
          : anchor.type === 'protocol'
            ? 'PROTO-123456'
            : (anchor.anchorText ?? ''),
      confidence,
      method: anchor.strategy,
      bbox: anchor.bbox,
      strategy: anchor.strategy,
    }))
  }

  async extract(input: ExtractInput): Promise<AnchorHit[]> {
    const behavior = this.behaviorOf(input.stagingPath)
    const hash = this.hash(input.stagingPath)
    if (behavior === 'timeout') {
      await new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(
          () => reject(fileAppError('WORKER_TIMEOUT', 'Tempo esgotado na extração (fake)')),
          this.timeoutMs,
        )
        timer.unref?.()
      })
    }
    if (behavior === 'encrypted') {
      throw fileAppError('ENCRYPTED_PDF', 'PDF criptografado (fake)')
    }
    const configured = this.hitsByHash[hash]
    if (configured) return configured.map((hit) => ({ ...hit }))
    return this.defaultHits(input.anchors, behavior === 'low-confidence' ? 55 : 95)
  }

  async suggest(input: SuggestInput): Promise<AnchorSuggestion[]> {
    const hash = this.hash(input.stagingPath)
    return (this.suggestionsByHash[hash] ?? []).map((suggestion) => ({ ...suggestion }))
  }

  async extractWithPages(input: ExtractInput): Promise<{ hits: AnchorHit[]; pages: PageText[] }> {
    const hits = await this.extract(input)
    const byPage = new Map<
      number,
      { text: string; bbox: (typeof input.anchors)[number]['bbox'] }[]
    >()
    for (let i = 0; i < input.anchors.length; i += 1) {
      const anchor = input.anchors[i]!
      const hit = hits[i]
      const page = anchor.page ?? 1
      const list = byPage.get(page) ?? []
      const value = hit?.value ?? anchor.anchorText ?? ''
      const anchorText = anchor.anchorText ?? anchor.fieldName
      const bbox = anchor.bbox
      if (anchor.strategy === 'label-right') {
        list.push({
          text: anchorText,
          bbox: { x: Math.max(0, bbox.x - 0.12), y: bbox.y, width: 0.1, height: bbox.height },
        })
        list.push({
          text: value,
          bbox: { x: bbox.x, y: bbox.y, width: Math.max(0.1, bbox.width), height: bbox.height },
        })
      } else if (anchor.strategy === 'label-below') {
        list.push({
          text: anchorText,
          bbox: {
            x: bbox.x,
            y: Math.max(0, bbox.y - 0.06),
            width: bbox.width,
            height: bbox.height,
          },
        })
        list.push({
          text: value,
          bbox: {
            x: bbox.x,
            y: bbox.y + bbox.height + 0.02,
            width: bbox.width,
            height: bbox.height,
          },
        })
      } else {
        list.push({ text: value || anchorText, bbox })
      }
      byPage.set(page, list)
    }
    const pages: PageText[] = [...byPage.entries()].map(([page, items]) => ({
      page,
      items: items.map((item) => ({ text: item.text, bbox: item.bbox })),
    }))
    if (pages.length === 0) pages.push({ page: 1, items: [] })
    return { hits, pages }
  }

  async extractPages(_input: { stagingPath: string }): Promise<PageText[]> {
    return [{ page: 1, items: [] }]
  }

  async inspect(): Promise<{ pageCount: number }> {
    return { pageCount: 1 }
  }
}

export interface PdfjsExtractionAdapterDeps {
  /** Root absoluto validado (somente disco local). */
  root: string
  /** Feature flag — desligada ⇒ nenhuma extração (D18). */
  isEnabled: () => boolean
  workerPath?: string
  workerFactory?: DocumentWorkerFactory
  timeoutMs?: number
  maxBytes?: number
}

/** Adaptador real: lê o staging verificado e delega ao worker com pdfjs. */
export class PdfjsExtractionAdapter implements ExtractionAdapter {
  private readonly runs = new Set<ExtractionRun>()
  private readonly deps: PdfjsExtractionAdapterDeps

  constructor(deps: PdfjsExtractionAdapterDeps) {
    this.deps = deps
  }

  private assertEnabled(): void {
    if (!this.deps.isEnabled()) {
      throw new AppError('UNAVAILABLE', 'Módulo de arquivos desativado')
    }
  }

  private async run(
    stagingPath: string,
    mode: DocumentExtractWorkerInput['mode'],
    anchors: DocumentAnchor[],
    page?: number,
  ): Promise<DocumentExtractWorkerSuccess> {
    this.assertEnabled()
    const absolute = await resolveVerified(this.deps.root, stagingPath)
    const bytes = await fs.readFile(absolute)
    const maxBytes = this.deps.maxBytes ?? FILES_MAX_BYTES
    if (bytes.length > maxBytes) {
      bytes.fill(0)
      throw fileAppError('FILE_TOO_LARGE', 'Arquivo excede o limite permitido')
    }
    try {
      assertNotEncrypted(bytes)
      const input: DocumentExtractWorkerInput = {
        bytes,
        anchors,
        mode,
        page,
        maxBytes,
        maxDecompressedBytes: FILES_MAX_DECOMPRESSED_BYTES,
        maxPages: FILES_MAX_PAGES,
        maxPixels: FILES_MAX_PIXELS,
      }
      const run = startDocumentExtraction(input, {
        workerPath: this.deps.workerPath,
        workerFactory: this.deps.workerFactory,
        timeoutMs: this.deps.timeoutMs,
      })
      this.runs.add(run)
      try {
        return await run.promise
      } finally {
        this.runs.delete(run)
      }
    } finally {
      bytes.fill(0)
    }
  }

  async extract(input: ExtractInput): Promise<AnchorHit[]> {
    const result = await this.run(input.stagingPath, 'extract', input.anchors, input.page)
    return result.hits
  }

  async extractWithPages(input: ExtractInput): Promise<{ hits: AnchorHit[]; pages: PageText[] }> {
    const result = await this.run(input.stagingPath, 'extract', input.anchors, input.page)
    return { hits: result.hits, pages: result.pages }
  }

  async extractPages(input: { stagingPath: string }): Promise<PageText[]> {
    const result = await this.run(input.stagingPath, 'extract', [], undefined)
    return result.pages
  }

  async suggest(input: SuggestInput): Promise<AnchorSuggestion[]> {
    const result = await this.run(input.stagingPath, 'suggest', [], input.page)
    const all = result.suggestions
    const query = input.textQuery?.trim().toLowerCase()
    return query ? all.filter((item) => item.textPreview?.toLowerCase().includes(query)) : all
  }

  async inspect(input: { stagingPath: string }): Promise<{ pageCount: number }> {
    const result = await this.run(input.stagingPath, 'metadata', [], undefined)
    return { pageCount: result.pageCount }
  }

  cancelAll(): void {
    for (const run of this.runs) run.cancel()
  }
}
