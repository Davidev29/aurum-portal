'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FolderCog, FolderOpen, Plus } from 'lucide-react'
import { FILES_UI_STRINGS, filesApi, friendlyFileError } from '@/lib/files-api'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useInvalidate, useSettings } from '@/lib/queries'
import { useEnsureClientFolders, useInvalidateFiles, useTemplatesList } from '@/lib/files-queries'
import { RootPreviewDialog } from '@/components/files/root-preview-dialog'
import { FoldersSeedingPanel, type SeedingStep } from '@/components/files/folders-seeding-panel'
import { TemplateDialog } from '@/components/files/template-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { FilesRootConfig } from '@shared/types'
import type { ClientFoldersProgressEvent, ClientFoldersSeedReport } from '@shared/client-folders'
import type { RootPreviewResult } from '@/lib/files-api'

const SETTLED_HOLD_MS = 1200

/**
 * Área dedicada de armazenamento do módulo Arquivos (Configurações →
 * diretório raiz, arquitetura de pastas, sincronização e modelos).
 * A página Arquivos fica só com o explorador.
 */
export function FilesStorageCard() {
  const { data: settings } = useSettings()
  const enabled = settings?.filesModuleEnabled === true
  const invalidate = useInvalidateFiles()
  const invalidateApp = useInvalidate()
  const [root, setRoot] = React.useState<FilesRootConfig | null>(settings?.filesRoot ?? null)
  const [validating, setValidating] = React.useState(false)
  const [templateOpen, setTemplateOpen] = React.useState(false)
  const [seedReport, setSeedReport] = React.useState<ClientFoldersSeedReport | null>(null)
  const [preview, setPreview] = React.useState<RootPreviewResult | null>(null)
  const [previewOpen, setPreviewOpen] = React.useState(false)
  const syncFolders = useEnsureClientFolders()
  const { data: templates } = useTemplatesList(undefined, enabled)

  const [seeding, setSeeding] = React.useState(false)
  const [settled, setSettled] = React.useState(false)
  const [seedProgress, setSeedProgress] = React.useState<ClientFoldersProgressEvent | null>(null)
  const [seedSteps, setSeedSteps] = React.useState<SeedingStep[]>([])
  const settleTimer = React.useRef<number | undefined>(undefined)
  const invalidateRef = React.useRef(invalidate)
  invalidateRef.current = invalidate
  const invalidateAppRef = React.useRef(invalidateApp)
  invalidateAppRef.current = invalidateApp

  React.useEffect(() => {
    setRoot(settings?.filesRoot ?? null)
  }, [settings?.filesRoot])

  React.useEffect(() => {
    const api = aurumBitPortal().events
    if (!api.onFilesFoldersProgress) return
    return api.onFilesFoldersProgress((event) => {
      setSeedProgress(event)
      if (event.phase === 'start') {
        setSeedSteps([])
        return
      }
      if (event.phase === 'client') {
        setSeedSteps((current) => [
          ...current,
          {
            clientName: event.clientName ?? 'Cliente',
            clientFolder: event.clientFolder,
            foldersCreated: event.foldersCreated,
          },
        ])
        return
      }
      if (event.phase === 'done' || event.phase === 'error') {
        setSettled(true)
        void invalidateAppRef.current.settings()
        void invalidateRef.current.foldersTree()
        if (settleTimer.current) window.clearTimeout(settleTimer.current)
        settleTimer.current = window.setTimeout(() => {
          setSeeding(false)
          setSettled(false)
        }, SETTLED_HOLD_MS)
      }
    })
  }, [])

  React.useEffect(
    () => () => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
    },
    [],
  )

  /** Executa uma operação que semeia pastas e anima o progresso. */
  const withSeeding = async (action: () => Promise<void>): Promise<void> => {
    if (settleTimer.current) window.clearTimeout(settleTimer.current)
    setSeeding(true)
    setSettled(false)
    setSeedProgress(null)
    setSeedSteps([])
    try {
      await action()
    } finally {
      // Garante o fechamento mesmo se o Main não emitir `done` (erro antes do start).
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
      settleTimer.current = window.setTimeout(() => {
        setSeeding(false)
        setSettled(false)
      }, SETTLED_HOLD_MS)
    }
  }

  const syncClientFolders = async () => {
    await withSeeding(async () => {
      try {
        const report = await syncFolders.mutateAsync({})
        setSeedReport(report ?? null)
        toast.success('Estrutura de pastas sincronizada.', {
          description: report
            ? `${report.clients} cliente(s) • ${report.created} pasta(s) criada(s) • ${report.alreadyPresent} já existiam`
            : undefined,
        })
      } catch (error) {
        toast.error(friendlyFileError(error) || errorMessage(error))
      }
    })
  }

  const pickRoot = async () => {
    setValidating(true)
    try {
      const result = await filesApi().pickRoot()
      if (!result) {
        toast.info('Nenhum diretório foi escolhido.')
        return
      }
      setPreview(result)
      setPreviewOpen(true)
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setValidating(false)
    }
  }

  const applyPreview = async () => {
    if (!preview?.valid) return
    setPreviewOpen(false)
    await withSeeding(async () => {
      try {
        const saved = await filesApi().setRoot({ path: preview.path, adopt: true })
        setRoot(saved)
        await invalidateApp.settings()
        await invalidate.all()
        await invalidate.foldersTree()
        setSeedReport(null)
        toast.success('Diretório adotado e sincronizado sem sobrescrever nada.')
      } catch (error) {
        toast.error(friendlyFileError(error) || errorMessage(error))
      }
    })
  }

  return (
    <div className="space-y-4">
      <section
        aria-label="Configuração do diretório raiz"
        className="flex flex-wrap items-center gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4"
      >
        <FolderCog className="h-5 w-5 text-[var(--pv-accent)]" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold">{FILES_UI_STRINGS.rootDirectory}</p>
          <p className="truncate font-mono text-[11px] text-[var(--pv-muted)]">
            {root?.canonicalPath ?? 'Nenhum diretório validado'}
          </p>
        </div>
        <Badge variant={root ? 'success' : 'warning'}>
          {root ? 'Validado' : 'Não configurado'}
        </Badge>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void pickRoot()}
          disabled={!enabled || validating || seeding}
        >
          {validating ? 'Validando…' : FILES_UI_STRINGS.validateRoot}
        </Button>
      </section>

      {seeding ? (
        <FoldersSeedingPanel progress={seedProgress} steps={seedSteps} settled={settled} />
      ) : null}

      <section
        aria-label="Arquitetura padrão de pastas por cliente"
        className="flex flex-wrap items-center gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4"
      >
        <FolderOpen className="h-5 w-5 text-[var(--pv-accent)]" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold">Arquitetura de pastas por cliente</p>
          <p className="mt-0.5 text-xs text-[var(--pv-muted)]">
            Cada cliente recebe ARMAZENAMENTO, DEPARTAMENTOS (FISCAL, CONTABIL, PESSOAL),
            DOCUMENTAÇÃO DA EMPRESA (CONTRATOS SOCIAIS) e DOCUMENTAÇÃO SOCIAL › sócios — com uma
            pasta por sócio vinculado. Nada é apagado na sincronização.
          </p>
          {seedReport ? (
            <p className="mt-1 text-[11px] text-[var(--pv-muted)]">
              Última sincronização: {seedReport.clients} cliente(s), {seedReport.created} criada(s),{' '}
              {seedReport.alreadyPresent} já existiam, {seedReport.renamed} renomeada(s).
            </p>
          ) : null}
        </div>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void syncClientFolders()}
          disabled={!enabled || syncFolders.isPending || seeding}
        >
          {syncFolders.isPending ? 'Sincronizando…' : 'Sincronizar pastas'}
        </Button>
      </section>

      <section aria-label="Modelos de documento" className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold text-[var(--pv-muted)]">Modelos:</span>
        {(templates ?? []).map((template) => (
          <Badge key={template.id} variant="secondary">
            {template.name} · v{template.version}
          </Badge>
        ))}
        <Button size="sm" variant="secondary" onClick={() => setTemplateOpen(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          Novo modelo
        </Button>
      </section>

      <RootPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        preview={preview}
        busy={false}
        onConfirm={() => void applyPreview()}
      />
      <TemplateDialog open={templateOpen} onOpenChange={setTemplateOpen} />
    </div>
  )
}
