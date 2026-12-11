'use client'

import * as React from 'react'
import { Check, FolderSearch, FolderX } from 'lucide-react'
import type { RootPreviewResult } from '@/lib/files-api'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'

const STATUS: Record<
  string,
  { label: string; variant: 'success' | 'warning' | 'danger' | 'secondary' }
> = {
  match: { label: 'Já existe e está mapeada', variant: 'success' },
  adopt: { label: 'Encontrada — será adotada', variant: 'success' },
  missing: { label: 'Falta — será criada', variant: 'warning' },
  collision: { label: 'Colisão — será realocada', variant: 'danger' },
}

/** Conferência somente leitura antes de trocar o diretório raiz. */
export function RootPreviewDialog({
  open,
  onOpenChange,
  preview,
  busy,
  error,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  preview: RootPreviewResult | null
  busy: boolean
  /** Falha ao aplicar: a prévia continua aberta para tentar de novo. */
  error?: string | null
  onConfirm: (adopt: boolean) => void
}) {
  const found = preview?.clients.filter((item) => item.foundFolder).length ?? 0
  const missing = preview?.clients.filter((item) => item.status === 'missing').length ?? 0

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderSearch className="h-5 w-5 text-[var(--pv-accent)]" aria-hidden="true" />
            Conferir novo diretório
          </DialogTitle>
          <DialogDescription>
            O sistema comparou o conteúdo do diretório com os clientes cadastrados antes de qualquer
            gravação. Nada será sobrescrito e nenhuma pasta será duplicada.
          </DialogDescription>
        </DialogHeader>

        {!preview ? (
          <p className="py-8 text-center text-sm text-[var(--pv-muted)]">
            Inspecionando diretório…
          </p>
        ) : !preview.valid ? (
          <Alert variant="danger" title="Diretório inválido">
            {preview.reason ?? 'O diretório não pôde ser validado.'}
          </Alert>
        ) : (
          <div className="space-y-3">
            <p className="break-all rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3 font-mono text-[11px]">
              {preview.canonicalPath}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Badge variant="secondary">{preview.clients.length} cliente(s)</Badge>
              <Badge variant="success">{found} pasta(s) encontrada(s)</Badge>
              <Badge variant="warning">{missing} sera(m) criada(s)</Badge>
              <Badge variant="secondary">{preview.totalFiles} arquivo(s)</Badge>
            </div>

            {preview.collisions.length > 0 ? (
              <Alert variant="warning" title="Colisões detectadas">
                {preview.collisions.length} cliente(s) apontam para a mesma pasta. O sistema vai
                alocar um nome único com sufixo, sem tocar na pasta existente.
              </Alert>
            ) : null}

            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-lg border border-[var(--pv-border)] p-2 pv-scroll">
              {preview.clients.map((client) => {
                const meta = STATUS[client.status] ?? STATUS.missing!
                return (
                  <div
                    key={client.clientId}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--pv-border)] px-3 py-2 text-xs"
                  >
                    {client.foundFolder ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--pv-success)]" />
                    ) : (
                      <FolderX className="h-3.5 w-3.5 shrink-0 text-[var(--pv-muted)]" />
                    )}
                    <span className="min-w-0 flex-1 truncate font-medium">{client.clientName}</span>
                    <span className="truncate font-mono text-[10px] text-[var(--pv-muted)]">
                      {client.foundFolder ?? client.mappedFolder}
                    </span>
                    <Badge variant={meta.variant}>{meta.label}</Badge>
                  </div>
                )
              })}
              {preview.clients.length === 0 ? (
                <p className="py-4 text-center text-xs text-[var(--pv-muted)]">
                  Nenhum cliente cadastrado.
                </p>
              ) : null}
            </div>

            {preview.untracked.length > 0 ? (
              <Alert variant="warning" title="Pastas não mapeadas">
                {preview.untracked.length} pasta(s) na raiz não correspondem a clientes: serão
                preservadas, sem alteração.
              </Alert>
            ) : null}
          </div>
        )}

        {error ? (
          <Alert variant="danger" title="Não foi possível aplicar o diretório">
            {error}
          </Alert>
        ) : null}

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancelar
          </Button>
          <Button
            onClick={() => onConfirm(true)}
            disabled={busy || !preview?.valid}
            aria-busy={busy}
          >
            {busy ? 'Aplicando…' : 'Adotar pastas e sincronizar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
