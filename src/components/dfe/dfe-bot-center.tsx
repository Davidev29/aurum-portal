'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  Activity,
  CheckCircle2,
  Clock,
  FileWarning,
  HardDriveDownload,
  Receipt,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useDfeRealtimeBridge, useDfeWorkerStatus } from '@/lib/dfe-queries'
import { useDfeSyncStore } from '@/lib/dfe-sync-store'
import { cn, timeAgo } from '@/lib/utils'
import { DFE_BOT_MOODS, DFE_BOT_MOOD_LABEL, DfeBotFace, type DfeBotMood } from './dfe-bot-face'
import { DfeSyncProgressPanel } from './dfe-sync-progress-panel'
import {
  formatWorkerClock,
  formatWorkerCountdown,
  useDfeSweepAction,
  useSecondTick,
} from './dfe-worker-shared'

/** Respeita prefers-reduced-motion: sem troca de humor nem animações extras. */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false)
  React.useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => setReduced(media.matches)
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])
  return reduced
}

function TelemetryRow({
  icon: Icon,
  label,
  value,
  tone = 'text-[var(--pv-accent)]',
  title,
}: {
  icon: LucideIcon
  label: string
  value: React.ReactNode
  tone?: string
  title?: string
}) {
  return (
    <div
      title={title}
      className="flex items-center justify-between gap-3 rounded-[7px] px-2 py-[6.5px] transition-colors hover:bg-[var(--pv-panel-2)]"
    >
      <span className="inline-flex min-w-0 items-center gap-2 text-[11.5px] font-medium text-[var(--pv-muted)]">
        <Icon className={cn('h-3.5 w-3.5 shrink-0', tone)} aria-hidden />
        <span className="truncate">{label}</span>
      </span>
      <span className="pv-num max-w-[62%] shrink-0 truncate text-right text-[11.5px] font-semibold text-[var(--pv-text)]">
        {value}
      </span>
    </div>
  )
}

/**
 * Bot DF-e no header: rosto animado (humores alternando quando ocioso) e
 * popup com o status da busca em segundo plano. O bot vive aqui, no topo,
 * e não mais dentro da barra do worker na Central de notas.
 */
