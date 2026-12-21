'use client'

import * as React from 'react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { friendlyFileError, jobsApi } from '@/lib/files-api'
import type { PdfPreviewData, PickedPdfFile } from '@shared/signature'
import type { StagedDocumentPreview } from '@shared/types'

export interface DocumentPreviewSource {
  /** Só carrega com o contêiner aberto. */
  open: boolean
  /** Documento arquivado: o Main resolve o caminho pelo id. */
  fileId?: string | null
  /** Documento em staging: caminho relativo já autorizado. */
  stagingPath?: string
  /** Prévia já carregada pelo chamador (evita nova chamada). */
  preview?: PdfPreviewData | null
}

export interface DocumentPreviewState {
  preview: PdfPreviewData | null
  picked: PickedPdfFile | null
  imageUrl: string | null
  imageName: string
  text: string | null
  loading: boolean
  error: string | null
}

/**
 * Prévia somente leitura de um documento: PDF por token, imagem por object URL
 * ou texto. Staging é lido por caminho; arquivado é lido por `fileId` via
 * `files:previewDocument` (o renderer nunca informa caminho absoluto).
 */
export function useDocumentPreview({
  open,
  fileId,
  stagingPath,
  preview,
}: DocumentPreviewSource): DocumentPreviewState {
  const [loadedPreview, setLoadedPreview] = React.useState<PdfPreviewData | null>(null)
  const [loadedPicked, setLoadedPicked] = React.useState<PickedPdfFile | null>(null)
  const [loadedImageUrl, setLoadedImageUrl] = React.useState<string | null>(null)
  const [loadedImageName, setLoadedImageName] = React.useState('')
  const [loadedText, setLoadedText] = React.useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = React.useState(false)
  const [previewError, setPreviewError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open || preview) return
    if (!stagingPath && !fileId) return
    let cancelled = false
    let pdfToken: string | null = null
    let imageUrl: string | null = null
    setLoadedPreview(null)
    setLoadedPicked(null)
    setLoadedImageUrl(null)
    setLoadedText(null)
    setPreviewError(null)
    setPreviewLoading(true)
    const previewArchived = aurumBitPortal().files?.previewDocument
    const load = stagingPath
      ? jobsApi().preview({ stagingPath })
      : previewArchived
        ? previewArchived({ fileId: fileId! })
        : Promise.reject(new Error('Prévia de documento arquivado indisponível nesta versão.'))
    void load
      .then(async (source: StagedDocumentPreview) => {
        if (cancelled) return
        if (source.kind === 'pdf') {
          pdfToken = source.picked.token
          const pdfPreview = await aurumBitPortal().pdf.loadPreview(source.picked.token)
          if (cancelled) return
          setLoadedPicked(source.picked)
          setLoadedPreview(pdfPreview)
        } else if (source.kind === 'image') {
          imageUrl = URL.createObjectURL(new Blob([source.data], { type: source.mimeType }))
          if (cancelled) {
            URL.revokeObjectURL(imageUrl)
            return
          }
          setLoadedImageName(source.fileName)
          setLoadedImageUrl(imageUrl)
        } else {
          setLoadedImageName(source.fileName)
          setLoadedText(source.text)
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setPreviewError(friendlyFileError(error) || errorMessage(error))
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false)
      })
    return () => {
      cancelled = true
      if (pdfToken)
        void aurumBitPortal()
          .pdf.release(pdfToken)
          .catch(() => undefined)
      if (imageUrl) URL.revokeObjectURL(imageUrl)
    }
  }, [open, preview, stagingPath, fileId])

  return {
    preview: loadedPreview,
    picked: loadedPicked,
    imageUrl: loadedImageUrl,
    imageName: loadedImageName,
    text: loadedText,
    loading: previewLoading,
    error: previewError,
  }
}
