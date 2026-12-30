'use client'

import * as React from 'react'
import Link from 'next/link'
import { FolderOpen } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

/**
 * Aviso cintilante exibido quando ainda não há diretório base validado.
 *
 * No primeiro uso do sistema (em especial ao operar notas fiscais), o
 * armazenamento de PDFs/XMLs e a propagação da estrutura de pastas dos
 * clientes dependem de um diretório base escolhido pelo operador. Sem ele,
 * os fluxos de coleta/arquivo falham silenciosamente e o sistema não
 * consegue exibir o PDF da nota.
 *
 * O aviso pulsa (animate-pulse) até que o diretório seja configurado, para
 * deixar claro que a ação é obrigatória.
 */
export function StorageRootWarning({
  className,
  compact = false,
}: {
  className?: string
  compact?: boolean
}) {
  return (
    <div
      role="alert"
      aria-live="polite"
      data-testid="storage-root-warning"
      className={cn(
        'flex flex-wrap items-center gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)] px-4 py-3 text-sm',
        'animate-pulse',
        className,
      )}
    >
      <FolderOpen
        className="h-5 w-5 shrink-0 text-[var(--pv-warning)] animate-pulse"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="font-bold text-[var(--pv-text)]">
          Diretório de armazenamento não configurado
        </p>
        {!compact ? (
          <p className="mt-0.5 text-xs text-[var(--pv-muted)]">
            No primeiro uso, escolha o diretório base em Configurações para que o sistema propague a
            configuração e armazene notas fiscais, PDFs, XMLs e a estrutura de pastas dos clientes —
            necessário para rodar os fluxos.
          </p>
        ) : null}
      </div>
      <Link href="/settings" className="shrink-0">
        <Button size="sm" variant="secondary">
          Configurar diretório
        </Button>
      </Link>
    </div>
  )
}
