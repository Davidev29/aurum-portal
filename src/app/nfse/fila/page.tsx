'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { RotateCcw, Loader2, Receipt } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useNfseFila } from '@/lib/nfse-queries'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { useIsEmitter, useSearchParam } from '@/lib/hooks'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import { Alert } from '@/components/ui/alert'

export default function NfseFilaPage() {
  const clientId = useSearchParam('clientId') ?? ''
  const emitter = useIsEmitter()
  const { data, isLoading, isError, error, refetch } = useNfseFila()
  const [busyId, setBusyId] = React.useState<string | null>(null)

  const items = (data ?? []) as Array<{ id?: string; status?: string; attempts?: number }>

  const retry = async (id: string) => {
    setBusyId(id)
    try {
      await aurumBitPortal().nfse?.fila?.retry?.(id)
      toast.success('Reprocessamento solicitado.')
      void refetch()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  const cancel = async (id: string) => {
    setBusyId(id)
    try {
      await aurumBitPortal().nfse?.fila?.cancel?.(id)
      toast.success('Job cancelado.')
      void refetch()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  const content = (
    <>
      {!emitter ? (
        <PageHeader
          eyebrow="Módulo NFS-e"
          title="Fila de emissão"
          description="Uso de recursos (certificado, perfil, fila, tentativas). Sem valores ou documentos."
          icon={<Receipt className="h-5 w-5" />}
          actions={
            <Button variant="secondary" onClick={() => void refetch()}>
              <RotateCcw className="h-4 w-4" /> Atualizar
            </Button>
          }
        />
      ) : (
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">Fila e status de emissão</h3>
            <p className="text-xs text-[var(--pv-muted)]">
              Acompanhe jobs, tentativas e consultas de status em tempo real.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void refetch()}>
            <RotateCcw className="h-4 w-4" /> Atualizar
          </Button>
        </div>
      )}

      {isLoading ? (
        <ScreenSkeleton variant="table" />
      ) : isError ? (
        <div
          className="rounded-2xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] p-6 text-center"
          role="alert"
        >
          <p className="text-sm font-semibold">Não foi possível carregar a fila</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[var(--pv-muted)]">
            {errorMessage(error)}
          </p>
          <Button variant="secondary" className="mt-3" onClick={() => void refetch()}>
            <RotateCcw className="h-4 w-4" /> Tentar novamente
          </Button>
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Receipt className="h-5 w-5" />}
          title="Fila vazia"
          description="Nenhum job pendente."
        />
      ) : (
        <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow)]">
          <table className="w-full text-sm">
            <thead className="border-b border-[var(--pv-border)] text-left text-xs uppercase tracking-wide text-[var(--pv-muted)]">
              <tr>
                <th className="px-3 py-2">Job</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Tentativas</th>
                <th className="px-3 py-2 text-right">Ações</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it, idx) => {
                const id = it.id ?? String(idx)
                return (
                  <tr key={id} className="border-t border-[var(--pv-border)]">
                    <td className="px-3 py-2 font-mono text-xs">{id}</td>
                    <td className="px-3 py-2">
                      <Badge variant={it.status === 'falha' ? 'danger' : 'secondary'}>
                        {it.status ?? '—'}
                      </Badge>
                    </td>
                    <td className="px-3 py-2">{it.attempts ?? 0}</td>
                    <td className="px-3 py-2 text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void retry(id)}
                          disabled={busyId === id}
                        >
                          {busyId === id ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <RotateCcw className="h-4 w-4" />
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void cancel(id)}
                          disabled={busyId === id}
                        >
                          Cancelar
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <Alert variant="info" className="mt-4">
        Dashboard de recursos apenas; nenhum dado de tomador ou valor é exibido.
      </Alert>
    </>
  )

  if (emitter) {
    return (
      <EmitterPageFrame clientId={clientId} active="fila" isLoading={false}>
        {content}
      </EmitterPageFrame>
    )
  }

  return <AppShell>{content}</AppShell>
}
