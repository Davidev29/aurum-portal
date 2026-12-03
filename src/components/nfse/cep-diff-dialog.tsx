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
import { cn } from '@/lib/utils'

export interface CepDiffEntry {
  label: string
  current?: string
  suggested?: string
  changed?: boolean
}

export interface CepDiffDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: string
  description?: string
  diff?: CepDiffEntry[]
  current?: Record<string, string | undefined | null>
  suggested?: Record<string, string | undefined | null>
  fieldLabels?: Record<string, string>
  onApply?: () => void
  onCancel?: () => void
  applyLabel?: string
  cancelLabel?: string
  loading?: boolean
  className?: string
}

function normalizeEntries(props: CepDiffDialogProps): CepDiffEntry[] {
  if (props.diff && props.diff.length) {
    return props.diff.map((d) => ({
      label: d.label,
      current: d.current ?? undefined,
      suggested: d.suggested ?? undefined,
      changed: d.changed ?? (d.current ?? '') !== (d.suggested ?? ''),
    }))
  }
  const current = props.current ?? {}
  const suggested = props.suggested ?? {}
  const keys = Array.from(new Set([...Object.keys(current), ...Object.keys(suggested)]))
  return keys.map((key) => {
    const c = current[key] ?? undefined
    const s = suggested[key] ?? undefined
    return {
      label: props.fieldLabels?.[key] ?? key,
      current: c === null ? undefined : c,
      suggested: s === null ? undefined : s,
      changed: (c ?? '') !== (s ?? ''),
    }
  })
}

export function CepDiffDialog({
  open,
  onOpenChange,
  title = 'Confirmar endereço',
  description = 'Confira as diferenças antes de aplicar. Nenhum campo é alterado sem confirmação.',
  diff,
  current,
  suggested,
  fieldLabels,
  onApply,
  onCancel,
  applyLabel = 'Aplicar',
  cancelLabel = 'Cancelar',
  loading = false,
  className,
}: CepDiffDialogProps) {
  const entries = normalizeEntries({
    open,
    onOpenChange,
    title,
    description,
    diff,
    current,
    suggested,
    fieldLabels,
  })
  const hasChanges = entries.some((e) => e.changed)

  const handleCancel = () => {
    onCancel?.()
    onOpenChange(false)
  }

  const handleApply = () => {
    onApply?.()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn('max-w-xl', className)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <div className="grid grid-cols-3 gap-2 border-b border-[var(--pv-border-subtle)] pb-1 text-xs font-semibold text-[var(--pv-muted)]">
            <span>Campo</span>
            <span>Atual</span>
            <span>Sugerido</span>
          </div>
          {entries.length === 0 ? (
            <p className="text-sm text-[var(--pv-muted)]">Sem diferenças a aplicar.</p>
          ) : (
            entries.map((entry, idx) => (
              <div key={`${entry.label}-${idx}`} className="grid grid-cols-3 gap-2 text-sm">
                <span className="font-medium text-[var(--pv-text)]">{entry.label}</span>
                <span className="text-[var(--pv-muted)]">{entry.current ?? '—'}</span>
                <span
                  className={cn(
                    entry.changed
                      ? 'font-semibold text-[var(--pv-accent)]'
                      : 'text-[var(--pv-muted)]',
                  )}
                >
                  {entry.suggested ?? '—'}
                </span>
              </div>
            ))
          )}
          <div aria-live="polite" className="sr-only">
            {hasChanges
              ? `${entries.filter((e) => e.changed).length} campos alterados`
              : 'Sem alterações'}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={handleCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button onClick={handleApply} disabled={loading || !hasChanges}>
            {loading ? 'Aplicando…' : applyLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default CepDiffDialog
