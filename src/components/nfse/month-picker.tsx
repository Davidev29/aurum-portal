'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'

export interface MonthPickerProps {
  value?: string
  defaultValue?: string
  onChange?: (event: React.ChangeEvent<HTMLInputElement>) => void
  onValueChange?: (value: string) => void
  min?: string
  max?: string
  disabled?: boolean
  backfillEnabled?: boolean
  warning?: string
  justification?: string
  onJustificationChange?: (value: string) => void
  requireJustification?: boolean
  label?: string
  id?: string
  className?: string
  'aria-label'?: string
}

const controlClasses =
  'flex h-10 w-full rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-3.5 py-1 text-sm text-[var(--pv-text)] transition-[border-color,box-shadow] duration-150 ease placeholder:text-[var(--pv-faint)] hover:border-[var(--pv-accent-solid)] focus-visible:border-[var(--pv-accent-solid)] focus-visible:ring-2 focus-visible:ring-brand-600/25 disabled:cursor-not-allowed disabled:opacity-60'

function currentMonth(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  return `${y}-${m}`
}

export function MonthPicker({
  value: valueProp,
  defaultValue = '',
  onChange,
  onValueChange,
  min,
  max,
  disabled = false,
  backfillEnabled = true,
  warning,
  justification,
  onJustificationChange,
  requireJustification = false,
  label,
  id,
  className,
  'aria-label': ariaLabel,
}: MonthPickerProps) {
  const [internal, setInternal] = React.useState<string>(defaultValue)
  const value = valueProp !== undefined ? valueProp : internal

  const isRetroactive = Boolean(value) && value < currentMonth()

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (valueProp === undefined) setInternal(e.target.value)
    onChange?.(e)
    onValueChange?.(e.target.value)
  }

  const generatedId = React.useId()
  const inputId = id ?? generatedId

  return (
    <div className={cn('grid content-start gap-1.5', className)}>
      {label ? (
        <label htmlFor={inputId} className="text-sm font-semibold text-[var(--pv-text)]">
          {label}
        </label>
      ) : null}
      <input
        id={inputId}
        type="month"
        value={value}
        min={min}
        max={max}
        disabled={disabled}
        aria-label={ariaLabel ?? label}
        className={controlClasses}
        onChange={handleChange}
      />
      {isRetroactive ? (
        <p
          role="status"
          aria-live="polite"
          className="text-xs font-medium text-[var(--pv-warning)]"
        >
          {warning ??
            'Competência retroativa: verifique justificativa e permissões antes de emitir.'}
        </p>
      ) : null}
      {isRetroactive && (onJustificationChange || justification !== undefined) ? (
        <textarea
          value={justification ?? ''}
          onChange={(e) => onJustificationChange?.(e.target.value)}
          placeholder="Justificativa da competência retroativa"
          required={requireJustification}
          rows={3}
          className="flex min-h-[72px] w-full rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-3.5 py-2.5 text-sm text-[var(--pv-text)] placeholder:text-[var(--pv-faint)] focus-visible:border-[var(--pv-accent-solid)] focus-visible:ring-2 focus-visible:ring-brand-600/25 disabled:cursor-not-allowed disabled:opacity-60"
        />
      ) : null}
      {!backfillEnabled && isRetroactive ? (
        <p className="text-xs text-[var(--pv-danger)]" role="alert">
          Emissão retroativa desabilitada para este perfil.
        </p>
      ) : null}
    </div>
  )
}

export default MonthPicker
