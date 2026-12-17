'use client'

import * as React from 'react'
import { CheckCircle2, Loader2, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useDfeWorkerStatus } from '@/lib/dfe-queries'
import { useDfeSyncStore } from '@/lib/dfe-sync-store'
import { cn, timeAgo } from '@/lib/utils'
import { DFE_BOT_IDLE_MOODS, DFE_BOT_MOOD_LABEL, DfeBotFace, predictBotMood } from './dfe-bot-face'
import { useDfeSweepAction } from './dfe-worker-shared'

/** Variação contínua do batimento/ECG: o padrão nunca se repete idêntico. */
interface BeatJitter {
  speed: number
  amp: number
  ringRatio: number
  breath: number
  ecg: number
}

function randomBeatJitter(): BeatJitter {
  const between = (min: number, max: number) => min + Math.random() * (max - min)
  return {
    speed: between(0.82, 1.22),
    amp: between(0.72, 1.35),
    ringRatio: between(1.45, 1.85),
    breath: between(0.8, 1.32),
    ecg: between(0.8, 1.25),
  }
}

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

/**
 * Bot DF-e no header: rosto animado (humores alternando quando ocioso) e um
 * popup enxuto com o estado atual e a ação de verificar integridade.
 * O progresso de consultas NÃO vive neste popup: o feedback já acontece
 * nos toasts da Central/Busca e no BuscaNotasDock — aqui ficam só o
 * batimento/selo de estado no botão e, no máximo, um resumo de uma linha
 * com o que merece atenção.
 */
