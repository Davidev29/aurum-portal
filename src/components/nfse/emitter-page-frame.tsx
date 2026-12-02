'use client'

import * as React from 'react'
import { NfseEmitterShell, type NfseEmitterView } from './nfse-emitter-shell'
import { ScreenSkeleton } from '@/components/ui/primitives'

/**
 * Frame dedicado da janela do emissor NFS-e.
 *
 * Convenção (fail-closed): nenhuma rota com `?emitter=1` renderiza `AppShell`.
 * Loading, empty e erro acontecem DENTRO do `NfseEmitterShell`, então a
 * janela separada nunca "herda" a navegação principal por 1 frame —
 * causa do flash relatado ao transicionar entre menus.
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
  return (
    <NfseEmitterShell clientId={clientId} active={active}>
      {isLoading ? skeleton : children}
    </NfseEmitterShell>
  )
}
