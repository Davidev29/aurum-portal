'use client'

import * as React from 'react'
import Link from 'next/link'
import { ArrowRight, CalendarClock, Megaphone } from 'lucide-react'
import {
  BROADCAST_STATUS_LABELS,
  SCHEDULE_KIND_LABELS,
  describeScheduleRecurrence,
  useEmailBroadcasts,
  useEmailSchedules,
} from '@/lib/email-campaign-queries'
import { formatDateTime } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'

/**
 * Visão "Agendados": tudo que tem data para sair sozinho — comunicados com
 * agendamento e rotinas ativas. A fila de envio fica na aba Fila.
 */
export function ScheduledPanel() {
  const broadcastsQ = useEmailBroadcasts()
  const schedulesQ = useEmailSchedules()

  const broadcasts = React.useMemo(
    () =>
      [...(broadcastsQ.data ?? [])]
        .filter(
          (broadcast) =>
            broadcast.scheduledAt !== null ||
            broadcast.status === 'scheduled' ||
            broadcast.status === 'pending_approval',
        )
        .sort((a, b) => (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? '')),
    [broadcastsQ.data],
  )
  const schedules = React.useMemo(
    () => (schedulesQ.data ?? []).filter((schedule) => schedule.enabled),
    [schedulesQ.data],
  )

  if (broadcastsQ.isLoading || schedulesQ.isLoading) {
    return <ScreenSkeleton variant="list" />
  }

  if (!broadcasts.length && !schedules.length) {
    return (
      <EmptyState
        icon={<CalendarClock className="h-6 w-6" />}
        title="Nada agendado"
        description="Comunicados com data e rotinas ativas aparecem aqui."
        action={
          <Link
            href="/email/rotinas"
            className={buttonVariants({ variant: 'secondary', size: 'sm' })}
          >
            Abrir rotinas
          </Link>
        }
      />
    )
  }

  return (
    <div className="grid gap-4 xl:grid-cols-2 xl:items-start">
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <Megaphone className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden="true" />
            Comunicados agendados
            <Badge variant="secondary" className="tabular-nums">
              {broadcasts.length}
            </Badge>
          </CardTitle>
          <Link
            href="/email/comunicados"
            className="text-xs font-medium text-[var(--pv-accent)] hover:underline"
          >
            Abrir
          </Link>
        </CardHeader>
        <CardContent className="space-y-1">
          {!broadcasts.length ? (
            <p className="py-4 text-center text-xs text-[var(--pv-muted)]">
              Nenhum comunicado agendado.
            </p>
          ) : (
            broadcasts.map((broadcast) => (
              <div
                key={broadcast.id}
                className="flex items-center justify-between gap-3 rounded-[var(--pv-radius-control)] px-2 py-2 hover:bg-[var(--pv-panel-2)]"
              >
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium">{broadcast.title}</div>
                  <div className="truncate text-[11px] text-[var(--pv-faint)]">
                    {broadcast.scheduledAt
                      ? formatDateTime(broadcast.scheduledAt)
                      : 'Sem data definida'}
                  </div>
                </div>
                <Badge variant="secondary" className="shrink-0">
                  {BROADCAST_STATUS_LABELS[broadcast.status]}
                </Badge>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden="true" />
            Rotinas ativas
            <Badge variant="secondary" className="tabular-nums">
              {schedules.length}
            </Badge>
          </CardTitle>
          <Link
            href="/email/rotinas"
            className="text-xs font-medium text-[var(--pv-accent)] hover:underline"
          >
            Abrir
          </Link>
        </CardHeader>
        <CardContent className="space-y-1">
          {!schedules.length ? (
            <p className="py-4 text-center text-xs text-[var(--pv-muted)]">Nenhuma rotina ativa.</p>
          ) : (
            schedules.map((schedule) => (
              <div
                key={schedule.id}
                className="flex items-center justify-between gap-3 rounded-[var(--pv-radius-control)] px-2 py-2 hover:bg-[var(--pv-panel-2)]"
              >
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium">{schedule.name}</div>
                  <div className="truncate text-[11px] text-[var(--pv-faint)]">
                    {SCHEDULE_KIND_LABELS[schedule.kind]} · {describeScheduleRecurrence(schedule)}
                  </div>
                </div>
                <span className="shrink-0 text-right text-[11px] text-[var(--pv-muted)]">
                  {schedule.nextRunAt ? formatDateTime(schedule.nextRunAt) : 'Pausada'}
                </span>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Link
        href="/email/rotinas"
        className="inline-flex items-center gap-1 text-xs font-medium text-[var(--pv-accent)] hover:underline xl:col-span-2"
      >
        Gerenciar agendamentos
        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Link>
    </div>
  )
}
