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

export interface FiscalPreviewField {
  label: string
  value: React.ReactNode
  hint?: string
}

export interface FiscalPreviewDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: string
  description?: string
  fields?: FiscalPreviewField[]
  data?: Record<string, React.ReactNode>
  children?: React.ReactNode
  onConfirm?: () => void
  onCancel?: () => void
  confirmLabel?: string
  cancelLabel?: string
  loading?: boolean
  className?: string
}

export function FiscalPreviewDialog({
  open,
  onOpenChange,
  title = 'Prévia fiscal',
  description = 'Confira os dados antes de emitir. Ctrl+Enter confirma.',
  fields,
  data,
  children,
  onConfirm,
  onCancel,
  confirmLabel = 'Emitir (Ctrl+Enter)',
  cancelLabel = 'Cancelar',
  loading = false,
  className,
}: FiscalPreviewDialogProps) {
  const resolvedFields: FiscalPreviewField[] = React.useMemo(() => {
    if (fields && fields.length) return fields
    if (data) {
      return Object.entries(data).map(([label, value]) => ({ label, value }))
    }
    return []
  }, [fields, data])

  React.useEffect(() => {
    if (!open) return
    const handle = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        if (!loading) onConfirm?.()
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [open, loading, onConfirm])

  const handleCancel = () => {
    onCancel?.()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn('max-w-2xl', className)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-auto pv-scroll">
          {resolvedFields.length ? (
            <dl className="grid gap-2">
              {resolvedFields.map((field, idx) => (
                <div
                  key={`${field.label}-${idx}`}
                  className="grid grid-cols-[minmax(140px,200px)_1fr] gap-3 border-b border-[var(--pv-border-subtle)] py-2 text-sm last:border-0"
                >
                  <dt className="font-medium text-[var(--pv-muted)]">{field.label}</dt>
                  <dd className="text-[var(--pv-text)]">{field.value}</dd>
                  {field.hint ? (
                    <dd className="col-start-2 text-xs text-[var(--pv-faint)]">{field.hint}</dd>
                  ) : null}
                </div>
              ))}
            </dl>
          ) : null}
          {children}
        </div>
        <div aria-live="polite" className="sr-only">
          {loading ? 'Enviando…' : ''}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={handleCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button onClick={onConfirm} disabled={loading}>
            {loading ? 'Enviando…' : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default FiscalPreviewDialog
