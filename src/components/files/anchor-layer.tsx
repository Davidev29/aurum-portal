'use client'

import * as React from 'react'
import {
  anchorKey,
  normToScreen,
  nudgeBbox,
  regionLabel,
  type PageView,
  type ResizeHandle,
} from '@/lib/files/anchor-geometry'
import type { AnchorGesture, AnchorGestureMode } from '@/hooks/use-anchor-pointer'
import { FILES_UI_STRINGS } from '@/lib/files-api'
import { cn } from '@/lib/utils'
import type { AnchorHit, DocumentAnchor } from '@shared/types'

const HANDLES: Array<{ id: ResizeHandle; label: string; position: string }> = [
  { id: 'nw', label: 'canto superior esquerdo', position: 'left-0 top-0' },
  { id: 'n', label: 'borda superior', position: 'left-1/2 top-0' },
  { id: 'ne', label: 'canto superior direito', position: 'left-full top-0' },
  { id: 'e', label: 'borda direita', position: 'left-full top-1/2' },
  { id: 'se', label: 'canto inferior direito', position: 'left-full top-full' },
  { id: 's', label: 'borda inferior', position: 'left-1/2 top-full' },
  { id: 'sw', label: 'canto inferior esquerdo', position: 'left-0 top-full' },
  { id: 'w', label: 'borda esquerda', position: 'left-0 top-1/2' },
]

const TYPE_LABELS: Record<DocumentAnchor['type'], string> = {
  competence: 'Competência',
  documentType: 'Tipo de documento',
  clientName: 'Razão social do cliente',
  protocol: 'Protocolo',
  partner: 'Parceiro',
  value: 'Valor',
  revenue: 'Faturamento',
  free: 'Livre',
}

export interface AnchorLayerProps {
  anchors: DocumentAnchor[]
  page: number
  view: PageView
  selectedId: string | null
  hits: AnchorHit[]
  liveRef: React.RefObject<HTMLDivElement | null>
  readOnly?: boolean
  /** Âncoras de outras etapas: visíveis, mas sem interação. */
  lockedIds?: ReadonlySet<string>
  /** Alt+arraste sobre uma âncora começa uma nova seleção no canvas. */
  allowOverlapSelection?: boolean
  onSelect: (id: string | null) => void
  onUpdateBbox: (gesture: AnchorGesture, bbox: DocumentAnchor['bbox']) => void
  onRemove: (id: string) => void
  onOpenInspector: (id: string) => void
  onAnchorPointerDown: (
    event: React.PointerEvent,
    anchor: DocumentAnchor,
    mode: AnchorGestureMode,
    handle?: ResizeHandle,
  ) => void
}

