'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, FolderOpen, Search } from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { FILES_UI_STRINGS, friendlyFileError, filesApi, formatCompetenceBr } from '@/lib/files-api'
import {
  useFileDelete,
  useFileMove,
  useFileRestore,
  useFilesList,
  useJobStatus,
  useJobSubmit,
} from '@/lib/files-queries'
import { useClients } from '@/lib/queries'
import { useObligations } from '@/lib/obligations-queries'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { ScreenSkeleton } from '@/components/ui/primitives'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ArchivePreviewDialog } from './archive-preview-dialog'
import { FileRow } from './file-row'
import type { ArchivePreview, FileEntry } from '@shared/types'

type Tab = 'active' | 'inactive'

const PAGE_SIZE = 50

export function FilesExplorer({ initialClientId }: { initialClientId?: string }) {
  const [tab, setTab] = React.useState<Tab>('active')
  const [search, setSearch] = React.useState('')
  const [clientId, setClientId] = React.useState(initialClientId ?? '')
  const [cursors, setCursors] = React.useState<Array<string | undefined>>([undefined])
  const [pageIndex, setPageIndex] = React.useState(0)
  const [renaming, setRenaming] = React.useState<FileEntry | null>(null)
  const [renameValue, setRenameValue] = React.useState('')
  const [moving, setMoving] = React.useState<FileEntry | null>(null)
  const [moveObligationId, setMoveObligationId] = React.useState('')
  const [deleting, setDeleting] = React.useState<FileEntry | null>(null)
  const [viewing, setViewing] = React.useState<FileEntry | null>(null)
  const [preview, setPreview] = React.useState<ArchivePreview | null>(null)

  const { data: clients } = useClients()
  const { data: obligations } = useObligations()
  const cursor = cursors[pageIndex]
  const { data, isLoading, isFetching } = useFilesList({
    ...(clientId ? { clientId } : {}),
    cursor,
    limit: PAGE_SIZE,
  })
  const del = useFileDelete()
  const restore = useFileRestore()
  const move = useFileMove()
  const submit = useJobSubmit()

  const activeClientIds = React.useMemo(
    () => new Set((clients ?? []).filter((client) => client.status === 'active').map((c) => c.id)),
    [clients],
  )
  const clientName = React.useMemo(
    () => (clientId ? ((clients ?? []).find((c) => c.id === clientId)?.name ?? '') : ''),
    [clients, clientId],
  )

  const items = React.useMemo(() => {
    const needle = search.trim().toLowerCase()
    return (data?.items ?? []).filter((file) => {
      const isActive = activeClientIds.has(file.clientId)
      if (tab === 'active' ? !isActive : isActive) return false
      if (!needle) return true
      return (
        file.storedName.toLowerCase().includes(needle) ||
        file.relativePath.toLowerCase().includes(needle) ||
        (file.competence ?? '').includes(needle)
      )
    })
  }, [data?.items, activeClientIds, search, tab])

  const grouped = React.useMemo(() => {
    const map = new Map<string, FileEntry[]>()
    for (const file of items) {
      const list = map.get(file.clientId) ?? []
      list.push(file)
      map.set(file.clientId, list)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [items])

  const doDelete = async () => {
    if (!deleting) return
    try {
      await del.mutateAsync({ id: deleting.id })
      const name = deleting.storedName
      setDeleting(null)
      toast.success('Arquivo movido para quarentena.', {
        duration: 5000,
        action: {
          label: FILES_UI_STRINGS.undoMove,
          onClick: () => {
            void restore
              .mutateAsync({ id: deleting.id })
              .then(() => toast.success('Movimentação desfeita.'))
              .catch((error: unknown) => toast.error(errorMessage(error)))
          },
        },
        description: name,
      })
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const doRename = async () => {
    if (!renaming || !renameValue.trim()) return
    try {
      await filesApi().rename({ id: renaming.id, storedName: renameValue.trim() })
      setRenaming(null)
      toast.success('Arquivo renomeado.')
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const doMove = async () => {
    if (!moving || !moveObligationId) return
    try {
      await move.mutateAsync({
        id: moving.id,
        clientId: moving.clientId,
        obligationId: moveObligationId,
      })
      setMoving(null)
      toast.success('Arquivo vinculado à obrigação.')
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const doPreview = async (file: FileEntry) => {
    setViewing(file)
    if (!file.jobId) return
    try {
      const result = await submit.mutateAsync({
        kind: 'extract',
        clientId: file.clientId,
        obligationId: file.obligationId ?? '',
        sourcePath: file.relativePath,
        preconfirm: true,
      })
      if ('targetRelativePath' in result) setPreview(result as ArchivePreview)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const nextPage = () => {
    if (!data?.nextCursor) return
    setCursors((current) => [...current.slice(0, pageIndex + 1), data.nextCursor])
    setPageIndex((index) => index + 1)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <nav
          aria-label="Caminho dos arquivos"
          className="flex min-w-0 items-center gap-1 text-xs text-[var(--pv-muted)]"
        >
          <FolderOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{FILES_UI_STRINGS.rootDirectory}</span>
          {clientName ? (
            <>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="truncate font-bold text-[var(--pv-text)]">{clientName}</span>
            </>
          ) : null}
        </nav>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Select
            value={clientId}
            onChange={(event) => {
              setClientId(event.target.value)
              setCursors([undefined])
              setPageIndex(0)
            }}
            aria-label="Filtrar por cliente"
            className="w-52"
          >
            <option value="">Todos os clientes</option>
            {(clients ?? []).map((client) => (
              <option key={client.id} value={client.id}>
                {client.name}
              </option>
            ))}
          </Select>
          <div className="relative w-56">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-faint)]"
              aria-hidden="true"
            />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar arquivo…"
              aria-label="Buscar arquivo"
              className="pl-9"
            />
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2" role="tablist" aria-label="Situação do cliente">
        <Button
          variant={tab === 'active' ? 'default' : 'secondary'}
          size="sm"
          role="tab"
          aria-selected={tab === 'active'}
          onClick={() => setTab('active')}
        >
          Ativos
        </Button>
        <Button
          variant={tab === 'inactive' ? 'default' : 'secondary'}
          size="sm"
          role="tab"
          aria-selected={tab === 'inactive'}
          onClick={() => setTab('inactive')}
        >
          Inativos
        </Button>
        <span className="ml-auto text-xs text-[var(--pv-muted)]" aria-live="polite">
          {items.length} arquivo(s) nesta página
        </span>
      </div>

      {isLoading && !data ? (
        <ScreenSkeleton variant="list" />
      ) : grouped.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--pv-border-strong)] p-8 text-center text-sm text-[var(--pv-muted)]">
          Nenhum arquivo encontrado para o filtro atual.
        </div>
      ) : (
        <div role="tree" aria-label="Arquivos" className="space-y-3">
          {grouped.map(([id, files]) => {
            const name = (clients ?? []).find((client) => client.id === id)?.name ?? 'Cliente'
            return (
              <div key={id} role="group" aria-label={`Arquivos de ${name}`} className="space-y-2">
                <div
                  role="treeitem"
                  aria-level={1}
                  aria-expanded
                  className="flex items-center gap-2 px-1"
                >
                  <FolderOpen className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden="true" />
                  <span className="text-sm font-bold">{name}</span>
                  <Badge variant="secondary">{files.length}</Badge>
                </div>
                <div className="space-y-2 pl-3">
                  {files.map((file) => (
                    <div key={file.id}>
                      <FileRow
                        file={file}
                        clientName={name}
                        onReveal={(target) => {
                          void filesApi()
                            .reveal({ id: target.id })
                            .then(() => toast.success('Arquivo mostrado no Windows.'))
                            .catch((error: unknown) => toast.error(errorMessage(error)))
                        }}
                        onRename={(target) => {
                          setRenaming(target)
                          setRenameValue(target.storedName)
                        }}
                        onMove={(target) => {
                          setMoving(target)
                          setMoveObligationId(target.obligationId ?? '')
                        }}
                        onDelete={setDeleting}
                        onRestore={(target) => {
                          void restore
                            .mutateAsync({ id: target.id })
                            .then(() => toast.success('Arquivo restaurado.'))
                            .catch((error: unknown) => toast.error(errorMessage(error)))
                        }}
                        onPreview={(target) => void doPreview(target)}
                      />
                      <FileJob file={file} />
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={pageIndex === 0}
          onClick={() => setPageIndex((index) => Math.max(0, index - 1))}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          Anterior
        </Button>
        <span className="text-xs text-[var(--pv-muted)]">Página {pageIndex + 1}</span>
        <Button
          variant="secondary"
          size="sm"
          disabled={!data?.nextCursor || isFetching}
          onClick={nextPage}
        >
          Próxima
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir arquivo?</AlertDialogTitle>
            <AlertDialogDescription>
              O arquivo será movido para quarentena — nada é apagado do disco. Você pode desfazer
              por 5 minutos.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="rounded-lg bg-[var(--pv-panel-2)] p-3 font-mono text-xs">
            {deleting?.storedName}
          </div>
          <AlertDialogFooter>
            <Button variant="secondary" onClick={() => setDeleting(null)}>
              Cancelar
            </Button>
            <Button variant="destructive" onClick={() => void doDelete()} disabled={del.isPending}>
              Excluir
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Renomear arquivo</DialogTitle>
            <DialogDescription>Nome válido no Windows, sem caminho absoluto.</DialogDescription>
          </DialogHeader>
          <Input
            value={renameValue}
            maxLength={200}
            onChange={(event) => setRenameValue(event.target.value)}
            aria-label="Novo nome do arquivo"
          />
          <DialogFooter>
            <Button variant="secondary" onClick={() => setRenaming(null)}>
              Cancelar
            </Button>
            <Button onClick={() => void doRename()}>Salvar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={moving !== null} onOpenChange={(open) => !open && setMoving(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Mover para obrigação</DialogTitle>
            <DialogDescription>
              A movimentação só acontece após confirmação no dry-run.
            </DialogDescription>
          </DialogHeader>
          <Select
            value={moveObligationId}
            onChange={(event) => setMoveObligationId(event.target.value)}
            aria-label="Obrigação de destino"
          >
            <option value="">Selecione a obrigação</option>
            {(obligations ?? []).map((obligation) => (
              <option key={obligation.id} value={obligation.id}>
                {obligation.sigla} · {obligation.name}
              </option>
            ))}
          </Select>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setMoving(null)}>
              Cancelar
            </Button>
            <Button onClick={() => void doMove()} disabled={!moveObligationId || move.isPending}>
              Continuar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{viewing?.storedName ?? 'Arquivo'}</DialogTitle>
            <DialogDescription>
              Metadados do registro — o conteúdo do arquivo permanece no disco local.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 rounded-lg border border-[var(--pv-border)] p-3 text-sm">
            <span>Caminho relativo: {viewing?.relativePath}</span>
            <span>
              Competência:{' '}
              {viewing?.competence ? formatCompetenceBr(viewing.competence) : 'não informada'}
            </span>
            <span>Protocolo: {viewing?.protocolo ?? 'não informado'}</span>
            <span>Tamanho: {viewing?.sizeBytes ?? '—'} bytes</span>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setViewing(null)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ArchivePreviewDialog
        preview={preview}
        open={preview !== null}
        onOpenChange={(open) => !open && setPreview(null)}
      />
    </div>
  )
}

function FileJob({ file }: { file: FileEntry }) {
  const { data: job } = useJobStatus(file.jobId, Boolean(file.jobId))
  if (!job || !['queued', 'running'].includes(job.status)) return null
  return (
    <p className="ml-3 mt-1 text-[11px] font-semibold text-[var(--pv-accent)]" aria-live="polite">
      {job.status === 'queued' ? 'Na fila' : 'Processando…'}
      {job.preview?.warnings.length ? ` · ${job.preview.warnings[0]}` : ''}
    </p>
  )
}
