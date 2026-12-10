'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { Receipt } from 'lucide-react'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { ScreenSkeleton } from '@/components/ui/primitives'

/**
 * A tela de empresas da NFS-e foi removida (decisão do dono, 09/dez/2026):
 * o módulo vive direto na Central de notas (aba NFS-e) e a gestão em
 * `/nfse/coletas`, que tem o próprio seletor de empresa. Esta rota só existe
 * para não quebrar links antigos.
 */
export default function NfseRedirectPage() {
  const router = useRouter()

  React.useEffect(() => {
    router.replace('/central-notas-fiscais?tipo=nfse')
  }, [router])

  return (
    <AppShell>
      <PageHeader title="NFS-e" icon={<Receipt className="h-5 w-5" />} />
      <ScreenSkeleton variant="access" />
    </AppShell>
  )
}
