'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Save } from 'lucide-react'
import { anchorsSchema } from '@shared/contracts'
import { errorMessage } from '@/lib/api'
import { friendlyFileError } from '@/lib/files-api'
import { useTemplateCreate, useTemplateUpdate } from '@/lib/files-queries'
import { AnchorEditor } from './anchor-editor'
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
  const [saving, setSaving] = React.useState(false)

  const create = useTemplateCreate()
  const update = useTemplateUpdate()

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
            ...(stagingPath ? { sourceStagingPath: stagingPath } : {}),
          })
        : await create.mutateAsync({
            name: name.trim(),
            serviceId: serviceId ?? undefined,
            regime,
            anchors: parsed.data,
            sourceHash: hash,
            ...(stagingPath ? { sourceStagingPath: stagingPath } : {}),
          })
      toast.success(
        template ? `Molde atualizado (v${result.version}).` : `Modelo ${result.name} criado.`,
      )
      onSaved?.(result)
      onOpenChange(false)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] max-w-6xl">
        <DialogHeader>
          <DialogTitle>
            {template ? `Editar molde global — ${template.name}` : 'Novo molde global'}
          </DialogTitle>
          <DialogDescription>
            Molde único para todos os clientes: arraste para marcar campos de qualquer tamanho, de
            um caractere à página inteira.
            {template ? ` Versão atual: ${template.version} (salvar cria nova versão).` : ''}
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
