'use client'

import * as React from 'react'
import { Button } from '@/components/ui/button'
import type { ColetaContagens, ColetaFiltro } from '@/lib/coletas-types'

/** Chips de filtro da coleta NFS-e com contagens dinâmicas. */
export function ColetasFilters({
  value,
  onChange,
  counts,
}: {
  value: ColetaFiltro
  onChange: (filtro: ColetaFiltro) => void
  counts: ColetaContagens
}) {
  const items: ReadonlyArray<readonly [ColetaFiltro, string]> = [
    ['todas', `Todas (${counts.todas})`],
    ['entrada', `Entradas (${counts.entrada})`],
    ['saida', `Saídas (${counts.saida})`],
    ['indefinida', `Indefinidas (${counts.indefinida})`],
  ]
  return (
    <div
      className="flex flex-wrap items-center gap-1"
      role="group"
      aria-label="Filtrar notas por direção"
    >
      {items.map(([filtro, label]) => (
        <Button
          key={filtro}
          size="sm"
          variant={value === filtro ? 'default' : 'secondary'}
          aria-pressed={value === filtro}
          onClick={() => onChange(filtro)}
        >
          {label}
        </Button>
      ))}
    </div>
  )
}
