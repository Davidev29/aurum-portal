'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * expo-glass-effect (nível superior) — componente web de superfície de vidro.
 *
 * O pacote `expo-glass-effect` instalado via npm é específico do React Native
 * (Expo); este wrapper web implementa o mesmo conceito no Next.js web:
 * vidro translúcido + backdrop blur + borda fina, aplicado ao overlay e ao
 * conteúdo dos modais (sobreposição real).
 */
export const ExpoGlassEffect = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, children, ...props }, ref) => (
  <div ref={ref} className={cn('expo-glass-effect', className)} {...props}>
    {children}
  </div>
))
ExpoGlassEffect.displayName = 'ExpoGlassEffect'
