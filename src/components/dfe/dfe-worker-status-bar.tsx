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
      className="mb-4 flex flex-col justify-between gap-3 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] px-4 py-3 shadow-sm lg:flex-row lg:items-center"
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
          <Bot className="h-5 w-5" />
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

          <p className="mt-1 text-xs text-[var(--pv-muted)]">
            {liveProgress?.message ? (
              <span className="font-semibold text-[var(--pv-accent)]">
                {liveProgress.message}
              </span>
            ) : (
              <>
                Monitorando integridade de XML/SHA-256 no disco, autorreparo de notas, ciência
                automática (210210) e janela de requisições SEFAZ.
                {status?.lastSweepAt ? ` · Última verificação: ${timeAgo(status.lastSweepAt)}` : ''}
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
          <Activity className={sweepMutation.isPending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          Verificar integridade agora
        </Button>
      </div>
    </div>
  )
}
