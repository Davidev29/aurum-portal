'use client'

import * as React from 'react'
import { ExpoGlassEffect } from '@/components/ui/expo-glass-effect'

/**
 * Overlay de vidro (expo-glass-effect, nível superior) para superfícies
 * flutuantes renderizadas via portal (dropdown, popover, menu de contexto,
 * menus do Disk Explorer).
 *
 * Renderiza uma camada full-screen (fixed inset-0, sem pointer-events) com o
 * vidro translúcido + backdrop blur, posicionada atrás do conteúdo
 * flutuante — mesmo padrão do overlay dos modais (dialog.tsx).
 */
export function ExpoGlassOverlay() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0">
      <ExpoGlassEffect />
    </div>
  )
}
