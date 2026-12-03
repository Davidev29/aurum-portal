'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'

export type OperationType = 'servico' | 'obra' | 'evento' | 'comext'

export interface OperationOption {
  value: OperationType
  label: string
  icon?: React.ReactNode
  hint?: string
}

const defaultOptions: OperationOption[] = [
  { value: 'servico', label: 'Serviço padrão' },
  { value: 'obra', label: 'Obra' },
  { value: 'evento', label: 'Evento' },
  { value: 'comext', label: 'Comércio exterior' },
]

export interface DynamicOperationSelectorProps {
  value?: OperationType
  defaultValue?: OperationType
  onChange?: (value: OperationType) => void
  onValueChange?: (value: OperationType) => void
  options?: OperationOption[]
  errorCounts?: Partial<Record<OperationType, number>>
  suggested?: OperationType | null
  disabled?: boolean
  className?: string
  'aria-label'?: string
}

export function DynamicOperationSelector({
  value: valueProp,
  defaultValue = 'servico',
  onChange,
  onValueChange,
  options,
  errorCounts,
  suggested = null,
  disabled = false,
  className,
  'aria-label': ariaLabel = 'Tipo de operação',
}: DynamicOperationSelectorProps) {
  const [internal, setInternal] = React.useState<OperationType>(defaultValue)
  const value = valueProp !== undefined ? valueProp : internal
  const opts = options && options.length ? options : defaultOptions

  const commit = (next: OperationType) => {
    if (valueProp === undefined) setInternal(next)
    onChange?.(next)
    onValueChange?.(next)
  }

  return (
    <div className={cn('grid content-start gap-2', className)}>
      <div role="radiogroup" aria-label={ariaLabel} className="flex flex-wrap gap-2">
        {opts.map((opt) => {
          const active = opt.value === value
          const errors = errorCounts?.[opt.value] ?? 0
          const isSuggested = suggested === opt.value && !active
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => commit(opt.value)}
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-brand-600/40',
                active
                  ? 'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                  : 'border-[var(--pv-border)] bg-[var(--pv-panel-2)] text-[var(--pv-muted)] hover:border-[var(--pv-accent-solid)] hover:text-[var(--pv-text)]',
                isSuggested && 'ring-1 ring-[var(--pv-warning)]',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              {opt.icon ? <span aria-hidden="true">{opt.icon}</span> : null}
              <span>{opt.label}</span>
              {errors > 0 ? (
                <span className="rounded-full bg-[var(--pv-danger-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--pv-danger)]">
                  {errors}
                </span>
              ) : null}
              {isSuggested ? (
                <span className="text-[10px] font-medium text-[var(--pv-warning)]">sugerido</span>
              ) : null}
            </button>
          )
        })}
      </div>
      <div aria-live="polite" className="sr-only">
        Operação selecionada: {opts.find((o) => o.value === value)?.label ?? value}
      </div>
    </div>
  )
}

export default DynamicOperationSelector
