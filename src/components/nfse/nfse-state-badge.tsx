'use client'

import * as React from 'react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { AlertCircle, CheckCircle2, Clock, Loader2, XCircle, Ban, RefreshCw } from 'lucide-react'

export type NfseState =
  | 'rascunho'
  | 'processando'
  | 'emitida'
  | 'falha'
  | 'substituida'
  | 'cancelada'
  | 'dlq'
  | 'pendente'
  | 'rejeitada'

export interface NfseStateBadgeProps {
  state?: NfseState | string
  status?: NfseState | string
  value?: NfseState | string
  label?: string
  className?: string
  showIcon?: boolean
}

const stateMeta: Record<
  string,
  { label: string; variant: React.ComponentProps<typeof Badge>['variant']; icon: React.ReactNode }
> = {
  rascunho: { label: 'Rascunho', variant: 'secondary', icon: <Clock className="h-3 w-3" /> },
  processando: {
    label: 'Processando',
    variant: 'info',
    icon: <Loader2 className="h-3 w-3 animate-spin" />,
  },
  emitida: { label: 'Emitida', variant: 'success', icon: <CheckCircle2 className="h-3 w-3" /> },
  falha: { label: 'Falha', variant: 'danger', icon: <XCircle className="h-3 w-3" /> },
  substituida: {
    label: 'Substituída',
    variant: 'warning',
    icon: <RefreshCw className="h-3 w-3" />,
  },
  cancelada: { label: 'Cancelada', variant: 'secondary', icon: <Ban className="h-3 w-3" /> },
  dlq: { label: 'DLQ', variant: 'danger', icon: <AlertCircle className="h-3 w-3" /> },
  pendente: { label: 'Pendente', variant: 'warning', icon: <Clock className="h-3 w-3" /> },
  rejeitada: { label: 'Rejeitada', variant: 'danger', icon: <XCircle className="h-3 w-3" /> },
  // Situações do acervo de coleta (nfse_collected_notes.situacao).
  coletada: { label: 'Coletada', variant: 'success', icon: <CheckCircle2 className="h-3 w-3" /> },
  autorizada: {
    label: 'Autorizada',
    variant: 'success',
    icon: <CheckCircle2 className="h-3 w-3" />,
  },
  rascunho_nao_fiscal: {
    label: 'Rascunho (sem chave)',
    variant: 'warning',
    icon: <AlertCircle className="h-3 w-3" />,
  },
}

export function NfseStateBadge({
  state,
  status,
  value,
  label,
  className,
  showIcon = true,
}: NfseStateBadgeProps) {
  const resolvedState = state ?? status ?? value ?? 'rascunho'
  const meta = stateMeta[String(resolvedState).toLowerCase()] ?? {
    label: String(resolvedState),
    variant: 'secondary' as const,
    icon: <Clock className="h-3 w-3" />,
  }
  return (
    <Badge variant={meta.variant} className={cn('gap-1', className)}>
      {showIcon ? <span aria-hidden="true">{meta.icon}</span> : null}
      <span>{label ?? meta.label}</span>
    </Badge>
  )
}

export default NfseStateBadge
