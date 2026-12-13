'use client'

import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AurumBitPortalApi } from '@shared/contracts'
import type { EmailBroadcast, EmailSchedule } from '@shared/types'
import { aurumBitPortal } from './api'
import { emailKeys } from './email-queries'

type EmailApi = AurumBitPortalApi['email']

/** Tipos de entrada derivados do contrato (sem reimportar os schemas Zod). */
export type EmailBroadcastInput = Parameters<EmailApi['broadcasts']['create']>[0]
export type EmailBroadcastChannel = EmailBroadcast['channel']
export type EmailBroadcastPreview = Awaited<ReturnType<EmailApi['broadcasts']['previewAudience']>>
export type EmailScheduleInput = Parameters<EmailApi['schedules']['create']>[0]
export type EmailScheduleUpdateInput = Parameters<EmailApi['schedules']['update']>[0]

/**
 * Chaves hierárquicas de comunicados e rotinas. Tudo vive sob `['email']`
 * (eventos do Main invalidam a árvore inteira) e, dentro dela, sob
 * `['email', 'campaigns']` para que cada tela refine o prefixo que lhe interessa.
 */
export const campaignKeys = {
  all: ['email', 'campaigns'] as const,
  broadcasts: {
    root: ['email', 'campaigns', 'broadcasts'] as const,
    list: ['email', 'campaigns', 'broadcasts', 'list'] as const,
    progress: (id: string) => ['email', 'campaigns', 'broadcasts', 'progress', id] as const,
  },
  schedules: {
    root: ['email', 'campaigns', 'schedules'] as const,
    list: ['email', 'campaigns', 'schedules', 'list'] as const,
  },
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function useEmailBroadcasts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: campaignKeys.broadcasts.list,
    queryFn: () => aurumBitPortal().email.broadcasts.list(),
    enabled: options?.enabled ?? true,
  })
}

export function useEmailBroadcastProgress(
  id: string | null,
  options?: { enabled?: boolean; refetchInterval?: number | false },
) {
  return useQuery({
    queryKey: campaignKeys.broadcasts.progress(id ?? ''),
    queryFn: () => aurumBitPortal().email.broadcasts.progress(id as string),
    enabled: Boolean(id) && (options?.enabled ?? true),
    refetchInterval: options?.refetchInterval ?? false,
    // Diferente das listas: nunca mostrar o progresso do comunicado anterior
    // enquanto o novo é buscado (o global usa keepPreviousData).
    placeholderData: () => undefined,
  })
}

export function useEmailSchedules(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: campaignKeys.schedules.list,
    queryFn: () => aurumBitPortal().email.schedules.list(),
    enabled: options?.enabled ?? true,
  })
}

// ---------------------------------------------------------------------------
// Invalidação
// ---------------------------------------------------------------------------

export function useCampaignInvalidate() {
  const queryClient = useQueryClient()
  return React.useMemo(
    () => ({
      all: () => queryClient.invalidateQueries({ queryKey: campaignKeys.all }),
      broadcastList: () =>
        queryClient.invalidateQueries({ queryKey: campaignKeys.broadcasts.list }),
      broadcastProgress: (id: string) =>
        queryClient.invalidateQueries({ queryKey: campaignKeys.broadcasts.progress(id) }),
      broadcasts: () => queryClient.invalidateQueries({ queryKey: campaignKeys.broadcasts.root }),
      scheduleList: () => queryClient.invalidateQueries({ queryKey: campaignKeys.schedules.list }),
      schedules: () => queryClient.invalidateQueries({ queryKey: campaignKeys.schedules.root }),
      // Envios de comunicado passam pela outbox; manter a fila e o indicador
      // de sincronização frescos evita números defasados na aba Fila.
      outbox: () => queryClient.invalidateQueries({ queryKey: emailKeys.outboxRoot }),
      syncStatus: () => queryClient.invalidateQueries({ queryKey: emailKeys.syncStatus }),
    }),
    [queryClient],
  )
}

// ---------------------------------------------------------------------------
// Comunicados
// ---------------------------------------------------------------------------

/** Prévia do público é uma leitura pontual disparada pelo botão do composer. */
export function useEmailBroadcastPreview() {
  return useMutation({
    mutationFn: (channel: EmailBroadcastChannel) =>
      aurumBitPortal().email.broadcasts.previewAudience({ channel }),
  })
}

export function useEmailBroadcastCreate() {
  const invalidate = useCampaignInvalidate()
  return useMutation({
    mutationFn: (input: EmailBroadcastInput) => aurumBitPortal().email.broadcasts.create(input),
    onSuccess: () => {
      void invalidate.broadcastList()
    },
  })
}

function useEmailBroadcastAction(action: (id: string) => Promise<EmailBroadcast>) {
  const invalidate = useCampaignInvalidate()
  return useMutation({
    mutationFn: action,
    onSuccess: (broadcast) => {
      void invalidate.broadcastList()
      void invalidate.broadcastProgress(broadcast.id)
    },
  })
}

export function useEmailBroadcastApprove() {
  return useEmailBroadcastAction((id) => aurumBitPortal().email.broadcasts.approve(id))
}

export function useEmailBroadcastStart() {
  return useEmailBroadcastAction((id) => aurumBitPortal().email.broadcasts.start(id))
}

export function useEmailBroadcastPause() {
  return useEmailBroadcastAction((id) => aurumBitPortal().email.broadcasts.pause(id))
}

export function useEmailBroadcastCancel() {
  return useEmailBroadcastAction((id) => aurumBitPortal().email.broadcasts.cancel(id))
}

