'use client'

import * as React from 'react'
import { AlertTriangle } from 'lucide-react'
import { FILES_UI_STRINGS } from '@/lib/files-api'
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
import type { DocumentPanelItem, ProtocolDecision } from '@shared/types'

export interface ProtocolConflictDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  item: DocumentPanelItem | null
  busy?: boolean
  onDecide: (decision: ProtocolDecision) => void
}

/** Nunca escolhe sozinho: Substituir / Complementar / Manter atual (D20). */
export function ProtocolConflictDialog({
  open,
  onOpenChange,
  item,
  busy,
  onDecide,
}: ProtocolConflictDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-[var(--pv-warning)]" aria-hidden="true" />
            Protocolo existente
          </DialogTitle>
          <DialogDescription>{FILES_UI_STRINGS.conflict}</DialogDescription>
        </DialogHeader>

        <div className="rounded-xl border border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)] p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="warning">{item?.documentType ?? 'Documento'}</Badge>
            <Badge variant="secondary">{item?.competence ?? ''}</Badge>
            {item?.protocolo ? (
              <span className="font-mono text-xs">Protocolo atual: {item.protocolo}</span>
            ) : (
              <span className="text-xs">Protocolo anterior já registrado nesta competência.</span>
            )}
          </div>
          <p className="mt-3 text-xs text-[var(--pv-muted)]">
            Substituir marca o protocolo antigo como superado. Complementar mantém o antigo e liga
            este documento a ele. Manter atual não registra baixa.
          </p>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => onDecide('keep')}>
            {FILES_UI_STRINGS.keep}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => onDecide('complement')}>
            {FILES_UI_STRINGS.complement}
          </Button>
          <Button disabled={busy} onClick={() => onDecide('replace')}>
            {FILES_UI_STRINGS.replace}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
