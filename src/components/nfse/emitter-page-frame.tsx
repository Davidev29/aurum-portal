'use client'

import * as React from 'react'
import { EmitterShellContext, NfseEmitterShell, type NfseEmitterView } from './nfse-emitter-shell'
import { ScreenSkeleton } from '@/components/ui/primitives'

/**
 * Frame dedicado da janela do emissor NFS-e.
 *
 * Convenção (fail-closed): nenhuma rota com `?emitter=1` renderiza `AppShell`.
 * Quando montado dentro de `src/app/nfse/layout.tsx`, o `NfseEmitterShell` já
 * persiste no nível do layout — evitando qualquer remount da barra lateral ao
 * navegar entre seções.
 */
export function EmitterPageFrame({
  clientId,
  active,
  isLoading,
  skeleton = <ScreenSkeleton variant="table" />,
  children,
}: {
  clientId: string
  active: NfseEmitterView
  isLoading?: boolean
  skeleton?: React.ReactNode
  children: React.ReactNode
}) {
  const insideLayoutShell = React.useContext(EmitterShellContext)
  if (insideLayoutShell) {
    return <>{isLoading ? skeleton : children}</>
  }
  return (
    <NfseEmitterShell clientId={clientId} active={active}>
      {isLoading ? skeleton : children}
    </NfseEmitterShell>
  )
}