export function useEmailBroadcastRunBatch() {
  const queryClient = useQueryClient()
  const invalidate = useCampaignInvalidate()
  return useMutation({
    mutationFn: (id: string) => aurumBitPortal().email.broadcasts.runBatch(id),
    onSuccess: (progress, id) => {
      // O lote devolve o progresso atualizado: grava direto no cache para a
      // barra reagir na hora, sem esperar o refetch da lista.
      queryClient.setQueryData(campaignKeys.broadcasts.progress(id), progress)
      void invalidate.broadcastList()
      void invalidate.outbox()
      void invalidate.syncStatus()
    },
  })
}

// ---------------------------------------------------------------------------
// Rotinas
// ---------------------------------------------------------------------------

export function useEmailScheduleCreate() {
  const invalidate = useCampaignInvalidate()
  return useMutation({
    mutationFn: (input: EmailScheduleInput) => aurumBitPortal().email.schedules.create(input),
    onSuccess: () => {
      void invalidate.scheduleList()
    },
  })
}

export function useEmailScheduleUpdate() {
  const invalidate = useCampaignInvalidate()
  return useMutation({
    mutationFn: (input: EmailScheduleUpdateInput) => aurumBitPortal().email.schedules.update(input),
    onSuccess: () => {
      void invalidate.scheduleList()
    },
  })
}

export function useEmailScheduleToggle() {
  const invalidate = useCampaignInvalidate()
  return useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) =>
      aurumBitPortal().email.schedules.toggle(input),
    onSuccess: () => {
      void invalidate.scheduleList()
    },
  })
}

export function useEmailScheduleRemove() {
  const invalidate = useCampaignInvalidate()
  return useMutation({
    mutationFn: (id: string) => aurumBitPortal().email.schedules.remove(id),
    onSuccess: () => {
      void invalidate.scheduleList()
    },
  })
}

export function useEmailScheduleRunNow() {
  const invalidate = useCampaignInvalidate()
  return useMutation({
    mutationFn: (id: string) => aurumBitPortal().email.schedules.runNow(id),
    onSuccess: () => {
      void invalidate.scheduleList()
      // A rotina pode gerar um comunicado: a lista de comunicados também muda.
      void invalidate.broadcastList()
    },
  })
}

// ---------------------------------------------------------------------------
// Helpers puros de apresentação
// ---------------------------------------------------------------------------

export const BROADCAST_CHANNEL_LABELS: Record<EmailBroadcastChannel, string> = {
  email: 'E-mail',
  whatsapp: 'WhatsApp',
  both: 'E-mail + WhatsApp',
}

export const BROADCAST_STATUS_LABELS: Record<EmailBroadcast['status'], string> = {
  draft: 'Rascunho',
  pending_approval: 'Aguardando aprovação',
  scheduled: 'Agendado',
  running: 'Em execução',
  paused: 'Pausado',
  completed: 'Concluído',
  cancelled: 'Cancelado',
}

export const SCHEDULE_KIND_LABELS: Record<EmailSchedule['kind'], string> = {
  broadcast: 'Comunicado',
  delivery_notice: 'Aviso de entrega',
  delivery_documents: 'Documentos de entrega',
}

export const SCHEDULE_RECURRENCE_LABELS: Record<EmailSchedule['recurrence'], string> = {
  once: 'Uma vez',
  daily: 'Diária',
  weekly: 'Semanal',
  monthly: 'Mensal',
}

/**
 * Dias da semana no contrato: 1..7. Seguimos o padrão ISO 8601
 * (1 = segunda … 7 = domingo), coerente com o `weekday` do agendador.
 */
export const WEEKDAYS: Array<{ value: number; short: string; long: string }> = [
  { value: 1, short: 'Seg', long: 'Segunda-feira' },
  { value: 2, short: 'Ter', long: 'Terça-feira' },
  { value: 3, short: 'Qua', long: 'Quarta-feira' },
  { value: 4, short: 'Qui', long: 'Quinta-feira' },
  { value: 5, short: 'Sex', long: 'Sexta-feira' },
  { value: 6, short: 'Sáb', long: 'Sábado' },
  { value: 7, short: 'Dom', long: 'Domingo' },
]

export function weekdayLabel(value: number, long = false): string {
  const day = WEEKDAYS.find((item) => item.value === value)
  if (!day) return String(value)
  return long ? day.long : day.short
}

/** `runAt` chega como HH:MM no contrato; aceita também ISO por robustez. */
export function formatScheduleTime(value: string): string {
  const match = /^(\d{2}):(\d{2})/.exec(value)
  if (match?.[1] && match[2]) return `${match[1]}:${match[2]}`
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

export function describeScheduleRecurrence(
  schedule: Pick<EmailSchedule, 'recurrence' | 'runAt' | 'weekdays' | 'dayOfMonth'>,
): string {
  const time = formatScheduleTime(schedule.runAt)
  switch (schedule.recurrence) {
    case 'once':
      return `Uma vez · ${time}`
    case 'daily':
      return `Diária · ${time}`
    case 'weekly': {
      const days = (schedule.weekdays ?? [])
        .map((day) => weekdayLabel(day))
        .filter(Boolean)
        .join(', ')
      return days ? `Semanal · ${days} · ${time}` : `Semanal · ${time}`
    }
    case 'monthly':
      return schedule.dayOfMonth
        ? `Mensal · dia ${schedule.dayOfMonth} · ${time}`
        : `Mensal · ${time}`
    default:
      return time
  }
}
