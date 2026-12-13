'use client'

import * as React from 'react'
import { ListRestart, Send, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailOutboxItem } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  addressesToText,
  useEmailOutbox,
  useEmailOutboxCancel,
  useEmailOutboxRetry,
  type EmailOutboxListInput,
} from '@/lib/email-queries'
import { formatDateTime } from '@/lib/utils'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { Select } from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { OUTBOX_KIND_LABELS, OutboxStatusBadge } from './email-badges'

const OUTBOX_STATUS_OPTIONS: Array<{ value: EmailOutboxItem['status']; label: string }> = [
  { value: 'queued', label: 'Na fila' },
  { value: 'sending', label: 'Enviando' },
  { value: 'sent', label: 'Enviado' },
  { value: 'failed', label: 'Falhou' },
  { value: 'attention', label: 'Atenção' },
  { value: 'cancelled', label: 'Cancelado' },
]

export function OutboxPanel() {
  const [status, setStatus] = React.useState<'all' | EmailOutboxItem['status']>('all')
  const filter = React.useMemo<EmailOutboxListInput>(
    () => ({ status: status === 'all' ? undefined : status, limit: 100 }),
    [status],
  )
  const outbox = useEmailOutbox(filter)
  const retry = useEmailOutboxRetry()
  const cancel = useEmailOutboxCancel()
  const [cancelling, setCancelling] = React.useState<EmailOutboxItem | null>(null)

  const handleRetry = (item: EmailOutboxItem) => {
    retry.mutate(item.id, {
      onSuccess: () => toast.success('Envio reenfileirado.'),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const handleCancel = () => {
    if (!cancelling) return
    cancel.mutate(cancelling.id, {
      onSuccess: () => {
        toast.success('Envio cancelado.')
        setCancelling(null)
      },
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Fila de envio</h2>
          {outbox.data ? (
            <Badge variant="secondary" className="tabular-nums">
              {outbox.data.length}
            </Badge>
          ) : null}
        </div>
        <Select
          value={status}
          onChange={(event) => setStatus(event.target.value as 'all' | EmailOutboxItem['status'])}
          aria-label="Filtrar por status"
          className="w-full sm:w-52"
        >
          <option value="all">Todos os status</option>
          {OUTBOX_STATUS_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>

      {outbox.isLoading ? (
        <ScreenSkeleton variant="table" />
      ) : outbox.isError ? (
        <Alert
          variant="danger"
          title="Não foi possível carregar a fila"
          action={
            <Button size="sm" variant="secondary" onClick={() => void outbox.refetch()}>
              Tentar de novo
            </Button>
          }
        >
          {errorMessage(outbox.error)}
        </Alert>
      ) : !outbox.data?.length ? (
        <EmptyState
          icon={<Send className="h-6 w-6" />}
          title="Fila vazia"
          description="Nenhum envio pendente para este filtro. Mensagens enviadas pela caixa aparecem aqui até a entrega."
        />
      ) : (
        <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)]">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Assunto</TableHead>
                <TableHead>Destinatários</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Tentativas</TableHead>
                <TableHead>Criado em</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {outbox.data.map((item) => {
                const canRetry = item.status === 'failed' || item.status === 'attention'
                const canCancel =
                  item.status === 'queued' ||
                  item.status === 'sending' ||
                  item.status === 'failed' ||
                  item.status === 'attention'
                return (
                  <TableRow key={item.id}>
                    <TableCell className="max-w-[240px]">
                      <div className="truncate font-medium">
                        {item.subject?.trim() || '(sem assunto)'}
                      </div>
                      {item.lastErrorCode ? (
                        <div className="truncate text-[11px] text-[var(--pv-danger)]">
                          {item.lastErrorCode}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-w-[220px]">
                      <span className="block truncate text-xs text-[var(--pv-muted)]">
                        {addressesToText(item.to) || '—'}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs">{OUTBOX_KIND_LABELS[item.kind]}</TableCell>
                    <TableCell>
                      <OutboxStatusBadge status={item.status} />
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {item.attempts}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-[var(--pv-muted)]">
                      {formatDateTime(item.createdAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        {canRetry ? (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => handleRetry(item)}
                            disabled={retry.isPending}
                            aria-label="Tentar enviar de novo"
                            title="Tentar enviar de novo"
                          >
                            <ListRestart className="h-4 w-4" />
                          </Button>
                        ) : null}
                        {canCancel ? (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => setCancelling(item)}
                            disabled={cancel.isPending}
                            aria-label="Cancelar envio"
                            title="Cancelar envio"
                          >
                            <XCircle className="h-4 w-4" />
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
      )}

      <ConfirmDialog
        open={Boolean(cancelling)}
        onOpenChange={(open) => {
          if (!open) setCancelling(null)
        }}
        title="Cancelar envio?"
        description={
          cancelling
            ? `O envio "${cancelling.subject?.trim() || '(sem assunto)'}" será cancelado e não poderá ser retomado.`
            : ''
        }
        confirmLabel="Cancelar envio"
        cancelLabel="Manter"
        busy={cancel.isPending}
        onConfirm={handleCancel}
      />
    </div>
  )
}
