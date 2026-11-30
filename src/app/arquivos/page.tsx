'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FolderCog, FolderOpen, Plus } from 'lucide-react'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { FILES_UI_STRINGS, filesApi, friendlyFileError } from '@/lib/files-api'
import { errorMessage } from '@/lib/api'
import { useSettings } from '@/lib/queries'
import { useEnsureClientFolders, useInvalidateFiles, useTemplatesList } from '@/lib/files-queries'
import { FilesExplorer } from '@/components/files/files-explorer'
import { TemplateDialog } from '@/components/files/template-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScreenSkeleton } from '@/components/ui/primitives'
import type { FilesRootConfig } from '@shared/types'
import type { ClientFoldersSeedReport } from '@shared/client-folders'

export default function ArquivosPage() {
  const { data: settings, isLoading } = useSettings()
  const enabled = settings?.filesModuleEnabled === true
  const invalidate = useInvalidateFiles()
  const [root, setRoot] = React.useState<FilesRootConfig | null>(settings?.filesRoot ?? null)
  const [validating, setValidating] = React.useState(false)
  const [templateOpen, setTemplateOpen] = React.useState(false)
  const [seedReport, setSeedReport] = React.useState<ClientFoldersSeedReport | null>(null)
  const syncFolders = useEnsureClientFolders()
  const { data: templates } = useTemplatesList(undefined, enabled)

  React.useEffect(() => {
    setRoot(settings?.filesRoot ?? null)
  }, [settings?.filesRoot])

  const syncClientFolders = async () => {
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
  }

  const pickRoot = async () => {
    setValidating(true)
    try {
      const picked = await filesApi().pickRoot()
      if (!picked) {
        toast.info('Nenhum diretório foi escolhido.')
        return
      }
      const saved = await filesApi().setRoot({ path: picked.path })
      setRoot(saved)
      await invalidate.all()
      toast.success('Diretório validado e salvo. Nada foi movido.')
    } catch (error) {
      toast.error(friendlyFileError(error) || errorMessage(error))
    } finally {
      setValidating(false)
    }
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
              disabled={validating}
            >
              {validating ? 'Validando…' : FILES_UI_STRINGS.validateRoot}
            </Button>
          </section>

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
              disabled={syncFolders.isPending}
            >
              {syncFolders.isPending ? 'Sincronizando…' : 'Sincronizar pastas'}
            </Button>
          </section>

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

      <TemplateDialog open={templateOpen} onOpenChange={setTemplateOpen} />
    </AppShell>
  )
}
