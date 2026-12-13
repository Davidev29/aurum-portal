'use client'

import * as React from 'react'
import { Activity, Layers } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailBroadcast } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  BROADCAST_CHANNEL_LABELS,
  useEmailBroadcastProgress,
  useEmailBroadcastRunBatch,
} from '@/lib/email-campaign-queries'
import { cn, formatDateTime } from '@/lib/utils'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Progress } from '@/components/ui/select'
import { BroadcastStatusBadge } from './broadcast-list'

function Counter({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2">
      <div className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-[var(--pv-faint)]">
        {label}
      </div>
      <div className={cn('pv-num mt-0.5 text-lg font-semibold leading-none tabular-nums', tone)}>
        {value}
      </div>
    </div>
  )
}

export function BroadcastProgressPanel({ broadcast }: { broadcast: EmailBroadcast | null }) {
  const running = broadcast?.status === 'running'
  const progressQ = useEmailBroadcastProgress(broadcast?.id ?? null, {
    refetchInterval: running ? 5_000 : false,
  })
  const runBatch = useEmailBroadcastRunBatch()

  if (!broadcast) {
    return (
      <Card className="p-5">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-[var(--pv-muted)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold">Progresso</h2>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-[var(--pv-muted)]">
          Selecione um comunicado na lista para acompanhar o envio e processar os próximos lotes.
        </p>
      </Card>
    )
  }

  const progress = progressQ.data
  const processed = progress ? progress.total - progress.pending : 0
  const percent = progress && progress.total > 0 ? (processed / progress.total) * 100 : 0
  const canRunBatch = broadcast.status === 'running' && (progress?.pending ?? 0) > 0

  const handleRunBatch = () => {
    runBatch.mutate(broadcast.id, {
      onSuccess: (result) =>
        toast.success('Lote processado.', {
          description: `${result.pending} destinatário(s) pendente(s).`,
        }),
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold" title={broadcast.title}>
            {broadcast.title}
          </h2>
          <p className="mt-0.5 text-[11px] text-[var(--pv-faint)]">
            {BROADCAST_CHANNEL_LABELS[broadcast.channel]} · criado em{' '}
            {formatDateTime(broadcast.createdAt)}
          </p>
        </div>
        <BroadcastStatusBadge status={broadcast.status} />
      </div>

      {broadcast.scheduledAt ? (
        <p className="mt-2 text-[11px] text-[var(--pv-muted)]">
          Agendado para {formatDateTime(broadcast.scheduledAt)}
        </p>
      ) : null}

      {progressQ.isError ? (
        <Alert
          variant="danger"
          title="Não foi possível carregar o progresso"
          className="mt-4"
          action={
            <Button size="sm" variant="secondary" onClick={() => void progressQ.refetch()}>
              Tentar de novo
            </Button>
          }
        >
          {errorMessage(progressQ.error)}
        </Alert>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--pv-muted)]">
            <span>
              {progress ? `${processed} de ${progress.total} processados` : 'Carregando…'}
            </span>
            <span className="tabular-nums">{Math.round(percent)}%</span>
          </div>
          <Progress value={percent} />

          {progressQ.isLoading || !progress ? (
            <div className="grid grid-cols-2 gap-2" aria-hidden="true">
              {Array.from({ length: 4 }).map((_, index) => (
                <div
                  key={index}
                  className="pv-skeleton h-[52px] rounded-[var(--pv-radius-control)]"
                />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Counter label="Pendentes" value={progress.pending} />
              <Counter label="Enviados" value={progress.sent} tone="text-[var(--pv-success)]" />
              <Counter label="Falhas" value={progress.failed} tone="text-[var(--pv-danger)]" />
              <Counter label="Pulados" value={progress.skipped} />
            </div>
          )}

          <Button
            className="w-full"
            size="sm"
            onClick={handleRunBatch}
            disabled={!canRunBatch || runBatch.isPending}
            title={
              canRunBatch
                ? 'Processa o próximo lote de destinatários'
                : 'O comunicado precisa estar em execução e ter pendentes'
            }
          >
            <Layers className="h-4 w-4" aria-hidden="true" />
            {runBatch.isPending ? 'Processando…' : 'Processar próximo lote'}
          </Button>
        </div>
      )}

      {broadcast.channel !== 'email' ? (
        <Alert variant="info" className="mt-4">
          Destinatários de WhatsApp ficam como pulados até o canal oficial estar disponível.
        </Alert>
      ) : null}

      {broadcast.finishedAt ? (
        <p className="mt-3 text-[11px] text-[var(--pv-faint)]">
          Encerrado em {formatDateTime(broadcast.finishedAt)}
        </p>
      ) : null}
    </Card>
  )
}
