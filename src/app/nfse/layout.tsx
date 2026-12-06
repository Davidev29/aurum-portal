'use client'

import * as React from 'react'
import { usePathname } from 'next/navigation'
import { useIsEmitter, useSearchParam } from '@/lib/hooks'
import {
  EmitterShellContext,
  NfseEmitterShell,
  isEmitterView,
  type NfseEmitterView,
} from '@/components/nfse/nfse-emitter-shell'
import NfseEmpresaDashboardPage from './painel/page'
import NfseEmitirPage from './emitir/page'
import NfseFilaPage from './fila/page'
import NfseExportarPage from './exportar/page'
import NfseReemitirPage from './reemitir/page'
import NfseDiagnosticoPage from './diagnostico/page'
import NfseHomologacaoPage from './homologacao/page'
import NfseIntegracaoPage from './integracao/page'
import NfseParamMunicipalPage from './parametrizacao-municipal/page'
import { NfseConfiguracoesTabs } from '@/components/nfse/nfse-configuracoes-tabs'
import NfseNotaDetalhePage from './notas/[id]/nota-detalhe-client'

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

export default function NfseLayout({ children }: { children: React.ReactNode }) {
  const isEmitter = useIsEmitter()
  const pathname = usePathname()
  const clientIdParam = useSearchParam('clientId') ?? ''
  const viewParam = useSearchParam('view')
  const subviewParam = useSearchParam('subview')

  if (!isEmitter) {
    return <>{children}</>
  }

  const { screen, navView } = resolveEmitterState(pathname, viewParam, subviewParam)

  let screenNode: React.ReactNode
  if (screen === 'emitir') screenNode = <NfseEmitirPage />
  else if (screen === 'fila') screenNode = <NfseFilaPage />
  else if (screen === 'exportar') screenNode = <NfseExportarPage />
  else if (screen === 'reemitir') screenNode = <NfseReemitirPage />
  else if (screen === 'configuracoes') screenNode = <NfseConfiguracoesTabs />
  else if (screen === 'diagnostico') screenNode = <NfseDiagnosticoPage />
  else if (screen === 'homologacao') screenNode = <NfseHomologacaoPage />
  else if (screen === 'integracao') screenNode = <NfseIntegracaoPage />
  else if (screen === 'param-municipal') screenNode = <NfseParamMunicipalPage />
  else if (screen === 'nota-detalhe') screenNode = <NfseNotaDetalhePage />
  else screenNode = <NfseEmpresaDashboardPage />

  return (
    <EmitterShellContext.Provider value={true}>
      <NfseEmitterShell clientId={clientIdParam} active={navView}>
        {screenNode}
      </NfseEmitterShell>
    </EmitterShellContext.Provider>
  )
}
