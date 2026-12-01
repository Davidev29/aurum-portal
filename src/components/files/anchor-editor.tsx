'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FileUp, Loader2, Maximize2, Minus, Plus, Redo2, Undo2 } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { FILES_UI_STRINGS, friendlyFileError, jobsApi, templatesApi } from '@/lib/files-api'
import { anchorKey, clampBbox, isWideRegion, type PageView } from '@/lib/files/anchor-geometry'
import { useAnchorPointer, type AnchorGesture } from '@/hooks/use-anchor-pointer'
import { useTemplateSuggestions } from '@/lib/files-queries'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { AnchorLayer } from './anchor-layer'
import { AnchorInspector } from './anchor-inspector'
import type { PickedPdfFile, PdfPreviewData } from '@shared/signature'
import type { AnchorHit, AnchorSuggestion, DocumentAnchor } from '@shared/types'
import { documentAnchorSchema } from '@shared/contracts'
import { FILES_ANCHOR_UNDO_STACK, FILES_MAX_BYTES } from '@shared/constants'

const MIN_ZOOM = 0.5
const MAX_ZOOM = 4

export interface AnchorEditorProps {
  /** Caminho em staging (preenchido por `jobs:upload`). */
  stagingPath?: string
  sourceHash?: string
  /** PDF já aberto via `pdf:pickFile`/`pdf:loadPreview`. */
  preview?: PdfPreviewData | null
  picked?: PickedPdfFile | null
  /** URL de imagem (blob) — quando o modelo é uma imagem. */
  imageUrl?: string | null
  imageName?: string
  initialAnchors?: DocumentAnchor[]
  draftId?: string
  readOnly?: boolean
  /** Exibe somente o documento, sem toolbar, instruções ou camadas de âncora. */
  previewOnly?: boolean
  /** `hidden` remove a coluna do meio (inspetor/sugestões) — o wizard mostra só o valor lido. */
  inspectorMode?: 'full' | 'hidden'
  /** Chaves (página:campo) bloqueadas: visíveis, sem clique/arrasto/teclado. */
  lockedAnchorKeys?: ReadonlySet<string>
  /** Permite Alt+arraste para criar uma área que se sobrepõe a outra. */
  allowOverlapSelection?: boolean
  /** Classifica uma marcação nova síncronamente no instante do pointer-up. */
  onCreateAnchor?: (
    candidate: DocumentAnchor,
    currentAnchors: readonly DocumentAnchor[],
  ) => DocumentAnchor | null
  onAnchorsChange?: (anchors: DocumentAnchor[]) => void
  /** Replica a prévia viva para o hospedeiro (evita extração duplicada). */
  onExtractPreview?: (result: { values: AnchorHit[]; confidence: number | null }) => void
  /** Marca selecionada no canvas (para o wizard oferecer "usar esta marcação"). */
  onSelectionChange?: (anchor: DocumentAnchor | null) => void
  onFilePrepared?: (info: {
    stagingPath: string
    sourceHash: string
    pageCount: number
    fileName: string
  }) => void
}

interface PdfJsDocument {
  numPages: number
  getPage(page: number): Promise<{
    getViewport(options: { scale: number }): {
      width: number
      height: number
    }
    render(params: Record<string, unknown>): { promise: Promise<void>; cancel(): void }
  }>
  destroy(): Promise<void>
}

