'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, FileText, Loader2, Pencil } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { formatCompetenceBr, friendlyFileError, jobsApi, parseCompetenceBr } from '@/lib/files-api'
import { deliveryCompetenceOf } from '@shared/obligation-delivery'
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
import type { PdfPreviewData, PickedPdfFile } from '@shared/signature'
import type { AnchorHit, DocumentAnchor, DocumentPanelItem } from '@shared/types'
import type { StagedDocumentPreview } from '@shared/types'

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
  stagingPath?: string
  fileName?: string
  viewOnly?: boolean
  checklist?: Array<{
    label: string
    value: string
    state: 'ok' | 'attention' | 'manual'
  }>
  preview?: PdfPreviewData | null
  anchors?: DocumentAnchor[]
  hits?: AnchorHit[]
  clientName?: string
  onSaved?: (decision: 'register' | 'keep') => void
}

/** PDF/imagem à esquerda, campos extraídos à direita, em conferência. */
export function DocumentReviewDialog({
  open,
  onOpenChange,
  item,
  stagingPath,
  fileName,
  viewOnly = false,
  checklist = [],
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
  const [loadedPreview, setLoadedPreview] = React.useState<PdfPreviewData | null>(null)
  const [loadedPicked, setLoadedPicked] = React.useState<PickedPdfFile | null>(null)
  const [loadedImageUrl, setLoadedImageUrl] = React.useState<string | null>(null)
  const [loadedImageName, setLoadedImageName] = React.useState('')
  const [loadedText, setLoadedText] = React.useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = React.useState(false)
  const [previewError, setPreviewError] = React.useState<string | null>(null)

  // Documento arquivado: o Main resolve o caminho pelo id e devolve a mesma
  // prévia do staging (PDF por token; imagem/texto por conteúdo).
  const archivedFileId = item?.fileId
  React.useEffect(() => {
    if (!open || preview) return
    if (!stagingPath && !archivedFileId) return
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
        ? previewArchived({ fileId: archivedFileId! })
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
  }, [open, preview, stagingPath, archivedFileId])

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
    if (viewOnly) return
    if (!item) return
    if (decision === 'register' && !canonical) {
      toast.error('Informe a competência no formato MM.AAAA.')
      return
    }
    try {
      const typedProtocol = fields.protocolo.trim()
      await protocol.mutateAsync({
        fileId: item.fileId,
        decision,
        ...(canonical ? { competence: canonical } : {}),
        ...(typedProtocol ? { protocolo: typedProtocol } : {}),
      })
      toast.success(
        decision === 'register'
          ? 'Protocolo registrado e baixa vinculada.'
          : 'Alterações salvas sem protocolar.',
      )
      onSaved?.(decision)
      onOpenChange(false)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (viewOnly) return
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
          <DialogTitle>{viewOnly ? 'Visualizar documento' : 'Conferir documento'}</DialogTitle>
          <DialogDescription>
            {viewOnly
              ? `Prévia opcional${fileName ? ` de ${fileName}` : ''}.`
              : 'PDF/imagem à esquerda; campos extraídos à direita. A edição manual marca a revisão como confirmada e mantém a confiança original para auditoria.'}
          </DialogDescription>
        </DialogHeader>

        <div
          className={`grid min-h-0 flex-1 gap-4 ${viewOnly ? 'lg:grid-cols-[minmax(0,1.35fr)_minmax(280px,0.65fr)]' : 'lg:grid-cols-[minmax(0,1fr)_360px]'}`}
        >
          <div className="pv-scroll min-h-0 overflow-auto rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
            {(preview ?? loadedPreview) ? (
              <AnchorEditor
                preview={preview ?? loadedPreview}
                picked={loadedPicked}
                initialAnchors={anchors ?? []}
                readOnly
                inspectorMode="hidden"
                previewOnly={viewOnly}
                draftId={`review-${item?.fileId ?? 'novo'}`}
                onAnchorsChange={() => undefined}
              />
            ) : loadedImageUrl ? (
              <AnchorEditor
                imageUrl={loadedImageUrl}
                imageName={loadedImageName}
                initialAnchors={anchors ?? []}
                readOnly
                inspectorMode="hidden"
                previewOnly={viewOnly}
                draftId={`review-${item?.fileId ?? 'imagem'}`}
                onAnchorsChange={() => undefined}
              />
            ) : loadedText !== null ? (
              <pre className="pv-scroll h-full min-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--pv-panel)] p-4 text-xs leading-relaxed">
                {loadedText}
              </pre>
            ) : previewLoading ? (
              <div className="flex h-full min-h-[320px] items-center justify-center gap-2 text-sm text-[var(--pv-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Carregando prévia do documento…
              </div>
            ) : (
              <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-3 text-center">
                <FileText className="h-10 w-10 text-[var(--pv-faint)]" aria-hidden="true" />
                <p className="text-sm font-semibold">
                  {previewError ? 'Prévia indisponível' : 'Prévia do documento'}
                </p>
                <p className="max-w-sm text-xs text-[var(--pv-muted)]">
                  {previewError ?? 'Não foi possível carregar a visualização deste arquivo.'}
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

          {viewOnly ? (
            <aside className="pv-scroll min-h-0 space-y-3 overflow-auto rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4">
              <div>
                <h3 className="text-sm font-bold">Resumo do documento</h3>
                <p className="mt-1 text-[11px] text-[var(--pv-muted)]">
                  Cliente, obrigação, competência e dados de pagamento, quando aplicáveis.
                </p>
              </div>
              {checklist.length > 0 ? (
                <ul className="divide-y divide-[var(--pv-border)] rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40">
                  {checklist.map((entry, index) => (
                    <li
                      key={`${entry.label}-${index}`}
                      className="flex items-center justify-between gap-3 p-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--pv-muted)]">
                          {entry.label}
                        </p>
                        <p className="mt-0.5 break-words text-sm font-semibold">
                          {entry.value || '—'}
                        </p>
                      </div>
                      {entry.state === 'ok' ? (
                        <CheckCircle2
                          className="h-4 w-4 shrink-0 text-[var(--pv-success)]"
                          aria-label="Reconhecido"
                        />
                      ) : entry.state === 'manual' ? (
                        <Pencil
                          className="h-4 w-4 shrink-0 text-[var(--pv-accent)]"
                          aria-label="Informado manualmente"
                        />
                      ) : (
                        <AlertTriangle
                          className="h-4 w-4 shrink-0 text-[var(--pv-warning)]"
                          aria-label="Precisa conferir"
                        />
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-lg border border-dashed border-[var(--pv-border-strong)] p-3 text-xs text-[var(--pv-muted)]">
                  Ainda não há dados de classificação para exibir.
                </p>
              )}
            </aside>
          ) : (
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
              {item?.manualData ? (
                <section
                  className="space-y-1 rounded-lg border border-[var(--pv-accent)]/30 bg-[var(--pv-accent-soft)]/30 p-3 text-xs"
                  aria-label="Classificação manual salva"
                >
                  <p className="flex items-center gap-1.5 font-bold text-[var(--pv-accent)]">
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    Classificação manual
                  </p>
                  <p>Valor informado: {item.manualData.value || '—'}</p>
                  {item.manualData.barcode ? (
                    <p className="break-all">Código de barras: {item.manualData.barcode}</p>
                  ) : null}
                </section>
              ) : null}
              {FIELD_ORDER.filter((key) => !(key === 'value' && item?.manualData)).map(
                (key, index) => (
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
                ),
              )}
              {canonical ? (
                <p className="text-[11px] text-[var(--pv-faint)]">
                  Entrega/baixa no calendário: {formatCompetenceBr(deliveryCompetenceOf(canonical))}{' '}
                  (competência + 1 mês).
                </p>
              ) : (
                <p role="alert" className="text-xs font-semibold text-[var(--pv-danger)]">
                  Competência inválida — use MM.AAAA.
                </p>
              )}
              <p className="text-[11px] text-[var(--pv-faint)]">
                Atalhos: ←/→ troca de campo · Enter confirma · Ctrl+Z desfaz edição · Esc fecha sem
                perder.
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          {viewOnly ? (
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Fechar
            </Button>
          ) : (
            <>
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
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
