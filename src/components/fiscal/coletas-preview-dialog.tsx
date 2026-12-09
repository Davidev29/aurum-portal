'use client'

import * as React from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  DIRECAO_LABEL,
  direcaoDaColeta,
  type ColetaPreviewData,
  type ColetaRow,
} from '@/lib/coletas-types'

/** Diálogo de prévia (PDF/XML) de uma nota coletada. Não busca nem grava nada. */
export function ColetasPreviewDialog({
  coleta,
  data,
  onClose,
}: {
  coleta: ColetaRow | null
  data: ColetaPreviewData | null
  onClose: () => void
}) {
  const previewUrl = React.useMemo(() => {
    if (!data) return null
    const bytes = Uint8Array.from(atob(data.bytesBase64), (c) => c.charCodeAt(0))
    return URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: data.mime }))
  }, [data])

  React.useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    },
    [previewUrl],
  )

  return (
    <Dialog
      open={coleta !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-4xl">
        <DialogHeader>
          <DialogTitle className="truncate">
            {coleta?.numero ?? 'Nota'} ·{' '}
            {coleta ? DIRECAO_LABEL[direcaoDaColeta(coleta)] : 'Indefinida'}
          </DialogTitle>
          <DialogDescription>
            Visualização interna — o arquivo permanece no acervo canônico.
            {data?.truncated ? ' Prévia limitada aos primeiros 10 MB.' : ''}
            {coleta?.pdfOrigem === 'oficial' && data?.mime.includes('pdf')
              ? ' DANFSe padrão nacional (ADN).'
              : ''}
          </DialogDescription>
        </DialogHeader>
        {data && previewUrl ? (
          data.mime.startsWith('text/') || /\.xml$/i.test(data.name) ? (
            <pre className="max-h-[60vh] overflow-auto rounded-lg border bg-[var(--pv-surface-2)] p-3 text-xs">
              {atob(data.bytesBase64).slice(0, 20000)}
            </pre>
          ) : (
            <iframe
              title="Prévia do documento fiscal"
              src={previewUrl}
              className="h-[60vh] w-full rounded-lg border"
            />
          )
        ) : (
          <p className="text-sm text-[var(--pv-muted)]">Carregando…</p>
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
