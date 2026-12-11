'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Folder, FolderOpen, Paperclip, Upload } from 'lucide-react'
import type { Client } from '@shared/types'
import type { ClientFolderInfo, ClientFoldersView } from '@shared/client-folders'
import { errorMessage } from '@/lib/api'
import { friendlyFileError } from '@/lib/files-api'
import { useClientFolders, useFileAttach } from '@/lib/files-queries'
import { useClientPartners } from '@/lib/queries'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ScreenSkeleton } from '@/components/ui/primitives'

const MAX_BYTES = 50 * 1024 * 1024

/** Converte arquivo em base64 sem manter bytes a mais do que o necessário. */
function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function FolderRow({
  folder,
  selected,
  onSelect,
}: {
  folder: ClientFolderInfo
  selected: boolean
  onSelect: (folder: ClientFolderInfo) => void
}) {
  const depth = folder.relativeToClient.split(/[\\/]/).length - 1
  const Icon = folder.kind === 'partner' ? Folder : selected ? FolderOpen : Folder
  return (
    <button
      type="button"
      onClick={() => onSelect(folder)}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
        selected
          ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
          : 'hover:bg-[var(--pv-panel-2)]'
      }`}
      style={{ paddingLeft: `${8 + depth * 14}px` }}
      title={folder.relativeToClient}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">
        {folder.relativeToClient.split(/[\\/]/).pop()}
      </span>
      {folder.kind === 'partner' ? (
        <Badge variant="outline" className="shrink-0">
          sócio
        </Badge>
      ) : null}
    </button>
  )
}

/**
 * Modal de informações do cliente: mostra a arquitetura padrão de pastas já
 * semeada na raiz e permite anexar documentos manualmente à pasta escolhida.
 */
export function ClientDocumentsDialog({
  open,
  onOpenChange,
  client,
  enabled,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  client: Client | null
  enabled: boolean
}) {
  const clientId = open && enabled ? (client?.id ?? null) : null
  // Sócio não recebe pasta própria na raiz: os documentos dele vivem dentro da
  // pasta da empresa (DOCUMENTAÇÃO SOCIAL › sócios). Detecta antes de consultar
  // a árvore do cliente para explicar em vez de mostrar erro.
  const partnerQuery = useClientPartners(undefined, { enabled: open && enabled })
  const partnerLink = clientId
    ? partnerQuery.data?.find((link) => link.partnerId === clientId)
    : undefined
  // Enquanto os vínculos não resolvem não dá para saber se o cliente é sócio;
  // consultar a árvore nesse intervalo faria o Main lançar CONFLICT e piscar erro.
  const partnerLookupPending =
    Boolean(clientId) && partnerQuery.data === undefined && !partnerQuery.isError
  const { data, isLoading, isError, refetch } = useClientFolders(
    clientId ? { clientId } : null,
    enabled && !partnerLookupPending && !partnerLink,
  )
  const attach = useFileAttach()
  const [selectedPath, setSelectedPath] = React.useState('')
  const [file, setFile] = React.useState<File | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (!open) return
    setSelectedPath('')
    setFile(null)
    setBusy(false)
  }, [open, clientId])

  React.useEffect(() => {
    if (!data) return
    setSelectedPath((current) =>
      data.folders.some((item) => item.relativePath === current)
        ? current
        : (data.folders[0]?.relativePath ?? ''),
    )
  }, [data])

  const selected = data?.folders.find((folder) => folder.relativePath === selectedPath)

  const submit = async () => {
    if (!client || !selected || !file) return
    if (file.size > MAX_BYTES) {
      toast.error('Arquivo muito grande (limite de 50 MB).')
      return
    }
    setBusy(true)
    try {
      const bytesBase64 = await readAsBase64(file)
      await attach.mutateAsync({
        clientId: client.id,
        relativeDir: selected.relativePath,
        fileName: file.name,
        bytesBase64,
      })
      toast.success('Documento anexado à pasta do cliente.', {
        description: selected.relativeToClient,
      })
      setFile(null)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Documentos de {client?.name ?? 'cliente'}</DialogTitle>
          <DialogDescription>
            Arquitetura padrão semeada no diretório raiz. Selecione uma pasta para anexar um
            documento — o sistema cria as pastas que estiverem faltando e registra a operação na
            auditoria.
          </DialogDescription>
        </DialogHeader>

        {!enabled ? (
          <p className="rounded-xl border border-dashed border-[var(--pv-border)] p-6 text-center text-sm text-[var(--pv-muted)]">
            O módulo Arquivos está desativado em Configurações → Arquivos e retenção.
          </p>
        ) : partnerLookupPending ? (
          <ScreenSkeleton variant="detail" />
        ) : partnerLink ? (
          <Alert variant="info" title="Sócio não tem pasta própria">
            {client?.name ?? 'Este cliente'} é sócio de {partnerLink.companyName}. Os documentos
            dele ficam em DOCUMENTAÇÃO SOCIAL › sócios, dentro da pasta da empresa. Abra os
            documentos pela empresa ou sincronize a estrutura em Configurações → Diretório e pastas
            dos clientes.
          </Alert>
        ) : isLoading ? (
          <ScreenSkeleton variant="detail" />
        ) : isError ? (
          <div className="space-y-3 rounded-xl border border-[var(--pv-danger-border)] p-4 text-center text-sm">
            <p>Não foi possível carregar as pastas do cliente.</p>
            <Button variant="secondary" size="sm" onClick={() => void refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="min-h-[240px] rounded-xl border border-[var(--pv-border)] p-2 pv-scroll sm:max-h-[320px] sm:overflow-y-auto">
              <p className="px-2 py-1 text-xs font-bold text-[var(--pv-muted)]">
                {client?.name} › pastas
              </p>
              {(data as ClientFoldersView | undefined)?.folders.map((folder) => (
                <FolderRow
                  key={folder.relativePath}
                  folder={folder}
                  selected={folder.relativePath === selectedPath}
                  onSelect={(item) => setSelectedPath(item.relativePath)}
                />
              ))}
            </div>
            <div className="space-y-4 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-4">
              <div>
                <p className="text-xs font-bold text-[var(--pv-muted)]">Pasta de destino</p>
                <p className="mt-1 break-all font-mono text-xs">
                  {selected?.relativeToClient ?? 'Selecione uma pasta'}
                </p>
              </div>
              <label className="block cursor-pointer rounded-xl border border-dashed border-[var(--pv-border-strong)] p-4 text-center text-xs text-[var(--pv-muted)] transition-colors hover:border-brand-300 hover:bg-[var(--pv-accent-soft)]">
                <Upload className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
                <span className="block font-medium text-[var(--pv-text)]">
                  {file ? file.name : 'Escolher documento'}
                </span>
                <span className="mt-1 block">PDF, imagem, Office ou texto · até 50 MB</span>
                <input
                  type="file"
                  className="sr-only"
                  aria-label="Documento para anexar"
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                />
              </label>
              <p className="text-[11px] leading-relaxed text-[var(--pv-muted)]">
                O arquivo é gravado na pasta escolhida sem sobrescrever documentos existentes —
                colisões recebem sufixo <span className="font-mono">(2)</span>.
              </p>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Fechar
          </Button>
          <Button onClick={() => void submit()} disabled={busy || !file || !selected}>
            <Paperclip className="h-4 w-4" aria-hidden="true" />
            {busy ? 'Anexando…' : 'Anexar documento'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
