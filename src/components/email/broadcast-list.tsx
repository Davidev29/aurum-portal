'use client'

import * as React from 'react'
import { BadgeCheck, Layers, Pause, Play, X } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailBroadcast } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  BROADCAST_CHANNEL_LABELS,
  BROADCAST_STATUS_LABELS,
  useEmailBroadcastApprove,
  useEmailBroadcastCancel,
  useEmailBroadcastPause,
  useEmailBroadcastRunBatch,
  useEmailBroadcastStart,
} from '@/lib/email-campaign-queries'
import { formatDateTime } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'

type BadgeVariant = React.ComponentProps<typeof Badge>['variant']

const STATUS_META: Record<EmailBroadcast['status'], { label: string; variant: BadgeVariant }> = {
  draft: { label: BROADCAST_STATUS_LABELS.draft, variant: 'secondary' },
  pending_approval: { label: BROADCAST_STATUS_LABELS.pending_approval, variant: 'warning' },
  scheduled: { label: BROADCAST_STATUS_LABELS.scheduled, variant: 'info' },
  running: { label: BROADCAST_STATUS_LABELS.running, variant: 'default' },
  paused: { label: BROADCAST_STATUS_LABELS.paused, variant: 'warning' },
  completed: { label: BROADCAST_STATUS_LABELS.completed, variant: 'success' },
  cancelled: { label: BROADCAST_STATUS_LABELS.cancelled, variant: 'secondary' },
}

export function BroadcastStatusBadge({ status }: { status: EmailBroadcast['status'] }) {
  const meta = STATUS_META[status]
  return <Badge variant={meta.variant}>{meta.label}</Badge>
}

function canApprove(status: EmailBroadcast['status']): boolean {
  return status === 'draft'
}

function canStart(status: EmailBroadcast['status']): boolean {
  return status === 'pending_approval' || status === 'scheduled' || status === 'paused'
}

function canPause(status: EmailBroadcast['status']): boolean {
  return status === 'running'
}

function canRunBatch(status: EmailBroadcast['status']): boolean {
  return status === 'running'
}

function canCancel(status: EmailBroadcast['status']): boolean {
  return status !== 'completed' && status !== 'cancelled'
}

export function BroadcastList({
  broadcasts,
  selectedId,
  onSelect,
}: {
  broadcasts: EmailBroadcast[]
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  const approve = useEmailBroadcastApprove()
  const start = useEmailBroadcastStart()
  const pause = useEmailBroadcastPause()
  const cancel = useEmailBroadcastCancel()
  const runBatch = useEmailBroadcastRunBatch()
  const [cancelling, setCancelling] = React.useState<EmailBroadcast | null>(null)

  const busy =
    approve.isPending ||
    start.isPending ||
    pause.isPending ||
    cancel.isPending ||
    runBatch.isPending

  const handleApprove = (broadcast: EmailBroadcast) => {
    approve.mutate(broadcast.id, {
      onSuccess: () => toast.success('Comunicado aprovado.'),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const handleStart = (broadcast: EmailBroadcast) => {
    start.mutate(broadcast.id, {
      onSuccess: () => toast.success('Comunicado iniciado.'),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const handlePause = (broadcast: EmailBroadcast) => {
    pause.mutate(broadcast.id, {
      onSuccess: () => toast.success('Comunicado pausado.'),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const handleRunBatch = (broadcast: EmailBroadcast) => {
    runBatch.mutate(broadcast.id, {
      onSuccess: (progress) =>
        toast.success('Lote processado.', {
          description: `${progress.pending} destinatário(s) pendente(s).`,
        }),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const handleCancel = () => {
    if (!cancelling) return
    cancel.mutate(cancelling.id, {
      onSuccess: () => {
        toast.success('Comunicado cancelado.')
        setCancelling(null)
      },
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  return (
    <>
      <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow)]">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Comunicado</TableHead>
              <TableHead>Canal</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Criado em</TableHead>
              <TableHead className="text-right">Ações</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {broadcasts.map((broadcast) => {
              const selected = broadcast.id === selectedId
              return (
                <TableRow
                  key={broadcast.id}
                  className={selected ? 'bg-[var(--pv-accent-soft)]' : undefined}
                >
                  <TableCell className="max-w-[320px]">
                    <button
                      type="button"
                      onClick={() => onSelect(broadcast.id)}
                      aria-pressed={selected}
                      className="block w-full truncate text-left font-medium hover:text-[var(--pv-accent)] hover:underline"
                    >
                      {broadcast.title}
                    </button>
                    {broadcast.subject ? (
                      <div className="truncate text-[11px] text-[var(--pv-muted)]">
                        {broadcast.subject}
                      </div>
                    ) : null}
                    {broadcast.scheduledAt ? (
                      <div className="truncate text-[11px] text-[var(--pv-faint)]">
                        Agendado para {formatDateTime(broadcast.scheduledAt)}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs">
                    {BROADCAST_CHANNEL_LABELS[broadcast.channel]}
                  </TableCell>
                  <TableCell>
                    <BroadcastStatusBadge status={broadcast.status} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-[var(--pv-muted)]">
                    {formatDateTime(broadcast.createdAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      {canApprove(broadcast.status) ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handleApprove(broadcast)}
                          disabled={busy}
                          aria-label={`Aprovar comunicado ${broadcast.title}`}
                          title="Aprovar"
                        >
                          <BadgeCheck className="h-4 w-4" />
                        </Button>
                      ) : null}
                      {canStart(broadcast.status) ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handleStart(broadcast)}
                          disabled={busy}
                          aria-label={`Iniciar comunicado ${broadcast.title}`}
                          title="Iniciar"
                        >
                          <Play className="h-4 w-4" />
                        </Button>
                      ) : null}
                      {canPause(broadcast.status) ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handlePause(broadcast)}
                          disabled={busy}
                          aria-label={`Pausar comunicado ${broadcast.title}`}
                          title="Pausar"
                        >
                          <Pause className="h-4 w-4" />
                        </Button>
                      ) : null}
                      {canRunBatch(broadcast.status) ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handleRunBatch(broadcast)}
                          disabled={busy}
                          aria-label={`Processar próximo lote de ${broadcast.title}`}
                          title="Processar próximo lote"
                        >
                          <Layers className="h-4 w-4" />
                        </Button>
                      ) : null}
                      {canCancel(broadcast.status) ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setCancelling(broadcast)}
                          disabled={busy}
                          aria-label={`Cancelar comunicado ${broadcast.title}`}
                          title="Cancelar"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      <ConfirmDialog
        open={Boolean(cancelling)}
        onOpenChange={(open) => {
          if (!open) setCancelling(null)
        }}
        title="Cancelar comunicado?"
        description={
          cancelling
            ? `O comunicado "${cancelling.title}" será cancelado e não poderá ser retomado.`
            : ''
        }
        confirmLabel="Cancelar comunicado"
        cancelLabel="Manter"
        busy={cancel.isPending}
        onConfirm={handleCancel}
      />
    </>
  )
}
