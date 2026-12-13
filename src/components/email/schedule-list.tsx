'use client'

import * as React from 'react'
import { Pencil, Play, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailSchedule } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  SCHEDULE_KIND_LABELS,
  describeScheduleRecurrence,
  useEmailScheduleRemove,
  useEmailScheduleRunNow,
  useEmailScheduleToggle,
} from '@/lib/email-campaign-queries'
import { formatDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'

export function ScheduleList({
  schedules,
  onEdit,
}: {
  schedules: EmailSchedule[]
  onEdit: (schedule: EmailSchedule) => void
}) {
  const toggle = useEmailScheduleToggle()
  const runNow = useEmailScheduleRunNow()
  const remove = useEmailScheduleRemove()
  const [removing, setRemoving] = React.useState<EmailSchedule | null>(null)

  const handleToggle = (schedule: EmailSchedule, enabled: boolean) => {
    toggle.mutate(
      { id: schedule.id, enabled },
      {
        onSuccess: () => toast.success(enabled ? 'Rotina ativada.' : 'Rotina desativada.'),
        onError: (error) => toast.error(errorMessage(error)),
      },
    )
  }

  const handleRunNow = (schedule: EmailSchedule) => {
    runNow.mutate(schedule.id, {
      onSuccess: () => toast.success(`Rotina "${schedule.name}" executada agora.`),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const handleRemove = () => {
    if (!removing) return
    remove.mutate(removing.id, {
      onSuccess: () => {
        toast.success('Rotina excluída.')
        setRemoving(null)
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
              <TableHead>Rotina</TableHead>
              <TableHead>Recorrência</TableHead>
              <TableHead>Próxima execução</TableHead>
              <TableHead>Última execução</TableHead>
              <TableHead>Ativa</TableHead>
              <TableHead className="text-right">Ações</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schedules.map((schedule) => (
              <TableRow key={schedule.id}>
                <TableCell className="max-w-[260px]">
                  <div className="truncate font-medium">{schedule.name}</div>
                  <div className="text-[11px] text-[var(--pv-muted)]">
                    {SCHEDULE_KIND_LABELS[schedule.kind]}
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs">
                  {describeScheduleRecurrence(schedule)}
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-[var(--pv-muted)]">
                  {formatDateTime(schedule.nextRunAt)}
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-[var(--pv-muted)]">
                  {formatDateTime(schedule.lastRunAt)}
                </TableCell>
                <TableCell>
                  <Switch
                    checked={schedule.enabled}
                    onCheckedChange={(enabled) => handleToggle(schedule, enabled)}
                    disabled={toggle.isPending}
                    aria-label={`Rotina ${schedule.name} ativa`}
                  />
                </TableCell>
                <TableCell>
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => handleRunNow(schedule)}
                      disabled={runNow.isPending}
                      aria-label={`Executar rotina ${schedule.name} agora`}
                      title="Executar agora"
                    >
                      <Play className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => onEdit(schedule)}
                      aria-label={`Editar rotina ${schedule.name}`}
                      title="Editar"
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setRemoving(schedule)}
                      aria-label={`Excluir rotina ${schedule.name}`}
                      title="Excluir"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
        title="Excluir rotina?"
        description={
          removing ? `A rotina "${removing.name}" será excluída e deixará de ser executada.` : ''
        }
        confirmLabel="Excluir rotina"
        busy={remove.isPending}
        onConfirm={handleRemove}
      />
    </>
  )
}
