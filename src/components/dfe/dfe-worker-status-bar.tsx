'use client'

import * as React from 'react'
import {
  Activity,
  Bot,
  CheckCircle2,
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
    iso ? new Date(iso).toLocaleTimeString('pt-BR') : '—'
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
    const toastId = toast.loading(
      'Worker Bot DF-e: verificando integridade SHA-256 dos XMLs no disco e pendências de ciência...',
    )
    try {
      const res = await sweepMutation.mutateAsync()
      toast.success('Integridade do acervo DF-e verificada com sucesso', {
        id: toastId,
        description:
          res.message ||
          `${res.verifiedXmlCount || totalDocumentsCount} XML(s) íntegro(s) no disco · ${res.repairedCount} autorreparo(s) · Proteção anti-656 SEFAZ ativa.`,
      })
    } catch (err) {
      toast.error('Não foi possível concluir a varredura do Worker Bot', {
        id: toastId,
        description: (err as Error)?.message ?? 'Tente novamente em instantes.',
      })
    }
  }

  const isRunning = isSyncingAll || sweepMutation.isPending || status?.state === 'running'
  const isThrottled = status?.state === 'throttled'

  return (
    <div
      role="region"
      aria-label="Status do Worker Bot de Coleta e Integridade DF-e"
      className="mb-4 flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] px-4 py-2.5 shadow-sm lg:flex-row lg:items-center"
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
          <Bot className="h-4 w-4" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold tracking-tight text-[var(--pv-text)]">
              Worker Bot de Coleta &amp; Integridade DF-e
            </span>

            {isRunning ? (
              <Badge variant="info" className="gap-1">
                <RefreshCw className="h-3 w-3 animate-spin" />
                Sincronizando e salvando no disco
              </Badge>
            ) : isThrottled ? (
              <Badge variant="warning" className="gap-1">
                <ShieldAlert className="h-3 w-3" />
                Cooldown anti-656 SEFAZ ativo
              </Badge>
            ) : (
              <Badge variant="success" className="gap-1">
                <CheckCircle2 className="h-3 w-3" />
                Ativo em 2º plano
              </Badge>
            )}

            <Badge variant="secondary" className="gap-1">
              <ShieldCheck className="h-3 w-3 text-[var(--pv-success)]" />
              SHA-256 &amp; Anti-656 SEFAZ
            </Badge>
          </div>

          <p
            className="mt-0.5 truncate text-[11px] leading-snug text-[var(--pv-faint)]"
            title={
              liveProgress?.message ??
              'Integridade SHA-256, autorreparo de notas e coleta contínua com proteção anti-656 da SEFAZ.'
            }
          >
            {liveProgress?.message ? (
              <span className="font-medium text-[var(--pv-accent)]">{liveProgress.message}</span>
            ) : (
              <>
                Integridade SHA-256 e coleta contínua (anti-656).
                {status?.lastSweepAt ? ` Verificação ${timeAgo(status.lastSweepAt)}.` : ''}
                {status?.lastConsultationAt
                  ? ` Última consulta SEFAZ ${formatClock(status.lastConsultationAt)} (${timeAgo(status.lastConsultationAt)}).`
                  : ''}
                {status?.nextConsultationAt &&
                Number.isFinite(nextConsultationMs) &&
                nextConsultationMs > 0
                  ? ` Próxima em ${formatCountdown(nextConsultationMs)}.`
                  : ''}
                {(status?.companiesInCooldown ?? 0) > 0
                  ? ` ${status?.companiesInCooldown} CNPJ(s) em cooldown.`
                  : ''}
              </>
            )}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <div className="hidden items-center gap-1.5 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--pv-muted)] sm:flex">
          <HardDriveDownload className="h-3.5 w-3.5 text-[var(--pv-accent)]" />
          <span>
            Acervo monitorado:{' '}
            <strong className="font-semibold text-[var(--pv-text)]">
              {status?.totalDocuments ?? totalDocumentsCount}
            </strong>{' '}
            doc(s)
          </span>
        </div>

        <Button
          size="sm"
          variant="secondary"
          disabled={sweepMutation.isPending}
          onClick={handleRunSweep}
        >
          <Activity
            className={sweepMutation.isPending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'}
          />
          Verificar integridade agora
        </Button>
      </div>
    </div>
  )
}
