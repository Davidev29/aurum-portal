'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { Copy, Download, Eye, FileCode2, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { ExpoGlassOverlay } from '@/components/ui/expo-glass-overlay'
import type { DfeResolvedRow } from './dfe-pdf-preview-dialog'
import { formatChave44, modeloLabel } from './dfe-pdf-preview-dialog'

export interface DfeRowContextMenuState {
  x: number
  y: number
  row: DfeResolvedRow
}

export interface DfeRowContextMenuProps {
  state: DfeRowContextMenuState | null
  onClose: () => void
  onView: (row: DfeResolvedRow) => void
  onDownloadPdf: (row: DfeResolvedRow) => void
  onDownloadXml: (row: DfeResolvedRow) => void
  onCopyChave: (row: DfeResolvedRow) => void
  busyPdfId?: string | null
  busyXmlId?: string | null
}

const MENU_W = 272
const FALLBACK_MENU_H = 228

function directionLabel(row: DfeResolvedRow): string {
  switch (row.resolvedDirection) {
    case 'ENTRADA':
      return 'Entrada'
    case 'SAIDA':
      return 'Saída'
    case 'AMBAS':
      return 'Entrada/Saída'
    default:
      return 'Direção não identificada'
  }
}

/**
 * Menu de ações da linha (botão DIREITO do mouse): visualizar o documento,
 * baixar o PDF (DANFE), copiar a chave de acesso e baixar o XML.
 * Renderizado via createPortal(..., document.body) para escapar do transform
 * de `.pv-page-transition` e abrir colado exatamente nas coordenadas do cursor.
 */
export function DfeRowContextMenu({
  state,
  onClose,
  onView,
  onDownloadPdf,
  onDownloadXml,
  onCopyChave,
  busyPdfId,
  busyXmlId,
}: DfeRowContextMenuProps) {
  const ref = React.useRef<HTMLDivElement | null>(null)
  const [measuredHeight, setMeasuredHeight] = React.useState(FALLBACK_MENU_H)

  React.useLayoutEffect(() => {
    if (!state || !ref.current) return
    const h = ref.current.offsetHeight
    if (h > 0 && h !== measuredHeight) {
      setMeasuredHeight(h)
    }
  }, [state, measuredHeight])

  React.useEffect(() => {
    if (!state) return
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const onScrollOrResize = () => onClose()
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('contextmenu', onPointerDown, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('contextmenu', onPointerDown, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [state, onClose])

  if (!state || typeof document === 'undefined') return null
  const { row } = state
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900
  const left = Math.max(8, Math.min(state.x + 2, vw - MENU_W - 8))
  const top = Math.max(8, Math.min(state.y + 2, vh - measuredHeight - 8))
  const isResumo = row.status === 'RESUMO' || row.status === 'AGUARDANDO_CIENCIA'
  const busyPdf = busyPdfId === row.id
  const busyXml = busyXmlId === row.id

  const itemClass =
    'flex w-full items-center gap-2.5 rounded-[var(--pv-radius-control)] px-2.5 py-2 text-left text-[13px] font-medium text-[var(--pv-text)] transition-colors hover:bg-[var(--pv-panel-2)] focus-visible:bg-[var(--pv-panel-2)] disabled:pointer-events-none disabled:opacity-50'

  const menuNode = (
    <div
      ref={ref}
      role="menu"
      aria-label={`Ações do documento ${row.chaveAcesso}`}
      className="pv-floating fixed z-[var(--pv-z-floating)] w-72 overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] p-1.5 text-[var(--pv-text)] shadow-[var(--pv-shadow-float)]"
      style={{ left, top, width: MENU_W }}
    >
      <div className="border-b border-[var(--pv-border-subtle)] px-2.5 pb-2 pt-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--pv-faint)]">
            {modeloLabel(row.modelo)}
            {row.numeroNota ? ` · NF ${row.numeroNota}` : ''}
          </span>
          <Badge
            variant={
              row.resolvedDirection === 'SAIDA'
                ? 'teal'
                : row.resolvedDirection === 'ENTRADA'
                  ? 'info'
                  : 'secondary'
            }
            className="px-1.5 py-0 text-[10px]"
          >
            {directionLabel(row)}
          </Badge>
        </div>
        <code
          className="mt-1 block truncate font-mono text-[11px] font-semibold text-[var(--pv-text)]"
          title={row.chaveAcesso}
        >
          {formatChave44(row.chaveAcesso)}
        </code>
        {isResumo ? (
          <p className="mt-1 text-[11px] font-medium text-[var(--pv-warning)]">
            Resumo SEFAZ — XML completo em coleta.
          </p>
        ) : null}
      </div>

      <button
        type="button"
        role="menuitem"
        className={itemClass}
        onClick={() => {
          onClose()
          onView(row)
        }}
      >
        <Eye className="h-4 w-4 shrink-0 text-[var(--pv-accent)]" aria-hidden />
        Visualizar{' '}
        {row.modelo === '65'
          ? 'NFC-e'
          : row.modelo === '57' || row.modelo === '67'
            ? 'CT-e'
            : row.modelo === '58'
              ? 'MDF-e'
              : 'NF-e'}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={busyPdf}
        className={itemClass}
        onClick={() => {
          onDownloadPdf(row)
        }}
      >
        {busyPdf ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
        ) : (
          <Download className="h-4 w-4 shrink-0 text-[var(--pv-accent)]" aria-hidden />
        )}
        Baixar PDF (DANFE)
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={busyXml}
        className={itemClass}
        onClick={() => {
          onDownloadXml(row)
        }}
      >
        {busyXml ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
        ) : (
          <FileCode2 className="h-4 w-4 shrink-0 text-[var(--pv-accent)]" aria-hidden />
        )}
        Baixar XML
      </button>
      <div className="mx-1 my-1.5 h-px bg-[var(--pv-border-subtle)]" role="separator" />
      <button
        type="button"
        role="menuitem"
        className={itemClass}
        onClick={() => {
          onClose()
          onCopyChave(row)
        }}
      >
        <Copy className="h-4 w-4 shrink-0 text-[var(--pv-muted)]" aria-hidden />
        Copiar chave de acesso
      </button>
    </div>
  )

  return createPortal(
    <>
      {/* expo-glass-effect (nível superior): vidro translúcido sobre o fundo. */}
      <ExpoGlassOverlay />
      {menuNode}
    </>,
    document.body,
  )
}
