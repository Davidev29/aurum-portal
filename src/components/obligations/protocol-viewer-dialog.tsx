'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Check, Copy, FileCheck2, FileText } from 'lucide-react'
import { AnchorEditor } from '@/components/files/anchor-editor'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PreviewLoadingAnimation } from '@/components/ui/preview-loading-animation'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { formatCompetenceBr } from '@/lib/files-api'
import { evidenceCountLabel, PROOF_LABELS, PROOF_STATE_LABELS } from '@shared/recognition-evidence'
import { useDocumentPreview } from './use-document-preview'
import type { PdfPreviewData } from '@shared/signature'
import type { DocumentPanelItem } from '@shared/types'

export interface ProtocolViewerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Protocolos da mesma competência; o primeiro é o principal. */
  items?: DocumentPanelItem[]
  /** Atalho para um único documento. */
  item?: DocumentPanelItem | null
  clientName?: string
  obligationLabel?: string
  /** Vencimento quando o item não trouxer (ex.: conferência). */
  dueDate?: string | null
  /** Prévia já carregada pelo chamador (opcional). */
  preview?: PdfPreviewData | null
}

function dateBr(value: string | null | undefined): string {
  if (!value) return '—'
  const [year, month, day] = value.slice(0, 10).split('-')
  return year && month && day ? `${day}/${month}/${year}` : value
}

