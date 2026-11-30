'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { ArrowRight, Undo2 } from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { FILES_UI_STRINGS, friendlyFileError } from '@/lib/files-api'
import { useFileRestore, useJobCommit } from '@/lib/files-queries'
import { formatCompetenceBr } from '@/lib/files-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { ArchivePreview, FileEntry } from '@shared/types'

export interface ArchivePreviewDialogProps {
  preview: ArchivePreview | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onCommitted?: (file: FileEntry) => void
}

/** Diff origem → destino do dry-run. Nada é movido até [Confirmar movimentação]. */
export function ArchivePreviewDialog({
  preview,
  open,
  onOpenChange,
  onCommitted,
}: ArchivePreviewDialogProps) {
  const commit = useJobCommit()
  const restore = useFileRestore()
  const [committed, setCommitted] = React.useState<FileEntry | null>(null)
  const [direct, setDirect] = React.useState(false)

  React.useEffect(() => {
    setCommitted(null)
    setDirect(Boolean(preview?.autoProtocolEligible))
  }, [preview])

  const confirm = async () => {
    if (!preview) return
    try {
      const file = await commit.mutateAsync({
        jobId: preview.jobId,
        mode: direct && preview.autoProtocolEligible ? 'direct' : 'review',
        ...(preview.competence ? { competence: preview.competence } : {}),
        ...(preview.documentType ? { documentType: preview.documentType } : {}),
      })
      setCommitted(file)
      onCommitted?.(file)
      toast.success(FILES_UI_STRINGS.organized)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const undo = async () => {
    if (!committed) return
    try {
      await restore.mutateAsync({ id: committed.id })
      setCommitted(null)
      toast.success(FILES_UI_STRINGS.unchanged)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  if (!preview) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{FILES_UI_STRINGS.confirmMove}</DialogTitle>
          <DialogDescription>
            Nenhum arquivo foi alterado até esta confirmação. O destino é relativo ao diretório raiz
            configurado.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/50 p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2 break-all">
            <span className="rounded-lg bg-[var(--pv-panel)] px-2 py-1 font-mono text-xs">
              {preview.sourcePath}
            </span>
            <ArrowRight className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden="true" />
            <span className="rounded-lg bg-[var(--pv-panel)] px-2 py-1 font-mono text-xs font-bold">
              {preview.targetRelativePath}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              Competência: {preview.competence ? formatCompetenceBr(preview.competence) : 'ausente'}
            </Badge>
            <Badge variant="secondary">Tipo: {preview.documentType ?? 'não identificado'}</Badge>
            <Badge
              variant={
                preview.confidence >= 90
                  ? 'success'
                  : preview.confidence >= 70
                    ? 'warning'
                    : 'danger'
              }
            >
              Confiança: {preview.confidence}%
            </Badge>
            {preview.autoProtocolEligible ? (
              <Badge variant="success">Elegível para protocolo direto</Badge>
            ) : (
              <Badge variant="warning">Requer conferência</Badge>
            )}
          </div>
          {preview.warnings.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--pv-warning)]">
              {preview.warnings.map((warning, index) => (
                <li key={`${warning}-${index}`}>{warning}</li>
              ))}
            </ul>
          ) : null}
          {preview.attentionReason ? (
            <p role="alert" className="text-xs font-semibold text-[var(--pv-danger)]">
              Atenção: {preview.attentionReason}
            </p>
          ) : null}
        </div>

        {preview.autoProtocolEligible && !committed ? (
          <label className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-[var(--pv-border)] px-3 text-sm">
            Protocolar em um clique (todos os guardrails satisfeitos)
            <input
              type="checkbox"
              checked={direct}
              onChange={(event) => setDirect(event.target.checked)}
              className="h-5 w-5 accent-[var(--pv-accent-solid)]"
              aria-label="Protocolar em um clique"
            />
          </label>
        ) : null}

        <DialogFooter>
          <span className="mr-auto text-[11px] text-[var(--pv-faint)]">
            {committed ? 'Movimentação registrada e reversível por 5 minutos.' : ''}
          </span>
          {committed ? (
            <Button variant="secondary" size="sm" onClick={() => void undo()}>
              <Undo2 className="h-4 w-4" aria-hidden="true" />
              {FILES_UI_STRINGS.undoMove}
            </Button>
          ) : null}
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {committed ? 'Fechar' : 'Cancelar'}
          </Button>
          {!committed ? (
            <Button onClick={() => void confirm()} disabled={commit.isPending}>
              {commit.isPending ? 'Movimentando…' : FILES_UI_STRINGS.confirmMove}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
