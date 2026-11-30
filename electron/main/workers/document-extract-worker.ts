import { parentPort, workerData } from 'node:worker_threads'
// Registra `globalThis.pdfjsWorker` no MESMO worker: evita o arquivo externo
// `pdf.worker.mjs` (que não entra no pacote Electron) e qualquer fallback.
import 'pdfjs-dist/legacy/build/pdf.worker.mjs'
import { getDocument, Util } from 'pdfjs-dist/legacy/build/pdf.mjs'
import {
  FILES_MAX_BYTES,
  FILES_MAX_DECOMPRESSED_BYTES,
  FILES_MAX_PAGES,
  FILES_MAX_PIXELS,
  type FileErrorCode,
} from '../../../shared/constants'
import type { AnchorHit, AnchorSuggestion } from '../../../shared/types'
import { sha256Hex } from '../files/storage'
import {
  clampBbox,
  extractAnchorHits,
  suggestAnchors,
  type PageText,
  type TextItem as NormalizedTextItem,
} from '../documents/anchor-suggestions'
import {
  assertNotEncrypted,
  detectMagic,
  type DocumentExtractWorkerInput,
  type DocumentExtractWorkerResult,
} from '../documents/extract-worker-client'

/** Subconjunto estrutural de `TextItem` usado para calcular o bbox. */
interface PdfTextItemLike {
  str: string
  transform: number[]
  width: number
  height: number
}

function fail(errorCode: FileErrorCode, message: string): DocumentExtractWorkerResult {
  return { type: 'result', ok: false, errorCode, message }
}

/** `Util.applyTransform` escreve no array — mantemos a cópia local. */
function applyPoint(matrix: number[], x: number, y: number): [number, number] {
  const point: [number, number] = [x, y]
  Util.applyTransform(point, matrix)
  return [point[0]!, point[1]!]
}

/**
 * Converte o item de texto do pdfjs para bbox normalizado da página EXIBIDA.
 * `viewport.transform` já aplica `/Rotate` (cropBox ∩ mediaBox).
 */
export function textItemToNormalizedBbox(
  item: Pick<PdfTextItemLike, 'transform' | 'width' | 'height'>,
  viewport: { transform: number[]; width: number; height: number },
) {
  const matrix = Util.transform(viewport.transform, item.transform) as number[]
  // Origem da linha de base na página exibida (viewport já aplicou /Rotate).
  const [originX, originY] = applyPoint(matrix, 0, 0)
  // `item.width`/`item.height` estão no espaço do texto (em); o fator de
  // escala é a altura da fonte no viewport dividida por `item.height`.
  // Usar `item.height` diretamente na matriz faria double-scale (14 → 196).
  const fontHeight = Math.hypot(matrix[2]!, matrix[3]!)
  const scale = item.height > 0 ? fontHeight / item.height : 1
  const textWidth = Math.abs(item.width) * scale
  const axisXLength = Math.hypot(matrix[0]!, matrix[1]!) || 1
  const axisYLength = Math.hypot(matrix[2]!, matrix[3]!) || 1
  const dxX = (matrix[0]! / axisXLength) * textWidth
  const dxY = (matrix[1]! / axisXLength) * textWidth
  // `tx[2..3]` aponta para cima na página exibida (y cresce para baixo),
  // então o topo do glifo fica em `origem + tx[2..3]`.
  const downX = (matrix[2]! / axisYLength) * fontHeight
  const downY = (matrix[3]! / axisYLength) * fontHeight
  const corners: Array<[number, number]> = [
    [originX, originY],
    [originX + dxX, originY + dxY],
    [originX + downX, originY + downY],
    [originX + dxX + downX, originY + dxY + downY],
  ]
  const xs = corners.map(([x]) => x)
  const ys = corners.map(([, y]) => y)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const maxX = Math.max(...xs)
  const maxY = Math.max(...ys)
  return clampBbox({
    x: minX / viewport.width,
    y: minY / viewport.height,
    width: (maxX - minX) / viewport.width,
    height: (maxY - minY) / viewport.height,
  })
}

