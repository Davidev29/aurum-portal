'use client'

import * as React from 'react'
import { CalendarClock, Save } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailSchedule } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  SCHEDULE_KIND_LABELS,
  SCHEDULE_RECURRENCE_LABELS,
  WEEKDAYS,
  formatScheduleTime,
  useEmailScheduleCreate,
  useEmailScheduleUpdate,
  type EmailScheduleInput,
} from '@/lib/email-campaign-queries'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'

type ScheduleKind = EmailSchedule['kind']
type ScheduleRecurrence = EmailSchedule['recurrence']

const KIND_OPTIONS: ScheduleKind[] = ['broadcast', 'delivery_notice', 'delivery_documents']
const RECURRENCE_OPTIONS: ScheduleRecurrence[] = ['once', 'daily', 'weekly', 'monthly']

interface ScheduleErrors {
  name?: string
  runAt?: string
  weekdays?: string
  dayOfMonth?: string
}

export function ScheduleForm({
  open,
  onOpenChange,
  schedule,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  schedule: EmailSchedule | null
}) {
  const create = useEmailScheduleCreate()
  const update = useEmailScheduleUpdate()

  const [name, setName] = React.useState('')
  const [kind, setKind] = React.useState<ScheduleKind>('broadcast')
  const [recurrence, setRecurrence] = React.useState<ScheduleRecurrence>('daily')
  const [runAt, setRunAt] = React.useState('09:00')
  const [weekdays, setWeekdays] = React.useState<number[]>([])
  const [dayOfMonth, setDayOfMonth] = React.useState('1')
  const [errors, setErrors] = React.useState<ScheduleErrors>({})

  React.useEffect(() => {
    if (!open) return
    if (schedule) {
      setName(schedule.name)
      setKind(schedule.kind)
      setRecurrence(schedule.recurrence)
      setRunAt(formatScheduleTime(schedule.runAt))
      setWeekdays(schedule.weekdays ?? [])
      setDayOfMonth(schedule.dayOfMonth ? String(schedule.dayOfMonth) : '1')
    } else {
      setName('')
      setKind('broadcast')
      setRecurrence('daily')
      setRunAt('09:00')
      setWeekdays([])
      setDayOfMonth('1')
    }
    setErrors({})
    // Inicializa apenas na abertura: refetch da lista não pode sobrescrever o formulário.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const busy = create.isPending || update.isPending

  const toggleWeekday = (value: number) => {
    setWeekdays((current) =>
      current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value].sort((a, b) => a - b),
    )
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const nextErrors: ScheduleErrors = {}
    if (!name.trim()) nextErrors.name = 'Informe o nome da rotina.'
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(runAt)) nextErrors.runAt = 'Use um horário HH:MM.'
    if (recurrence === 'weekly' && weekdays.length === 0)
      nextErrors.weekdays = 'Escolha ao menos um dia da semana.'
    const day = Number(dayOfMonth)
    if (recurrence === 'monthly' && (!Number.isInteger(day) || day < 1 || day > 31)) {
      nextErrors.dayOfMonth = 'Dia entre 1 e 31.'
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return

    const payload: EmailScheduleInput = {
      name: name.trim(),
      kind,
      recurrence,
      runAt,
      weekdays: recurrence === 'weekly' ? weekdays : null,
      dayOfMonth: recurrence === 'monthly' ? day : null,
    }
    const callbacks = {
      onSuccess: () => {
        toast.success(schedule ? 'Rotina atualizada.' : 'Rotina criada.')
        onOpenChange(false)
      },
      onError: (error: unknown) => toast.error(errorMessage(error)),
    }
    if (schedule) update.mutate({ id: schedule.id, ...payload }, callbacks)
    else create.mutate(payload, callbacks)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{schedule ? 'Editar rotina' : 'Nova rotina'}</DialogTitle>
          <DialogDescription>
            A rotina dispara o tipo escolhido no horário configurado, enquanto o aplicativo estiver
            aberto.
          </DialogDescription>
        </DialogHeader>

        <form className="grid gap-4" onSubmit={submit} noValidate>
          <Field label="Nome" required error={errors.name}>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={120}
              placeholder="Ex.: Aviso semanal de entregas"
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Tipo">
              <Select
                value={kind}
                onChange={(event) => setKind(event.target.value as ScheduleKind)}
              >
                {KIND_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {SCHEDULE_KIND_LABELS[option]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Recorrência">
              <Select
                value={recurrence}
                onChange={(event) => setRecurrence(event.target.value as ScheduleRecurrence)}
              >
                {RECURRENCE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {SCHEDULE_RECURRENCE_LABELS[option]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <Field
            label="Horário"
            required
            error={errors.runAt}
            hint="No fuso do sistema, no formato HH:MM."
          >
            <Input
              type="time"
              value={runAt}
              onChange={(event) => setRunAt(event.target.value)}
              className="w-40"
            />
          </Field>

          {recurrence === 'weekly' ? (
            <Field label="Dias da semana" required error={errors.weekdays}>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Dias da semana">
                {WEEKDAYS.map((day) => {
                  const active = weekdays.includes(day.value)
                  return (
                    <button
                      key={day.value}
                      type="button"
                      aria-pressed={active}
                      aria-label={day.long}
                      onClick={() => toggleWeekday(day.value)}
                      className={cn(
                        'h-9 min-w-11 rounded-[var(--pv-radius-control)] border px-2 text-xs font-semibold transition-colors',
                        active
                          ? 'border-[var(--pv-accent-solid)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                          : 'border-[var(--pv-border-strong)] bg-[var(--pv-panel)] text-[var(--pv-muted)] hover:border-[var(--pv-accent)] hover:text-[var(--pv-text)]',
                      )}
                    >
                      {day.short}
                    </button>
                  )
                })}
              </div>
            </Field>
          ) : null}

          {recurrence === 'monthly' ? (
            <Field label="Dia do mês" required error={errors.dayOfMonth}>
              <Input
                type="number"
                min={1}
                max={31}
                value={dayOfMonth}
                onChange={(event) => setDayOfMonth(event.target.value)}
                className="w-28"
              />
            </Field>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={busy}>
              {schedule ? (
                <Save className="h-4 w-4" aria-hidden="true" />
              ) : (
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
              )}
              {busy ? 'Salvando…' : 'Salvar rotina'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
