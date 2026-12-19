'use client'

import * as React from 'react'
import { Sparkle, Sparkles } from 'lucide-react'

/**
 * Carregamento orgânico das pré-visualizações (DF-e e NFS-e): painéis de
 * quadrinhos preenchendo a tela em cascata, com varredura aurora e sparkles —
 * no espírito da animação de geração de imagem do Nano Banana/Gemini.
 *
 * Puramente decorativa (aria-hidden nos enfeites): o texto acessível vai no
 * `role="status"`. Respeita prefers-reduced-motion via CSS global.
 */
const PAINEIS = [
  { span: 'col-span-2', delay: 0 },
  { span: '', delay: 300 },
  { span: '', delay: 600 },
  { span: '', delay: 900 },
  { span: 'col-span-2', delay: 1200 },
  { span: '', delay: 1500 },
] as const

export function PreviewLoadingAnimation({
  label = 'Gerando pré-visualização…',
  className,
}: {
  label?: string
  className?: string
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className={`relative flex min-h-[240px] flex-1 flex-col items-center justify-center gap-5 overflow-hidden bg-[var(--pv-inset)] p-6 ${className ?? ''}`}
    >
      {/* Aurora ambiente (deriva lenta atrás dos painéis). */}
      <div
        aria-hidden
        className="pv-comic-aurora pointer-events-none absolute -inset-1/3 opacity-35"
        style={{
          background:
            'radial-gradient(38% 38% at 32% 38%, rgba(59,130,246,0.5), transparent 70%), radial-gradient(34% 34% at 68% 30%, rgba(236,72,153,0.42), transparent 70%), radial-gradient(40% 40% at 55% 72%, rgba(20,184,166,0.4), transparent 70%)',
        }}
      />
      {/* Pontos de meio-tom (halftone de quadrinhos). */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-40"
        style={{
          backgroundImage:
            'radial-gradient(circle at 1px 1px, var(--pv-border) 1px, transparent 0)',
          backgroundSize: '18px 18px',
        }}
      />
      <Sparkles
        aria-hidden
        className="pv-comic-sparkle absolute left-[16%] top-[14%] h-5 w-5 text-[var(--pv-accent)]"
      />
      <Sparkle
        aria-hidden
        className="pv-comic-sparkle absolute right-[18%] top-[22%] h-4 w-4 text-[var(--pv-accent)]"
        style={{ animationDelay: '450ms' }}
      />
      <Sparkles
        aria-hidden
        className="pv-comic-sparkle absolute bottom-[18%] right-[26%] h-4 w-4 text-[var(--pv-accent)]"
        style={{ animationDelay: '900ms' }}
      />

      <div aria-hidden className="relative grid w-full max-w-md grid-cols-3 gap-3">
        {PAINEIS.map((painel, i) => (
          <div key={i} className={`pv-comic-panel aspect-[4/3] ${painel.span}`}>
            <div
              className="pv-comic-fill"
              style={{ animationDelay: `${painel.delay}ms, ${painel.delay}ms` }}
            />
          </div>
        ))}
      </div>

      <p className="pv-comic-label relative text-sm font-semibold">{label}</p>
    </div>
  )
}
