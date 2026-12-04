'use client'

import * as React from 'react'
import { AlertTriangle } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'

export function StrongConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirmar',
  danger = true,
  busy = false,
  requireReason = true,
  reasonLabel = 'Motivo / justificativa',
  reasonPlaceholder = 'Descreva o motivo operacional...',
  onConfirm,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: React.ReactNode
  confirmLabel?: string
  danger?: boolean
  busy?: boolean
  requireReason?: boolean
  reasonLabel?: string
  reasonPlaceholder?: string
  onConfirm: (data: { reason: string; confirmation: 'CIENTE' }) => void | Promise<void>
  children?: React.ReactNode
}) {
  const [reason, setReason] = React.useState('')
  const [token, setToken] = React.useState('')

  React.useEffect(() => {
    if (!open) {
      setReason('')
      setToken('')
    }
  }, [open])

  const canSubmit =
    (!requireReason || reason.trim().length >= 3) &&
    token.trim().toUpperCase() === 'CIENTE' &&
    !busy

  return (
    <Dialog open={open} onOpenChange={busy ? undefined : onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {danger ? (
              <AlertTriangle className="h-4 w-4 text-[var(--pv-danger)]" aria-hidden="true" />
            ) : null}
            {title}
          </DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>

        <div className="space-y-4">
          <Alert variant={danger ? 'warning' : 'info'}>
            Ação sensível. Exige justificativa e confirmação forte. A operação será auditada.
          </Alert>
          {children}
          {requireReason ? (
            <Field label={reasonLabel}>
              <Textarea
                id="strong-confirm-reason"
                value={reason}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setReason(e.target.value)}
                placeholder={reasonPlaceholder}
                rows={3}
                disabled={busy}
              />
            </Field>
          ) : null}
          <Field label="Digite CIENTE para confirmar" hint="Confirmação forte obrigatória.">
            <Input
              id="strong-confirm-token"
              value={token}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setToken(e.target.value)}
              placeholder="CIENTE"
              autoComplete="off"
              disabled={busy}
            />
          </Field>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancelar
          </Button>
          <Button
            variant={danger ? 'destructive' : 'default'}
            disabled={!canSubmit}
            onClick={() => void onConfirm({ reason: reason.trim(), confirmation: 'CIENTE' })}
          >
            {busy ? 'Processando...' : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
