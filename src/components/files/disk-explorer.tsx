'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Info,
  Pencil,
  RefreshCw,
  Scissors,
  Search,
  Settings2,
  Trash2,
  Upload,
} from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { friendlyFileError } from '@/lib/files-api'
import { filesApi, type ExplorerEntryView, type FoldersTree } from '@/lib/files-api'
import { useExplorerList, useInvalidateFiles } from '@/lib/files-queries'
import { useObligations } from '@/lib/obligations-queries'
import { useClients } from '@/lib/queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { DocumentReviewDialog } from '@/components/obligations/document-review-dialog'
import type { DocumentPanelItem } from '@shared/types'

const RESERVED = (dir: string): boolean => /^(staging|\.quarantine)(\\|$)/i.test(dir)

function insideClientTree(dir: string, tree: FoldersTree): boolean {
  if (!dir || RESERVED(dir)) return false
  const upper = dir.toUpperCase()
  return tree.some((item) => {
    const folder = item.clientFolder.toUpperCase()
    return upper === folder || upper.startsWith(`${folder}\\`)
  })
}

function clientIdForDir(dir: string, tree: FoldersTree): string | null {
  const upper = dir.toUpperCase()
  for (const item of tree) {
    const folder = item.clientFolder.toUpperCase()
    if (upper === folder || upper.startsWith(`${folder}\\`)) return item.clientId
  }
  return null
}

export function formatBytes(value: number | null): string {
  if (value === null || value === undefined) return '—'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return '—'
  }
}

/** Ícone por extensão — pastas usam Folder/FolderOpen no corpo do card. */
function FileKindIcon({ entry, open }: { entry: ExplorerEntryView; open?: boolean }) {
  if (entry.kind === 'dir') {
    return open ? (
      <FolderOpen className="h-10 w-10 text-[var(--pv-accent)]" aria-hidden="true" />
    ) : (
      <Folder className="h-10 w-10 text-[var(--pv-accent)]" aria-hidden="true" />
    )
  }
  const ext = (entry.extension ?? '').toLowerCase()
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext))
    return <FileImage className="h-10 w-10 text-[var(--pv-info)]" aria-hidden="true" />
  if (['xls', 'xlsx', 'csv'].includes(ext))
    return <FileSpreadsheet className="h-10 w-10 text-[var(--pv-success)]" aria-hidden="true" />
  if (['zip', 'rar', '7z'].includes(ext))
    return <FileArchive className="h-10 w-10 text-[var(--pv-warning)]" aria-hidden="true" />
  if (entry.name.toLowerCase().endsWith('.pdf'))
    return <FileText className="h-10 w-10 text-[var(--pv-danger)]" aria-hidden="true" />
  return <FileText className="h-10 w-10 text-[var(--pv-muted)]" aria-hidden="true" />
}

interface MenuState {
  x: number
  y: number
  entry: ExplorerEntryView | null
}

interface ClipboardState {
  paths: string[]
  mode: 'copy' | 'move'
}

/**
 * Explorador unificado: árvore via breadcrumb + busca/filtros/ordenação,
 * lista/grade, seleção múltipla, menu completo, drag-drop, prévia interna,
 * propriedades, atalhos e estados acessíveis.
 */