export function DfeBotCenter() {
  const { data: status, isError } = useDfeWorkerStatus(true)
  const { sweepMutation, handleRunSweep } = useDfeSweepAction(status?.totalDocuments ?? 0)
  const [open, setOpen] = React.useState(false)
  const nowTick = useSecondTick(open)
  const reducedMotion = usePrefersReducedMotion()

  // Pipeline de sincronização movido da Central para o Bot: o painel vive
  // aqui e a sincronização (disparada na Central) continua alimentando o
  // mesmo store mesmo se o usuário navegar para outra tela.
  const syncVisible = useDfeSyncStore((s) => s.visible || s.running)
  const syncRunning = useDfeSyncStore((s) => s.running)
  const syncItems = useDfeSyncStore((s) => s.items)
  const syncTotals = useDfeSyncStore((s) => s.totals)
  const syncMessage = useDfeSyncStore((s) => s.message)
  const syncStartSeq = useDfeSyncStore((s) => s.startSeq)
  const dismissSync = useDfeSyncStore((s) => s.dismiss)
  // Progresso de qualquer sweep/coleta (manual ou Worker) alimenta o painel.
  useDfeRealtimeBridge((ev) => useDfeSyncStore.getState().applyProgress(ev))
  React.useEffect(() => {
    if (syncStartSeq > 0) setOpen(true)
  }, [syncStartSeq])

  // Humor ocioso alterna entre trabalhando → cansado → animado → curioso.
  const [cycleIndex, setCycleIndex] = React.useState(0)
  React.useEffect(() => {
    if (reducedMotion) return
    const timer = window.setInterval(
      () => setCycleIndex((index) => (index + 1) % DFE_BOT_MOODS.length),
      6000,
    )
    return () => window.clearInterval(timer)
  }, [reducedMotion])

  // Celebração curta depois de uma varredura bem-sucedida.
  const [celebrate, setCelebrate] = React.useState(false)
  React.useEffect(() => {
    if (!sweepMutation.isSuccess) return
    setCelebrate(true)
    const timer = window.setTimeout(() => setCelebrate(false), 4500)
    return () => window.clearTimeout(timer)
  }, [sweepMutation.isSuccess, sweepMutation.data])

  const isRunning = status?.state === 'running' || sweepMutation.isPending || syncRunning
  const isThrottled = status?.state === 'throttled'
  const docTotal = status?.totalDocuments ?? 0
  const cooldownCount = status?.companiesInCooldown ?? 0
  const pendingCiencia = status?.pendingCienciaCount ?? 0
  const nextConsultationMs = status?.nextConsultationAt
    ? Date.parse(status.nextConsultationAt) - nowTick
    : NaN

  const triggerMood: DfeBotMood = isRunning
    ? 'working'
    : isThrottled
      ? 'tired'
      : reducedMotion
        ? 'curious'
        : (DFE_BOT_MOODS[cycleIndex] ?? 'curious')

  const panelMood: DfeBotMood = isRunning
    ? 'working'
    : isThrottled
      ? 'tired'
      : celebrate
        ? 'excited'
        : 'curious'

  const stateBadge = isError ? (
    <Badge variant="secondary" className="gap-1">
      Status indisponível
    </Badge>
  ) : isRunning ? (
    <Badge variant="info" className="gap-1">
      <RefreshCw className="h-3 w-3 animate-spin" aria-hidden />
      Sincronizando e salvando
    </Badge>
  ) : isThrottled ? (
    <Badge variant="warning" className="gap-1">
      <ShieldAlert className="h-3 w-3" aria-hidden />
      Cooldown anti-656
    </Badge>
  ) : (
    <Badge variant="success" className="gap-1">
      <CheckCircle2 className="h-3 w-3" aria-hidden />
      Ativo em 2º plano
    </Badge>
  )

  const dotClass = isError
    ? 'bg-[var(--pv-danger)]'
    : isRunning
      ? 'animate-pulse bg-[var(--pv-accent-solid)]'
      : isThrottled
        ? 'bg-[var(--pv-warning)]'
        : 'bg-[var(--pv-success)]'

  const saida = status?.saidaCoverage
  // "Solicitadas" também é trabalho em andamento: antes a linha sumia
  // justamente quando tudo estava aguardando a SEFAZ.
  const hasSaidaIssues = Boolean(
    saida && (saida.pendentes > 0 || saida.solicitados > 0 || saida.erros > 0),
  )
  const nfseRound = status?.lastSweepResult?.nfseCollection
  const sweepDetails = (status?.lastSweepPerCnpj ?? []).filter(
    (item) => item.severity !== 'info' || item.outcome === 'sem-saidas-no-periodo',
  ).length

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Bot DF-e: status da busca em segundo plano"
          title="Bot DF-e — busca em segundo plano"
          className="pv-icon-btn group relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel-2)] text-[var(--pv-accent)] transition-colors hover:border-[var(--pv-accent-soft-border)] hover:bg-[var(--pv-accent-soft)] data-[state=open]:border-[var(--pv-accent-soft-border)] data-[state=open]:bg-[var(--pv-accent-soft)] focus-visible:ring-2 focus-visible:ring-brand-600/30"
        >
          <DfeBotFace mood={triggerMood} className="h-[22px] w-[22px]" />
          <span
            className={cn(
              'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--pv-panel)]',
              dotClass,
            )}
            aria-hidden
          />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        sideOffset={10}
        aria-label="Status do Bot DF-e"
        className="pv-scroll z-[var(--pv-z-floating)] max-h-[min(82vh,720px)] w-[min(410px,calc(100vw-20px))] overflow-y-auto overscroll-contain p-0 shadow-[var(--pv-shadow-float)]"
      >
        <div className="relative overflow-hidden">
          {/* halo lavanda atrás da identidade do Bot */}
          <div
            aria-hidden
            className="pointer-events-none absolute -top-24 left-1/2 h-44 w-[320px] -translate-x-1/2 rounded-full bg-[var(--pv-accent-soft)] blur-3xl"
          />

          <div className="relative px-4 pb-3 pt-4">
            <div className="flex items-start gap-3">
              <span className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)] shadow-[var(--pv-shadow-sm)]">
                <DfeBotFace
                  mood={panelMood}
                  className="h-7 w-7"
                  title={`Bot DF-e ${DFE_BOT_MOOD_LABEL[panelMood]}`}
                />
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-bold tracking-tight text-[var(--pv-text)]">
                    Bot DF-e
                  </span>
                  {stateBadge}
                </div>
                <p className="mt-1 text-[11px] leading-snug text-[var(--pv-muted)]">
                  Coleta &amp; integridade de documentos fiscais em segundo plano
                </p>
              </div>
            </div>
          </div>

          {syncVisible ? (
            <div className="relative border-t border-[var(--pv-border-subtle)] p-2.5">
              <DfeSyncProgressPanel
                dense
                visible
                isRunning={syncRunning}
                items={syncItems}
                totalCompanies={syncTotals.totalCompanies}
                processedCompanies={syncTotals.processedCompanies}
                totalLocated={syncTotals.totalLocated}
                totalSaved={syncTotals.totalSaved}
                currentMessage={syncMessage}
                onDismiss={dismissSync}
              />
            </div>
          ) : null}

          <div className="relative border-t border-[var(--pv-border-subtle)] px-2.5 py-2">
            <p className="px-2 pb-1 pt-0.5 text-[9.5px] font-bold uppercase tracking-[0.16em] text-[var(--pv-faint)]">
              Busca em segundo plano
            </p>
            <div className="space-y-px">
              <TelemetryRow
                icon={HardDriveDownload}
                label="Acervo monitorado"
                value={`${docTotal.toLocaleString('pt-BR')} doc(s)`}
              />
              <TelemetryRow
                icon={ShieldCheck}
                label="Verificação SHA-256"
                tone="text-[var(--pv-success)]"
                value={status?.lastSweepAt ? timeAgo(status.lastSweepAt) : 'Ainda não executada'}
              />
              <TelemetryRow
                icon={Clock}
                label="Última consulta SEFAZ"
                value={
                  status?.lastConsultationAt
                    ? `${formatWorkerClock(status.lastConsultationAt)} · ${timeAgo(status.lastConsultationAt)}`
                    : 'Ainda não consultada'
                }
              />
              <TelemetryRow
                icon={Clock}
                label="Próxima janela"
                value={
                  status?.nextConsultationAt &&
                  Number.isFinite(nextConsultationMs) &&
                  nextConsultationMs > 0
                    ? formatWorkerCountdown(nextConsultationMs)
                    : '—'
                }
              />
              <TelemetryRow
                icon={ShieldAlert}
                label="Proteção anti-656"
                tone={cooldownCount > 0 ? 'text-[var(--pv-warning)]' : 'text-[var(--pv-success)]'}
                value={`${cooldownCount} CNPJ(s)`}
                title="Empresas em cooldown para não serem bloqueadas pela SEFAZ (cStat 656)"
              />
              <TelemetryRow
                icon={FileWarning}
                label="Pendentes de XML"
                tone={pendingCiencia > 0 ? 'text-[var(--pv-warning)]' : 'text-[var(--pv-muted)]'}
                value={`${pendingCiencia} nota(s)`}
              />
              {hasSaidaIssues && saida ? (
                <TelemetryRow
                  icon={FileWarning}
                  label="Emitidas (saída)"
                  tone="text-[var(--pv-warning)]"
                  title="Cobertura de notas emitidas de TODAS as empresas. A fila por empresa, com prazo estimado e reabertura, fica em Central de notas → Recuperar notas."
                  value={`${saida.pendentes} pendente(s)${
                    saida.solicitados > 0 ? ` · ${saida.solicitados} aguardando` : ''
                  }${saida.erros > 0 ? ` · ${saida.erros} com erro` : ''}${
                    saida.baixados > 0 ? ` · ${saida.baixados} baixada(s)` : ''
                  }`}
                />
              ) : null}
              <TelemetryRow
                icon={Receipt}
                label="NFS-e (ADN Contribuintes)"
                tone={
                  nfseRound?.empresasErro ? 'text-[var(--pv-warning)]' : 'text-[var(--pv-accent)]'
                }
                value={
                  nfseRound
                    ? nfseRound.ran
                      ? `${nfseRound.empresasConsultadas} empresa(s) · ${nfseRound.novas} nova(s)${
                          (nfseRound.empresasSemCertificado ?? 0) > 0
                            ? ` · ${nfseRound.empresasSemCertificado} sem A1`
                            : ''
                        }${nfseRound.hasMore > 0 ? ` · ${nfseRound.hasMore} com mais no ADN` : ''}`
                      : (nfseRound.reason ?? 'não executou')
                    : 'Aguardando ronda'
                }
                title="Passo de coleta NFS-e (tomadas e prestadas) executado ao fim da ronda do Worker. O cursor NSU fica em /nfse/coletas."
              />
            </div>
          </div>

          {sweepDetails > 0 ? (
            <div className="relative border-t border-[var(--pv-border-subtle)] px-4 py-2 text-[10.5px] text-[var(--pv-faint)]">
              {sweepDetails} CNPJ(s) com detalhe na última ronda — veja na Central.
            </div>
          ) : null}

          <div className="relative flex items-center gap-2 border-t border-[var(--pv-border-subtle)] px-3 py-2.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={sweepMutation.isPending}
              onClick={() => void handleRunSweep()}
              className="min-w-0 flex-1"
            >
              <Activity
                className={cn('h-3.5 w-3.5', sweepMutation.isPending && 'animate-spin')}
                aria-hidden
              />
              {sweepMutation.isPending ? 'Verificando…' : 'Verificar integridade'}
            </Button>
            <Link
              href="/central-notas-fiscais"
              onClick={() => setOpen(false)}
              className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'shrink-0')}
            >
              Abrir Central
            </Link>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