function errorCodeOf(error: unknown): { code: FileErrorCode; message: string } {
  const name = error instanceof Error ? error.name : ''
  const raw = error instanceof Error ? error.message : ''
  if (/password|encrypt|senha/i.test(`${name} ${raw}`)) {
    return { code: 'ENCRYPTED_PDF', message: 'PDF criptografado não pode ser processado' }
  }
  return { code: 'INVALID_PDF', message: 'Não foi possível ler o documento' }
}

async function run(): Promise<void> {
  const input = (workerData ?? {}) as DocumentExtractWorkerInput
  // `worker_threads` clona Buffer como Uint8Array — normaliza antes de usar
  // os helpers de magic bytes (que exigem Buffer).
  const bytes = Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes ?? [])
  try {
    if (!bytes?.length || bytes.length > (input.maxBytes ?? FILES_MAX_BYTES)) {
      parentPort?.postMessage(fail('FILE_TOO_LARGE', 'Arquivo fora do limite permitido'))
      return
    }
    const magic = detectMagic(bytes)
    assertNotEncrypted(bytes)
    const sha256 = sha256Hex(bytes)

    if (magic !== 'pdf') {
      // Sem OCR nativo: imagem é aceita, mas NENHUM texto é inventado.
      parentPort?.postMessage({
        type: 'result',
        ok: true,
        pages: [],
        hits: [],
        suggestions: [],
        pageCount: 0,
        warnings: ['Imagem sem OCR local — nenhum texto extraído'],
        sha256,
      } satisfies DocumentExtractWorkerResult)
      return
    }

    const loadingTask = getDocument({
      data: new Uint8Array(bytes),
      verbosity: 0,
      useSystemFonts: false,
      disableFontFace: true,
    })
    const pdf = await loadingTask.promise
    try {
      const pageCount = pdf.numPages
      if (!Number.isInteger(pageCount) || pageCount < 1) {
        parentPort?.postMessage(fail('INVALID_PDF', 'Documento sem páginas'))
        return
      }
      if (pageCount > (input.maxPages ?? FILES_MAX_PAGES)) {
        parentPort?.postMessage(fail('FILE_TOO_LARGE', 'Documento excede o limite de páginas'))
        return
      }

      let decompressed = 0
      let totalPixels = 0
      const pages: PageText[] = []
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        if (input.mode === 'metadata' && pageNumber > 1) break
        const page = await pdf.getPage(pageNumber)
        const viewport = page.getViewport({ scale: 1 })
        totalPixels += viewport.width * viewport.height
        if (totalPixels > (input.maxPixels ?? FILES_MAX_PIXELS)) {
          parentPort?.postMessage(fail('FILE_TOO_LARGE', 'Documento excede o limite de pixels'))
          return
        }
        const items: NormalizedTextItem[] = []
        if (input.mode !== 'metadata') {
          if (input.page !== undefined && input.page !== pageNumber) continue
          const content = await page.getTextContent()
          for (const raw of content.items) {
            if (!('str' in raw) || !raw.str) continue
            const item = raw as PdfTextItemLike
            decompressed += item.str.length * 2 + 64
            const bbox = textItemToNormalizedBbox(item, viewport)
            items.push({ text: item.str, bbox })
          }
          if (decompressed > (input.maxDecompressedBytes ?? FILES_MAX_DECOMPRESSED_BYTES)) {
            parentPort?.postMessage(fail('FILE_TOO_LARGE', 'Texto descomprimido excede o limite'))
            return
          }
        }
        pages.push({ page: pageNumber, items })
      }

      const hits: AnchorHit[] =
        input.mode === 'extract' ? extractAnchorHits(input.anchors, pages) : []
      const suggestions: AnchorSuggestion[] =
        input.mode === 'suggest' ? suggestAnchors(pages, { page: input.page }) : []
      parentPort?.postMessage({
        type: 'result',
        ok: true,
        pages,
        hits,
        suggestions,
        pageCount,
        warnings: [],
        sha256,
      } satisfies DocumentExtractWorkerResult)
    } finally {
      await loadingTask.destroy().catch(() => undefined)
    }
  } catch (error) {
    const { code, message } = errorCodeOf(error)
    parentPort?.postMessage(fail(code, message))
  } finally {
    bytes?.fill(0)
  }
}

void run()
