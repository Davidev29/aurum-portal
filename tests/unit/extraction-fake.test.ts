import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppError } from '../../electron/main/errors'
import {
  assertNotEncrypted,
  detectMagic,
  FakeExtractionAdapter,
  fakeBehaviorHash,
  PdfjsExtractionAdapter,
  startDocumentExtraction,
  type DocumentExtractWorkerInput,
  type DocumentExtractWorkerResult,
  type WorkerLike,
} from '../../electron/main/documents/extract-worker-client'
import type { DocumentAnchor } from '../../shared/types'
import { textItemToNormalizedBbox } from '../../electron/main/workers/document-extract-worker'

const anchors: DocumentAnchor[] = [
  {
    page: 1,
    bbox: { x: 0.1, y: 0.1, width: 0.4, height: 0.05 },
    anchorText: 'COMPETÊNCIA',
    fieldName: 'competencia',
    type: 'competence',
    strategy: 'region-text',
    multiline: true,
    confidence: 'high',
  },
]

class FakeWorker implements WorkerLike {
  readonly handlers = new Map<string, (...args: unknown[]) => void>()
  terminated = false

  constructor(
    readonly data: DocumentExtractWorkerInput,
    readonly scenario: 'success' | 'error' | 'silent' | 'crash',
    readonly result?: DocumentExtractWorkerResult,
  ) {}

  on(event: string, listener: (...args: unknown[]) => void): unknown {
    this.handlers.set(event, listener)
    return this
  }

  emit(event: string, ...args: unknown[]): void {
    this.handlers.get(event)?.(...args)
  }

  postMessage(): void {
    // O worker real responde via evento `message`.
  }

  async terminate(): Promise<number> {
    this.terminated = true
    return 0
  }
}

function input(bytes = Buffer.from('%PDF-1.4 fake')): DocumentExtractWorkerInput {
  return { bytes, anchors, mode: 'extract' }
}

describe('adaptador determinístico por SHA-256', () => {
  it('sucesso, baixa confiança, timeout e PDF criptografado', async () => {
    const adapter = new FakeExtractionAdapter({ hash: (value) => value, timeoutMs: 20 })
    const success = await adapter.extract({ stagingPath: fakeBehaviorHash('success'), anchors })
    expect(success[0]?.confidence).toBe(96)
    expect(success[0]?.value).toBe('11/2026')

    const low = await adapter.extract({ stagingPath: fakeBehaviorHash('low-confidence'), anchors })
    expect(low[0]?.confidence).toBe(55)

    await expect(
      adapter.extract({ stagingPath: fakeBehaviorHash('timeout'), anchors }),
    ).rejects.toMatchObject({ details: { code: 'WORKER_TIMEOUT' } })
    await expect(
      adapter.extract({ stagingPath: fakeBehaviorHash('encrypted'), anchors }),
    ).rejects.toMatchObject({ details: { code: 'ENCRYPTED_PDF' } })
  })

  it('hits configurados por hash são devolvidos sem depender de PDF real', async () => {
    const hash = 'f'.repeat(64)
    const adapter = new FakeExtractionAdapter({
      hash: () => hash,
      hitsByHash: {
        [hash]: [
          {
            fieldName: 'competencia',
            value: '03.2025',
            confidence: 100,
            method: 'manual',
            bbox: anchors[0]!.bbox,
            strategy: 'region-text',
          },
        ],
      },
    })
    const hits = await adapter.extract({ stagingPath: 'qualquer', anchors })
    expect(hits[0]?.value).toBe('03.2025')
  })
})

