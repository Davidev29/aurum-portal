'use client'

import * as React from 'react'

type LocationListener = () => void

const locationListeners = new Set<LocationListener>()
let observerInstalled = false
let rawPushState: History['pushState'] | null = null
let rawReplaceState: History['replaceState'] | null = null

function notifyLocationListeners(): void {
  for (const listener of locationListeners) {
    listener()
  }
}

function ensureLocationObserver(): void {
  if (observerInstalled || typeof window === 'undefined') return
  observerInstalled = true

  rawPushState = window.history.pushState.bind(window.history)
  rawReplaceState = window.history.replaceState.bind(window.history)

  window.history.pushState = function patchedPushState(...args) {
    rawPushState!(...args)
    queueMicrotask(notifyLocationListeners)
  }

  window.history.replaceState = function patchedReplaceState(...args) {
    rawReplaceState!(...args)
    queueMicrotask(notifyLocationListeners)
  }

  window.addEventListener('popstate', notifyLocationListeners)
}

function subscribeLocation(listener: LocationListener): () => void {
  ensureLocationObserver()
  locationListeners.add(listener)
  return () => {
    locationListeners.delete(listener)
  }
}

function readSearchParam(name: string): string | null {
  if (typeof window === 'undefined') return null
  try {
    return new URLSearchParams(window.location.search).get(name)
  } catch {
    return null
  }
}

function readIsEmitter(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const params = new URLSearchParams(window.location.search)
    if (params.get('emitter') === '1') return true
    if (params.get('emitter') === '0') return false
    const path = window.location.pathname.replace(/\/+$/, '')
    const isNfseSubroute = path.startsWith('/nfse/') && path !== '/nfse'
    return isNfseSubroute && document.documentElement.getAttribute('data-emitter') === '1'
  } catch {
    return false
  }
}

/**
 * Atualiza query params na URL atual de forma síncrona (sem disparar fetch RSC
 * ou remount de rota do Next.js) e notifica todos os consumidores de
 * `useSearchParam` no mesmo frame.
 */
export function setSearchParams(
  updates: Record<string, string | null | undefined>,
  mode: 'replace' | 'push' = 'replace',
): void {
  if (typeof window === 'undefined') return
  ensureLocationObserver()
  const params = new URLSearchParams(window.location.search)
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === undefined || value === '') {
      params.delete(key)
    } else {
      params.set(key, value)
    }
  }
  const query = params.toString()
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (nextUrl === currentUrl) return

  const updateFn = mode === 'push' ? rawPushState : rawReplaceState
  if (updateFn) {
    updateFn(window.history.state, '', nextUrl)
  } else if (mode === 'push') {
    window.history.pushState(window.history.state, '', nextUrl)
  } else {
    window.history.replaceState(window.history.state, '', nextUrl)
  }
  notifyLocationListeners()
}

export function useSearchParam(name: string): string | null {
  return React.useSyncExternalStore(
    subscribeLocation,
    () => readSearchParam(name),
    () => null,
  )
}

/**
 * Indica se a janela atual opera em modo isolado do emissor NFS-e (`?emitter=1`).
 * Sincronizado desde o 1º render no cliente para nunca piscar o `AppShell` principal.
 */
export function useIsEmitter(): boolean {
  return React.useSyncExternalStore(subscribeLocation, readIsEmitter, () => false)
}

export function useDebouncedValue<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = React.useState(value)
  React.useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}
