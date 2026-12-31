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
  /** Documento entrante (ainda não protocolado). */
  item: DocumentPanelItem | null
  /** Protocolo ativo da competência que será substituído/complementado. */
  existing?: DocumentPanelItem | null
  busy?: boolean
  clientName?: string
  obligationLabel?: string
  onDecide: (decision: ProtocolDecision) => void
}

/** Nunca escolhe sozinho: Substituir / Complementar / Manter atual (D20). */
export function ProtocolConflictDialog({
  open,
  onOpenChange,
  item,
  existing,
  busy,
  clientName,
  obligationLabel,
  onDecide,
}: ProtocolConflictDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span
              role="img"
              aria-label="Duplicidade detectada"
              className="inline-block h-3 w-3 rounded-full bg-[var(--pv-danger)]"
            />
            <AlertTriangle className="h-5 w-5 text-[var(--pv-danger)]" aria-hidden="true" />
            Duplicidade — documento já enviado
          </DialogTitle>
          <DialogDescription>{FILES_UI_STRINGS.conflict}</DialogDescription>
        </DialogHeader>

        <div className="rounded-xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)]/40 p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="danger">Duplicidade</Badge>
            <Badge variant="warning">{item?.documentType ?? 'Documento'}</Badge>
            <Badge variant="secondary">{item?.competence ?? ''}</Badge>
          </div>
          <dl className="mt-3 grid gap-1.5 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--pv-muted)]">Documento entrante</dt>
              <dd className="truncate font-medium">{item?.documentType ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--pv-muted)]">Arquivo existente</dt>
              <dd className="truncate font-medium">
                {existing?.fileName ?? existing?.documentType ?? '—'}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--pv-muted)]">Data do protocolo existente</dt>
              <dd>
                {existing?.protocoledAt
                  ? new Date(existing.protocoledAt).toLocaleString('pt-BR')
                  : '—'}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--pv-muted)]">Protocolo existente</dt>
              <dd className="font-mono">
                {existing?.protocolo ?? 'registrado sem número'}
                {existing?.traceCode ? ` · ${existing.traceCode}` : ''}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--pv-muted)]">Status existente</dt>
              <dd>
                <Badge variant="secondary">{existing?.protocolStatus ?? '—'}</Badge>
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--pv-muted)]">Cliente</dt>
              <dd className="truncate">{clientName ?? item?.clientId ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--pv-muted)]">Obrigação</dt>
              <dd className="truncate">{obligationLabel ?? item?.obligationId ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--pv-muted)]">Competência</dt>
              <dd>{item?.competence ?? '—'}</dd>
            </div>
          </dl>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancelar
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => onDecide('keep')}>
            {FILES_UI_STRINGS.keep}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => onDecide('complement')}>
            {FILES_UI_STRINGS.complement}
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => onDecide('replace')}>
            {FILES_UI_STRINGS.replace}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
