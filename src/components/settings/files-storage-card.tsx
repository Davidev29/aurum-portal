'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FolderCog, FolderOpen, Plus } from 'lucide-react'
import { FILES_UI_STRINGS, filesApi } from '@/lib/files-api'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useInvalidate, useSettings } from '@/lib/queries'
import { useEnsureClientFolders, useInvalidateFiles, useTemplatesList } from '@/lib/files-queries'
import { createSeedingProgressGate } from '@/lib/files/progress-gate'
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
export function FilesStorageCard({
  onBusyChange,
}: {
  /** Avisa a página quando adoção/semeadura está em andamento (bloqueia Salvar/Restaurar). */
  onBusyChange?: (busy: boolean) => void
}) {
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
  const [applying, setApplying] = React.useState(false)
  const [applyError, setApplyError] = React.useState<string | null>(null)
  const syncFolders = useEnsureClientFolders()
  const { data: templates } = useTemplatesList(undefined, enabled)

  const [seeding, setSeeding] = React.useState(false)
  const [settled, setSettled] = React.useState(false)
  const [seedProgress, setSeedProgress] = React.useState<ClientFoldersProgressEvent | null>(null)
  const [seedSteps, setSeedSteps] = React.useState<SeedingStep[]>([])
  const settleTimer = React.useRef<number | undefined>(undefined)
  // Uma operação de semeadura por vez, mesmo com cliques/retentativas rápidas.
  const operationRef = React.useRef(false)
  const applyingRef = React.useRef(false)
  // Só aceita progresso depois de um `start` da operação corrente.
  const progressGate = React.useRef(createSeedingProgressGate())
  const invalidateRef = React.useRef(invalidate)
  invalidateRef.current = invalidate
  const invalidateAppRef = React.useRef(invalidateApp)
  invalidateAppRef.current = invalidateApp

  React.useEffect(() => {
    setRoot(settings?.filesRoot ?? null)
  }, [settings?.filesRoot])

  // A página de Configurações bloqueia Salvar/Restaurar enquanto isso durar.
  React.useEffect(() => {
    onBusyChange?.(seeding || applying)
  }, [onBusyChange, seeding, applying])

  React.useEffect(() => {
    const api = aurumBitPortal().events
    if (!api.onFilesFoldersProgress) return
    const gate = progressGate.current
    const unsubscribe = api.onFilesFoldersProgress((event) => {
      // Sem correlação com a operação corrente, um `client`/`done` de outra
      // semeadura (ex.: salvar cliente) não pode esconder este painel.
      if (!gate.accept(event)) return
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
          // Ainda há operação em voo: o finally dela reprograma o fechamento.
          if (operationRef.current) return
          progressGate.current.reset()
          setSeeding(false)
          setSettled(false)
        }, SETTLED_HOLD_MS)
      }
    })
    return () => {
      unsubscribe()
      gate.reset()
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
    }
  }, [])

  /** Executa uma operação que semeia pastas e anima o progresso. */
  const withSeeding = async (action: () => Promise<void>): Promise<void> => {
    if (operationRef.current) return
    operationRef.current = true
    if (settleTimer.current) window.clearTimeout(settleTimer.current)
    progressGate.current.begin()
    setSeeding(true)
    setSettled(false)
    setSeedProgress(null)
    setSeedSteps([])
    try {
      await action()
    } finally {
      operationRef.current = false
      // Se o Main nunca emitiu `start`, encerra a espera; se emitiu, ainda
      // aceita o `done`/`error` que pode chegar depois da promessa resolver.
      progressGate.current.finish()
      // Garante o fechamento mesmo se o Main não emitir `done` (erro antes do start).
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
      settleTimer.current = window.setTimeout(() => {
        progressGate.current.reset()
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
        toast.error(errorMessage(error))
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
      setApplyError(null)
      setPreview(result)
      setPreviewOpen(true)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setValidating(false)
    }
  }

  const applyPreview = async () => {
    if (!preview?.valid || applyingRef.current) return
    applyingRef.current = true
    setApplying(true)
    setApplyError(null)
    // Uma falha ao atualizar a tela não pode esconder o resultado do setRoot:
    // allSettled garante que as três invalidações são tentadas.
    const refreshRootViews = () =>
      Promise.allSettled([invalidateApp.settings(), invalidate.all(), invalidate.foldersTree()])
    try {
      await withSeeding(async () => {
        try {
          const saved = await filesApi().setRoot({ path: preview.path, adopt: true })
          setRoot(saved)
          await refreshRootViews()
          setSeedReport(null)
          toast.success('Diretório adotado e sincronizado sem sobrescrever nada.')
          // Só fecha quando a operação realmente concluiu.
          setPreviewOpen(false)
        } catch (error) {
          const message = errorMessage(error)
          setApplyError(message)
          toast.error(message)
          // A raiz pode ter sido salva antes de a semeadura falhar: reflete o
          // estado real do Main mesmo em erro e mantém a prévia para retentar.
          await refreshRootViews()
        }
      })
    } finally {
      applyingRef.current = false
      setApplying(false)
    }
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
        onOpenChange={(open) => {
          if (applying) return
          setPreviewOpen(open)
          if (!open) setApplyError(null)
        }}
        preview={preview}
        busy={applying}
        error={applyError}
        onConfirm={() => void applyPreview()}
      />
      <TemplateDialog open={templateOpen} onOpenChange={setTemplateOpen} />
    </div>
  )
}
