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
import { NfseStateBadge } from '@/components/nfse/nfse-state-badge'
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

  // XML em UTF-8 (atob sozinho corrompe acentos) e com aviso quando a prévia
  // é cortada em 20.000 caracteres.
  const xmlTexto = React.useMemo(() => {
    if (!data) return ''
    const bytes = Uint8Array.from(atob(data.bytesBase64), (c) => c.charCodeAt(0))
    return new TextDecoder('utf-8').decode(bytes)
  }, [data])
  const xmlCortado = xmlTexto.length > 20000
  const tipo = coleta?.tipoDocumento ?? 'nfse'
  const titulo = !coleta
    ? 'Documento'
    : tipo === 'evento'
      ? `Evento da NFS-e${coleta.numero ? ` nº ${coleta.numero}` : ''}`
      : tipo === 'outro'
        ? 'Documento sem representação de nota'
        : tipo === 'indeterminado'
          ? `Documento não classificado${coleta.numero ? ` nº ${coleta.numero}` : ''}`
          : `NFS-e ${coleta.numero ?? 'sem número'} · ${DIRECAO_LABEL[direcaoDaColeta(coleta)]}`
  const descricaoTipo =
    tipo === 'evento'
      ? ' Este XML é um evento da NFS-e, não a nota. Não há DANFSe para ele.'
      : tipo === 'outro'
        ? ' Este XML não é uma NFS-e. Não há DANFSe para ele.'
        : tipo === 'indeterminado'
          ? ' O XML arquivado não pôde ser classificado; o conteúdo bruto está abaixo.'
          : ''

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
          <DialogTitle className="flex min-w-0 items-center gap-2">
            <span className="truncate">{titulo}</span>
            {coleta ? <NfseStateBadge state={coleta.situacao} /> : null}
          </DialogTitle>
          <DialogDescription>
            Visualização interna — o arquivo permanece no acervo canônico.{descricaoTipo}
            {data?.truncated ? ' Prévia limitada aos primeiros 10 MB.' : ''}
            {coleta?.pdfOrigem === 'oficial' && data?.mime.includes('pdf')
              ? ' DANFSe padrão nacional (ADN).'
              : coleta?.pdfOrigem === 'auxiliar' && data?.mime.includes('pdf')
                ? ' DANFSe auxiliar (gerado localmente a partir do XML).'
                : ''}
          </DialogDescription>
        </DialogHeader>
        {data && previewUrl ? (
          data.mime.startsWith('text/') || /\.xml$/i.test(data.name) ? (
            <>
              <pre
                aria-label={tipo === 'evento' ? 'XML do evento' : 'XML do documento'}
                className="max-h-[60vh] overflow-auto rounded-lg border bg-[var(--pv-surface-2)] p-3 text-xs"
              >
                {xmlTexto.slice(0, 20000)}
              </pre>
              {xmlCortado ? (
                <p className="text-xs text-[var(--pv-muted)]">
                  Exibindo os primeiros 20.000 caracteres. Baixe o XML para ver o arquivo completo.
                </p>
              ) : null}
            </>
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
