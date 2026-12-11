'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Expressões do Bot DF-e. O humor é PREDITO pelo estado real do app
 * (`predictBotMood`) e cada um existe no rosto (boca/sobrancelhas/olhos) e
 * como `data-mood` no <svg> raiz, consumido pelas animações de globals.css.
 * Tudo em CSS puro: o app não carrega biblioteca de animação.
 */
export type DfeBotMood =
  'calm' | 'curious' | 'happy' | 'working' | 'excited' | 'tired' | 'concerned'

export const DFE_BOT_MOODS: readonly DfeBotMood[] = [
  'calm',
  'curious',
  'happy',
  'working',
  'excited',
  'tired',
  'concerned',
] as const

/**
 * Humores do ciclo ocioso. Cansaço e atenção só aparecem quando o estado real
 * justifica — o bot nunca "preocupa" o usuário sem motivo.
 */
export const DFE_BOT_IDLE_MOODS: readonly DfeBotMood[] = ['calm', 'curious', 'happy'] as const

export const DFE_BOT_MOOD_LABEL: Record<DfeBotMood, string> = {
  calm: 'sereno',
  curious: 'curioso',
  happy: 'satisfeito',
  working: 'focado na coleta',
  excited: 'comemorando',
  tired: 'em pausa',
  concerned: 'atenção',
}

/** Estado do app que alimenta o motor de expressão do Bot. */
export interface DfeBotMoodInput {
  /** Falha de status/preload: a feição mais importante é a de atenção. */
  error?: boolean
  /** Coleta ou sincronização em andamento. */
  running?: boolean
  /** SEFAZ em cooldown anti-656. */
  throttled?: boolean
  /** Notas aguardando XML/ciência (quanto mais, mais "curioso"). */
  pending?: number
  /** Varredura recém-concluída: celebração curta. */
  celebrating?: boolean
  /** Sem animação: rosto parado e sereno. */
  reducedMotion?: boolean
  /** Índice do ciclo ocioso para variar a feição sem parecer metrônomo. */
  idleIndex?: number
}

/**
 * Motor de expressão: escolhe a feição por prioridade de estado real.
 * error > running > throttled > celebração > pendências > ciclo ocioso.
 */
export function predictBotMood(input: DfeBotMoodInput = {}): DfeBotMood {
  if (input.error) return 'concerned'
  if (input.running) return 'working'
  if (input.throttled) return 'tired'
  if (input.celebrating) return 'excited'
  if ((input.pending ?? 0) > 0) return 'curious'
  if (input.reducedMotion) return 'calm'
  const idle = DFE_BOT_IDLE_MOODS
  return idle[Math.abs(input.idleIndex ?? 0) % idle.length] ?? 'calm'
}

/**
 * Boca por humor em coordenadas do viewBox 48×48. Todos os paths usam a MESMA
 * estrutura (`M … Q …`), então o Chromium interpola o `d` no CSS: a boca
 * realmente se transforma em vez de trocar de desenho.
 */
const MOUTH: Record<DfeBotMood, string> = {
  calm: 'M19 30.9 Q24 33 29 30.9',
  curious: 'M19.3 31 Q24 33.7 28.7 31',
  happy: 'M18.4 30.3 Q24 34.5 29.6 30.3',
  excited: 'M17.8 29.8 Q24 36.2 30.2 29.8',
  working: 'M20.2 31.1 Q24 32 27.8 31.1',
  tired: 'M19.8 31.7 Q24 31.2 28.2 31.7',
  concerned: 'M19.5 32.3 Q24 29.9 28.5 32.3',
}

interface DfeBotFaceProps {
  mood: DfeBotMood
  className?: string
  /** Rótulo acessível. Sem ele o rosto é tratado como decorativo. */
  title?: string
}