/** Overlay de âncoras — somente-leitura no conferidor, interativo no editor. */
export function AnchorLayer({
  anchors,
  page,
  view,
  selectedId,
  hits,
  liveRef,
  readOnly = false,
  lockedIds,
  allowOverlapSelection = false,
  onSelect,
  onUpdateBbox,
  onRemove,
  onOpenInspector,
  onAnchorPointerDown,
}: AnchorLayerProps) {
  const visible = anchors.filter((anchor) => anchor.page === page)

  const handleKeyDown = (event: React.KeyboardEvent, anchor: DocumentAnchor) => {
    const id = anchorKey(anchor)
    const step = event.shiftKey ? 0.1 : 0.01
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }
    if (deltas[event.key]) {
      event.preventDefault()
      const [dx, dy] = deltas[event.key] as [number, number]
      onUpdateBbox({ mode: 'move', anchorId: id }, nudgeBbox(anchor.bbox, dx, dy))
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onOpenInspector(id)
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      onRemove(id)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onSelect(null)
    }
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-10" aria-label="Camadas de âncoras">
      {visible.map((anchor, index) => {
        const id = anchorKey(anchor)
        const rect = normToScreen(anchor.bbox, view)
        const selected = selectedId === id
        const locked = lockedIds?.has(id) ?? false
        const hit = hits.find((value) => value.fieldName === anchor.fieldName)
        const tone =
          hit && hit.confidence >= 90
            ? 'border-[var(--pv-success-solid)] bg-[var(--pv-success-soft)]/25'
            : hit && hit.confidence >= 70
              ? 'border-[var(--pv-warning)] bg-[var(--pv-warning-soft)]/25'
              : hit
                ? 'border-[var(--pv-danger)] bg-[var(--pv-danger-soft)]/25'
                : 'border-[var(--pv-accent-solid)] bg-[var(--pv-accent-soft)]/20'
        return (
          <div
            key={id}
            role="button"
            tabIndex={readOnly || locked ? -1 : 0}
            aria-label={`Âncora ${index + 1} de ${visible.length}, página ${anchor.page}, ${TYPE_LABELS[anchor.type]}, ${regionLabel(anchor.bbox)}${hit ? `, leitura: ${hit.value}` : ''}${locked ? ', bloqueada nesta etapa' : ''}`}
            aria-pressed={selected}
            aria-disabled={locked || undefined}
            onFocus={() => {
              if (!locked) onSelect(id)
            }}
            onKeyDown={(event) => {
              if (!readOnly && !locked) handleKeyDown(event, anchor)
            }}
            onPointerDown={(event) => {
              if (locked) {
                // Visível, mas sem interação: nem seleciona, nem inicia gesto.
                event.stopPropagation()
                event.preventDefault()
                return
              }
              // Permite começar uma nova área mesmo sobre uma âncora ativa.
              // O evento sobe até o canvas, que inicia o gesto de criação.
              if (allowOverlapSelection && event.altKey) return
              if (readOnly) {
                onSelect(id)
                return
              }
              onAnchorPointerDown(event, anchor, 'move')
            }}
            className={cn(
              'pointer-events-auto absolute cursor-move rounded-md border-2 transition-[box-shadow] hover:shadow-[0_0_0_2px_var(--pv-accent-solid)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-solid)]',
              tone,
              selected && 'shadow-[0_0_0_2px_var(--pv-accent-soft-border)]',
              // O bloqueio não pode capturar o ponteiro: uma seleção nova
              // pode começar/terminar sobreposta à caixa antiga.
              locked && 'pointer-events-none cursor-not-allowed opacity-60 saturate-50',
            )}
            style={{
              transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
              width: Math.max(2, rect.width),
              height: Math.max(2, rect.height),
              willChange: 'transform',
            }}
          >
            <span className="pointer-events-none absolute -top-5 left-0 max-w-full truncate rounded bg-[var(--pv-panel)]/95 px-1 text-[11px] font-bold text-[var(--pv-text)] shadow-sm">
              {anchor.fieldName}
              {hit ? ` · ${hit.confidence}%` : ''}
            </span>
            {selected && !readOnly && !locked
              ? HANDLES.map((handle) => (
                  <span
                    key={handle.id}
                    role="button"
                    tabIndex={-1}
                    aria-label={`Redimensionar ${handle.label}`}
                    onPointerDown={(event) => {
                      event.stopPropagation()
                      onAnchorPointerDown(event, anchor, 'resize', handle.id)
                    }}
                    className={cn(
                      'absolute flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize items-center justify-center',
                      handle.position,
                    )}
                  >
                    <span
                      className="h-2 w-2 rounded-full border border-[var(--pv-border-strong)] bg-[var(--pv-accent-solid)]"
                      aria-hidden="true"
                    />
                  </span>
                ))
              : null}
          </div>
        )
      })}
      <div
        ref={liveRef}
        data-testid="anchor-live"
        aria-hidden="true"
        className="absolute left-0 top-0 hidden rounded-md border-2 border-dashed border-[var(--pv-accent-solid)] bg-[var(--pv-accent-soft)]/30"
      />
      <span className="sr-only" aria-live="polite">
        {FILES_UI_STRINGS.dragToMark}
      </span>
    </div>
  )
}