/** Base64 com respiro da thread: evita congelar a UI em PDFs grandes. */
async function toBase64Yielding(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer)
  const parts: string[] = []
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunk)))
    // Cede a thread a cada ~1 MB para a UI continuar responsiva.
    if (i % (0x8000 * 32) === 0) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return window.btoa(parts.join(''))
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await window.crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** Editor livre de âncoras — gesto contínuo, rAF, prévia ao vivo e undo/redo. */
export function AnchorEditor({
  stagingPath: initialStagingPath,
  preview,
  picked,
  imageUrl,
  imageName,
  initialAnchors,
  draftId,
  readOnly = false,
  previewOnly = false,
  inspectorMode = 'full',
  lockedAnchorKeys,
  allowOverlapSelection = false,
  onCreateAnchor,
  onAnchorsChange,
  onExtractPreview,
  onSelectionChange,
  onFilePrepared,
}: AnchorEditorProps) {
  const [anchors, setAnchors] = React.useState<DocumentAnchor[]>(initialAnchors ?? [])
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [stagingPath, setStagingPath] = React.useState(initialStagingPath ?? '')
  const [prepared, setPrepared] = React.useState<PickedPdfFile | null>(picked ?? null)
  const [localPreview, setLocalPreview] = React.useState<PdfPreviewData | null>(preview ?? null)
  const [localImage, setLocalImage] = React.useState<string | null>(imageUrl ?? null)
  const [pageCount, setPageCount] = React.useState(prepared?.pageCount ?? 1)
  const [currentPage, setCurrentPage] = React.useState(1)
  const [zoom, setZoom] = React.useState(1)
  const [rendering, setRendering] = React.useState(false)
  const [docVersion, setDocVersion] = React.useState(0)
  const [baseSize, setBaseSize] = React.useState({ width: 0, height: 0 })
  const [hits, setHits] = React.useState<AnchorHit[]>([])
  const [extracting, setExtracting] = React.useState(false)
  const [confidence, setConfidence] = React.useState<number | null>(null)
  const [snapEnabled, setSnapEnabled] = React.useState(true)
  const [savedAt, setSavedAt] = React.useState<number | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [preparing, setPreparing] = React.useState(false)

  const anchorsRef = React.useRef(anchors)
  anchorsRef.current = anchors
  const createAnchorRef = React.useRef(onCreateAnchor)
  createAnchorRef.current = onCreateAnchor
  const surfaceRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement | HTMLImageElement>(null)
  const liveRef = React.useRef<HTMLDivElement>(null)
  const docRef = React.useRef<PdfJsDocument | null>(null)
  const renderTaskRef = React.useRef<{ promise: Promise<void>; cancel(): void } | null>(null)
  const renderTokenRef = React.useRef(0)
  const baseSizeRef = React.useRef({ width: 0, height: 0 })
  const previewTokenRef = React.useRef<string | null>(null)
  const historyRef = React.useRef<DocumentAnchor[][]>([initialAnchors ?? []])
  const historyIndexRef = React.useRef(0)

  const pageInfo = prepared?.pages?.[currentPage - 1]
  const view: PageView = React.useMemo(
    () => ({
      width: baseSize.width || pageInfo?.width || 595,
      height: baseSize.height || pageInfo?.height || 842,
      zoom,
      rotation: pageInfo?.rotation ?? 0,
    }),
    [baseSize, pageInfo, zoom],
  )
  const viewRef = React.useRef(view)
  viewRef.current = view

  const mutate = React.useCallback((next: DocumentAnchor[]) => {
    const trimmed = next.slice(0, 200)
    anchorsRef.current = trimmed
    setAnchors(trimmed)
    const history = historyRef.current.slice(0, historyIndexRef.current + 1)
    history.push(trimmed)
    if (history.length > FILES_ANCHOR_UNDO_STACK) history.shift()
    historyRef.current = history
    historyIndexRef.current = history.length - 1
  }, [])

  const commit = React.useCallback(
    (gesture: AnchorGesture, bbox: DocumentAnchor['bbox']) => {
      if (readOnly) return
      // Segunda barreira: gesto em âncora bloqueada nunca altera geometria.
      if (
        (gesture.mode === 'move' || gesture.mode === 'resize') &&
        gesture.anchorId &&
        lockedAnchorKeys?.has(gesture.anchorId)
      ) {
        return
      }
      if (gesture.mode === 'create') {
        // Clique simples no vazio não cria marcação (só desseleciona).
        if (bbox.width < 0.004 || bbox.height < 0.004) return
        const wide = isWideRegion(bbox)
        // Nome único e nunca reutilizado: apagar e remarcar não pode duplicar
        // (chave duplicada fazia o React renderizar só uma das caixas).
        let suffix = anchorsRef.current.length + 1
        while (anchorsRef.current.some((anchor) => anchor.fieldName === `campo_${suffix}`)) {
          suffix += 1
        }
        const next: DocumentAnchor = {
          page: currentPage,
          bbox,
          fieldName: `campo_${suffix}`,
          type: 'free',
          strategy: wide ? 'region-text' : 'label-right',
          multiline: true,
          confidence: 'medium',
        }
        const transform = createAnchorRef.current
        const classified = transform ? transform(next, anchorsRef.current) : next
        if (!classified) return
        const parsed = documentAnchorSchema.safeParse(classified)
        if (!parsed.success) {
          toast.error(parsed.error.issues[0]?.message ?? 'Âncora inválida.')
          return
        }
        mutate([...anchorsRef.current, classified])
        setSelectedId(anchorKey(classified))
        return
      }
      const id = gesture.anchorId
      if (!id) return
      mutate(
        anchorsRef.current.map((anchor) =>
          anchorKey(anchor) === id ? { ...anchor, bbox: clampBbox(bbox) } : anchor,
        ),
      )
    },
    [currentPage, lockedAnchorKeys, mutate, readOnly],
  )

  const suggestionsQuery = useTemplateSuggestions(
    snapEnabled && !readOnly && inspectorMode !== 'hidden' && stagingPath
      ? { stagingPath, page: currentPage }
      : null,
  )
  const suggestions = React.useMemo(
    () => (suggestionsQuery.data ?? []) as AnchorSuggestion[],
    [suggestionsQuery.data],
  )

  const pointer = useAnchorPointer({
    surfaceRef,
    canvasRef,
    liveRef,
    getView: () => viewRef.current,
    anchorsRef,
    enabled: !readOnly,
    snapEnabled: snapEnabled && !readOnly,
    suggestions,
    onCommit: commit,
    onSelect: setSelectedId,
  })

  React.useEffect(() => {
    onAnchorsChange?.(anchors)
  }, [anchors, onAnchorsChange])

  /* ---------------- Undo / redo e autosave de rascunho ---------------- */

  const undo = React.useCallback(() => {
    if (historyIndexRef.current <= 0) return
    historyIndexRef.current -= 1
    const next = historyRef.current[historyIndexRef.current] ?? []
    anchorsRef.current = next
    setAnchors(next)
  }, [])

  const redo = React.useCallback(() => {
    if (historyIndexRef.current >= historyRef.current.length - 1) return
    historyIndexRef.current += 1
    const next = historyRef.current[historyIndexRef.current] ?? []
    anchorsRef.current = next
    setAnchors(next)
  }, [])

  React.useEffect(() => {
    const key = `aurumbit:anchor-draft:${draftId ?? 'novo'}`
    try {
      const saved = window.localStorage.getItem(key)
      if (saved && !initialAnchors?.length) {
        const parsed = documentAnchorSchema.array().safeParse(JSON.parse(saved))
        if (parsed.success) {
          anchorsRef.current = parsed.data
          setAnchors(parsed.data)
          historyRef.current = [parsed.data]
          historyIndexRef.current = 0
        }
      }
    } catch {
      // rascunho corrompido não impede o trabalho
    }
    // Executa somente na montagem: `initialAnchors` é a fonte do editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId])

  React.useEffect(() => {
    if (readOnly) return
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(
          `aurumbit:anchor-draft:${draftId ?? 'novo'}`,
          JSON.stringify(anchors),
        )
        setSavedAt(Date.now())
      } catch {
        // armazenamento indisponível — segue sem autosave
      }
    }, 800)
    return () => window.clearTimeout(timer)
  }, [anchors, draftId, readOnly])

  /* ---------------- Prévia ao vivo (debounce 300 ms) ---------------- */

  const extractPreviewRef = React.useRef(onExtractPreview)
  extractPreviewRef.current = onExtractPreview
  const selectionRef = React.useRef(onSelectionChange)
  selectionRef.current = onSelectionChange

  React.useEffect(() => {
    if (!stagingPath || anchors.length === 0) {
      setHits([])
      setConfidence(null)
      extractPreviewRef.current?.({ values: [], confidence: null })
      return
    }
    let cancelled = false
    setExtracting(true)
    const timer = window.setTimeout(() => {
      void templatesApi()
        .extractPreview({ stagingPath, anchors })
        .then((result) => {
          if (cancelled) return
          setHits(result.values)
          setConfidence(result.confidence)
          extractPreviewRef.current?.({ values: result.values, confidence: result.confidence })
        })
        .catch(() => {
          if (!cancelled) {
            setHits([])
            setConfidence(null)
            extractPreviewRef.current?.({ values: [], confidence: null })
          }
        })
        .finally(() => {
          if (!cancelled) setExtracting(false)
        })
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [anchors, stagingPath])

  /* ---------------- PDF: abertura e renderização serializada ---------------- */

  React.useEffect(() => {
    if (!localPreview) return
    let cancelled = false
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist')
        if (pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs'
        }
        const loadingTask = pdfjs.getDocument({ data: localPreview.data.slice(0) })
        const doc = (await loadingTask.promise) as unknown as PdfJsDocument
        if (cancelled) {
          const stale = doc as unknown as { destroy?: unknown } | null
          if (stale && typeof stale.destroy === 'function') {
            try {
              await (stale.destroy as () => Promise<unknown>)()
            } catch {
              // prévia descartada — nada a fazer
            }
          }
          return
        }
        const previous = renderTaskRef.current
        if (previous) {
          try {
            previous.cancel()
            await previous.promise
          } catch {
            // RenderingCancelledException é esperado
          }
          renderTaskRef.current = null
        }
        const previousDoc = docRef.current as unknown as { destroy?: unknown } | null
        if (previousDoc && typeof previousDoc.destroy === 'function') {
          try {
            await (previousDoc.destroy as () => Promise<unknown>)()
          } catch {
            // troca de documento — segue com o novo
          }
        }
        docRef.current = doc
        setDocVersion((value) => value + 1)
        setPageCount(doc.numPages)
        setPrepared(picked ?? null)
      } catch {
        if (!cancelled) setError('Falha ao abrir a pré-visualização do PDF.')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [localPreview, picked])

  React.useEffect(() => {
    return () => {
      renderTaskRef.current?.cancel()
      const doc = docRef.current as unknown as { destroy?: unknown } | null
      docRef.current = null
      if (doc && typeof doc.destroy === 'function') {
        try {
          void (doc.destroy as () => Promise<unknown>)().catch(() => undefined)
        } catch {
          // prévia descartada junto com o editor — nada a fazer
        }
      }
      const token = previewTokenRef.current
      if (token) {
        previewTokenRef.current = null
        void aurumBitPortal()
          .pdf.release(token)
          .catch(() => undefined)
      }
    }
  }, [])

  React.useEffect(() => {
    const doc = docRef.current
    const canvas = canvasRef.current
    if (!doc || !canvas || !(canvas instanceof HTMLCanvasElement)) return
    if (!view.width || !view.height) return
    const token = ++renderTokenRef.current
    let cancelled = false
    void (async () => {
      const previous = renderTaskRef.current
      if (previous) {
        try {
          previous.cancel()
          await previous.promise
        } catch {
          // esperado
        }
        if (renderTaskRef.current === previous) renderTaskRef.current = null
      }
      if (cancelled || token !== renderTokenRef.current) return
      setRendering(true)
      try {
        const page = await doc.getPage(currentPage)
        if (cancelled || token !== renderTokenRef.current) return
        const base = page.getViewport({ scale: 1 })
        const fit = Math.min(view.width / base.width, view.height / base.height)
        const viewport = page.getViewport({ scale: Math.max(0.1, fit * zoom) })
        const cssWidth = base.width * fit
        const cssHeight = base.height * fit
        if (
          Math.abs(baseSizeRef.current.width - cssWidth) > 0.5 ||
          Math.abs(baseSizeRef.current.height - cssHeight) > 0.5
        ) {
          baseSizeRef.current = { width: cssWidth, height: cssHeight }
          setBaseSize({ width: cssWidth, height: cssHeight })
        }
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        const task = page.render({
          canvasContext: ctx,
          viewport,
          transform: [dpr, 0, 0, dpr, 0, 0],
        })
        renderTaskRef.current = task
        await task.promise
      } catch (cause) {
        if (cancelled || token !== renderTokenRef.current) return
        const name = cause instanceof Error ? cause.name : ''
        if (name !== 'RenderingCancelledException') setError('Falha ao renderizar a página do PDF.')
      } finally {
        if (!cancelled && token === renderTokenRef.current) setRendering(false)
      }
    })()
    return () => {
      cancelled = true
      renderTaskRef.current?.cancel()
    }
  }, [currentPage, docVersion, pageInfo?.rotation, view.width, view.height, zoom])

  /* ---------------- Zoom ancorado no cursor / pan / teclado ---------------- */

  React.useEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const canvas = canvasRef.current
      if (!canvas) return
      const before = canvas.getBoundingClientRect()
      const px = (event.clientX - before.left) / before.width
      const py = (event.clientY - before.top) / before.height
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1)))
      if (next === zoom) return
      surface.scrollLeft += px * before.width * (next / zoom - 1)
      surface.scrollTop += py * before.height * (next / zoom - 1)
      setZoom(next)
    }
    surface.addEventListener('wheel', onWheel, { passive: false })
    return () => surface.removeEventListener('wheel', onWheel)
  }, [zoom])

  React.useEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return
      if (event.code === 'Space') {
        pointer.isSpacePressed.current = true
        surface.style.cursor = 'grab'
        event.preventDefault()
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        redo()
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        pointer.isSpacePressed.current = false
        surface.style.cursor = ''
      }
    }
    surface.addEventListener('keydown', onKeyDown)
    surface.addEventListener('keyup', onKeyUp)
    return () => {
      surface.removeEventListener('keydown', onKeyDown)
      surface.removeEventListener('keyup', onKeyUp)
    }
  }, [pointer.isSpacePressed, redo, undo])

  /* ---------------- Importar modelo (PDF ou imagem) ---------------- */

  const preparePdf = async () => {
    setPreparing(true)
    setError(null)
    try {
      const api = aurumBitPortal()
      const pickedFile = await api.pdf.pickFile()
      if (pickedFile.sizeBytes > FILES_MAX_BYTES) {
        throw new Error(
          `Arquivo de ${(pickedFile.sizeBytes / 1048576).toFixed(1)} MB excede o limite de ${FILES_MAX_BYTES / 1048576} MB.`,
        )
      }
      const data = await api.pdf.loadPreview(pickedFile.token)
      const upload = await jobsApi().upload({
        fileName: pickedFile.fileName,
        bytesBase64: await toBase64Yielding(data.data),
      })
      setPrepared(pickedFile)
      previewTokenRef.current = data.token
      setLocalPreview(data)
      setLocalImage(null)
      setStagingPath(upload.stagingPath)
      setPageCount(pickedFile.pageCount)
      setCurrentPage(1)
      onFilePrepared?.({
        stagingPath: upload.stagingPath,
        sourceHash: pickedFile.sha256,
        pageCount: pickedFile.pageCount,
        fileName: pickedFile.fileName,
      })
      toast.success(`Modelo ${pickedFile.fileName} carregado.`)
    } catch (cause) {
      setError(friendlyFileError(cause) || errorMessage(cause))
    } finally {
      setPreparing(false)
    }
  }

  const prepareImage = async (file: File) => {
    setPreparing(true)
    setError(null)
    try {
      if (file.size > FILES_MAX_BYTES) {
        throw new Error(
          `Arquivo de ${(file.size / 1048576).toFixed(1)} MB excede o limite de ${FILES_MAX_BYTES / 1048576} MB.`,
        )
      }
      const buffer = await file.arrayBuffer()
      const hash = await sha256Hex(buffer)
      const upload = await jobsApi().upload({
        fileName: file.name,
        bytesBase64: await toBase64Yielding(buffer),
      })
      setLocalImage(URL.createObjectURL(file))
      setLocalPreview(null)
      setStagingPath(upload.stagingPath)
      setPageCount(1)
      onFilePrepared?.({
        stagingPath: upload.stagingPath,
        sourceHash: hash,
        pageCount: 1,
        fileName: file.name,
      })
    } catch (cause) {
      setError(friendlyFileError(cause) || errorMessage(cause))
    } finally {
      setPreparing(false)
    }
  }

  React.useEffect(() => {
    return () => {
      if (localImage) URL.revokeObjectURL(localImage)
    }
  }, [localImage])

  const selected = anchors.find((anchor) => anchorKey(anchor) === selectedId) ?? null
  const selectedHit = selected
    ? hits.find((hit) => hit.fieldName === selected.fieldName)
    : undefined

  /* Bloqueio por etapa: seleção de outra etapa é desfeita na troca. */
  React.useEffect(() => {
    if (selectedId && lockedAnchorKeys?.has(selectedId)) setSelectedId(null)
  }, [selectedId, lockedAnchorKeys])

  React.useEffect(() => {
    selectionRef.current?.(selected)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, anchors])
  const activeSuggestions = suggestions.filter((suggestion) => suggestion.page === currentPage)
  const hideInspector = inspectorMode === 'hidden'

  const addSuggestion = (suggestion: AnchorSuggestion) => {
    if (readOnly) return
    const next: DocumentAnchor = {
      page: suggestion.page,
      bbox: clampBbox(suggestion.bbox),
      fieldName: suggestion.fieldName,
      type: suggestion.type,
      strategy: isWideRegion(suggestion.bbox) ? 'region-text' : 'nearest',
      multiline: true,
      confidence: 'medium',
    }
    mutate([...anchorsRef.current, next])
    setSelectedId(anchorKey(next))
  }

  const applyTo = (scope: 'page' | 'all' | 'range', from?: number, to?: number) => {
    if (!selected || readOnly) return
    const pages =
      scope === 'page'
        ? [currentPage]
        : scope === 'all'
          ? Array.from({ length: pageCount }, (_, index) => index + 1)
          : Array.from(
              { length: Math.max(0, (to ?? currentPage) - (from ?? currentPage) + 1) },
              (_, index) => (from ?? currentPage) + index,
            ).filter((page) => page >= 1 && page <= pageCount)
    const created = pages
      .filter((page) => page !== selected.page)
      .map((page) => ({ ...selected, page }))
    if (created.length > 0) mutate([...anchorsRef.current, ...created])
  }

  const fitToPage = () => setZoom(1)

  return (
    <div className="space-y-3">
      {!previewOnly ? (
        <>
          <div className="flex flex-wrap items-center gap-2 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void preparePdf()}
              disabled={preparing}
            >
              {preparing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileUp className="h-4 w-4" />
              )}
              {FILES_UI_STRINGS.importTemplate}
            </Button>
            <label className="pv-btn pv-btn--secondary inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-3 text-[13px] font-semibold">
              Imagem
              <input
                type="file"
                accept="image/png,image/jpeg,image/tiff"
                className="sr-only"
                aria-label="Importar imagem como modelo"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void prepareImage(file)
                }}
              />
            </label>
            <span className="mx-1 h-6 w-px bg-[var(--pv-border)]" aria-hidden="true" />
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={undo}
              disabled={historyIndexRef.current <= 0}
              aria-label="Desfazer (Ctrl+Z)"
              title="Desfazer (Ctrl+Z)"
            >
              <Undo2 className="h-4 w-4" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={redo}
              disabled={historyIndexRef.current >= historyRef.current.length - 1}
              aria-label="Refazer (Ctrl+Y)"
              title="Refazer (Ctrl+Y)"
            >
              <Redo2 className="h-4 w-4" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z / 1.25))}
              aria-label="Reduzir zoom"
            >
              <Minus className="h-4 w-4" />
            </Button>
            <span className="min-w-14 text-center text-xs font-bold tabular-nums">
              {Math.round(zoom * 100)}%
            </span>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z * 1.25))}
              aria-label="Aumentar zoom"
            >
              <Plus className="h-4 w-4" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={fitToPage}
              aria-label="Ajustar à página"
            >
              <Maximize2 className="h-4 w-4" />
            </Button>
            <label className="ml-auto flex min-h-11 items-center gap-2 rounded-lg px-2 text-xs font-semibold text-[var(--pv-muted)]">
              Snap
              <Switch
                checked={snapEnabled}
                onCheckedChange={setSnapEnabled}
                aria-label="Ajustar ao texto detectado"
              />
            </label>
            <Badge variant={extracting ? 'warning' : confidence !== null ? 'success' : 'secondary'}>
              {extracting
                ? 'Detectando texto…'
                : confidence !== null
                  ? `Confiança ${confidence}%`
                  : 'Sem prévia'}
            </Badge>
          </div>

          <p className="text-xs text-[var(--pv-muted)]" aria-live="polite">
            {savedAt
              ? `Rascunho salvo há ${Math.max(0, Math.round((Date.now() - savedAt) / 1000))} s`
              : FILES_UI_STRINGS.dragToMark}
            {' · '}Ctrl+scroll zoom · Espaço+arrastar move a página
            {allowOverlapSelection ? ' · Alt+arrastar cria área sobreposta' : ''}
            {' · '}Setas movem 1% (Shift 10%)
          </p>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm font-semibold text-[var(--pv-danger)]">
          {error}
        </p>
      ) : null}

      <div
        className={hideInspector ? 'grid gap-2' : 'grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]'}
      >
        <div
          ref={surfaceRef}
          tabIndex={previewOnly ? -1 : 0}
          aria-label={
            previewOnly ? 'Prévia do documento original' : 'Página do documento com âncoras'
          }
          className={`pv-scroll relative h-[440px] ${previewOnly ? 'cursor-default' : 'cursor-crosshair'} overflow-auto rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-4 focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-solid)] lg:h-[540px]`}
          onPointerDown={previewOnly ? undefined : pointer.onSurfacePointerDown}
          onPointerMove={previewOnly ? undefined : pointer.onPointerMove}
          onPointerUp={previewOnly ? undefined : pointer.onPointerUp}
          onPointerCancel={previewOnly ? undefined : pointer.onPointerCancel}
        >
          {!localPreview && !localImage ? (
            <div className="flex min-h-[380px] flex-col items-center justify-center gap-3 text-center">
              <FileUp className="h-9 w-9 text-[var(--pv-faint)]" aria-hidden="true" />
              <p className="text-sm font-semibold">{FILES_UI_STRINGS.dragToMark}</p>
              <Button size="sm" onClick={() => void preparePdf()} disabled={preparing}>
                {FILES_UI_STRINGS.importTemplate}
              </Button>
            </div>
          ) : (
            <div className="relative inline-block">
              {localPreview ? (
                <canvas
                  ref={canvasRef as React.RefObject<HTMLCanvasElement>}
                  className="block max-w-none rounded shadow"
                  aria-label={`Página ${currentPage} do documento`}
                />
              ) : (
                <img
                  ref={canvasRef as React.RefObject<HTMLImageElement>}
                  src={localImage ?? undefined}
                  alt={imageName ?? 'Imagem do documento'}
                  className="block max-w-none rounded shadow"
                  draggable={false}
                  onLoad={(event) => {
                    const img = event.currentTarget
                    baseSizeRef.current = {
                      width: img.naturalWidth,
                      height: img.naturalHeight,
                    }
                    setBaseSize(baseSizeRef.current)
                  }}
                />
              )}
              {!previewOnly ? (
                <AnchorLayer
                  anchors={anchors}
                  page={currentPage}
                  view={view}
                  selectedId={selectedId}
                  hits={hits}
                  liveRef={liveRef}
                  readOnly={readOnly}
                  lockedIds={lockedAnchorKeys}
                  allowOverlapSelection={allowOverlapSelection}
                  onSelect={setSelectedId}
                  onUpdateBbox={(gesture, bbox) => commit(gesture, bbox)}
                  onRemove={(id) =>
                    mutate(anchorsRef.current.filter((anchor) => anchorKey(anchor) !== id))
                  }
                  onOpenInspector={setSelectedId}
                  onAnchorPointerDown={pointer.onAnchorPointerDown}
                />
              ) : null}
              {rendering ? (
                <span className="absolute bottom-2 right-2 rounded-full bg-[var(--pv-panel)]/90 px-2 py-1 text-[11px] font-semibold">
                  Renderizando…
                </span>
              ) : null}
            </div>
          )}
        </div>

        {hideInspector ? (
          <div className="flex items-center justify-center gap-1 text-xs">
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
              disabled={currentPage <= 1}
              aria-label="Página anterior"
            >
              ‹
            </Button>
            <span className="font-bold tabular-nums text-[var(--pv-muted)]">
              {currentPage}/{pageCount}
            </span>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setCurrentPage((page) => Math.min(pageCount, page + 1))}
              disabled={currentPage >= pageCount}
              aria-label="Próxima página"
            >
              ›
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                disabled={currentPage <= 1}
                aria-label="Página anterior"
              >
                ‹
              </Button>
              <span className="text-xs font-bold tabular-nums">
                Página {currentPage} de {pageCount}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => setCurrentPage((page) => Math.min(pageCount, page + 1))}
                disabled={currentPage >= pageCount}
                aria-label="Próxima página"
              >
                ›
              </Button>
            </div>
            <div className="pv-scroll flex max-h-28 gap-2 overflow-auto" aria-label="Miniaturas">
              {Array.from({ length: pageCount }, (_, index) => index + 1)
                .filter((page) => Math.abs(page - currentPage) <= 3)
                .map((page) => (
                  <button
                    key={page}
                    type="button"
                    onClick={() => setCurrentPage(page)}
                    aria-label={`Ir para a página ${page}`}
                    aria-current={page === currentPage ? 'page' : undefined}
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border text-xs font-bold ${
                      page === currentPage
                        ? 'border-[var(--pv-accent-solid)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                        : 'border-[var(--pv-border)] bg-[var(--pv-panel)] text-[var(--pv-muted)]'
                    }`}
                  >
                    {page}
                  </button>
                ))}
            </div>
            <AnchorInspector
              anchor={selected}
              hit={selectedHit}
              suggestions={activeSuggestions}
              snapEnabled={snapEnabled}
              onSnapChange={setSnapEnabled}
              onChange={(next) =>
                mutate(
                  anchorsRef.current.map((item) =>
                    anchorKey(item) === anchorKey(next) ? next : item,
                  ),
                )
              }
              onRemove={() =>
                selected &&
                mutate(anchorsRef.current.filter((item) => anchorKey(item) !== anchorKey(selected)))
              }
              onAddSuggestion={addSuggestion}
              onApplyTo={applyTo}
              currentPage={currentPage}
              pageCount={pageCount}
            />
          </div>
        )}
      </div>
    </div>
  )
}
