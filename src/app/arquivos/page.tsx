'use client'

import Link from 'next/link'
import { AppShell } from '@/components/app-shell'
import { FILES_UI_STRINGS } from '@/lib/files-api'
import { useSettings } from '@/lib/queries'
import { useFoldersTree } from '@/lib/files-queries'
import { DiskExplorer } from '@/components/files/disk-explorer'
import { ScreenSkeleton } from '@/components/ui/primitives'

/**
 * Página Arquivos: só o explorador, sem scroll de página — apenas a área das
 * pastas rola internamente. Diretório raiz, arquitetura, sincronização e
 * modelos ficam em Configurações → Diretório e pastas dos clientes.
 */
export default function ArquivosPage() {
  const { data: settings, isLoading } = useSettings()
  const enabled = settings?.filesModuleEnabled === true
  const hasRoot = Boolean(settings?.filesRoot)
  const { data: tree } = useFoldersTree(enabled && hasRoot)

  return (
    <AppShell fullHeight>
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
        <div className="flex h-full min-h-0 flex-col">
          {!hasRoot ? (
            <p
              role="status"
              className="mb-3 shrink-0 rounded-lg border border-dashed border-[var(--pv-border)] px-3 py-2 text-xs text-[var(--pv-muted)]"
            >
              Nenhum diretório validado.{' '}
              <Link href="/settings" className="font-bold text-[var(--pv-accent)]">
                Valide o diretório em Configurações → Diretório e pastas dos clientes
              </Link>
              .
            </p>
          ) : null}
          <DiskExplorer enabled={enabled && hasRoot} tree={tree ?? []} />
        </div>
      )}
    </AppShell>
  )
}
