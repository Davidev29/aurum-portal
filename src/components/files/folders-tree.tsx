'use client'

import * as React from 'react'
import { ChevronDown, ChevronRight, Folder, FolderOpen, Users } from 'lucide-react'
import type { FoldersTree } from '@/lib/files-api'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/ui/empty-state'

/** Indenta cada nó conforme sua profundidade na árvore do cliente. */
function folderDepth(relativeToClient: string): number {
  return relativeToClient.split(/[\\/]/).length - 1
}

function folderLabel(relativeToClient: string): string {
  return relativeToClient.split(/[\\/]/).slice(-1)[0] ?? relativeToClient
}

/**
 * Explorador somente leitura da arquitetura semeada. Os cartões entram com
 * stagger e os clientes recém-processados ganham destaque durante a semeadura.
 */
export function FoldersTree({
  items,
  activeClientId,
  freshFolders,
}: {
  items: FoldersTree
  activeClientId?: string | null
  freshFolders?: ReadonlySet<string>
}) {
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set())
  const [search, setSearch] = React.useState('')

  React.useEffect(() => {
    setExpanded(new Set(items.map((item) => item.clientId)))
  }, [items])

  const needle = search.trim().toLocaleLowerCase('pt-BR')
  const visible = items.filter((item) => {
    if (!needle) return true
    return (
      item.clientName.toLocaleLowerCase('pt-BR').includes(needle) ||
      item.clientFolder.toLocaleLowerCase('pt-BR').includes(needle) ||
      item.folders.some((folder) =>
        folder.relativeToClient.toLocaleLowerCase('pt-BR').includes(needle),
      )
    )
  })

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<FolderOpen className="h-5 w-5" />}
        title="Nenhuma pasta semeada ainda"
        description="Valide o diretório raiz acima para criar a arquitetura padrão de todos os clientes."
      />
    )
  }

  return (
    <div className="space-y-3">
      <div className="relative max-w-sm">
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Buscar cliente ou pasta…"
          aria-label="Buscar pastas"
          className="pl-3"
        />
      </div>
      <div className="pv-stagger grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {visible.map((item) => {
          const isExpanded = expanded.has(item.clientId)
          const isActive = activeClientId === item.clientId
          return (
            <section
              key={item.clientId}
              className={`overflow-hidden rounded-[var(--pv-radius)] border bg-[var(--pv-panel)] transition-colors ${
                isActive
                  ? 'border-brand-400 shadow-[var(--pv-shadow)]'
                  : 'border-[var(--pv-border)]'
              }`}
            >
              <button
                type="button"
                className="flex w-full items-center gap-2 p-3 text-left"
                onClick={() =>
                  setExpanded((current) => {
                    const next = new Set(current)
                    if (next.has(item.clientId)) next.delete(item.clientId)
                    else next.add(item.clientId)
                    return next
                  })
                }
                aria-expanded={isExpanded}
              >
                {isExpanded ? (
                  <ChevronDown className="h-4 w-4 shrink-0 text-[var(--pv-muted)]" />
                ) : (
                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--pv-muted)]" />
                )}
                <FolderOpen className="h-4 w-4 shrink-0 text-[var(--pv-accent)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">{item.clientName}</span>
                  <span className="block truncate font-mono text-[11px] text-[var(--pv-muted)]">
                    {item.clientFolder}
                  </span>
                </span>
                {item.status === 'archived' ? <Badge variant="secondary">Arquivado</Badge> : null}
                {isActive ? <Badge variant="success">Criando…</Badge> : null}
              </button>
              {isExpanded ? (
                <ul className="border-t border-[var(--pv-border)] p-2">
                  {item.folders.map((folder) => {
                    const fresh = freshFolders?.has(folder.relativePath)
                    return (
                      <li
                        key={folder.relativePath}
                        className={`flex items-center gap-1.5 rounded-md py-1 text-xs ${
                          fresh ? 'pv-anim-pop bg-[var(--pv-accent-soft)]' : ''
                        }`}
                        style={{
                          paddingLeft: `${8 + folderDepth(folder.relativeToClient) * 14}px`,
                        }}
                        title={folder.relativeToClient}
                      >
                        {folder.kind === 'partner' ? (
                          <Users className="h-3 w-3 shrink-0 text-[var(--pv-muted)]" />
                        ) : (
                          <Folder className="h-3 w-3 shrink-0 text-[var(--pv-muted)]" />
                        )}
                        <span className="min-w-0 flex-1 truncate">
                          {folderLabel(folder.relativeToClient)}
                        </span>
                        {fresh ? (
                          <span
                            className="pv-anim-check-pop text-[var(--pv-success)]"
                            aria-label="criada"
                          >
                            ✓
                          </span>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              ) : null}
              <div className="border-t border-[var(--pv-border)] px-3 py-1.5 text-[11px] text-[var(--pv-muted)]">
                {item.folders.length} pasta(s)
              </div>
            </section>
          )
        })}
      </div>
      {visible.length === 0 ? (
        <p className="py-6 text-center text-sm text-[var(--pv-muted)]">
          Nenhuma pasta encontrada para a busca.
        </p>
      ) : null}
    </div>
  )
}
