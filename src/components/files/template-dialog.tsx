'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Copy, Save } from 'lucide-react'
import { anchorsSchema } from '@shared/contracts'
import { errorMessage } from '@/lib/api'
import { FILES_UI_STRINGS, friendlyFileError } from '@/lib/files-api'
import { useClients } from '@/lib/queries'
import { useTemplateCreate, useTemplateReplicate, useTemplateUpdate } from '@/lib/files-queries'
import { AnchorEditor } from './anchor-editor'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import type { DocumentAnchor, DocumentTemplate } from '@shared/types'

export interface TemplateDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  template?: DocumentTemplate | null
  serviceId?: string | null
  onSaved?: (template: DocumentTemplate) => void
}

export function TemplateDialog({
  open,
  onOpenChange,
  template,
  serviceId,
  onSaved,
}: TemplateDialogProps) {
  const [name, setName] = React.useState(template?.name ?? '')
  const [regime, setRegime] = React.useState(template?.regime ?? 'generic')
  const [anchors, setAnchors] = React.useState<DocumentAnchor[]>(template?.anchors ?? [])
  const [sourceHash, setSourceHash] = React.useState('')
  const [stagingPath, setStagingPath] = React.useState('')
  const [replicateClientId, setReplicateClientId] = React.useState('')
  const [saving, setSaving] = React.useState(false)

  const create = useTemplateCreate()
  const update = useTemplateUpdate()
  const replicate = useTemplateReplicate()
  const { data: clients } = useClients()

  React.useEffect(() => {
    if (!open) return
    setName(template?.name ?? '')
    setRegime(template?.regime ?? 'generic')
    setAnchors(template?.anchors ?? [])
    setSourceHash('')
    setStagingPath('')
  }, [open, template])

  const save = async () => {
    setSaving(true)
    try {
      const parsed = anchorsSchema.safeParse(anchors)
      if (!parsed.success) {
        toast.error('Marque ao menos uma âncora válida antes de salvar.')
        return
      }
      const hash = sourceHash || template?.layoutSignature
      if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
        toast.error('Importe o documento modelo para calcular a assinatura de origem.')
        return
      }
      if (!name.trim()) {
        toast.error('Informe o nome do modelo.')
        return
      }
      const result = template
        ? await update.mutateAsync({
            id: template.id,
            name: name.trim(),
            regime,
            anchors: parsed.data,
          })
        : await create.mutateAsync({
            name: name.trim(),
            serviceId: serviceId ?? undefined,
            regime,
            anchors: parsed.data,
            sourceHash: hash,
          })
      toast.success(
        template
          ? `Nova versão ${result.version} salva. A versão anterior foi preservada.`
          : `Modelo ${result.name} criado.`,
      )
      onSaved?.(result)
      onOpenChange(false)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const doReplicate = async () => {
    if (!template || !replicateClientId) return
    try {
      const result = await replicate.mutateAsync({
        templateId: template.id,
        clientIds: [replicateClientId],
      })
      toast.success(`Modelo replicado: ${result.created} criado(s), ${result.skipped} ignorado(s).`)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    }
  }

  const selectableClients = (clients ?? []).filter((client) => client.status === 'active')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] max-w-6xl">
        <DialogHeader>
          <DialogTitle>
            {template ? `Editar modelo — ${template.name}` : FILES_UI_STRINGS.importTemplate}
          </DialogTitle>
          <DialogDescription>
            Arraste para marcar campos de qualquer tamanho: de um caractere à página inteira.
            {template ? ` Versão atual: ${template.version}.` : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-[1fr_180px_160px]">
          <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
            Nome do modelo
            <Input
              value={name}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              aria-label="Nome do modelo"
            />
          </label>
          <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
            Regime
            <Input
              value={regime}
              maxLength={80}
              onChange={(event) => setRegime(event.target.value)}
              aria-label="Regime do modelo"
            />
          </label>
          <div className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
            Serviço
            <Select value={serviceId ?? ''} disabled aria-label="Serviço do modelo">
              <option value="">Vinculado no cadastro</option>
            </Select>
          </div>
        </div>

        <AnchorEditor
          key={template?.id ?? 'novo'}
          initialAnchors={template?.anchors ?? []}
          stagingPath={stagingPath || undefined}
          sourceHash={sourceHash || undefined}
          onAnchorsChange={setAnchors}
          onFilePrepared={(info) => {
            setStagingPath(info.stagingPath)
            setSourceHash(info.sourceHash)
          }}
        />

        {template ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--pv-border)] p-3">
            <Badge variant="secondary">Usado por clientes — salvar como nova versão</Badge>
            <Select
              value={replicateClientId}
              onChange={(event) => setReplicateClientId(event.target.value)}
              aria-label="Cliente para replicar o modelo"
              className="min-w-56"
            >
              <option value="">Selecione o cliente</option>
              {selectableClients.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </Select>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void doReplicate()}
              disabled={!replicateClientId || replicate.isPending}
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
              Replicar
            </Button>
          </div>
        ) : null}

        <DialogFooter>
          <span className="mr-auto text-[11px] text-[var(--pv-faint)]">
            {anchors.length} âncora(s) marcada(s)
          </span>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? <Save className="h-4 w-4 animate-pulse" /> : <Save className="h-4 w-4" />}
            Salvar modelo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
