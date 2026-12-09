'use client'

import * as React from 'react'
import dynamic from 'next/dynamic'
import { useIsEmitter } from '@/lib/hooks'

// O host do emissor concentra o shell e as telas NFS-e. Ele só é baixado e
// compilado quando a janela realmente opera em modo emissor (?emitter=1),
// mantendo as 14 rotas /nfse leves no caminho normal (só repassam children).
const NfseEmitterHost = dynamic(() => import('./nfse-emitter-host'), {
  ssr: false,
  loading: () => <EmitterHostLoading />,
})

function EmitterHostLoading() {
  return (
    <div
      role="status"
      aria-label="Carregando emissor NFS-e"
      className="flex h-screen items-center justify-center"
    >
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--pv-border)] border-t-[var(--pv-accent)]" />
    </div>
  )
}

export default function NfseLayout({ children }: { children: React.ReactNode }) {
  const isEmitter = useIsEmitter()

  if (!isEmitter) {
    return <>{children}</>
  }

  return <NfseEmitterHost />
}
