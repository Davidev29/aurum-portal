'use client'

import * as React from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface OperationSectionItem {
  id: string
  title: string
  required?: boolean
  errorCount?: number
  defaultOpen?: boolean
  children?: React.ReactNode
}

export interface OperationSectionsProps {
  sections: OperationSectionItem[]
  open?: Record<string, boolean>
  defaultOpenMap?: Record<string, boolean>
  onToggle?: (id: string, open: boolean) => void
  className?: string
}

export function OperationSections({
  sections,
  open: openProp,
  defaultOpenMap,
  onToggle,
  className,
}: OperationSectionsProps) {
  const [internal, setInternal] = React.useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {}
    for (const s of sections) {
      init[s.id] = (defaultOpenMap?.[s.id] ?? s.defaultOpen) === true
    }
    return init
  })

  const isOpen = (id: string, fallback?: boolean) => {
    if (openProp && openProp[id] !== undefined) return openProp[id]
    if (internal[id] !== undefined) return internal[id]
    return fallback === true
  }

  const toggle = (id: string) => {
    const next = !isOpen(id)
    if (!openProp) {
      setInternal((prev) => ({ ...prev, [id]: next }))
    }
    onToggle?.(id, next)
  }

  return (
    <div className={cn('grid gap-3', className)}>
      {sections.map((section) => {
        const expanded = isOpen(section.id, section.defaultOpen)
        const contentId = `op-section-${section.id}`
        const errors = section.errorCount ?? 0
        return (
          <section
            key={section.id}
            className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow)]"
          >
            <button
              type="button"
              className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left focus-visible:ring-2 focus-visible:ring-brand-600/40"
              aria-expanded={expanded}
              aria-controls={contentId}
              onClick={() => toggle(section.id)}
            >
              <div className="flex items-center gap-2">
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    'h-4 w-4 text-[var(--pv-muted)] transition-transform duration-150',
                    expanded && 'rotate-180',
                  )}
                />
                <span className="text-sm font-semibold text-[var(--pv-text)]">{section.title}</span>
                {section.required ? (
                  <span className="rounded-full bg-[var(--pv-warning-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--pv-warning)]">
                    obrigatório
                  </span>
                ) : null}
                {errors > 0 ? (
                  <span className="rounded-full bg-[var(--pv-danger-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--pv-danger)]">
                    {errors} campo{errors > 1 ? 's' : ''}
                  </span>
                ) : null}
              </div>
            </button>
            {expanded ? (
              <div id={contentId} className="border-t border-[var(--pv-border-subtle)] px-4 py-3">
                {section.children}
              </div>
            ) : null}
            <div aria-live="polite" className="sr-only">
              {`Seção ${section.title} ${expanded ? 'aberta' : 'fechada'}`}
            </div>
          </section>
        )
      })}
    </div>
  )
}

export const OperationSection = OperationSections

export default OperationSections
