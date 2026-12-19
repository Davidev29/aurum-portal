'use client'

import * as React from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { cn } from '@/lib/utils'

export const Popover = PopoverPrimitive.Root
export const PopoverTrigger = PopoverPrimitive.Trigger
export const PopoverAnchor = PopoverPrimitive.Anchor
export const PopoverClose = PopoverPrimitive.Close

/**
 * Popover com material de vidro na PRÓPRIA superfície (pv-glass-surface).
 *
 * Não renderize camadas extras dentro de `PopoverPrimitive.Portal`: o Portal
 * do Radix usa `asChild` e exige um único filho React (mais de um lança
 * "Primitive.div failed to slot onto its children"). O vidro de fundo
 * full-screen que existia aqui quebrava o popup do Bot e embaçava o app.
 */
export function PopoverContent({
  className,
  align = 'start',
  sideOffset = 6,
  ...props
}: React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'pv-floating pv-glass-surface z-50 overflow-hidden rounded-[var(--pv-radius)] border p-1.5 text-[var(--pv-text)] outline-none',
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}
