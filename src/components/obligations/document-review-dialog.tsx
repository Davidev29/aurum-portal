'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FileText } from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { formatCompetenceBr, friendlyFileError, parseCompetenceBr } from '@/lib/files-api'
import { useProtocol } from '@/lib/obligation-documents-queries'
import { AnchorEditor } from '@/components/files/anchor-editor'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { PdfPreviewData } from '@shared/signature'
import type { AnchorHit, DocumentAnchor, DocumentPanelItem } from '@shared/types'

interface ReviewFields {
  competence: string
  documentType: string
  protocolo: string
  partner: string
  value: string
}

const FIELD_ORDER: Array<keyof ReviewFields> = [
  'competence',
  'documentType',
  'protocolo',
  'partner',
  'value',
]
const FIELD_LABELS: Record<keyof ReviewFields, string> = {
  competence: 'Competência (MM.AAAA)',
  documentType: 'Tipo de documento',
  protocolo: 'Protocolo',
  partner: 'Parceiro',
  value: 'Valor',
}

export interface DocumentReviewDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  item: DocumentPanelItem | null
  preview?: PdfPreviewData | null
  anchors?: DocumentAnchor[]
  hits?: AnchorHit[]
  clientName?: string
  onSaved?: () => void
}

/** PDF/imagem à esquerda, campos extraídos à direita, em conferência. */
export function DocumentReviewDialog({
  open,
  onOpenChange,
  item,
  preview,
  anchors,
  hits,
  clientName,
  onSaved,
}: DocumentReviewDialogProps) {
  const protocol = useProtocol()
  const [fields, setFields] = React.useState<ReviewFields>({
    competence: '',
    documentType: '',
    protocolo: '',
    partner: '',
    value: '',
  })
  const [history, setHistory] = React.useState<ReviewFields[]>([])
  const inputRefs = React.useRef<Array<HTMLInputElement | null>>([])

  React.useEffect(() => {
    if (!item) return
    const hitValue = (names: string[]): string => {
      const hit = (hits ?? []).find((candidate) =>
        names.some((name) => candidate.fieldName.toLowerCase().includes(name)),
      )
      return hit?.value.trim() ?? ''
    }
    setFields({
      competence: formatCompetenceBr(item.competence),
      documentType: item.documentType ?? hitValue(['tipo', 'document']) ?? '',
      protocolo: item.protocolo ?? hitValue(['protocol']) ?? '',
      partner: hitValue(['partner', 'soci', 'fornecedor', 'cliente']),
      value: hitValue(['value', 'valor', 'total']),
    })
    setHistory([])
  }, [item, hits])

  const update = (key: keyof ReviewFields, value: string) => {
    setHistory((current) => [...current.slice(-49), fields])
    setFields((current) => ({ ...current, [key]: value }))
  }

  const canonical = parseCompetenceBr(fields.competence)

  const finish = async (decision: 'register' | 'keep') => {
    if (!item) return
    if (decision === 'register' && !canonical) {
      toast.error('Informe a competência no formato MM.AAAA.')
      return
    }
    try {
      await protocol.mutateAsync({
        fileId: item.fileId,
        decision,
        ...(canonical ? { competence: canonical } : {}),
      })
      toast.success(
        decision === 'register'
          ? 'Protocolo registrado e baixa vinculada.'
          : 'Alterações salvas sem protocolar.',
      )
      onSaved?.()
      onOpenChange(false)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      const previous = history[history.length - 1]
      if (previous) {
        setFields(previous)
        setHistory((current) => current.slice(0, -1))
      }
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      void finish('register')
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const target = event.target as HTMLElement
      const index = inputRefs.current.findIndex((input) => input === target)
      if (index < 0) return
      event.preventDefault()
      const next = event.key === 'ArrowRight' ? index + 1 : index - 1
      inputRefs.current[Math.max(0, Math.min(FIELD_ORDER.length - 1, next))]?.focus()
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        animate={false}
        className="flex h-[92vh] max-h-[92vh] max-w-6xl flex-col"
        onKeyDown={onKeyDown}
      >
        <DialogHeader>
          <DialogTitle>Conferir documento</DialogTitle>
          <DialogDescription>
            PDF/imagem à esquerda; campos extraídos à direita. A edição manual marca a revisão como
            confirmada e mantém a confiança original para auditoria.
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="pv-scroll min-h-0 overflow-auto rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
            {preview ? (
              <AnchorEditor
                preview={preview}
                initialAnchors={anchors ?? []}
                readOnly
                draftId={`review-${item?.fileId ?? 'novo'}`}
                onAnchorsChange={() => undefined}
              />
            ) : (
              <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-3 text-center">
                <FileText className="h-10 w-10 text-[var(--pv-faint)]" aria-hidden="true" />
                <p className="text-sm font-semibold">Prévia do documento</p>
                <p className="max-w-sm text-xs text-[var(--pv-muted)]">
                  A conferência abre com o PDF e o destaque do bbox quando o documento é carregado
                  pelo pipeline. Os campos abaixo permanecem editáveis.
                </p>
                {hits?.length ? (
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {hits.map((hit) => (
                      <Badge key={hit.fieldName} variant="secondary">
                        {hit.fieldName}: {hit.value}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          <div className="pv-scroll min-h-0 space-y-3 overflow-auto pr-1">
            {item ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--pv-border)] p-3">
                <Badge variant={item.confidence >= 90 ? 'success' : 'warning'}>
                  Confiança original: {item.confidence}%
                </Badge>
                <Badge variant="secondary">{clientName ?? item.clientId}</Badge>
                <Badge variant="secondary">{formatCompetenceBr(item.competence)}</Badge>
              </div>
            ) : null}
            {FIELD_ORDER.map((key, index) => (
              <label
                key={key}
                className="block space-y-1 text-xs font-semibold text-[var(--pv-muted)]"
              >
                {FIELD_LABELS[key]}
                <Input
                  ref={(element) => {
                    inputRefs.current[index] = element
                  }}
                  value={fields[key]}
                  onChange={(event) => update(key, event.target.value)}
                  aria-label={FIELD_LABELS[key]}
                />
              </label>
            ))}
            {canonical ? null : (
              <p role="alert" className="text-xs font-semibold text-[var(--pv-danger)]">
                Competência inválida — use MM.AAAA.
              </p>
            )}
            <p className="text-[11px] text-[var(--pv-faint)]">
              Atalhos: ←/→ troca de campo · Enter confirma · Ctrl+Z desfaz edição · Esc fecha sem
              perder.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            variant="outline"
            onClick={() => void finish('keep')}
            disabled={protocol.isPending}
          >
            Salvar sem protocolar
          </Button>
          <Button
            onClick={() => void finish('register')}
            disabled={protocol.isPending || !canonical}
          >
            Confirmar e protocolar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
