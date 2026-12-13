'use client'

import * as React from 'react'
import Link from 'next/link'
import { CalendarClock, Plus } from 'lucide-react'
import type { EmailSchedule } from '@shared/types'
import { errorMessage } from '@/lib/api'
import { useEmailSchedules } from '@/lib/email-campaign-queries'
import { useSettings } from '@/lib/queries'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Alert } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { ScheduleForm } from '@/components/email/schedule-form'
import { ScheduleList } from '@/components/email/schedule-list'

export default function EmailSchedulesPage() {
  const { data: settings, isLoading: settingsLoading } = useSettings()
  const moduleEnabled = settings?.emailModuleEnabled !== false
  const schedulesQ = useEmailSchedules({ enabled: moduleEnabled })
  const schedules = schedulesQ.data ?? []

  const [formOpen, setFormOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<EmailSchedule | null>(null)

  const openCreate = () => {
    setEditing(null)
    setFormOpen(true)
  }

  const openEdit = (schedule: EmailSchedule) => {
    setEditing(schedule)
    setFormOpen(true)
  }

  return (
    <AppShell>
      <PageHeader
        title="Rotinas"
        description="Agende comunicados e avisos de entrega recorrentes para o escritório."
        icon={<CalendarClock className="h-5 w-5" />}
        actions={
          <>
            <Link href="/email" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
              Voltar à caixa
            </Link>
            <Button size="sm" onClick={openCreate} disabled={!moduleEnabled}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Nova rotina
            </Button>
          </>
        }
      />

      {settingsLoading ? (
        <ScreenSkeleton variant="list" />
      ) : !moduleEnabled ? (
        <Alert variant="info" title="Módulo de e-mail desativado">
          Reative o módulo em Configurações de e-mail para gerenciar rotinas.
        </Alert>
      ) : (
        <div className="space-y-4">
          <Alert variant="info" title="Rotinas rodam com o app aberto">
            As rotinas rodam enquanto o app estiver aberto, inclusive minimizado na bandeja.
          </Alert>

          {schedulesQ.isLoading ? (
            <ScreenSkeleton variant="table" />
          ) : schedulesQ.isError ? (
            <Alert
              variant="danger"
              title="Não foi possível carregar as rotinas"
              action={
                <Button size="sm" variant="secondary" onClick={() => void schedulesQ.refetch()}>
                  Tentar de novo
                </Button>
              }
            >
              {errorMessage(schedulesQ.error)}
            </Alert>
          ) : !schedules.length ? (
            <EmptyState
              icon={<CalendarClock className="h-6 w-6" />}
              title="Nenhuma rotina agendada"
              description="Crie uma rotina para disparar comunicados ou avisos de entrega automaticamente."
              action={
                <Button onClick={openCreate}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Nova rotina
                </Button>
              }
            />
          ) : (
            <ScheduleList schedules={schedules} onEdit={openEdit} />
          )}
        </div>
      )}

      <ScheduleForm
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open)
          if (!open) setEditing(null)
        }}
        schedule={editing}
      />
    </AppShell>
  )
}