export function DiskExplorer({ enabled, tree }: { enabled: boolean; tree: FoldersTree }) {
  const [dir, setDir] = React.useState('')
  const [query, setQuery] = React.useState('')
  const [debouncedQuery, setDebouncedQuery] = React.useState('')
  const [kind, setKind] = React.useState<'all' | 'dir' | 'file'>('all')
  const [sortBy, setSortBy] = React.useState<'name' | 'size' | 'modified' | 'kind'>('name')
  const [sortOrder, setSortOrder] = React.useState<'asc' | 'desc'>('asc')
  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const [clipboard, setClipboard] = React.useState<ClipboardState | null>(null)
  const [menu, setMenu] = React.useState<MenuState | null>(null)
  const [creating, setCreating] = React.useState<string | null>(null)
  const [renaming, setRenaming] = React.useState<ExplorerEntryView | null>(null)
  const [deleting, setDeleting] = React.useState<ExplorerEntryView[] | null>(null)
  const [previewEntry, setPreviewEntry] = React.useState<ExplorerEntryView | null>(null)
  const [previewData, setPreviewData] = React.useState<{
    mime: string
    bytesBase64: string
    truncated: boolean
  } | null>(null)
  const [propertiesEntry, setPropertiesEntry] = React.useState<ExplorerEntryView | null>(null)
  const [propertiesData, setPropertiesData] = React.useState<{
    sizeBytes: number | null
    modifiedAt: string | null
    clientName: string | null
    obligationLabel: string | null
    competence: string | null
    protocolo: string | null
    protocolStatus: string | null
    sha256: string | null
  } | null>(null)
  const [parameterizeEntry, setParameterizeEntry] = React.useState<ExplorerEntryView | null>(null)
  const [paramObligationId, setParamObligationId] = React.useState('')
  const [paramCompetence, setParamCompetence] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [dragOver, setDragOver] = React.useState(false)
  // Histórico de navegação (voltar/avançar) — padrão do explorador convencional.
  const [history, setHistory] = React.useState<string[]>([''])
  const [historyIndex, setHistoryIndex] = React.useState(0)
  const [sidebarOpen, setSidebarOpen] = React.useState<Set<string>>(new Set())
  const [focusIndex, setFocusIndex] = React.useState(0)
  const lastClickRef = React.useRef<{ path: string; time: number } | null>(null)
  const openedRef = React.useRef<{ path: string; time: number } | null>(null)
  const [uploadProgress, setUploadProgress] = React.useState<{
    total: number
    done: number
  } | null>(null)
  const invalidate = useInvalidateFiles()
  const { data, isLoading, isFetching, isError, refetch } = useExplorerList(
    { dir, query: debouncedQuery, kind, sortBy, sortOrder },
    enabled,
  )
  const { data: clients } = useClients()
  const { data: obligations } = useObligations()
  const listRef = React.useRef<HTMLDivElement>(null)
  const searchTimer = React.useRef<number | undefined>(undefined)

  const allowed = insideClientTree(dir, tree)
  const entries = React.useMemo(() => data?.entries ?? [], [data?.entries])
  const total = data?.total ?? entries.length

  React.useEffect(() => {
    if (searchTimer.current) window.clearTimeout(searchTimer.current)
    searchTimer.current = window.setTimeout(() => setDebouncedQuery(query.trim()), 250)
    return () => {
      if (searchTimer.current) window.clearTimeout(searchTimer.current)
    }
  }, [query])

  React.useEffect(() => {
    setSelected(new Set())
  }, [dir, debouncedQuery, kind])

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
      x: Math.min(event.clientX, window.innerWidth - 260),
      y: Math.min(event.clientY, window.innerHeight - 360),
      entry,
    })
  }

  const navigate = (next: string): void => {
    setDir(next)
    setSelected(new Set())
    setFocusIndex(0)
    const sliced = history.slice(0, historyIndex + 1)
    if (sliced[sliced.length - 1] === next) {
      listRef.current?.focus()
      return
    }
    const updated = [...sliced, next].slice(-50)
    setHistory(updated)
    setHistoryIndex(updated.length - 1)
    listRef.current?.focus()
  }

  const goBack = (): void => {
    if (historyIndex <= 0) return
    const next = historyIndex - 1
    setHistoryIndex(next)
    setDir(history[next] ?? '')
    setSelected(new Set())
  }

  const goForward = (): void => {
    if (historyIndex >= history.length - 1) return
    const next = historyIndex + 1
    setHistoryIndex(next)
    setDir(history[next] ?? '')
    setSelected(new Set())
  }

  const goUp = (): void => {
    if (!dir) return
    navigate(dir.split('\\').slice(0, -1).join('\\'))
  }

  const openEntry = (entry: ExplorerEntryView): void => {
    // Dedupe: clique manual duplo + dblclick nativo podem disparar juntos.
    const now = Date.now()
    const lastOpened = openedRef.current
    if (lastOpened && lastOpened.path === entry.relativePath && now - lastOpened.time < 800) {
      return
    }
    openedRef.current = { path: entry.relativePath, time: now }
    if (entry.kind === 'dir') {
      navigate(entry.relativePath)
    } else {
      void doPreview(entry)
    }
  }

  /**
   * Duplo-clique detectado manualmente: o segundo clique simples no mesmo item
   * (janela de 450ms) abre — imune a re-render entre os cliques, que pode fazer
   * o navegador não disparar o evento `dblclick` nativo.
   */
  const handleCardClick = (entry: ExplorerEntryView, additive: boolean): void => {
    if (!additive) {
      const now = Date.now()
      const last = lastClickRef.current
      if (last && last.path === entry.relativePath && now - last.time < 450) {
        lastClickRef.current = null
        openEntry(entry)
        return
      }
      lastClickRef.current = { path: entry.relativePath, time: now }
    }
    handleSelect(entry, additive)
  }

  /** Clique único apenas seleciona — abrir é só com duplo-clique/Enter. */
  const handleSelect = (entry: ExplorerEntryView, additive: boolean): void => {
    toggleSelect(entry.relativePath, additive)
    const index = entries.findIndex((item) => item.relativePath === entry.relativePath)
    if (index >= 0) setFocusIndex(index)
  }

  const toggleSelect = (relativePath: string, additive: boolean): void => {
    setSelected((current) => {
      const next = additive ? new Set(current) : new Set<string>()
      if (additive && current.has(relativePath)) next.delete(relativePath)
      else next.add(relativePath)
      if (!additive && current.size === 1 && current.has(relativePath)) return new Set()
      return next
    })
  }

  const toggleSidebar = (key: string): void => {
    setSidebarOpen((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const selectAll = (): void => {
    setSelected(new Set(entries.map((entry) => entry.relativePath)))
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
      setSelected(new Set())
    })
  }

  const doDelete = async (): Promise<void> => {
    if (!deleting?.length) return
    await run(async () => {
      const result = await filesApi().explorer!.remove({
        relativePaths: deleting.map((entry) => entry.relativePath),
      })
      if (result.failed.length) throw new Error(result.failed[0]?.errorCode)
      toast.success(`${result.moved.length} item(ns) movido(s) para quarentena.`)
      setDeleting(null)
      setSelected(new Set())
    })
  }

  const doPaste = async (): Promise<void> => {
    if (!clipboard?.paths.length) return
    await run(async () => {
      const result = await filesApi().explorer!.paste({
        sources: clipboard.paths,
        targetDir: dir,
        mode: clipboard.mode,
      })
      toast.success(
        clipboard.mode === 'move'
          ? `${result.done.length} item(ns) movido(s).`
          : `${result.done.length} item(ns) copiado(s).`,
        {
          description: result.failed.length
            ? `${result.failed.length} falha(s): ${result.failed[0]?.errorCode}`
            : undefined,
        },
      )
      setClipboard(null)
      setSelected(new Set())
    })
  }

  const doPreview = async (entry: ExplorerEntryView): Promise<void> => {
    if (entry.kind !== 'file') return
    setPreviewEntry(entry)
    setPreviewData(null)
    try {
      const result = await filesApi().explorer!.read({ relativePath: entry.relativePath })
      setPreviewData({
        mime: result.mime,
        bytesBase64: result.bytesBase64,
        truncated: result.truncated,
      })
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
      setPreviewEntry(null)
    }
  }

  const doProperties = async (entry: ExplorerEntryView): Promise<void> => {
    setPropertiesEntry(entry)
    setPropertiesData(null)
    try {
      const result = await filesApi().explorer!.stat({ relativePath: entry.relativePath })
      setPropertiesData({
        sizeBytes: result.sizeBytes,
        modifiedAt: result.modifiedAt,
        clientName: result.clientName,
        obligationLabel: result.obligationLabel,
        competence: result.competence,
        protocolo: result.protocolo,
        protocolStatus: result.protocolStatus,
        sha256: result.sha256,
      })
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
      setPropertiesEntry(null)
    }
  }

  const doDownload = async (
    entryOrEntries: ExplorerEntryView | ExplorerEntryView[],
  ): Promise<void> => {
    const targets = (Array.isArray(entryOrEntries) ? entryOrEntries : [entryOrEntries]).filter(
      (entry) => entry.kind === 'file',
    )
    if (!targets.length) {
      toast.info('Selecione ao menos um arquivo para baixar.')
      return
    }
    setBusy(true)
    try {
      for (const target of targets) {
        const result = await filesApi().explorer!.download({ relativePath: target.relativePath })
        const bytes = Uint8Array.from(atob(result.bytesBase64), (char) => char.charCodeAt(0))
        const blob = new Blob([bytes.buffer as ArrayBuffer], { type: result.mime })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = result.name
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 5000)
      }
      toast.success(`${targets.length} arquivo(s) exportado(s).`)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const doParameterize = async (): Promise<void> => {
    if (!parameterizeEntry?.fileId || !paramObligationId) {
      toast.info('Escolha a obrigação para parametrizar.')
      return
    }
    await run(async () => {
      await filesApi().move({
        id: parameterizeEntry.fileId!,
        clientId: parameterizeEntry.clientId ?? '',
        obligationId: paramObligationId,
      })
      toast.success(
        'Documento vinculado à obrigação. Conclua a conferência no painel de Obrigações.',
        {
          description: paramCompetence ? `Competência sugerida: ${paramCompetence}` : undefined,
        },
      )
      setParameterizeEntry(null)
      setParamObligationId('')
      setParamCompetence('')
    })
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    const isMod = event.ctrlKey || event.metaKey
    // Setas movem o foco na grade; Shift estende a seleção.
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      if (!entries.length) return
      event.preventDefault()
      const columns = 4
      let next = focusIndex
      if (event.key === 'ArrowRight') next = Math.min(entries.length - 1, focusIndex + 1)
      if (event.key === 'ArrowLeft') next = Math.max(0, focusIndex - 1)
      if (event.key === 'ArrowDown') next = Math.min(entries.length - 1, focusIndex + columns)
      if (event.key === 'ArrowUp') next = Math.max(0, focusIndex - columns)
      setFocusIndex(next)
      const target = entries[next]
      if (target && event.shiftKey) toggleSelect(target.relativePath, true)
      document.getElementById(`explorer-card-${next}`)?.focus()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const target = entries[focusIndex] ?? selectedEntries[0] ?? menu?.entry
      if (target) openEntry(target)
      return
    }
    if (event.key === ' ') {
      event.preventDefault()
      const target = entries[focusIndex]
      if (target) toggleSelect(target.relativePath, true)
      return
    }
    if (event.key === 'Escape') {
      if (menu) {
        setMenu(null)
        return
      }
      setSelected(new Set())
      return
    }
    if (event.shiftKey && event.key === 'F10') {
      event.preventDefault()
      const target = entries[focusIndex] ?? selectedEntries[0]
      const rect = document.getElementById(`explorer-card-${focusIndex}`)?.getBoundingClientRect()
      setMenu({
        x: Math.min((rect?.left ?? 200) + 40, window.innerWidth - 260),
        y: Math.min((rect?.top ?? 200) + 40, window.innerHeight - 360),
        entry: target ?? null,
      })
      return
    }
    if (isMod && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      selectAll()
      return
    }
    if (isMod && event.key.toLowerCase() === 'c') {
      const targets = selected.size ? [...selected] : menu?.entry ? [menu.entry.relativePath] : []
      if (targets.length) {
        setClipboard({ paths: targets, mode: 'copy' })
        toast.info(`${targets.length} copiado(s). Use Colar na pasta de destino.`)
      }
      return
    }
    if (isMod && event.key.toLowerCase() === 'x') {
      const targets = selected.size ? [...selected] : menu?.entry ? [menu.entry.relativePath] : []
      if (targets.length) {
        if (!allowed) {
          toast.error('Recorte permitido apenas dentro da árvore do cliente.')
          return
        }
        setClipboard({ paths: targets, mode: 'move' })
        toast.info(`${targets.length} recortado(s). Use Colar para mover.`)
      }
      return
    }
    if (isMod && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      void doPaste()
      return
    }
    if (event.key === 'Delete') {
      const targets = entries.filter((entry) => selected.has(entry.relativePath))
      if (targets.length && allowed) {
        event.preventDefault()
        setDeleting(targets)
      }
      return
    }
    if (event.key === 'Backspace') {
      event.preventDefault()
      goUp()
      return
    }
    if (event.key === 'F2') {
      const targets = entries.filter((entry) => selected.has(entry.relativePath))
      const single = targets.length === 1 ? targets[0] : menu?.entry
      if (single) {
        event.preventDefault()
        setRenaming(single)
      }
    }
  }

  const onDropExternal = async (files: FileList): Promise<void> => {
    const clientId = clientIdForDir(dir, tree)
    if (!clientId || !allowed) {
      toast.error('Arraste arquivos para dentro de uma pasta do cliente.')
      return
    }
    const list = [...files].slice(0, 100)
    if (!list.length) return
    setUploadProgress({ total: list.length, done: 0 })
    let done = 0
    try {
      for (const file of list) {
        const buffer = await file.arrayBuffer()
        const bytes = Buffer.from(buffer).toString('base64')
        await filesApi().attach({
          clientId,
          relativeDir: dir,
          fileName: file.name,
          bytesBase64: bytes,
        })
        done += 1
        setUploadProgress({ total: list.length, done })
      }
      toast.success(`${done} arquivo(s) anexado(s) na pasta do cliente.`)
      invalidate.all()
      await refetch()
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setUploadProgress(null)
      setDragOver(false)
    }
  }

  const segments = dir ? dir.split('\\') : []
  const selectedEntries = entries.filter((entry) => selected.has(entry.relativePath))
  const previewUrl = React.useMemo(() => {
    if (!previewData) return null
    try {
      const bytes = Uint8Array.from(atob(previewData.bytesBase64), (char) => char.charCodeAt(0))
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: previewData.mime })
      return URL.createObjectURL(blob)
    } catch {
      return null
    }
  }, [previewData])

  React.useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    },
    [previewUrl],
  )

  const reviewItem: DocumentPanelItem | null = React.useMemo(() => {
    if (!parameterizeEntry?.fileId) return null
    return {
      fileId: parameterizeEntry.fileId,
      clientId: parameterizeEntry.clientId ?? '',
      obligationId: paramObligationId || '',
      competence: (paramCompetence.match(/(\d{4})-(\d{2})/)?.[0] ?? '2026-01') as string,
      documentType: parameterizeEntry.name,
      confidence: 0,
      protocolo: null,
      protocolStatus: 'none',
      status: 'archived',
      reviewStatus: 'pending',
      attentionReason: 'missing-competence',
      autoProtocolEligible: false,
      deliveryId: null,
      createdAt: new Date().toISOString(),
    }
  }, [parameterizeEntry, paramObligationId, paramCompetence])

  return (
    <section aria-label="Explorador de arquivos" className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <h2 className="text-sm font-bold">Explorador de arquivos</h2>
        <Badge variant="secondary" aria-live="polite">
          {total} item(ns)
        </Badge>
        {selected.size > 0 ? <Badge variant="default">{selected.size} selecionado(s)</Badge> : null}
        {uploadProgress ? (
          <Badge variant="warning" aria-live="polite">
            Enviando {uploadProgress.done}/{uploadProgress.total}…
          </Badge>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--pv-faint)]"
              aria-hidden="true"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar nesta pasta…"
              aria-label="Buscar nesta pasta"
              className="w-44 pl-8"
            />
          </div>
          <Select
            value={kind}
            onChange={(event) => setKind(event.target.value as typeof kind)}
            aria-label="Filtrar por tipo"
            className="w-28"
          >
            <option value="all">Todos</option>
            <option value="dir">Pastas</option>
            <option value="file">Arquivos</option>
          </Select>
          <Select
            value={`${sortBy}:${sortOrder}`}
            onChange={(event) => {
              const [nextBy, nextOrder] = event.target.value.split(':') as [
                typeof sortBy,
                typeof sortOrder,
              ]
              setSortBy(nextBy)
              setSortOrder(nextOrder)
            }}
            aria-label="Ordenar por"
            className="w-36"
          >
            <option value="name:asc">Nome A–Z</option>
            <option value="name:desc">Nome Z–A</option>
            <option value="modified:desc">Recentes</option>
            <option value="modified:asc">Antigos</option>
            <option value="size:desc">Maiores</option>
            <option value="size:asc">Menores</option>
          </Select>
          <Button
            size="sm"
            variant="secondary"
            disabled={!allowed || busy}
            onClick={() => setCreating('')}
            title={
              allowed ? 'Criar pasta' : 'Criação permitida apenas dentro das pastas do cliente'
            }
          >
            <FolderPlus className="h-4 w-4" /> Nova pasta
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!clipboard?.paths.length || !allowed || busy}
            onClick={() => void doPaste()}
          >
            <ClipboardPaste className="h-4 w-4" /> Colar
            {clipboard ? ` (${clipboard.mode === 'move' ? 'mover' : 'copiar'})` : ''}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void refetch()}
            aria-label="Atualizar explorador"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <nav
        aria-label="Caminho do explorador"
        className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2 text-xs"
      >
        <Button
          size="sm"
          variant="ghost"
          disabled={historyIndex <= 0}
          onClick={goBack}
          aria-label="Voltar"
          title="Voltar"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={historyIndex >= history.length - 1}
          onClick={goForward}
          aria-label="Avançar"
          title="Avançar"
        >
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!dir}
          onClick={goUp}
          aria-label="Pasta acima (Backspace)"
          title="Pasta acima"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </Button>
        <button
          type="button"
          className="font-bold text-[var(--pv-accent)]"
          onClick={() => navigate('')}
          aria-current={!dir ? 'page' : undefined}
        >
          Raiz
        </button>
        {segments.map((segment, index) => (
          <React.Fragment key={`${segment}-${index}`}>
            <ChevronRight className="h-3.5 w-3.5 text-[var(--pv-muted)]" aria-hidden="true" />
            <button
              type="button"
              className="max-w-[220px] truncate"
              title={segment}
              aria-current={index === segments.length - 1 ? 'page' : undefined}
              onClick={() => navigate(segments.slice(0, index + 1).join('\\'))}
            >
              {segment}
            </button>
          </React.Fragment>
        ))}
      </nav>

      {!allowed ? (
        <p className="shrink-0 rounded-lg border border-dashed border-[var(--pv-border)] px-3 py-2 text-xs text-[var(--pv-muted)]">
          Navegue até uma pasta de cliente para criar, colar, recortar e anexar. A raiz e as áreas
          reservadas são somente leitura. Atalhos: duplo-clique abre · Enter abre · F2 renomeia ·
          Ctrl+A seleciona tudo · Ctrl+C/X/V copiar/recortar/colar · Delete quarentena · Backspace
          volta.
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1 gap-3">
        <nav
          aria-label="Árvore de pastas"
          className="pv-scroll hidden min-h-0 w-60 shrink-0 overflow-y-auto rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] p-1.5 md:block"
        >
          <ul role="tree" aria-label="Pastas">
            <li role="treeitem" aria-level={1} aria-selected={!dir}>
              <button
                type="button"
                onClick={() => navigate('')}
                onDoubleClick={() => navigate('')}
                className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--pv-panel-2)] ${!dir ? 'bg-[var(--pv-accent-soft)] font-bold' : ''}`}
              >
                <FolderOpen
                  className="h-4 w-4 shrink-0 text-[var(--pv-accent)]"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">Raiz</span>
              </button>
            </li>
            {tree.map((client) => {
              const isActive =
                dir === client.clientFolder || dir.startsWith(`${client.clientFolder}\\`)
              const expanded = sidebarOpen.has(client.clientId) || isActive
              return (
                <li
                  key={client.clientId}
                  role="treeitem"
                  aria-level={1}
                  aria-expanded={expanded}
                  aria-selected={isActive}
                >
                  <div className="flex w-full items-center">
                    <button
                      type="button"
                      onClick={() => toggleSidebar(client.clientId)}
                      aria-label={
                        expanded ? `Recolher ${client.clientName}` : `Expandir ${client.clientName}`
                      }
                      className="shrink-0 rounded p-1 text-[var(--pv-faint)] hover:bg-[var(--pv-panel-2)]"
                    >
                      {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(client.clientFolder)}
                      onDoubleClick={() => navigate(client.clientFolder)}
                      title={client.clientName}
                      className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--pv-panel-2)] ${isActive && dir === client.clientFolder ? 'bg-[var(--pv-accent-soft)] font-bold' : ''}`}
                    >
                      {isActive ? (
                        <FolderOpen
                          className="h-4 w-4 shrink-0 text-[var(--pv-accent)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <Folder
                          className="h-4 w-4 shrink-0 text-[var(--pv-accent)]"
                          aria-hidden="true"
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate">{client.clientName}</span>
                    </button>
                  </div>
                  {expanded ? (
                    <ul role="group" aria-label={client.clientName}>
                      {client.folders.map((folder) => (
                        <li
                          key={folder.relativePath}
                          role="treeitem"
                          aria-level={2}
                          aria-selected={dir === folder.relativePath}
                        >
                          <button
                            type="button"
                            onClick={() => navigate(folder.relativePath)}
                            onDoubleClick={() => navigate(folder.relativePath)}
                            title={folder.label}
                            style={{ paddingLeft: 30 }}
                            className={`flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[11px] transition-colors hover:bg-[var(--pv-panel-2)] ${dir === folder.relativePath ? 'bg-[var(--pv-accent-soft)] font-bold' : 'text-[var(--pv-muted)]'}`}
                          >
                            <Folder
                              className="h-3.5 w-3.5 shrink-0 text-[var(--pv-accent)]"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate">{folder.label}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            ref={listRef}
            data-testid="explorer-list"
            role="listbox"
            aria-label="Conteúdo da pasta"
            aria-multiselectable="true"
            tabIndex={0}
            onKeyDown={onKeyDown}
            onContextMenu={(event) => openMenu(event, null)}
            onDragOver={(event) => {
              event.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragOver(false)
              if (event.dataTransfer.files?.length) void onDropExternal(event.dataTransfer.files)
            }}
            className={`flex min-h-0 flex-1 overflow-y-auto rounded-lg border bg-[var(--pv-panel)] p-2 outline-none focus-visible:ring-2 focus-visible:ring-[var(--pv-accent)] pv-scroll ${dragOver ? 'border-[var(--pv-accent)] bg-[var(--pv-accent-soft)]' : 'border-[var(--pv-border)]'} ${isFetching ? 'opacity-70' : ''}`}
          >
            {isLoading && !data ? (
              <ScreenSkeleton variant="list" />
            ) : isError ? (
              <div role="alert" className="space-y-2 py-10 text-center">
                <p className="text-sm font-bold">Não foi possível carregar esta pasta.</p>
                <Button size="sm" variant="secondary" onClick={() => void refetch()}>
                  Tentar de novo
                </Button>
              </div>
            ) : entries.length === 0 ? (
              <div className="space-y-2 py-10 text-center">
                <p className="text-xs text-[var(--pv-muted)]">
                  {debouncedQuery
                    ? `Nada encontrado para “${debouncedQuery}”.`
                    : 'Esta pasta está vazia.'}
                </p>
                <div className="flex justify-center gap-2">
                  {debouncedQuery ? (
                    <Button size="sm" variant="secondary" onClick={() => setQuery('')}>
                      Limpar busca
                    </Button>
                  ) : allowed ? (
                    <Button size="sm" variant="secondary" onClick={() => setCreating('')}>
                      <FolderPlus className="h-4 w-4" /> Criar pasta
                    </Button>
                  ) : null}
                </div>
                {allowed ? (
                  <p className="text-[11px] text-[var(--pv-faint)]">
                    Arraste arquivos do Windows para cá para anexar na pasta do cliente.
                  </p>
                ) : null}
              </div>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-1.5">
                {entries.map((entry, index) => {
                  const isSelected = selected.has(entry.relativePath)
                  return (
                    <li key={entry.relativePath}>
                      <button
                        type="button"
                        id={`explorer-card-${index}`}
                        role="option"
                        aria-selected={isSelected}
                        tabIndex={index === focusIndex ? 0 : -1}
                        title={entry.name}
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData(
                            'text/explorer-paths',
                            JSON.stringify(
                              selected.has(entry.relativePath)
                                ? [...selected]
                                : [entry.relativePath],
                            ),
                          )
                        }}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          if (event.dataTransfer.files?.length) return
                          const raw = event.dataTransfer.getData('text/explorer-paths')
                          if (!raw || entry.kind !== 'dir') return
                          try {
                            const paths = JSON.parse(raw) as string[]
                            void filesApi()
                              .explorer!.paste({
                                sources: paths,
                                targetDir: entry.relativePath,
                                mode: event.ctrlKey ? 'copy' : 'move',
                              })
                              .then(() => {
                                toast.success(event.ctrlKey ? 'Copiado.' : 'Movido com arraste.')
                                invalidate.all()
                                void refetch()
                              })
                              .catch((error: unknown) => toast.error(errorMessage(error)))
                          } catch {
                            // ignora payload inválido
                          }
                        }}
                        className={`group relative flex min-h-[108px] w-full flex-col items-center gap-1 rounded-[var(--pv-radius-sm)] border p-2 text-center transition-[background-color,border-color,box-shadow] duration-[var(--pv-dur-fast)] hover:border-[var(--pv-border-strong)] hover:bg-[var(--pv-panel-2)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pv-accent-solid)] active:scale-[0.97] ${isSelected ? 'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)]' : 'border-transparent'}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          handleCardClick(entry, event.ctrlKey || event.metaKey || event.shiftKey)
                        }}
                        onDoubleClick={() => openEntry(entry)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            event.stopPropagation()
                            openEntry(entry)
                          }
                        }}
                        onContextMenu={(event) => openMenu(event, entry)}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          tabIndex={-1}
                          onChange={() => toggleSelect(entry.relativePath, true)}
                          onClick={(event) => event.stopPropagation()}
                          aria-label={`Selecionar ${entry.name}`}
                          className={`absolute left-1.5 top-1.5 h-4 w-4 accent-[var(--pv-accent-solid)] transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 ${isSelected ? 'opacity-100' : 'opacity-0'}`}
                        />
                        <span className="flex h-10 w-10 items-center justify-center rounded-[var(--pv-radius-xs)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)]">
                          <FileKindIcon entry={entry} open={isSelected} />
                        </span>
                        <span className="line-clamp-2 w-full break-words text-[11px] font-medium leading-tight">
                          {entry.name}
                        </span>
                        <span className="pv-num text-[10px] text-[var(--pv-faint)]">
                          {entry.kind === 'file'
                            ? formatBytes(entry.sizeBytes)
                            : formatDate(entry.modifiedAt)}
                        </span>
                        {entry.status ? (
                          <span className="absolute right-1 top-1">
                            <Badge variant="secondary">{entry.status}</Badge>
                          </span>
                        ) : null}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div
            className="mt-2 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-1.5 text-[11px] text-[var(--pv-muted)]"
            aria-live="polite"
          >
            <span>
              {total} item(ns)
              {selected.size > 0 ? ` · ${selected.size} selecionado(s)` : ''}
            </span>
            {!allowed ? <span>Somente leitura fora da pasta do cliente.</span> : null}
            <span className="ml-auto hidden sm:inline">
              Duplo-clique abre · Enter abre · F2 renomeia · Delete quarentena · Backspace volta
            </span>
          </div>
        </div>
      </div>

      {menu ? (
        <div
          role="menu"
          aria-label={menu.entry ? `Ações de ${menu.entry.name}` : 'Ações da pasta'}
          className="pv-floating fixed z-50 min-w-60 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] p-1.5 shadow-[var(--pv-shadow-lg)]"
          style={{ left: menu.x, top: menu.y }}
        >
          {menu.entry?.kind === 'dir' ? (
            <button
              role="menuitem"
              className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
              onClick={() => {
                navigate(menu.entry!.relativePath)
                setMenu(null)
              }}
            >
              <FolderOpen className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Abrir pasta
              (Enter)
            </button>
          ) : null}
          {menu.entry?.kind === 'file' ? (
            <>
              <button
                role="menuitem"
                className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
                onClick={() => {
                  const current = menu.entry!
                  setMenu(null)
                  void doPreview(current)
                }}
              >
                <Eye className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Visualizar no sistema
              </button>
              <button
                role="menuitem"
                disabled={!menu.entry.fileId}
                title={
                  menu.entry.fileId
                    ? 'Parametrizar documento'
                    : 'Disponível apenas para arquivos indexados'
                }
                className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)] disabled:opacity-40"
                onClick={() => {
                  const current = menu.entry!
                  setMenu(null)
                  setParamObligationId('')
                  setParamCompetence('')
                  setParameterizeEntry(current)
                }}
              >
                <Settings2 className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Parametrizar
                documento
              </button>
            </>
          ) : null}
          {menu.entry || selected.size > 0 ? (
            <>
              <button
                role="menuitem"
                className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
                onClick={() => {
                  const paths = menu.entry ? [menu.entry.relativePath] : [...selected]
                  setClipboard({ paths, mode: 'copy' })
                  setMenu(null)
                  toast.info(`${paths.length} copiado(s). Use Colar na pasta de destino.`)
                }}
              >
                <Copy className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Copiar (Ctrl+C)
              </button>
              <button
                role="menuitem"
                disabled={!allowed}
                className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)] disabled:opacity-40"
                onClick={() => {
                  const paths = menu.entry ? [menu.entry.relativePath] : [...selected]
                  setClipboard({ paths, mode: 'move' })
                  setMenu(null)
                  toast.info(`${paths.length} recortado(s). Use Colar para mover.`)
                }}
              >
                <Scissors className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Cortar (Ctrl+X)
              </button>
            </>
          ) : null}
          <button
            role="menuitem"
            disabled={!clipboard?.paths.length || !allowed}
            className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)] disabled:opacity-40"
            onClick={() => {
              setMenu(null)
              void doPaste()
            }}
          >
            <ClipboardPaste className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Colar (Ctrl+V)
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
            <FolderPlus className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Nova pasta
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
                <Pencil className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Renomear (F2)
              </button>
              {menu.entry.kind === 'file' ? (
                <button
                  role="menuitem"
                  className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
                  onClick={() => {
                    const current = menu.entry!
                    setMenu(null)
                    void doDownload(current)
                  }}
                >
                  <Download className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Baixar /
                  Exportar
                </button>
              ) : null}
              <button
                role="menuitem"
                className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
                onClick={() => {
                  const current = menu.entry!
                  setMenu(null)
                  void doProperties(current)
                }}
              >
                <Info className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Propriedades
              </button>
              <button
                role="menuitem"
                className="w-full rounded-lg px-3 py-2 text-left text-xs text-[var(--pv-danger)] hover:bg-[var(--pv-danger-soft)]"
                onClick={() => {
                  const targets = menu.entry ? [menu.entry] : selectedEntries
                  setDeleting(targets.length ? targets : menu.entry ? [menu.entry] : null)
                  setMenu(null)
                }}
              >
                <Trash2 className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Excluir (Delete)
              </button>
            </>
          ) : selectedEntries.length > 0 ? (
            <>
              <button
                role="menuitem"
                className="w-full rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--pv-panel-2)]"
                onClick={() => {
                  setMenu(null)
                  void doDownload(selectedEntries)
                }}
              >
                <Download className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Baixar{' '}
                {selectedEntries.length} arquivo(s)
              </button>
              <button
                role="menuitem"
                className="w-full rounded-lg px-3 py-2 text-left text-xs text-[var(--pv-danger)] hover:bg-[var(--pv-danger-soft)]"
                onClick={() => {
                  setDeleting(selectedEntries)
                  setMenu(null)
                }}
              >
                <Trash2 className="mr-2 inline h-3.5 w-3.5" aria-hidden="true" /> Excluir seleção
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
            <DialogTitle>
              Excluir{' '}
              {deleting?.length === 1 ? deleting[0]?.name : `${deleting?.length ?? 0} itens`}?
            </DialogTitle>
            <DialogDescription>
              Os itens são movidos para quarentena, recuperáveis depois. Nada é apagado do disco.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-40 space-y-1 overflow-auto rounded-lg border border-[var(--pv-border)] p-2 text-xs pv-scroll">
            {(deleting ?? []).map((entry) => (
              <li key={entry.relativePath} className="truncate font-mono">
                {entry.relativePath}
              </li>
            ))}
          </ul>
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

      <Dialog
        open={previewEntry !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewEntry(null)
            setPreviewData(null)
          }
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-4xl">
          <DialogHeader>
            <DialogTitle className="truncate">{previewEntry?.name ?? 'Visualizar'}</DialogTitle>
            <DialogDescription>
              Visualização interna — o arquivo permanece no disco. Nada é alterado.
              {previewData?.truncated ? ' Prévia limitada aos primeiros 10 MB.' : ''}
            </DialogDescription>
          </DialogHeader>
          {!previewData ? (
            <p className="py-8 text-center text-sm text-[var(--pv-muted)]">Carregando prévia…</p>
          ) : previewData.mime.startsWith('text/') ? (
            <pre className="pv-scroll max-h-[60vh] overflow-auto rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3 text-xs whitespace-pre-wrap">
              {Buffer.from(previewData.bytesBase64, 'base64').toString('utf-8').slice(0, 20000)}
            </pre>
          ) : previewData.mime.startsWith('image/') && previewUrl ? (
            <img
              src={previewUrl}
              alt={`Prévia de ${previewEntry?.name}`}
              className="max-h-[60vh] w-full rounded-lg border object-contain"
            />
          ) : previewUrl ? (
            <iframe
              title={`Prévia de ${previewEntry?.name}`}
              src={previewUrl}
              className="h-[60vh] w-full rounded-lg border"
            />
          ) : (
            <p className="py-8 text-center text-sm">Prévia indisponível para este tipo.</p>
          )}
          <DialogFooter>
            <Button
              variant="secondary"
              onClick={() => doProperties(previewEntry!)}
              disabled={!previewEntry}
            >
              Propriedades
            </Button>
            <Button
              variant="secondary"
              onClick={() => previewEntry && void doDownload(previewEntry)}
              disabled={!previewEntry}
            >
              <Download className="h-4 w-4" /> Baixar
            </Button>
            <Button
              onClick={() => {
                setPreviewEntry(null)
                setPreviewData(null)
              }}
            >
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={propertiesEntry !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPropertiesEntry(null)
            setPropertiesData(null)
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="truncate">Propriedades — {propertiesEntry?.name}</DialogTitle>
            <DialogDescription>
              Caminho relativo, vínculo e auditoria. Sem caminho absoluto.
            </DialogDescription>
          </DialogHeader>
          {!propertiesData ? (
            <p className="py-6 text-center text-sm text-[var(--pv-muted)]">Carregando…</p>
          ) : (
            <dl className="grid gap-2 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">Caminho relativo</dt>
                <dd className="truncate font-mono">{propertiesEntry?.relativePath}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">Tamanho</dt>
                <dd>{formatBytes(propertiesData.sizeBytes)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">Modificado</dt>
                <dd>{formatDate(propertiesData.modifiedAt)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">Cliente</dt>
                <dd className="truncate">
                  {propertiesData.clientName ?? propertiesEntry?.clientId ?? '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">Obrigação</dt>
                <dd>{propertiesData.obligationLabel ?? '—'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">Competência</dt>
                <dd>{propertiesData.competence ?? '—'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">Protocolo</dt>
                <dd className="font-mono">{propertiesData.protocolo ?? '—'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">Status</dt>
                <dd>{propertiesData.protocolStatus ?? propertiesEntry?.status ?? '—'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--pv-muted)]">SHA-256</dt>
                <dd className="truncate font-mono">{propertiesData.sha256?.slice(0, 16)}…</dd>
              </div>
            </dl>
          )}
          <DialogFooter>
            <Button
              onClick={() => {
                setPropertiesEntry(null)
                setPropertiesData(null)
              }}
            >
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={parameterizeEntry !== null}
        onOpenChange={(open) => !open && setParameterizeEntry(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Parametrizar — {parameterizeEntry?.name}</DialogTitle>
            <DialogDescription>
              Vincule à obrigação e informe a competência. A conferência completa continua no painel
              de Obrigações.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <label className="grid gap-1 text-xs font-bold">
              Obrigação
              <Select
                value={paramObligationId}
                onChange={(event) => setParamObligationId(event.target.value)}
                aria-label="Obrigação de destino"
              >
                <option value="">Selecione…</option>
                {(obligations ?? []).map((obligation) => (
                  <option key={obligation.id} value={obligation.id}>
                    {obligation.sigla} · {obligation.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="grid gap-1 text-xs font-bold">
              Competência (AAAA-MM)
              <Input
                value={paramCompetence}
                onChange={(event) => setParamCompetence(event.target.value)}
                placeholder="2026-01"
                aria-label="Competência"
              />
            </label>
            <p className="text-[11px] text-[var(--pv-muted)]">
              Cliente:{' '}
              {(clients ?? []).find((client) => client.id === parameterizeEntry?.clientId)?.name ??
                parameterizeEntry?.clientId ??
                '—'}
            </p>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setParameterizeEntry(null)}>
              Cancelar
            </Button>
            <Button onClick={() => void doParameterize()} disabled={!paramObligationId || busy}>
              <Upload className="h-4 w-4" /> Vincular
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {reviewItem && paramObligationId ? (
        <DocumentReviewDialog
          open={false}
          onOpenChange={() => undefined}
          item={null}
          clientName=""
        />
      ) : null}
    </section>
  )
}