/**
 * Rosto do Bot DF-e — SVG próprio com partes separadas (antena, sinal,
 * orelhas, carcaça, visor, sobrancelhas, olhos, bochechas, boca, faísca) para
 * que cada humor anime só o que muda e o resto transicione suavemente.
 */
export function DfeBotFace({ mood, className, title }: DfeBotFaceProps) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-mood={mood}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      className={cn('pv-bot-face', className)}
    >
      {title ? <title>{title}</title> : null}

      {/* Antena: haste, lâmpada, anel de sinal e ondas laterais */}
      <g className="pv-bot-antenna-group">
        <path className="pv-bot-antenna-stem" d="M24 11.1V6.6" />
        <circle className="pv-bot-antenna-ring" cx="24" cy="4.7" r="3.1" />
        <circle
          className="pv-bot-antenna"
          cx="24"
          cy="4.7"
          r="1.55"
          fill="currentColor"
          stroke="none"
        />
        <path className="pv-bot-signal pv-bot-signal--l" d="M19.6 3.1c-1.3 1.7-1.3 4.1 0 5.8" />
        <path className="pv-bot-signal pv-bot-signal--r" d="M28.4 3.1c1.3 1.7 1.3 4.1 0 5.8" />
      </g>

      {/* Orelhas/sensores laterais */}
      <g className="pv-bot-ears">
        <rect x="5.6" y="19.6" width="3" height="8.8" rx="1.5" fill="currentColor" stroke="none" />
        <rect x="39.4" y="19.6" width="3" height="8.8" rx="1.5" fill="currentColor" stroke="none" />
        <circle
          className="pv-bot-ear-light"
          cx="7.1"
          cy="24"
          r="0.85"
          fill="currentColor"
          stroke="none"
        />
        <circle
          className="pv-bot-ear-light"
          cx="40.9"
          cy="24"
          r="0.85"
          fill="currentColor"
          stroke="none"
        />
      </g>

      {/* Carcaça, visor e brilho superior */}
      <rect className="pv-bot-head" x="9" y="11" width="30" height="26.4" rx="9.2" />
      <rect
        className="pv-bot-visor"
        x="12.7"
        y="15.5"
        width="22.6"
        height="17.8"
        rx="5.8"
        fill="currentColor"
        stroke="none"
        opacity="0.08"
      />
      <path
        className="pv-bot-head-glint"
        d="M15.8 16.9c2.1-2.1 5-3.3 8.2-3.3 1.9 0 3.7.5 5.3 1.3"
        opacity="0.5"
      />

      {/* Olhar: sobrancelhas e olhos se movem juntos */}
      <g className="pv-bot-gaze">
        <path className="pv-bot-brow pv-bot-brow--l" d="M17.3 21.4h4.5" />
        <path className="pv-bot-brow pv-bot-brow--r" d="M26.2 21.4h4.5" />
        <g className="pv-bot-eyes">
          <g className="pv-bot-eye pv-bot-eye--l">
            <rect
              className="pv-bot-eye-shape"
              x="17.2"
              y="23.5"
              width="4.4"
              height="5.4"
              rx="2.2"
              fill="currentColor"
              stroke="none"
            />
          </g>
          <g className="pv-bot-eye pv-bot-eye--r">
            <rect
              className="pv-bot-eye-shape"
              x="26.4"
              y="23.5"
              width="4.4"
              height="5.4"
              rx="2.2"
              fill="currentColor"
              stroke="none"
            />
          </g>
        </g>
      </g>

      {/* Bochechas */}
      <g className="pv-bot-cheeks" fill="currentColor" stroke="none">
        <circle cx="15.6" cy="30.4" r="1.3" />
        <circle cx="32.4" cy="30.4" r="1.3" />
      </g>

      {/* Boca (mesma estrutura de path em todos os humores: morph suave) */}
      <path className="pv-bot-mouth" d={MOUTH[mood]} />

      {/* Faísca de comemoração */}
      <path
        className="pv-bot-spark"
        d="M37.6 7.4l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  )
}