function dateTimeBr(iso: string | null | undefined): string {
  if (!iso) return 'Data do protocolo não registrada'
  return new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fileKindLabel(input: {
  fileName?: string
  isPdf: boolean
  isImage: boolean
  isText: boolean
  pageCount?: number
  sizeBytes?: number
}): string {
  const ext = input.fileName?.includes('.')
    ? (input.fileName.split('.').pop() ?? '').toUpperCase()
    : ''
  const kind = input.isPdf ? 'PDF' : input.isImage ? 'Imagem' : input.isText ? 'Texto' : ext
  const parts = [kind || 'Documento', ext && !input.isPdf ? ext : ''].filter(Boolean)
  if (input.pageCount) parts.push(`${input.pageCount} página${input.pageCount === 1 ? '' : 's'}`)
  if (input.sizeBytes) parts.push(sizeLabel(input.sizeBytes))
  return parts.join(' · ')
}

function Detail({
  label,
  value,
  mono = false,
}: {
  label: string
  value: React.ReactNode
  mono?: boolean
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
        {label}
      </dt>
      <dd
        className={
          mono
            ? 'mt-0.5 break-words font-mono text-[11px] leading-relaxed text-[var(--pv-text)]'
            : 'mt-0.5 break-words text-xs font-medium text-[var(--pv-text)]'
        }
      >
        {value}
      </dd>
    </div>
  )
}

/**
 * Leitura de documentos já protocolados: detalhes do protocolo ao lado e o
 * arquivo arquivado em prévia. Somente leitura — não altera protocolo nem baixa.
 */
export function ProtocolViewerDialog({
  open,
  onOpenChange,
  items,
  item,
  clientName,
  obligationLabel,
  dueDate,
  preview,
}: ProtocolViewerDialogProps) {
  const list = React.useMemo(() => {
    if (items && items.length > 0) return items
    return item ? [item] : []
  }, [items, item])
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const selected = list.find((entry) => entry.fileId === selectedId) ?? list[0] ?? null
  const state = useDocumentPreview({ open, fileId: selected?.fileId, preview })
  const loadedPreview = preview ?? state.preview
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)

  const copyValue = async (value: string | null | undefined, kind: 'protocolo' | 'rastreio') => {
    if (!value) return
    const id = `${selected?.fileId}:${kind}`
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(id)
      toast.success(kind === 'protocolo' ? 'Protocolo copiado' : 'Código de rastreio copiado', {
        id: `protocolo-${id}`,
      })
    } catch {
      toast.error('Não foi possível copiar', {
        id: `protocolo-${id}`,
        description: 'Verifique a permissão de acesso à área de transferência.',
      })
    }
  }
  const copied = (kind: 'protocolo' | 'rastreio') => copiedKey === `${selected?.fileId}:${kind}`

  const statusLabel = selected?.protocolStatus === 'complemented' ? 'Complementar' : 'Principal'
  const kind = fileKindLabel({
    fileName: selected?.fileName,
    isPdf: Boolean(loadedPreview),
    isImage: Boolean(state.imageUrl),
    isText: state.text !== null,
    pageCount: loadedPreview?.pageCount,
    sizeBytes: loadedPreview?.sizeBytes,
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(92vh,860px)] w-[calc(100vw-2rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 gap-1 border-b border-[var(--pv-border)] px-5 py-3 pr-14">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success">Protocolado</Badge>
            <Badge variant="secondary">{statusLabel}</Badge>
            {selected?.competence ? (
              <Badge variant="outline">{formatCompetenceBr(selected.competence)}</Badge>
            ) : null}
            <span
              className="min-w-0 truncate text-[11px] font-medium text-[var(--pv-muted)]"
              title={selected?.fileName}
            >
              {selected?.fileName}
            </span>
          </div>
          <DialogTitle className="mt-0.5 flex items-center gap-2 text-base">
            <FileCheck2 className="h-4 w-4 text-[var(--pv-success)]" aria-hidden="true" />
            Visualização do protocolo
          </DialogTitle>
          <DialogDescription className="text-xs">
            Documento protocolado e baixa vinculada à obrigação — somente leitura.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col-reverse lg:flex-row">
          {/* Detalhes do protocolo */}
          <aside
            aria-label="Detalhes do protocolo"
            className="pv-scroll max-h-[45%] shrink-0 overflow-y-auto overflow-x-hidden overscroll-contain border-t border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 lg:h-full lg:max-h-none lg:w-[360px] lg:border-r lg:border-t-0"
          >
            {list.length > 1 ? (
              <div
                role="group"
                aria-label="Protocolos desta competência"
                className="mb-3 flex flex-wrap gap-1.5"
              >
                {list.map((entry, index) => (
                  <Button
                    key={entry.fileId}
                    size="sm"
                    variant={entry.fileId === selected?.fileId ? 'default' : 'secondary'}
                    onClick={() => setSelectedId(entry.fileId)}
                    title={entry.fileName}
                  >
                    {entry.protocolStatus === 'complemented'
                      ? `Complementar ${index}`
                      : 'Principal'}
                  </Button>
                ))}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                Protocolo
              </span>
              <Badge variant="success">Registrado</Badge>
            </div>
            <div className="mt-1 flex items-start gap-1.5">
              <p className="min-w-0 flex-1 break-all font-mono text-lg font-bold text-[var(--pv-text)]">
                {selected?.protocolo || 'Não informado'}
              </p>
              {selected?.protocolo ? (
                <button
                  type="button"
                  onClick={() => void copyValue(selected.protocolo, 'protocolo')}
                  className="shrink-0 rounded p-1 text-[var(--pv-muted)] hover:text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-brand-500"
                  aria-label="Copiar protocolo"
                  title="Copiar protocolo"
                >
                  {copied('protocolo') ? (
                    <Check className="h-3.5 w-3.5 text-[var(--pv-success)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : null}
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--pv-muted)]">
              Data do protocolo: {dateTimeBr(selected?.protocoledAt)}
            </p>

            <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 px-2.5 py-2">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Código de rastreio
                </p>
                <p className="truncate font-mono text-xs font-bold text-[var(--pv-text)]">
                  {selected?.traceCode ?? 'Não registrado'}
                </p>
              </div>
              {selected?.traceCode ? (
                <button
                  type="button"
                  onClick={() => void copyValue(selected.traceCode, 'rastreio')}
                  className="shrink-0 rounded p-1 text-[var(--pv-muted)] hover:text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-brand-500"
                  aria-label="Copiar código de rastreio"
                  title="Copiar código de rastreio"
                >
                  {copied('rastreio') ? (
                    <Check className="h-3.5 w-3.5 text-[var(--pv-success)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : null}
            </div>

            <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Evidência do reconhecimento
                </p>
                {selected?.evidence ? (
                  <Badge variant={selected.evidence.status === 'review' ? 'warning' : 'success'}>
                    N{selected.evidence.nivel} · {evidenceCountLabel(selected.evidence)}
                  </Badge>
                ) : (
                  <Badge variant="secondary">Sem evidência</Badge>
                )}
              </div>
              {selected?.evidence ? (
                <>
                  <ul className="mt-2 space-y-1">
                    {selected.evidence.applicable.map((proofId) => {
                      const proofState = selected.evidence?.provas[proofId] ?? 'unknown'
                      return (
                        <li
                          key={proofId}
                          className="flex items-center justify-between gap-2 text-[11px]"
                        >
                          <span className="min-w-0 truncate text-[var(--pv-muted)]">
                            {PROOF_LABELS[proofId] ?? proofId}
                          </span>
                          <span
                            className={
                              proofState === 'pass'
                                ? 'shrink-0 font-semibold text-[var(--pv-success)]'
                                : proofState === 'fail'
                                  ? 'shrink-0 font-semibold text-[var(--pv-danger)]'
                                  : 'shrink-0 font-semibold text-[var(--pv-warning)]'
                            }
                          >
                            {PROOF_STATE_LABELS[proofState]}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                  {selected.evidence.reasons.length > 0 ? (
                    <p className="mt-2 text-[11px] leading-relaxed text-[var(--pv-warning)]">
                      {selected.evidence.reasons[0]}
                    </p>
                  ) : null}
                  <p className="mt-1 font-mono text-[10px] text-[var(--pv-faint)]">
                    Motor {selected.evidence.engineVersion}
                  </p>
                </>
              ) : (
                <p className="mt-1 text-[11px] text-[var(--pv-faint)]">
                  Registro anterior ao contrato de evidência; fora da calibração.
                </p>
              )}
            </div>

            <dl className="mt-3 space-y-2.5 border-t border-[var(--pv-border-subtle)] pt-3">
              <Detail label="Obrigação" value={obligationLabel || selected?.obligationId || '—'} />
              <Detail label="Vencimento" value={dateBr(selected?.dueDate ?? dueDate)} />
              <Detail label="Data do protocolo" value={dateTimeBr(selected?.protocoledAt)} />
              <Detail label="Tipo do arquivo" value={kind} />
              <Detail label="Nome do arquivo" value={selected?.fileName || '—'} />
              <Detail label="Cliente" value={clientName || selected?.clientId || '—'} />
              <Detail
                label="Competência"
                value={selected?.competence ? formatCompetenceBr(selected.competence) : '—'}
              />
              <Detail label="Situação do documento" value={statusLabel} />
              <Detail
                label="Confiança da extração (média)"
                value={`${selected?.confidence ?? 0}%`}
              />
            </dl>

            <p className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3 text-[11px] leading-relaxed text-[var(--pv-faint)]">
              Cópia arquivada no acervo, exibida em modo somente leitura. A baixa da obrigação está
              vinculada a este protocolo.
            </p>
          </aside>

          {/* Arquivo protocolado */}
          <section
            aria-label="Visualizador do documento protocolado"
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
              <FileText className="h-3.5 w-3.5 text-[var(--pv-accent)]" aria-hidden="true" />
              Arquivo protocolado
            </div>
            <div className="pv-scroll min-h-0 flex-1 overflow-auto bg-[var(--pv-inset)] p-3">
              {loadedPreview ? (
                <AnchorEditor
                  preview={loadedPreview}
                  picked={state.picked}
                  initialAnchors={[]}
                  readOnly
                  inspectorMode="hidden"
                  previewOnly
                  draftId={`protocolo-${selected?.fileId ?? 'novo'}`}
                  onAnchorsChange={() => undefined}
                />
              ) : state.imageUrl ? (
                <AnchorEditor
                  imageUrl={state.imageUrl}
                  imageName={state.imageName}
                  initialAnchors={[]}
                  readOnly
                  inspectorMode="hidden"
                  previewOnly
                  draftId={`protocolo-${selected?.fileId ?? 'imagem'}`}
                  onAnchorsChange={() => undefined}
                />
              ) : state.text !== null ? (
                <pre className="pv-scroll h-full min-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--pv-panel)] p-4 text-xs leading-relaxed">
                  {state.text}
                </pre>
              ) : state.loading ? (
                <PreviewLoadingAnimation
                  label="Carregando arquivo protocolado…"
                  className="h-full"
                />
              ) : (
                <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-2 text-center">
                  <FileText className="h-10 w-10 text-[var(--pv-faint)]" aria-hidden="true" />
                  <p className="text-sm font-semibold">Prévia indisponível</p>
                  <p className="max-w-sm text-xs text-[var(--pv-muted)]">
                    {state.error ?? 'Não foi possível carregar a visualização deste arquivo.'}
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>

        <DialogFooter className="mx-0 mb-0 shrink-0 gap-2 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-5 py-3">
          <span className="mr-auto self-center text-[11px] text-[var(--pv-faint)]">
            Nada aqui altera o protocolo ou a baixa.
          </span>
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
