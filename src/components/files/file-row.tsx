'use client'

import * as React from 'react'
import { Eye, FileText, FolderInput, MoreHorizontal, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { ATTENTION_LABELS, formatCompetenceBr } from '@/lib/files-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { FileEntry } from '@shared/types'

export interface FileRowProps {
  file: FileEntry
  clientName?: string
  busy?: boolean
  onReveal: (file: FileEntry) => void
  onRename: (file: FileEntry) => void
  onMove: (file: FileEntry) => void
  onDelete: (file: FileEntry) => void
  onRestore: (file: FileEntry) => void
  onPreview: (file: FileEntry) => void
}

const STATUS_LABELS: Record<FileEntry['status'], string> = {
  staged: 'Na fila',
  archived: 'Arquivado',
  quarantined: 'Quarentena',
  deleted: 'Excluído',
}

export function FileRow({
  file,
  clientName,
  busy,
  onReveal,
  onRename,
  onMove,
  onDelete,
  onRestore,
  onPreview,
}: FileRowProps) {
  return (
    <div
      role="treeitem"
      aria-level={2}
      aria-label={`${file.storedName}, ${STATUS_LABELS[file.status]}${clientName ? `, cliente ${clientName}` : ''}`}
      className="flex min-h-14 items-center gap-3 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2"
    >
      <FileText className="h-5 w-5 shrink-0 text-[var(--pv-muted)]" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{file.storedName}</p>
        <p className="truncate font-mono text-[11px] text-[var(--pv-faint)]">
          {file.relativePath}
          {clientName ? ` · ${clientName}` : ''}
        </p>
      </div>
      <div className="hidden flex-wrap items-center justify-end gap-1.5 sm:flex">
        {file.competence ? (
          <Badge variant="secondary">{formatCompetenceBr(file.competence)}</Badge>
        ) : null}
        <Badge
          variant={
            file.status === 'archived'
              ? 'success'
              : file.status === 'quarantined'
                ? 'danger'
                : 'secondary'
          }
        >
          {STATUS_LABELS[file.status]}
        </Badge>
        {file.attentionReason ? (
          <Badge variant="warning">{ATTENTION_LABELS[file.attentionReason]}</Badge>
        ) : null}
        {file.confidence !== null ? (
          <Badge variant={file.confidence >= 90 ? 'success' : 'warning'}>{file.confidence}%</Badge>
        ) : null}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Ações de ${file.storedName}`}
            disabled={busy}
            className="shrink-0"
          >
            <MoreHorizontal className="h-5 w-5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel>{file.storedName}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onPreview(file)}>
            <Eye className="h-4 w-4" aria-hidden="true" />
            Ver PDF
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onReveal(file)}>
            <FolderInput className="h-4 w-4" aria-hidden="true" />
            Mostrar no Windows
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onRename(file)}>
            <Pencil className="h-4 w-4" aria-hidden="true" />
            Renomear
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onMove(file)}>
            <FolderInput className="h-4 w-4" aria-hidden="true" />
            Mover para obrigação
          </DropdownMenuItem>
          {file.status === 'quarantined' || file.status === 'deleted' ? (
            <DropdownMenuItem onSelect={() => onRestore(file)}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Restaurar
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem variant="danger" onSelect={() => onDelete(file)}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Excluir
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
