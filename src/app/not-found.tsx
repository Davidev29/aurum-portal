'use client'

import Link from 'next/link'
import { Compass } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'

/** Rota inexistente: volta segura para a tela inicial em vez de 404 cru. */
export default function NotFound() {
  return (
    <EmptyState
      icon={<Compass className="h-6 w-6" />}
      title="Esta tela não existe"
      description="O endereço pode estar desatualizado. Volte para a tela inicial e continue de onde parou."
      action={
        <Link href="/">
          <Button>Voltar para Acessos</Button>
        </Link>
      }
    />
  )
}
