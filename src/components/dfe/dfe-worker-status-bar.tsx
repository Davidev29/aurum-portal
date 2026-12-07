'use client'

import * as React from 'react'
import {
  Activity,
  Bot,
  CheckCircle2,
  Clock,
  FileWarning,
  HardDriveDownload,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useDfeWorkerRunSweep, useDfeWorkerStatus } from '@/lib/dfe-queries'
import { timeAgo } from '@/lib/utils'
import type { DfeProgressEvent } from '@/lib/dfe-api'

interface DfeWorkerStatusBarProps {
  totalDocumentsCount?: number
  liveProgress?: DfeProgressEvent | null
  isSyncingAll?: boolean
}

export function DfeWorkerStatusBar({
  totalDocumentsCount = 0,
  liveProgress,
  isSyncingAll = false,
}: DfeWorkerStatusBarProps) {
  const { data: status } = useDfeWorkerStatus(true)
  const sweepMutation = useDfeWorkerRunSweep()

  const [nowTick, setNowTick] = React.useState(() => Date.now())
  React.useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const formatClock = (iso: string | null | undefined): string =>
    iso
      ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      : '—'

  const formatCountdown = (ms: number): string => {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000))
    const hours = Math.floor(totalSeconds / 3600)
    const minutes = Math.floor((totalSeconds % 3600) / 60)
    const seconds = totalSeconds % 60
    const mm = String(minutes).padStart(2, '0')
    const ss = String(seconds).padStart(2, '0')
    return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
  }

  const nextConsultationMs = status?.nextConsultationAt
    ? Date.parse(status.nextConsultationAt) - nowTick
    : NaN

  const handleRunSweep = async () => {
    const toastId = 'dfe-worker-sweep'
    toast.loading('Verificando integridade do acervo DF-e…', {
      id: toastId,
      description: 'Conferindo hashes SHA-256 dos XMLs no disco e pendências de ciência.',
    })
    try {
      const res = await sweepMutation.mutateAsync()
      const verified = res.verifiedXmlCount || totalDocumentsCount
      const repaired = res.repairedCount ?? 0
      toast.success('Integridade do acervo DF-e confirmada', {
        id: toastId,
        description:
          res.message ||
          `${verified} XML(s) íntegro(s) no disco · ${repaired} autorreparo(s) · Proteção anti-656 ativa.`,
        duration: 5500,
      })
    } catch (err) {
      toast.error('Falha na varredura do Worker Bot', {
        id: toastId,
        description: (err as Error)?.message ?? 'Tente novamente em instantes.',
      })
    }
  }

  const isRunning = isSyncingAll || sweepMutation.isPending || status?.state === 'running'
  const isThrottled = status?.state === 'throttled'
  const docTotal = status?.totalDocuments ?? totalDocumentsCount
  const cooldownCount = status?.companiesInCooldown ?? 0
  const pendingCiencia = status?.pendingCienciaCount ?? 0

  return (
    <div
      role="region"
      aria-label="Status do Worker Bot de Coleta e Integridade DF-e"
      className="mb-4 w-full min-w-0 overflow-hidden rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3.5 shadow-sm sm:px-4"
    >
      <div className="flex min-w-0 flex-col justify-between gap-3 lg:flex-row lg:items-center">
        {/* Coluna Esquerda: Identidade + Badges + Telemetria contida */}
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
            <Bot className="h-4.5 w-4.5" aria-hidden />
            <span
              className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--pv-panel)] ${
                isRunning
                  ? 'animate-pulse bg-[var(--pv-accent-solid)]'
                  : isThrottled
                    ? 'bg-[var(--pv-warning)]'
                    : 'bg-[var(--pv-success)]'
              }`}
              aria-hidden
            />
          </div>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
              <span className="text-xs font-bold tracking-tight text-[var(--pv-text)]">
                Worker Bot de Coleta &amp; Integridade DF-e
              </span>

              {isRunning ? (
                <Badge variant="info" className="gap-1">
                  <RefreshCw className="h-3 w-3 animate-spin" aria-hidden />
                  Sincronizando e salvando no disco
                </Badge>
              ) : isThrottled ? (
                <Badge variant="warning" className="gap-1">
                  <ShieldAlert className="h-3 w-3" aria-hidden />
                  Cooldown anti-656 SEFAZ ativo
                </Badge>
              ) : (
                <Badge variant="success" className="gap-1">
                  <CheckCircle2 className="h-3 w-3" aria-hidden />
                  Ativo em 2º plano
                </Badge>
              )}

              <Badge variant="secondary" className="gap-1">
                <ShieldCheck className="h-3 w-3 text-[var(--pv-success)]" aria-hidden />
                SHA-256 &amp; Anti-656 SEFAZ
              </Badge>
            </div>

            {liveProgress?.message && isRunning ? (
              <p className="min-w-0 break-words text-[11.5px] font-medium leading-snug text-[var(--pv-accent)]">
                {liveProgress.message}
              </p>
            ) : (
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-snug text-[var(--pv-muted)]">
                <span className="inline-flex items-center gap-1">
                  <HardDriveDownload
                    className="h-3 w-3 shrink-0 text-[var(--pv-accent)]"
                    aria-hidden
                  />
                  Acervo monitorado:{' '}
                  <strong className="pv-num font-semibold text-[var(--pv-text)]">{docTotal}</strong>{' '}
                  doc(s)
                </span>

                {status?.lastSweepAt ? (
                  <span className="inline-flex items-center gap-1 text-[var(--pv-faint)]">
                    <span aria-hidden>·</span>
                    Verificação SHA-256 {timeAgo(status.lastSweepAt)}
                  </span>
                ) : null}

                {status?.lastConsultationAt ? (
                  <span className="inline-flex items-center gap-1 text-[var(--pv-faint)]">
                    <span aria-hidden>·</span>
                    Última consulta SEFAZ {formatClock(status.lastConsultationAt)} (
                    {timeAgo(status.lastConsultationAt)})
                  </span>
                ) : null}

                {status?.nextConsultationAt &&
                Number.isFinite(nextConsultationMs) &&
                nextConsultationMs > 0 ? (
                  <span className="inline-flex items-center gap-1 font-medium text-[var(--pv-text)]">
                    <Clock className="h-3 w-3 shrink-0 text-[var(--pv-accent)]" aria-hidden />
                    Próxima janela em{' '}
                    <span className="pv-num font-mono font-semibold">
                      {formatCountdown(nextConsultationMs)}
                    </span>
                  </span>
                ) : null}

                {cooldownCount > 0 ? (
                  <span className="inline-flex items-center gap-1 font-medium text-[var(--pv-warning)]">
                    <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden />
                    {cooldownCount} CNPJ(s) em proteção anti-656
                  </span>
                ) : null}

                {pendingCiencia > 0 ? (
                  <span className="inline-flex items-center gap-1 font-medium text-[var(--pv-muted)]">
                    <FileWarning
                      className="h-3 w-3 shrink-0 text-[var(--pv-warning)]"
                      aria-hidden
                    />
                    {pendingCiencia} nota(s) pendente(s) de XML completo
                  </span>
                ) : null}
              </div>
            )}
          </div>
        </div>

        {/* Coluna Direita: Botão de Ação (sempre contido no card) */}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--pv-border-subtle)] pt-2.5 lg:border-t-0 lg:pt-0">
          <Button
            size="sm"
            variant="secondary"
            disabled={sweepMutation.isPending}
            onClick={handleRunSweep}
            className="w-full sm:w-auto"
          >
            <Activity
              className={sweepMutation.isPending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'}
              aria-hidden
            />
            Verificar integridade agora
          </Button>
        </div>
      </div>
    </div>
  )
}
