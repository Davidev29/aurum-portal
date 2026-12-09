'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Microexpressões do Bot DF-e. Cada humor existe no rosto (boca/pálpebras) e
 * também como classe CSS no <svg> raiz (`data-mood`) para as animações de
 * globals.css (varredura de olhos, quique, inclinação…). Tudo em CSS puro:
 * o app não carrega biblioteca de animação.
 */
export type DfeBotMood = 'working' | 'tired' | 'excited' | 'curious'

export const DFE_BOT_MOODS: readonly DfeBotMood[] = [
  'working',
  'tired',
  'excited',
  'curious',
] as const

export const DFE_BOT_MOOD_LABEL: Record<DfeBotMood, string> = {
  working: 'trabalhando',
  tired: 'cansado',
  excited: 'animado',
  curious: 'curioso e sorrindo',
}

/** Boca desenhada por humor (paths em coordenadas do viewBox 24×24). */
const MOUTH: Record<DfeBotMood, string> = {
  working: 'M10.1 15.8h3.8',
  tired: 'M9.9 16.2h4.2',
  excited: 'M8.9 14.7c.9 2 2 2.9 3.1 2.9s2.2-.9 3.1-2.9',
  curious: 'M9.4 15.3c.8 1.2 1.7 1.7 2.6 1.7s1.8-.5 2.6-1.7',
}

interface DfeBotFaceProps {
  mood: DfeBotMood
  className?: string
  /** Rótulo acessível. Sem ele o rosto é tratado como decorativo. */
  title?: string
}

/**
 * Rosto do Bot DF-e — SVG próprio com partes separadas (antena, olhos,
 * pálpebras, bochechas, boca, brilho) para que cada humor anime só o que muda.
 */
export function DfeBotFace({ mood, className, title }: DfeBotFaceProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-mood={mood}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      className={cn('pv-bot-face', className)}
    >
      {title ? <title>{title}</title> : null}

      {/* Antena */}
      <path d="M12 3.9v1.8" />
      <circle
        className="pv-bot-antenna"
        cx="12"
        cy="2.7"
        r="1.2"
        fill="currentColor"
        stroke="none"
      />

      {/* Orelhas laterais */}
      <rect x="2.9" y="9.9" width="1.5" height="3.6" rx="0.75" fill="currentColor" stroke="none" />
      <rect x="19.6" y="9.9" width="1.5" height="3.6" rx="0.75" fill="currentColor" stroke="none" />

      {/* Cabeça */}
      <rect x="4.7" y="5.7" width="14.6" height="13.1" rx="4.3" />

      {/* Olhos + pálpebras (só visíveis no humor cansado) */}
      <g className="pv-bot-eyes" fill="currentColor" stroke="none">
        <circle className="pv-bot-eye" cx="9.2" cy="11.2" r="1.25" />
        <circle className="pv-bot-eye" cx="14.8" cy="11.2" r="1.25" />
      </g>
      <g className="pv-bot-lids">
        <path d="M8 10.2h2.4" />
        <path d="M13.6 10.2H16" />
      </g>

      {/* Bochechas */}
      <g className="pv-bot-cheeks" fill="currentColor" stroke="none">
        <circle cx="7.1" cy="14" r="0.95" />
        <circle cx="16.9" cy="14" r="0.95" />
      </g>

      {/* Boca e brilho do humor animado */}
      <path className="pv-bot-mouth" d={MOUTH[mood]} />
      <path
        className="pv-bot-spark"
        d="M19.7 3.2l.4 1 1 .4-1 .4-.4 1-.4-1-1-.4 1-.4z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  )
}
