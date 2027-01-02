'use client'

import * as React from 'react'
import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'

/**
 * Fronteira de erro por segmento: sem este arquivo, uma exceção de render
 * virava janela branca sem recuperação. Só aparece no caminho de falha —
 * o caminho feliz não muda.
 */
export default function ErrorPage({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  React.useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <EmptyState
      icon={<RotateCcw className="h-6 w-6" />}
      title="Algo não saiu como esperado nesta tela"
      description="Seus dados estão salvos. Tente de novo — se o problema continuar, feche e abra a tela pelo menu."
      action={
        <Button onClick={() => retry()}>
          <RotateCcw className="h-4 w-4" />
          Tentar de novo
        </Button>
      }
    />
  )
}
