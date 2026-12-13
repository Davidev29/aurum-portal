'use client'

import * as React from 'react'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { errorMessage } from '@/lib/api'
import { useEmailSyncRun, useEmailSyncStatus } from '@/lib/email-queries'
import { formatDateTime } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

/** Indicador do worker de sincronização + ação "Sincronizar agora". */
export function SyncIndicator({ enabled }: { enabled: boolean }) {
  const status = useEmailSyncStatus({ enabled, refetchInterval: 30_000 })
  const run = useEmailSyncRun()
  const data = status.data
  const running = Boolean(data?.running) || run.isPending

  const badge = status.isError
    ? { variant: 'secondary' as const, label: 'Status indisponível' }
    : running
      ? { variant: 'info' as const, label: 'Sincronizando…' }
      : data?.lastError
        ? { variant: 'warning' as const, label: 'Última sincronização com erro' }
        : { variant: 'success' as const, label: 'Sincronização em dia' }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge
        variant={badge.variant}
        title={status.isError ? errorMessage(status.error) : (data?.lastError ?? undefined)}
      >
        <RefreshCw className={running ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} aria-hidden="true" />
        {badge.label}
      </Badge>
      {data?.lastRunAt ? (
        <span className="text-[11px] text-[var(--pv-faint)]">
          Última: {formatDateTime(data.lastRunAt)}
        </span>
      ) : null}
      {data?.pendingOutbox ? (
        <span className="text-[11px] text-[var(--pv-faint)]">
          {data.pendingOutbox} envio(s) pendente(s)
        </span>
      ) : null}
      <Button
        variant="secondary"
        size="sm"
        disabled={!enabled || running}
        onClick={() =>
          run.mutate(undefined, {
            onSuccess: (result) => {
              const summary = `${result.accounts} conta(s) sincronizada(s), ${result.stored} mensagem(ns) armazenada(s).`
              if (result.errors > 0) {
                toast.warning(summary, {
                  description: `${result.errors} conta(s) apresentaram erro na sincronização.`,
                })
              } else {
                toast.success(summary)
              }
            },
            onError: (error) => toast.error(errorMessage(error)),
          })
        }
      >
        <RefreshCw className="h-4 w-4" aria-hidden="true" />
        Sincronizar agora
      </Button>
    </div>
  )
}
