'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  ChevronRight,
  Clipboard,
  ClipboardPaste,
  Copy,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { friendlyFileError } from '@/lib/files-api'
import { filesApi, type ExplorerEntryView, type FoldersTree } from '@/lib/files-api'
import { useExplorerList, useInvalidateFiles } from '@/lib/files-queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ScreenSkeleton } from '@/components/ui/primitives'

const RESERVED = (dir: string): boolean => /^(staging|\.quarantine)(\\|$)/i.test(dir)

function insideClientTree(dir: string, tree: FoldersTree): boolean {
  if (!dir || RESERVED(dir)) return false
  const upper = dir.toUpperCase()
  return tree.some((item) => {
    const folder = item.clientFolder.toUpperCase()
    return upper === folder || upper.startsWith(`${folder}\\`)
  })
}

interface MenuState {
  x: number
  y: number
  entry: ExplorerEntryView | null
}

/** Explorador funcional: navegação real, menu direito, copiar/colar e criar pasta. */
export function DiskExplorer({ enabled, tree }: { enabled: boolean; tree: FoldersTree }) {
  const [dir, setDir] = React.useState('')
  const [clipboard, setClipboard] = React.useState<string[]>([])
  const [menu, setMenu] = React.useState<MenuState | null>(null)
  const [creating, setCreating] = React.useState<string | null>(null)
  const [renaming, setRenaming] = React.useState<ExplorerEntryView | null>(null)
  const [deleting, setDeleting] = React.useState<ExplorerEntryView | null>(null)
  const [busy, setBusy] = React.useState(false)
  const invalidate = useInvalidateFiles()
  const { data, isLoading, isFetching, refetch } = useExplorerList(dir, enabled)
  const containerRef = React.useRef<HTMLDivElement>(null)

  const allowed = insideClientTree(dir, tree)
  const entries = data?.entries ?? []

  React.useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('click', close)
    document.addEventListener('contextmenu', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('contextmenu', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await action()
      invalidate.all()
      await refetch()
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const openMenu = (event: React.MouseEvent, entry: ExplorerEntryView | null): void => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({
      x: Math.min(event.clientX, window.innerWidth - 240),
      y: Math.min(event.clientY, window.innerHeight - 280),
      entry,
    })
  }

  const doCreate = async (): Promise<void> => {
    if (!creating?.trim()) return
    await run(async () => {
      const created = await filesApi().explorer!.createFolder({ dir, name: creating.trim() })
      toast.success('Pasta criada.', { description: created.name })
      setCreating(null)
    })
  }

  const doRename = async (): Promise<void> => {
    if (!renaming) return
    const value = renaming.name
    await run(async () => {
      const result = await filesApi().explorer!.rename({
        relativePath: renaming.relativePath,
        newName: value,
      })
      toast.success('Renomeado.', { description: result.name })
      setRenaming(null)
    })
  }

  const doDelete = async (): Promise<void> => {
    if (!deleting) return
    await run(async () => {
      const result = await filesApi().explorer!.remove({ relativePaths: [deleting.relativePath] })
      if (result.failed.length) throw new Error(result.failed[0]?.errorCode)
      toast.success('Movido para quarentena — nada foi apagado.')
      setDeleting(null)
    })
  }

  const doPaste = async (): Promise<void> => {
    if (!clipboard.length) return
    await run(async () => {
      const result = await filesApi().explorer!.paste({ sources: clipboard, targetDir: dir })
      toast.success(`${result.done.length} item(ns) copiado(s).`, {
        description: result.failed.length
          ? `${result.failed.length} falha(s): ${result.failed[0]?.errorCode}`
          : undefined,
      })
      setClipboard([])
    })
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (!(event.ctrlKey || event.metaKey)) return
    if (event.key.toLowerCase() === 'c' && menu?.entry) {
      setClipboard([menu.entry.relativePath])
      toast.info('Copiado. Use Colar na pasta de destino.')
    }
    if (event.key.toLowerCase() === 'v') void doPaste()
  }

  const segments = dir ? dir.split('\\') : []

  return (
    <section aria-label="Explorador de pastas" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-bold">Explorador de pastas</h2>
        <Badge variant="secondary">{entries.length} item(ns)</Badge>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={!allowed || busy}
            onClick={() => setCreating('')}
            title={
              allowed ? 'Criar pasta' : 'A criação é permitida apenas dentro das pastas do cliente'
            }
          >
            <FolderPlus className="h-4 w-4" /> Nova pasta
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!clipboard.length || !allowed || busy}
            onClick={() => void doPaste()}
          >
            <ClipboardPaste className="h-4 w-4" /> Colar
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void refetch()}
            aria-label="Atualizar explorador"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <nav
        aria-label="Caminho do explorador"
        className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2 text-xs"
      >
        <button
          type="button"
          className="font-bold text-[var(--pv-accent)]"
          onClick={() => setDir('')}
        >
          Raiz
        </button>
        {segments.map((segment, index) => (
          <React.Fragment key={`${segment}-${index}`}>
            <ChevronRight className="h-3.5 w-3.5 text-[var(--pv-muted)]" />
            <button
              type="button"
              className="max-w-[220px] truncate"
              onClick={() => setDir(segments.slice(0, index + 1).join('\\'))}
            >
              {segment}
            </button>
          </React.Fragment>
        ))}
      </nav>

      {!allowed ? (
        <p className="rounded-lg border border-dashed border-[var(--pv-border)] px-3 py-2 text-xs text-[var(--pv-muted)]">
          Navegue até uma pasta de cliente para criar pastas, copiar e colar. A raiz e as áreas
          reservadas são somente leitura.
        </p>
      ) : null}

      <div
        ref={containerRef}
        data-testid="explorer-list"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => openMenu(event, null)}
        className="min-h-[180px] rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] p-2 outline-none pv-scroll"
      >
        {isLoading && !data ? (
          <ScreenSkeleton variant="list" />
        ) : entries.length === 0 ? (
          <p className="py-10 text-center text-xs text-[var(--pv-muted)]">
            Esta pasta está vazia. {allowed ? 'Use o botão direito para criar uma subpasta.' : ''}
          </p>
        ) : (
          <ul className={`grid gap-1 ${isFetching ? 'opacity-60' : ''}`}>
            {entries.map((entry) => (
              <li key={entry.relativePath}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs transition-colors hover:bg-[var(--pv-panel-2)]"
                  onDoubleClick={() => {
                    if (entry.kind === 'dir') setDir(entry.relativePath)
                    else
                      void filesApi()
                        .explorer!.reveal({ relativePath: entry.relativePath })
                        .then(
                          () => toast.success('Arquivo mostrado no Windows.'),
                          (error: unknown) => toast.error(errorMessage(error)),
                        )
                  }}
                  onContextMenu={(event) => openMenu(event, entry)}
                >
                  {entry.kind === 'dir' ? (
                    <Folder className="h-4 w-4 shrink-0 text-[var(--pv-accent)]" />
                  ) : (
                    <FileText className="h-4 w-4 shrink-0 text-[var(--pv-muted)]" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  {entry.status ? <Badge variant="secondary">{entry.status}</Badge> : null}
                  {clipboard.includes(entry.relativePath) ? (
                    <Clipboard className="h-3.5 w-3.5 text-[var(--pv-accent)]" />
                  ) : null}
                  <span
                    role="button"
                    tabIndex={-1}
                    aria-label={`Ações de ${entry.name}`}
                    className="rounded p-1 hover:bg-[var(--pv-accent-soft)]"
                    onClick={(event) => openMenu(event, entry)}
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {menu ? (
        <div
          role="menu"
          className="pv-floating fixed z-50 min-w-52 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] p-1.5 shadow-[var(--pv-shadow-lg)]"
          style={{ left: menu.x, top: menu.y }}
        >
          {menu.entry?.kind === 'dir' ? (
            <button
              role="menuitem"
              className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
              onClick={() => {
                setDir(menu.entry!.relativePath)
                setMenu(null)
              }}
            >
              <FolderOpen className="mr-2 inline h-3.5 w-3.5" /> Abrir pasta
            </button>
          ) : null}
          {menu.entry ? (
            <button
              role="menuitem"
              className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
              onClick={() => {
                setClipboard([menu.entry!.relativePath])
                setMenu(null)
                toast.info('Copiado. Use Colar na pasta de destino.')
              }}
            >
              <Copy className="mr-2 inline h-3.5 w-3.5" /> Copiar
            </button>
          ) : null}
          <button
            role="menuitem"
            disabled={!clipboard.length || !allowed}
            className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)] disabled:opacity-40"
            onClick={() => {
              setMenu(null)
              void doPaste()
            }}
          >
            <ClipboardPaste className="mr-2 inline h-3.5 w-3.5" /> Colar
          </button>
          <button
            role="menuitem"
            disabled={!allowed && !menu.entry}
            className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)] disabled:opacity-40"
            onClick={() => {
              setCreating('')
              setMenu(null)
            }}
          >
            <FolderPlus className="mr-2 inline h-3.5 w-3.5" /> Nova pasta
          </button>
          {menu.entry ? (
            <>
              <button
                role="menuitem"
                className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
                onClick={() => {
                  setRenaming(menu.entry)
                  setMenu(null)
                }}
              >
                <Pencil className="mr-2 inline h-3.5 w-3.5" /> Renomear
              </button>
              <button
                role="menuitem"
                className="w-full rounded-lg px-3 py-2 text-left text-xs text-[var(--pv-danger)] hover:bg-[var(--pv-danger-soft)]"
                onClick={() => {
                  setDeleting(menu.entry)
                  setMenu(null)
                }}
              >
                <Trash2 className="mr-2 inline h-3.5 w-3.5" /> Excluir
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      <Dialog open={creating !== null} onOpenChange={(open) => !open && setCreating(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Nova pasta</DialogTitle>
            <DialogDescription>
              Criada dentro da pasta do cliente — nunca na raiz.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={creating ?? ''}
            onChange={(event) => setCreating(event.target.value)}
            placeholder="Nome da pasta"
            aria-label="Nome da nova pasta"
          />
          <DialogFooter>
            <Button variant="secondary" onClick={() => setCreating(null)}>
              Cancelar
            </Button>
            <Button onClick={() => void doCreate()} disabled={!creating?.trim() || busy}>
              Criar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Renomear</DialogTitle>
            <DialogDescription>Nomes em uso recebem sufixo — nada é sobrescrito.</DialogDescription>
          </DialogHeader>
          <Input
            value={renaming?.name ?? ''}
            onChange={(event) =>
              setRenaming((current) =>
                current ? { ...current, name: event.target.value } : current,
              )
            }
            aria-label="Novo nome"
          />
          <DialogFooter>
            <Button variant="secondary" onClick={() => setRenaming(null)}>
              Cancelar
            </Button>
            <Button onClick={() => void doRename()} disabled={busy}>
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Excluir {deleting?.name}?</DialogTitle>
            <DialogDescription>
              O item é movido para quarentena, recuperável depois. Nada é apagado do disco.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDeleting(null)}>
              Cancelar
            </Button>
            <Button variant="destructive" onClick={() => void doDelete()} disabled={busy}>
              Mover para quarentena
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
