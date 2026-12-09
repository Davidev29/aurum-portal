'use client'

import * as React from 'react'
import { usePathname } from 'next/navigation'
import { useSearchParam } from '@/lib/hooks'
import { ScreenSkeleton } from '@/components/ui/primitives'
import {
  EmitterShellContext,
  NfseEmitterShell,
  isEmitterView,
  type NfseEmitterView,
} from '@/components/nfse/nfse-emitter-shell'

type EmitterScreen = NfseEmitterView | 'exportar' | 'reemitir' | 'nota-detalhe'

function resolveEmitterState(
  pathname: string | null,
  viewParam: string | null,
  subviewParam: string | null,
): { screen: EmitterScreen; navView: NfseEmitterView } {
  const path = (pathname ?? '').replace(/\/+$/, '')

  if (subviewParam === 'exportar' || (!viewParam && path === '/nfse/exportar')) {
    return { screen: 'exportar', navView: 'relatorios' }
  }
  if (subviewParam === 'reemitir' || (!viewParam && path === '/nfse/reemitir')) {
    return { screen: 'reemitir', navView: 'notas' }
  }
  if (
    subviewParam === 'nota-detalhe' ||
    path.startsWith('/nfse/notas/') ||
    path === '/nfse/nota-detalhe'
  ) {
    return { screen: 'nota-detalhe', navView: 'notas' }
  }
  if (isEmitterView(viewParam)) {
    return { screen: viewParam, navView: viewParam }
  }
  if (path === '/nfse/emitir') return { screen: 'emitir', navView: 'emitir' }
  if (path === '/nfse/fila') return { screen: 'fila', navView: 'fila' }
  if (path === '/nfse/diagnostico') return { screen: 'diagnostico', navView: 'diagnostico' }
  if (path === '/nfse/homologacao') return { screen: 'homologacao', navView: 'homologacao' }
  if (path === '/nfse/integracao') return { screen: 'integracao', navView: 'integracao' }
  if (path === '/nfse/parametrizacao-municipal')
    return { screen: 'param-municipal', navView: 'param-municipal' }
  if (path === '/nfse/tomadores') return { screen: 'tomadores', navView: 'tomadores' }
  if (path === '/nfse/perfis') return { screen: 'perfis', navView: 'perfis' }
  return { screen: 'overview', navView: 'overview' }
}

// Cada tela vira um chunk separado: o lazy só dispara o import() da tela que
// de fato é renderizada, então trocar de seção no emissor não carrega as demais.
const NfseEmpresaDashboardPage = React.lazy(() => import('./painel/page'))
const NfseEmitirPage = React.lazy(() => import('./emitir/page'))
const NfseFilaPage = React.lazy(() => import('./fila/page'))
const NfseExportarPage = React.lazy(() => import('./exportar/page'))
const NfseReemitirPage = React.lazy(() => import('./reemitir/page'))
const NfseDiagnosticoPage = React.lazy(() => import('./diagnostico/page'))
const NfseHomologacaoPage = React.lazy(() => import('./homologacao/page'))
const NfseIntegracaoPage = React.lazy(() => import('./integracao/page'))
const NfseParamMunicipalPage = React.lazy(() => import('./parametrizacao-municipal/page'))
const NfseConfiguracoesTabs = React.lazy(() =>
  import('@/components/nfse/nfse-configuracoes-tabs').then((mod) => ({
    default: mod.NfseConfiguracoesTabs,
  })),
)
const NfseNotaDetalhePage = React.lazy(() => import('./notas/[id]/nota-detalhe-client'))

function renderScreen(screen: EmitterScreen): React.ReactNode {
  if (screen === 'emitir') return <NfseEmitirPage />
  if (screen === 'fila') return <NfseFilaPage />
  if (screen === 'exportar') return <NfseExportarPage />
  if (screen === 'reemitir') return <NfseReemitirPage />
  if (screen === 'configuracoes') return <NfseConfiguracoesTabs />
  if (screen === 'diagnostico') return <NfseDiagnosticoPage />
  if (screen === 'homologacao') return <NfseHomologacaoPage />
  if (screen === 'integracao') return <NfseIntegracaoPage />
  if (screen === 'param-municipal') return <NfseParamMunicipalPage />
  if (screen === 'nota-detalhe') return <NfseNotaDetalhePage />
  return <NfseEmpresaDashboardPage />
}

/**
 * Host da janela do emissor NFS-e. Carregado sob demanda (client-only) pelo
 * layout e responsável por montar o shell e apenas a tela ativa.
 */
export default function NfseEmitterHost() {
  const pathname = usePathname()
  const clientIdParam = useSearchParam('clientId') ?? ''
  const viewParam = useSearchParam('view')
  const subviewParam = useSearchParam('subview')

  const { screen, navView } = resolveEmitterState(pathname, viewParam, subviewParam)

  return (
    <EmitterShellContext.Provider value={true}>
      <NfseEmitterShell clientId={clientIdParam} active={navView}>
        <React.Suspense fallback={<ScreenSkeleton variant="detail" />}>
          {renderScreen(screen)}
        </React.Suspense>
      </NfseEmitterShell>
    </EmitterShellContext.Provider>
  )
}
