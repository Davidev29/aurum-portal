'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FileUp, FolderOpen, Plus } from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { FILES_UI_STRINGS, filesApi, friendlyFileError, jobsApi } from '@/lib/files-api'
import { useFilesList, useJobSubmit } from '@/lib/files-queries'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FileRow } from './file-row'
import { TemplateDialog } from './template-dialog'
import { ArchivePreviewDialog } from './archive-preview-dialog'
import type { ArchivePreview, FileEntry } from '@shared/types'

export interface FilesSectionProps {
  clientId: string
  clientName: string
  obligationId?: string
  competence?: string
}

/** Seção "Arquivos" reutilizável no modal/página do cliente e na obrigação. */
export function FilesSection({
  clientId,
  clientName,
  obligationId,
  competence,
}: FilesSectionProps) {
  const { data, isLoading } = useFilesList({ clientId, limit: 50 })
  const [preview, setPreview] = React.useState<ArchivePreview | null>(null)
  const [templateOpen, setTemplateOpen] = React.useState(false)
  const [attaching, setAttaching] = React.useState<FileEntry | null>(null)
  const submit = useJobSubmit()

  const upload = async (file: File) => {
    try {
      const buffer = await file.arrayBuffer()
      let binary = ''
      const bytes = new Uint8Array(buffer)
      const chunk = 0x8000
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
      }
      const staging = await jobsApi().upload({
        fileName: file.name,
        bytesBase64: window.btoa(binary),
      })
      if (!obligationId) {
        toast.success('Arquivo enviado para staging. Nada foi movido ainda.')
        return
      }
      const result = await submit.mutateAsync({
        kind: 'archive',
        clientId,
        obligationId,
        sourcePath: staging.stagingPath,
        preconfirm: true,
      })
      if ('targetRelativePath' in result) {
        setPreview(result as ArchivePreview)
      } else {
        toast.success('Arquivo na fila de processamento.')
      }
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const attach = async (file: FileEntry) => {
    if (!obligationId) return
    try {
      const result = await submit.mutateAsync({
        kind: 'archive',
        clientId,
        obligationId,
        sourcePath: file.relativePath,
        preconfirm: true,
      })
      if ('targetRelativePath' in result) setPreview(result as ArchivePreview)
      setAttaching(null)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  return (
    <section aria-label={`Arquivos de ${clientName}`} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <FolderOpen className="h-5 w-5 text-[var(--pv-accent)]" aria-hidden="true" />
        <h3 className="text-sm font-bold">Arquivos</h3>
        <Badge variant="info">em nome de {clientName}</Badge>
        <span className="ml-auto text-[11px] text-[var(--pv-muted)]">
          {FILES_UI_STRINGS.onBehalf(clientName)}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <label className="pv-btn inline-flex h-11 cursor-pointer items-center gap-2 rounded-[var(--pv-radius-control)] bg-[var(--pv-accent-solid)] px-4 text-sm font-semibold text-[var(--pv-on-accent)]">
          <FileUp className="h-4 w-4" aria-hidden="true" />
          Anexar arquivo
          <input
            type="file"
            className="sr-only"
            aria-label="Anexar arquivo"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void upload(file)
            }}
          />
        </label>
        <Button variant="secondary" size="lg" onClick={() => setTemplateOpen(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          Importar modelo de documento
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-[var(--pv-muted)]">Carregando arquivos…</p>
      ) : (data?.items ?? []).length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--pv-border-strong)] p-4 text-sm text-[var(--pv-muted)]">
          Nenhum arquivo para este cliente.
        </p>
      ) : (
        <div role="tree" aria-label={`Arquivos de ${clientName}`} className="space-y-2">
          {(data?.items ?? []).map((file) => (
            <FileRow
              key={file.id}
              file={file}
              busy={submit.isPending}
              onReveal={(target) =>
                void filesApi()
                  .reveal({ id: target.id })
                  .catch((error: unknown) => toast.error(errorMessage(error)))
              }
              onRename={(target) =>
                void filesApi()
                  .rename({ id: target.id, storedName: target.storedName })
                  .catch((error: unknown) => toast.error(errorMessage(error)))
              }
              onMove={setAttaching}
              onDelete={(target) =>
                void filesApi()
                  .delete({ id: target.id })
                  .then(() => toast.success('Arquivo movido para quarentena.'))
                  .catch((error: unknown) => toast.error(errorMessage(error)))
              }
              onRestore={(target) =>
                void filesApi()
                  .restore({ id: target.id })
                  .catch((error: unknown) => toast.error(errorMessage(error)))
              }
              onPreview={(target) =>
                toast.info(`${target.storedName} — prévia disponível na área de conferência.`)
              }
            />
          ))}
        </div>
      )}

      {attaching ? (
        <div className="flex items-center gap-2 rounded-lg border border-[var(--pv-border)] p-3">
          <span className="min-w-0 flex-1 truncate text-sm">{attaching.storedName}</span>
          <Button size="sm" onClick={() => void attach(attaching)}>
            Anexar à obrigação
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAttaching(null)}>
            Cancelar
          </Button>
        </div>
      ) : null}

      <TemplateDialog open={templateOpen} onOpenChange={setTemplateOpen} serviceId={undefined} />
      <ArchivePreviewDialog
        preview={preview}
        open={preview !== null}
        onOpenChange={(open) => !open && setPreview(null)}
      />
      {competence ? (
        <p className="text-[11px] text-[var(--pv-faint)]">Competência em edição: {competence}</p>
      ) : null}
    </section>
  )
}
