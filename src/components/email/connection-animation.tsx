'use client'

import * as React from 'react'
import { Check, Loader2, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export type ConnectionTestState = 'idle' | 'connecting' | 'success' | 'failed'

const PHASE_INTERVAL_MS = 550
const TICK_MS = 90

/**
 * Cena dial-up (estilo Windows clássico) do teste de conexão: computador →
 * modem → internet, com pacotes viajando pelo cabo e as fases do handshake.
 * Desenho em SVG + CSS puro (transform/opacity apenas): fluido, estável e
 * sem assets. O estado vem do teste real — a animação nunca conclui sozinha.
 */
export function ConnectionAnimation({
  state,
  host,
  user,
  failedPhase,
}: {
  state: ConnectionTestState
  host?: string | null
  user?: string | null
  /** Fase (0–2) onde a falha ocorreu, quando o erro a identifica. */
  failedPhase?: number
}) {
  const [phase, setPhase] = React.useState(0)
  const [progress, setProgress] = React.useState(0)
  const [reducedMotion] = React.useState(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )

  const connecting = state === 'connecting'

  React.useEffect(() => {
    if (!connecting || reducedMotion) return
    setPhase(0)
    setProgress(4)
    const phaseTimer = window.setInterval(() => {
      setPhase((current) => Math.min(2, current + 1))
    }, PHASE_INTERVAL_MS)
    const tickTimer = window.setInterval(() => {
      setProgress((current) => Math.min(92, current + (92 - current) * 0.07 + Math.random() * 2))
    }, TICK_MS)
    return () => {
      window.clearInterval(phaseTimer)
      window.clearInterval(tickTimer)
    }
  }, [connecting, reducedMotion])

  React.useEffect(() => {
    if (state === 'success') setProgress(100)
    if (state === 'idle') {
      setProgress(0)
      setPhase(0)
    }
  }, [state])

  const phases = [
    `Discando para ${host?.trim() || 'servidor SMTP'}…`,
    `Autenticando como ${user?.trim() || 'sua conta'}…`,
    'Registrando na rede…',
  ]

  const effectivePhase =
    state === 'failed' && failedPhase != null
      ? failedPhase
      : reducedMotion && connecting
        ? 2
        : phase
  const barWidth = connecting && reducedMotion ? 45 : Math.round(progress)
  const barColor =
    state === 'failed'
      ? 'bg-[var(--pv-danger-solid)]'
      : state === 'success'
        ? 'bg-[var(--pv-success-solid)]'
        : 'bg-[var(--pv-accent-solid)]'

  const ledFill =
    state === 'success'
      ? 'var(--pv-success-solid)'
      : state === 'failed'
        ? 'var(--pv-danger-solid)'
        : connecting
          ? 'var(--pv-warning)'
          : 'var(--pv-border-strong)'
  const ledClass = connecting ? 'pv-dial-led' : undefined

  const globeStroke =
    state === 'success'
      ? 'var(--pv-success)'
      : state === 'failed'
        ? 'var(--pv-danger)'
        : connecting
          ? 'var(--pv-accent)'
          : 'var(--pv-accent-soft-border)'

  return (
    <div className="space-y-4">
      <svg
        viewBox="0 0 462 190"
        className="mx-auto w-full max-w-[462px]"
        aria-hidden="true"
        focusable="false"
      >
        {/* Cabo entre computador, modem e internet */}
        <path
          d="M150 86 H392"
          fill="none"
          stroke="var(--pv-border-strong)"
          strokeWidth="2.5"
          strokeDasharray="7 6"
          strokeLinecap="round"
        />
        <path d="M260 86 V104" stroke="var(--pv-border-strong)" strokeWidth="2.5" fill="none" />

        {/* Ondas ao redor do globo (só enquanto conecta) */}
        {connecting ? (
          <>
            <circle
              cx="404"
              cy="84"
              r="30"
              fill="none"
              stroke="var(--pv-accent)"
              strokeWidth="1.5"
              className="pv-dial-ring"
            />
            <circle
              cx="404"
              cy="84"
              r="30"
              fill="none"
              stroke="var(--pv-accent)"
              strokeWidth="1.5"
              className="pv-dial-ring"
              style={{ animationDelay: '0.9s' }}
            />
          </>
        ) : null}

        {/* Globo / internet */}
        <g style={{ color: globeStroke }}>
          <circle
            cx="404"
            cy="84"
            r="30"
            fill="var(--pv-accent-soft)"
            stroke="currentColor"
            strokeWidth="2"
          />
          <ellipse
            cx="404"
            cy="84"
            rx="13"
            ry="30"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            opacity="0.75"
          />
          <ellipse
            cx="404"
            cy="84"
            rx="30"
            ry="11"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            opacity="0.75"
          />
          <line
            x1="374"
            y1="84"
            x2="434"
            y2="84"
            stroke="currentColor"
            strokeWidth="1.5"
            opacity="0.75"
          />
        </g>
        {state === 'success' ? (
          <g
            className="pv-anim-check-pop"
            style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
          >
            <circle
              cx="434"
              cy="56"
              r="13"
              fill="var(--pv-success-solid)"
              stroke="var(--pv-panel)"
              strokeWidth="2.5"
            />
            <path
              d="M428 56 L432.5 60.5 L440 51.5"
              fill="none"
              style={{ stroke: 'var(--pv-on-accent)' }}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        ) : null}

        {/* Pacotes viajando pelo cabo */}
        {connecting
          ? [0, 0.55, 1.1].map((delay) => (
              <circle
                key={delay}
                cx="196"
                cy="86"
                r="4.5"
                fill="var(--pv-accent-solid)"
                className="pv-dial-packet"
                style={{ animationDelay: `${delay}s` }}
              />
            ))
          : null}

        {/* Modem */}
        <rect
          x="232"
          y="104"
          width="56"
          height="34"
          rx="8"
          fill="var(--pv-panel-3)"
          stroke="var(--pv-border-strong)"
          strokeWidth="1.5"
        />
        {[246, 260, 274].map((cx, index) => (
          <circle
            key={cx}
            cx={cx}
            cy="121"
            r="3.5"
            fill={ledFill}
            className={ledClass}
            style={connecting ? { animationDelay: `${index * 0.3}s` } : undefined}
          />
        ))}

        {/* Computador antigo (monitor CRT) */}
        <rect
          x="28"
          y="34"
          width="122"
          height="92"
          rx="10"
          fill="var(--pv-panel-2)"
          stroke="var(--pv-border-strong)"
          strokeWidth="1.5"
        />
        <rect
          x="40"
          y="46"
          width="98"
          height="68"
          rx="6"
          fill="var(--pv-inset)"
          stroke="var(--pv-border)"
          strokeWidth="1"
        />
        <rect
          x="58"
          y="66"
          width="34"
          height="24"
          rx="3"
          fill="none"
          stroke="var(--pv-accent)"
          strokeWidth="2"
        />
        <path
          d="M58 68 L75 82 L92 68"
          fill="none"
          stroke="var(--pv-accent)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <line
          x1="100"
          y1="88"
          x2="122"
          y2="88"
          stroke="var(--pv-accent-solid)"
          strokeWidth="3"
          strokeLinecap="round"
          className={connecting ? 'pv-dial-cursor' : undefined}
          opacity={state === 'failed' ? 0.35 : 1}
        />
        <rect x="74" y="126" width="30" height="10" fill="var(--pv-border-strong)" />
        <rect x="52" y="136" width="74" height="8" rx="4" fill="var(--pv-border-strong)" />

        {/* Reflexo discreto na tela */}
        <path d="M48 52 L84 52 L62 108 L48 108 Z" fill="var(--pv-panel)" opacity="0.35" />
      </svg>

      <div role="status" aria-live="polite" className="space-y-2">
        <ol className="space-y-1.5">
          {phases.map((label, index) => {
            const done = state === 'success' || (connecting && index < effectivePhase)
            const current = connecting && index === effectivePhase
            const failed = state === 'failed' && index === effectivePhase
            return (
              <li
                key={label}
                className={cn(
                  'flex items-center gap-2.5 text-[13px] transition-colors duration-200',
                  done || current || failed ? 'text-[var(--pv-text)]' : 'text-[var(--pv-faint)]',
                )}
                aria-current={current ? 'step' : undefined}
              >
                <span
                  className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold tabular-nums transition-colors duration-200',
                    done
                      ? 'border-transparent bg-[var(--pv-success-solid)] text-white'
                      : failed
                        ? 'border-transparent bg-[var(--pv-danger-solid)] text-white'
                        : current
                          ? 'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                          : 'border-[var(--pv-border)] bg-[var(--pv-panel-2)] text-[var(--pv-faint)]',
                  )}
                  aria-hidden="true"
                >
                  {done ? (
                    <Check className="h-3 w-3" strokeWidth={3} />
                  ) : failed ? (
                    <X className="h-3 w-3" strokeWidth={3} />
                  ) : current ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    index + 1
                  )}
                </span>
                <span className={cn(failed && 'font-medium text-[var(--pv-danger)]')}>{label}</span>
              </li>
            )
          })}
        </ol>

        <div className="flex items-center gap-3 pt-1">
          <div
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--pv-panel-2)]"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={barWidth}
            aria-label="Progresso da conexão"
          >
            <div
              className={cn(
                'h-full rounded-full transition-[width] duration-200 ease-out',
                barColor,
              )}
              style={{ width: `${state === 'idle' ? 0 : barWidth}%` }}
            />
          </div>
          <span
            className="w-10 text-right text-xs font-medium tabular-nums text-[var(--pv-muted)]"
            aria-hidden="true"
          >
            {state === 'idle' ? '0%' : `${barWidth}%`}
          </span>
        </div>
      </div>
    </div>
  )
}