export function DfeBotCenter() {
  const { data: status, isError } = useDfeWorkerStatus(true)
  const { sweepMutation, handleRunSweep } = useDfeSweepAction(status?.totalDocuments ?? 0)
  const [open, setOpen] = React.useState(false)
  const [beatJitter, setBeatJitter] = React.useState<BeatJitter | null>(null)
  const reducedMotion = usePrefersReducedMotion()

  // Só o sinal "rodando" interessa ao Bot (humor/batimento): quem dispara a
  // sincronização na Central alimenta o store; nenhum painel abre daqui.
  const syncRunning = useDfeSyncStore((s) => s.running)

  // Humor ocioso alterna entre sereno → curioso → satisfeito. Estados reais
  // (erro, coleta, cooldown, pendências) têm precedência via predictBotMood.
  const [cycleIndex, setCycleIndex] = React.useState(0)
  React.useEffect(() => {
    if (reducedMotion) return
    const timer = window.setInterval(
      () => setCycleIndex((index) => (index + 1) % DFE_BOT_IDLE_MOODS.length),
      7000,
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

  const moodInput = {
    error: isError,
    running: isRunning,
    throttled: isThrottled,
    pending: pendingCiencia,
    reducedMotion,
    idleIndex: cycleIndex,
  }
  const triggerMood = predictBotMood(moodInput)
  // Com o popup aberto o Bot presta atenção no usuário (humor curioso do ciclo).
  const panelMood = predictBotMood({
    ...moodInput,
    idleIndex: open ? 1 : cycleIndex,
    celebrating: celebrate,
  })

  const stateBadge = isError ? (
    <Badge variant="secondary" className="gap-1">
      <ShieldAlert className="h-3 w-3" aria-hidden />
      Indisponível
    </Badge>
  ) : isRunning ? (
    <Badge variant="info" className="gap-1">
      <RefreshCw className="h-3 w-3 animate-spin" aria-hidden />
      Sincronizando
    </Badge>
  ) : isThrottled ? (
    <Badge variant="warning" className="gap-1">
      <ShieldAlert className="h-3 w-3" aria-hidden />
      Em cooldown
    </Badge>
  ) : (
    <Badge variant="success" className="gap-1">
      <CheckCircle2 className="h-3 w-3" aria-hidden />
      Ativo
    </Badge>
  )

  const saida = status?.saidaCoverage
  // "Solicitadas" também é trabalho em andamento: antes a linha sumia
  // justamente quando tudo estava aguardando a SEFAZ.
  const hasSaidaIssues = Boolean(
    saida && (saida.pendentes > 0 || saida.solicitados > 0 || saida.erros > 0),
  )

  // Resumo orgânico de uma linha: em dia, silêncio informativo; havendo
  // pendência real, só o que pede atenção entra (o detalhe por empresa
  // continua na Central de notas).
  const alertas: string[] = []
  if (pendingCiencia > 0) alertas.push(`${pendingCiencia} nota(s) aguardando XML completo`)
  if (cooldownCount > 0) alertas.push(`${cooldownCount} CNPJ(s) em cooldown anti-656`)
  if (saida && hasSaidaIssues) {
    alertas.push(
      saida.pendentes > 0
        ? `${saida.pendentes} saída(s) pendente(s)`
        : saida.erros > 0
          ? `${saida.erros} saída(s) com erro`
          : 'saídas aguardando a SEFAZ',
    )
  }
  const resumo = isError
    ? 'Não foi possível ler o status agora.'
    : alertas.length > 0
      ? alertas.join(' · ')
      : `Acervo em dia · ${docTotal.toLocaleString('pt-BR')} doc(s)${
          status?.lastSweepAt ? ` · verificado ${timeAgo(status.lastSweepAt)}` : ''
        }`
  const resumoTitle =
    saida && hasSaidaIssues
      ? `Emitidas: ${saida.pendentes} pendente(s)${saida.solicitados > 0 ? ` · ${saida.solicitados} aguardando` : ''}${saida.erros > 0 ? ` · ${saida.erros} com erro` : ''}${saida.baixados > 0 ? ` · ${saida.baixados} baixada(s)` : ''}`
      : undefined

  // Saúde do worker no próprio botão: uma cor/intensidade de batimento por
  // estado, com precedência error > running > throttled > pending > healthy.
  const beatStatus: 'error' | 'running' | 'throttled' | 'pending' | 'healthy' = isError
    ? 'error'
    : isRunning
      ? 'running'
      : isThrottled
        ? 'throttled'
        : pendingCiencia > 0 || hasSaidaIssues
          ? 'pending'
          : 'healthy'
  const beatLabel =
    beatStatus === 'error'
      ? 'status indisponível'
      : beatStatus === 'running'
        ? 'sincronizando e salvando'
        : beatStatus === 'throttled'
          ? 'em cooldown anti-656'
          : beatStatus === 'pending'
            ? pendingCiencia > 0
              ? `${pendingCiencia} nota(s) pendente(s)${hasSaidaIssues ? ' e saídas em andamento' : ''}`
              : 'saídas em andamento'
            : 'ativo em segundo plano'
  // O dot acompanha a mesma cor do batimento (nunca só uma delas).
  const dotClass =
    beatStatus === 'error'
      ? 'bg-[var(--pv-danger)]'
      : beatStatus === 'running'
        ? 'bg-[var(--pv-accent-solid)]'
        : beatStatus === 'throttled'
          ? 'bg-[var(--pv-warning)]'
          : beatStatus === 'pending'
            ? 'bg-[color-mix(in_srgb,var(--pv-warning)_58%,var(--pv-danger))]'
            : 'bg-[var(--pv-success)]'
  // Re-sorteia o perfil a cada poucos segundos (e ao mudar o estado): durações,
  // amplitude, proporção dos anéis, respiração e velocidade do ECG variam.
  React.useEffect(() => {
    if (reducedMotion) {
      setBeatJitter(null)
      return
    }
    let timer = 0
    const schedule = () => {
      setBeatJitter(randomBeatJitter())
      timer = window.setTimeout(schedule, 2800 + Math.random() * 3600)
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [beatStatus, reducedMotion])

  const beatStyle = beatJitter
    ? ({
        '--pv-beat-speed': beatJitter.speed,
        '--pv-beat-amp-factor': beatJitter.amp,
        '--pv-beat-ring-ratio': beatJitter.ringRatio,
        '--pv-breath-factor': beatJitter.breath,
        '--pv-ecg-jitter': beatJitter.ecg,
      } as React.CSSProperties)
    : undefined

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-beat={beatStatus}
          style={beatStyle}
          aria-label={`Bot DF-e: ${beatLabel}`}
          title={`Bot DF-e — ${beatLabel}`}
          className="pv-bot-button pv-icon-btn group relative flex h-[43px] w-[43px] shrink-0 items-center justify-center rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel-2)] text-[var(--pv-accent)] transition-colors hover:border-[var(--pv-accent-soft-border)] hover:bg-[var(--pv-accent-soft)] data-[state=open]:border-[var(--pv-accent-soft-border)] data-[state=open]:bg-[var(--pv-accent-soft)] focus-visible:ring-2 focus-visible:ring-brand-600/30"
        >
          <span className="pv-bot-heart" aria-hidden="true">
            <span className="pv-bot-heart__ring" />
            <span className="pv-bot-heart__ring pv-bot-heart__ring--b" />
            <span className="pv-bot-heart__glow" />
          </span>
          <span className="pv-bot-heart__face relative z-[1] flex items-center justify-center">
            <DfeBotFace mood={triggerMood} className="h-[29px] w-[29px]" />
          </span>
          <span
            className={cn(
              'absolute -bottom-0.5 -right-0.5 z-[2] h-2.5 w-2.5 rounded-full ring-2 ring-[var(--pv-panel)]',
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
        className="z-[var(--pv-z-floating)] w-[min(324px,calc(100vw-20px))] overflow-hidden p-0 shadow-[var(--pv-shadow-float)]"
      >
        <div className="px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
              <DfeBotFace
                mood={panelMood}
                className="h-6 w-6"
                title={`Bot DF-e ${DFE_BOT_MOOD_LABEL[panelMood]}`}
              />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-bold tracking-tight text-[var(--pv-text)]">
                  Bot DF-e
                </span>
                {stateBadge}
              </div>
              <p className="mt-0.5 truncate text-[11px] text-[var(--pv-muted)]" title={resumoTitle}>
                {resumo}
              </p>
            </div>
          </div>
        </div>

        <div className="border-t border-[var(--pv-border-subtle)] px-3 py-2.5">
          <Button
            size="sm"
            variant="secondary"
            disabled={sweepMutation.isPending}
            onClick={() => void handleRunSweep()}
            className="w-full min-w-0"
          >
            {sweepMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
            )}
            {sweepMutation.isPending ? 'Verificando…' : 'Verificar integridade'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
