'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FolderCog, FolderOpen, Plus } from 'lucide-react'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { FILES_UI_STRINGS, filesApi, friendlyFileError } from '@/lib/files-api'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useInvalidate, useSettings } from '@/lib/queries'
import {
  useEnsureClientFolders,
  useFoldersTree,
  useInvalidateFiles,
  useTemplatesList,
} from '@/lib/files-queries'
import { FilesExplorer } from '@/components/files/files-explorer'
import { FoldersTree } from '@/components/files/folders-tree'
import { DiskExplorer } from '@/components/files/disk-explorer'
import { RootPreviewDialog } from '@/components/files/root-preview-dialog'
import { FoldersSeedingPanel, type SeedingStep } from '@/components/files/folders-seeding-panel'
import { TemplateDialog } from '@/components/files/template-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScreenSkeleton } from '@/components/ui/primitives'
import type { FilesRootConfig } from '@shared/types'
import { clientFolderSegments } from '@shared/client-folders'
import type { ClientFoldersProgressEvent, ClientFoldersSeedReport } from '@shared/client-folders'
import type { RootPreviewResult } from '@/lib/files-api'

const SETTLED_HOLD_MS = 1200

export default function ArquivosPage() {
  const { data: settings, isLoading } = useSettings()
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
  const { data: tree, isLoading: treeLoading } = useFoldersTree(enabled && Boolean(root))
  const { data: templates } = useTemplatesList(undefined, enabled)

  const [seeding, setSeeding] = React.useState(false)
  const [settled, setSettled] = React.useState(false)
  const [seedProgress, setSeedProgress] = React.useState<ClientFoldersProgressEvent | null>(null)
  const [seedSteps, setSeedSteps] = React.useState<SeedingStep[]>([])
  const [freshFolders, setFreshFolders] = React.useState<Set<string>>(new Set())
  const settleTimer = React.useRef<number | undefined>(undefined)
  const panelRef = React.useRef<HTMLDivElement>(null)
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
        setFreshFolders(new Set())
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
        if (event.clientFolder) {
          const paths = clientFolderSegments().map(
            (segments) => `${event.clientFolder}\\${segments.join('\\')}`,
          )
          setFreshFolders((current) => new Set([...current, ...paths]))
        }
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
          setFreshFolders(new Set())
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

  /** Executa uma operação que semeia pastas e anima o fluxo na própria tela. */
  const withSeeding = async (action: () => Promise<void>): Promise<void> => {
    if (settleTimer.current) window.clearTimeout(settleTimer.current)
    setSeeding(true)
    setSettled(false)
    setSeedProgress(null)
    setSeedSteps([])
    setFreshFolders(new Set())
    window.requestAnimationFrame(() => {
      panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    try {
      await action()
    } finally {
      // Garante o fechamento mesmo se o Main não emitir `done` (erro antes do start).
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
      settleTimer.current = window.setTimeout(() => {
        setSeeding(false)
        setSettled(false)
        setFreshFolders(new Set())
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
    <AppShell>
      <PageHeader
        eyebrow="Trabalho"
        title="Meus Arquivos"
        description="Explorador de documentos por cliente, com protótipos de modelo, dry-run antes de mover e desfazer por 5 minutos."
        icon={<FolderOpen className="h-6 w-6" aria-hidden="true" />}
        actions={
          enabled ? (
            <Button size="sm" onClick={() => setTemplateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Novo modelo
            </Button>
          ) : undefined
        }
      />

      {isLoading ? (
        <ScreenSkeleton variant="detail" />
      ) : !enabled ? (
        <div className="rounded-[var(--pv-radius)] border border-dashed border-[var(--pv-border-strong)] bg-[var(--pv-panel)] p-8 text-center">
          <h2 className="text-base font-bold">{FILES_UI_STRINGS.moduleTitle}</h2>
          <p className="mt-2 text-sm text-[var(--pv-muted)]">
            O módulo vem ligado por padrão e foi desativado nas Configurações. Reative em
            Configurações → Arquivos e retenção para usar o explorador e a automação documental.
          </p>
        </div>
      ) : (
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
              disabled={validating || seeding}
            >
              {validating ? 'Validando…' : FILES_UI_STRINGS.validateRoot}
            </Button>
          </section>

          <div ref={panelRef}>
            {seeding ? (
              <FoldersSeedingPanel progress={seedProgress} steps={seedSteps} settled={settled} />
            ) : null}
          </div>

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
                  Última sincronização: {seedReport.clients} cliente(s), {seedReport.created}{' '}
                  criada(s), {seedReport.alreadyPresent} já existiam, {seedReport.renamed}{' '}
                  renomeada(s).
                </p>
              ) : null}
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void syncClientFolders()}
              disabled={syncFolders.isPending || seeding}
            >
              {syncFolders.isPending ? 'Sincronizando…' : 'Sincronizar pastas'}
            </Button>
          </section>

          {root ? (
            <section aria-label="Pastas dos clientes" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold">Pastas dos clientes</h2>
                <Badge variant="secondary">{tree?.length ?? 0} cliente(s)</Badge>
                {treeLoading ? (
                  <span className="text-xs text-[var(--pv-muted)]">Carregando árvore…</span>
                ) : null}
              </div>
              <FoldersTree
                items={tree ?? []}
                activeClientId={seeding ? (seedProgress?.clientId ?? null) : null}
                freshFolders={seeding ? freshFolders : undefined}
              />
            </section>
          ) : null}

          {root ? <DiskExplorer enabled={enabled} tree={tree ?? []} /> : null}

          {templates && templates.length > 0 ? (
            <section
              aria-label="Modelos de documento"
              className="flex flex-wrap items-center gap-2"
            >
              <span className="text-xs font-bold text-[var(--pv-muted)]">Modelos:</span>
              {templates.map((template) => (
                <Badge key={template.id} variant="secondary">
                  {template.name} · v{template.version}
                </Badge>
              ))}
            </section>
          ) : null}

          <FilesExplorer />
        </div>
      )}

      <RootPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        preview={preview}
        busy={false}
        onConfirm={() => void applyPreview()}
      />
      <TemplateDialog open={templateOpen} onOpenChange={setTemplateOpen} />
    </AppShell>
  )
}