describe('lifecycle do worker de extração', () => {
  it('resultado, terminate e wipe do buffer', async () => {
    const payload = input()
    let worker!: FakeWorker
    const run = startDocumentExtraction(payload, {
      timeoutMs: 500,
      workerFactory: (_workerPath, data) => {
        worker = new FakeWorker(data, 'success', {
          type: 'result',
          ok: true,
          pages: [{ page: 1, items: [] }],
          hits: [],
          suggestions: [],
          pageCount: 1,
          warnings: [],
          sha256: 'a'.repeat(64),
        })
        return worker
      },
    })
    worker.emit('message', worker.result)
    const result = await run.promise
    expect(result.ok).toBe(true)
    expect(worker.terminated).toBe(true)
    expect(payload.bytes.every((byte) => byte === 0)).toBe(true)
  })

  it('erro de domínio do worker é devolvido com código estável', async () => {
    const payload = input()
    let worker!: FakeWorker
    const run = startDocumentExtraction(payload, {
      workerFactory: (_workerPath, data) => {
        worker = new FakeWorker(data, 'error', {
          type: 'result',
          ok: false,
          errorCode: 'ENCRYPTED_PDF',
          message: 'PDF criptografado',
        })
        return worker
      },
    })
    worker.emit('message', worker.result)
    await expect(run.promise).rejects.toMatchObject({ details: { code: 'ENCRYPTED_PDF' } })
    expect(payload.bytes.every((byte) => byte === 0)).toBe(true)
  })

  it('timeout e cancelamento terminam o worker e não deixam handle pendente', async () => {
    const timed = input()
    const timeoutRun = startDocumentExtraction(timed, {
      timeoutMs: 15,
      workerFactory: (workerPath, data) => new FakeWorker(data, 'silent'),
    })
    await expect(timeoutRun.promise).rejects.toMatchObject({ details: { code: 'WORKER_TIMEOUT' } })
    expect(timed.bytes.every((byte) => byte === 0)).toBe(true)

    const cancelled = input()
    const cancelRun = startDocumentExtraction(cancelled, {
      workerFactory: (workerPath, data) => new FakeWorker(data, 'silent'),
    })
    cancelRun.cancel()
    await expect(cancelRun.promise).rejects.toBeInstanceOf(AppError)
    expect(cancelled.bytes.every((byte) => byte === 0)).toBe(true)
  })
})

describe('limites e magic bytes', () => {
  it('aceita PDF/PNG e recusa formato desconhecido', () => {
    expect(detectMagic(Buffer.from('%PDF-1.7\n'))).toBe('pdf')
    expect(detectMagic(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toBe(
      'png',
    )
    expect(() => detectMagic(Buffer.from('xxxx'))).toThrow()
  })

  it('recusa PDF com /Encrypt antes do parser', () => {
    expect(() => assertNotEncrypted(Buffer.from('%PDF-1.4\n/Encrypt 1 0 R'))).toThrow(
      /criptografado/i,
    )
  })

  it('adaptador real não extrai com a feature flag desligada', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-disabled-'))
    try {
      const adapter = new PdfjsExtractionAdapter({ root, isEnabled: () => false })
      await expect(
        adapter.extract({ stagingPath: 'staging\\doc.pdf', anchors }),
      ).rejects.toMatchObject({
        code: 'UNAVAILABLE',
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('bbox normalizado não aplica double-scale da fonte', () => {
    const box = textItemToNormalizedBbox(
      { transform: [14, 0, 0, 14, 50, 700], width: 157.164, height: 14 },
      { transform: [1, 0, 0, -1, 0, 792], width: 612, height: 792 },
    )
    expect(box.x).toBeCloseTo(50 / 612, 6)
    expect(box.y).toBeCloseTo((792 - 700 - 14) / 792, 6)
    expect(box.width).toBeCloseTo(157.164 / 612, 6)
    expect(box.height).toBeCloseTo(14 / 792, 6)
  })

  it('bbox normalizado respeita a geometria da página exibida (/Rotate)', () => {
    const viewport = { transform: [0, 1, -1, 0, 100, 0], width: 100, height: 200 }
    const box = textItemToNormalizedBbox(
      { transform: [10, 0, 0, 10, 20, 30], width: 5, height: 1 },
      viewport,
    )
    expect(box.x).toBeCloseTo(0.6, 6)
    expect(box.y).toBeCloseTo(0.1, 6)
    expect(box.width).toBeCloseTo(0.1, 6)
    for (const value of [box.x, box.y, box.width, box.height]) {
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1.0001)
    }
  })
})
