'use client'

import * as React from 'react'
import { Check, FolderTree, Loader2, Sparkles } from 'lucide-react'
import type { ClientFoldersProgressEvent } from '@shared/client-folders'
import { Progress } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'

export interface SeedingStep {
  clientName: string
  clientFolder: string | null
  foldersCreated: number
}

/**
 * Painel animado do fluxo de semeadura. Cada cliente processado entra com
 * `pv-anim-slide-up`; a barra avança conforme os eventos do Main e o último
 * cliente recebe o check com pop quando a etapa termina.
 */
export function FoldersSeedingPanel({
  progress,
  steps,
  settled,
}: {
  progress: ClientFoldersProgressEvent | null
  steps: SeedingStep[]
  settled: boolean
}) {
  const total = progress?.total ?? 0
  const current = progress?.current ?? 0
  const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : settled ? 100 : 0
  const done = settled || progress?.phase === 'done'
  const failed = progress?.phase === 'error'

  return (
    <section
      aria-label="Andamento da criação das pastas"
      aria-live="polite"
      className="pv-anim-slide-up overflow-hidden rounded-[var(--pv-radius)] border border-brand-300 bg-[var(--pv-panel)] shadow-[var(--pv-shadow)]"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-[var(--pv-border)] p-4">
        <span
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--pv-radius)] ${
            failed
              ? 'bg-[var(--pv-danger-soft)] text-[var(--pv-danger)]'
              : done
                ? 'pv-anim-check-pop bg-[var(--pv-success-soft)] text-[var(--pv-success)]'
                : 'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
          }`}
        >
          {failed ? (
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          ) : done ? (
            <Check className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-bold">
            <FolderTree className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden="true" />
            {failed
              ? 'Não foi possível concluir a estrutura'
              : done
                ? 'Arquitetura de pastas pronta'
                : 'Criando a arquitetura de pastas…'}
          </p>
          <p className="mt-0.5 text-xs text-[var(--pv-muted)]">
            {progress?.message ??
              (total > 0
                ? `${current} de ${total} cliente(s) processado(s) • ${progress?.created ?? 0} pasta(s) criada(s)`
                : 'Lendo clientes cadastrados…')}
          </p>
        </div>
        <Badge variant={failed ? 'danger' : done ? 'success' : 'secondary'}>
          {failed ? 'Falhou' : done ? 'Concluído' : `${pct}%`}
        </Badge>
      </div>

      <div className="space-y-3 p-4">
        <Progress value={pct} />
        <div className="pv-stagger grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {steps.map((step, index) => (
            <div
              key={`${step.clientFolder ?? step.clientName}-${index}`}
              className="pv-anim-slide-up flex items-center gap-2 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2"
            >
              <Check className="h-3.5 w-3.5 shrink-0 text-[var(--pv-success)]" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium">{step.clientName}</span>
                <span className="block truncate font-mono text-[10px] text-[var(--pv-muted)]">
                  {step.clientFolder}
                </span>
              </span>
              <span className="shrink-0 text-[10px] text-[var(--pv-muted)]">
                +{step.foldersCreated}
              </span>
            </div>
          ))}
        </div>
        {steps.length === 0 && !done ? (
          <p className="py-2 text-center text-xs text-[var(--pv-muted)]">
            Preparando a primeira pasta…
          </p>
        ) : null}
      </div>
    </section>
  )
}
