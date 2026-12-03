'use client'

import * as React from 'react'
import { UserCircle2 } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface NfseRepresentationBannerProps {
  prestadorName: string
  actorName?: string
  message?: string
  className?: string
}

export function NfseRepresentationBanner({
  prestadorName,
  actorName,
  message,
  className,
}: NfseRepresentationBannerProps) {
  const text =
    message ??
    `Você emite em nome de ${prestadorName}. Ação registrada com ${actorName ? `seu usuário (${actorName})` : 'seu usuário'} e horário.`

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'flex items-start gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-info-border)] bg-[var(--pv-info-soft)] px-4 py-3 text-sm text-[var(--pv-info)]',
        className,
      )}
    >
      <UserCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-semibold text-[var(--pv-text)]">Em nome de quem</p>
        <p className="text-[var(--pv-muted)]">{text}</p>
      </div>
    </div>
  )
}

export default NfseRepresentationBanner
