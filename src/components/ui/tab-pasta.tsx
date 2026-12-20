'use client'

import { Folder, FolderOpen } from 'lucide-react'
import { TabsTrigger } from './tabs'

/**
 * Ícone de pasta (fechada em repouso, aberta na aba ativa) e o gatilho de aba
 * que o usa. A troca é só CSS (`group-data-[state=active]`), com transição de
 * opacidade e escala — a mesma linguagem nos modais fiscais.
 */
export function IconePasta() {
  return (
    <span aria-hidden className="relative h-3.5 w-3.5 shrink-0">
      <Folder className="absolute inset-0 h-3.5 w-3.5 text-[var(--pv-muted)] transition-[opacity,transform] duration-200 group-data-[state=active]:scale-90 group-data-[state=active]:opacity-0" />
      <FolderOpen className="absolute inset-0 h-3.5 w-3.5 scale-90 text-[var(--pv-accent)] opacity-0 transition-[opacity,transform] duration-200 group-data-[state=active]:scale-100 group-data-[state=active]:opacity-100" />
    </span>
  )
}

export function AbaPasta({ valor, rotulo }: { valor: string; rotulo: string }) {
  return (
    <TabsTrigger value={valor} className="group gap-2">
      <IconePasta />
      {rotulo}
    </TabsTrigger>
  )
}
