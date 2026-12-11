'use client'

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { AppShellChrome, AppShellContext } from './app-shell'
import type { AppShellContextValue } from './app-shell'

// O contexto vive junto de `AppShell` (que o consome) e é reexportado aqui como
// API pública do shell persistente — evita ciclo de imports entre os módulos.
export { AppShellContext, usePersistentAppShell } from './app-shell'
export type { AppShellContextValue } from './app-shell'

/** Identidade estável: o valor não muda entre navegações. */
const PERSISTENT_CONTEXT: AppShellContextValue = { persistent: true }

const FULL_HEIGHT_ROUTE = /^\/(?:arquivos|assinaturas)\/?$/

/** `/session` é tela cheia, sem chrome — mesmo comportamento de hoje. */
function isSessionRoute(pathname: string | null): boolean {
  return pathname === '/session' || pathname?.startsWith('/session/') === true
}

/**
 * Deriva o `fullHeight` das páginas `/arquivos` e `/assinaturas` no wrapper:
 * os `<AppShell fullHeight>` das páginas viram no-op e não podem mais informar
 * essa opção ao chrome.
 */
function isFullHeight(pathname: string | null): boolean {
  return pathname !== null && FULL_HEIGHT_ROUTE.test(pathname)
}

/**
 * Fornece o chrome uma única vez no layout raiz. As páginas continuam
 * renderizando `<AppShell>`, que passa a repassar apenas `children`.
 */
export function PersistentShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  if (isSessionRoute(pathname)) return <>{children}</>
  return (
    <AppShellContext.Provider value={PERSISTENT_CONTEXT}>
      <AppShellChrome fullHeight={isFullHeight(pathname)}>{children}</AppShellChrome>
    </AppShellContext.Provider>
  )
}
