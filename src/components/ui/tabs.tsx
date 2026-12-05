'use client'

import * as React from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { motion } from 'framer-motion'
import { cn } from '@/lib/utils'

export const Tabs = TabsPrimitive.Root

export function TabsList({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn(
        'inline-flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-1 pv-scroll',
        className,
      )}
      {...props}
    />
  )
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'pv-pressable inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--pv-radius-control)] px-3.5 text-[13px] font-medium text-[var(--pv-muted)] hover:text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-brand-500 data-[state=active]:bg-[var(--pv-panel)] data-[state=active]:font-semibold data-[state=active]:text-[var(--pv-text)] data-[state=active]:shadow-sm data-[state=active]:ring-1 data-[state=active]:ring-[var(--pv-border)]',
        className,
      )}
      {...props}
    />
  )
}

export function TabsContent({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      className={cn('mt-5 focus-visible:ring-2 focus-visible:ring-brand-500', className)}
      {...props}
    >
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.25, 1.1, 0.35, 1] }}
      >
        {children}
      </motion.div>
    </TabsPrimitive.Content>
  )
}
