'use client'

import * as React from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface CatalogoOption {
  code: string
  description: string
  origin?: string
  vigencia?: string
  disabled?: boolean
}

export interface ComboboxCatalogoProps {
  options?: CatalogoOption[]
  items?: CatalogoOption[]
  catalog?: CatalogoOption[]
  value?: string | null
  defaultValue?: string | null
  onChange?: (option: CatalogoOption | null) => void
  onSelect?: (option: CatalogoOption | null) => void
  onValueChange?: (value: string | null) => void
  recentItems?: CatalogoOption[]
  placeholder?: string
  label?: string
  disabled?: boolean
  loading?: boolean
  emptyMessage?: string
  onViewParams?: () => void
  viewParamsLabel?: string
  minChars?: number
  debounceMs?: number
  maxResults?: number
  id?: string
  className?: string
  'aria-label'?: string
}

function optionLabel(option: CatalogoOption): string {
  return `${option.code}  ${option.description}`.trim()
}

export function ComboboxCatalogo({
  options,
  items,
  catalog,
  value: valueProp,
  defaultValue = null,
  onChange,
  onSelect,
  onValueChange,
  recentItems,
  placeholder = 'Buscar código ou descrição…',
  label,
  disabled = false,
  loading = false,
  emptyMessage,
  onViewParams,
  viewParamsLabel = 'Ver parâmetros do município',
  minChars = 2,
  debounceMs = 250,
  maxResults = 8,
  id,
  className,
  'aria-label': ariaLabel,
}: ComboboxCatalogoProps) {
  const resolvedOptions = React.useMemo(
    () => options ?? items ?? catalog ?? [],
    [options, items, catalog],
  )

  const [internalValue, setInternalValue] = React.useState<string | null>(defaultValue)
  const selectedCode = valueProp !== undefined ? (valueProp ?? null) : internalValue
  const selected = React.useMemo(
    () => resolvedOptions.find((o) => o.code === selectedCode) ?? null,
    [resolvedOptions, selectedCode],
  )

  const listboxId = React.useId()
  const generatedInputId = React.useId()
  const inputId = id ?? generatedInputId

  const [open, setOpen] = React.useState(false)
  const [inputValue, setInputValue] = React.useState(selected ? optionLabel(selected) : '')
  const [debounced, setDebounced] = React.useState('')
  const [activeIndex, setActiveIndex] = React.useState(0)

  React.useEffect(() => {
    if (!open) {
      setInputValue(selected ? optionLabel(selected) : '')
    }
  }, [selectedCode, open, selected])

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(inputValue), debounceMs)
    return () => window.clearTimeout(timer)
  }, [inputValue, debounceMs])

  const filtered = React.useMemo<CatalogoOption[]>(() => {
    const q = debounced.trim().toLowerCase()
    if (q.length < minChars) {
      const base = recentItems ?? resolvedOptions.slice(0, Math.min(5, resolvedOptions.length))
      return base.slice(0, maxResults)
    }
    return resolvedOptions
      .filter((o) => {
        if (o.disabled) return false
        return (
          o.code.toLowerCase().includes(q) ||
          o.description.toLowerCase().includes(q) ||
          (o.origin ?? '').toLowerCase().includes(q)
        )
      })
      .slice(0, maxResults)
  }, [debounced, resolvedOptions, recentItems, minChars, maxResults])

  React.useEffect(() => {
    setActiveIndex(0)
  }, [filtered.length, debounced])

  const commit = React.useCallback(
    (option: CatalogoOption | null) => {
      if (valueProp === undefined) setInternalValue(option?.code ?? null)
      setInputValue(option ? optionLabel(option) : '')
      setDebounced('')
      setOpen(false)
      onChange?.(option)
      onSelect?.(option)
      onValueChange?.(option?.code ?? null)
    },
    [valueProp, onChange, onSelect, onValueChange],
  )

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled || loading) return
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      setOpen(true)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex((i) => Math.min(filtered.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const active = filtered[activeIndex]
      if (open && active) commit(active)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
      setInputValue(selected ? optionLabel(selected) : '')
    }
  }

  const activeOption = filtered[activeIndex]

  return (
    <div className={cn('grid content-start gap-1.5', className)}>
      {label ? (
        <label htmlFor={inputId} className="text-sm font-semibold text-[var(--pv-text)]">
          {label}
        </label>
      ) : null}
      <div className="relative">
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={open && activeOption ? `${listboxId}-${activeIndex}` : undefined}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-label={ariaLabel ?? label}
          aria-busy={loading}
          disabled={disabled || loading}
          value={inputValue}
          placeholder={placeholder}
          className={cn(
            'flex h-10 w-full rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-3.5 py-1 pr-9 text-sm text-[var(--pv-text)] transition-[border-color,box-shadow] duration-150 ease placeholder:text-[var(--pv-faint)] hover:border-[var(--pv-accent-solid)] focus-visible:border-[var(--pv-accent-solid)] focus-visible:ring-2 focus-visible:ring-brand-600/25 disabled:cursor-not-allowed disabled:opacity-60',
          )}
          onChange={(e) => {
            setInputValue(e.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            window.setTimeout(() => setOpen(false), 120)
          }}
          onKeyDown={handleKeyDown}
        />
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
        />
        {open ? (
          <div
            id={listboxId}
            role="listbox"
            className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-auto rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] py-1 shadow-[var(--pv-shadow-lg)]"
          >
            {loading ? (
              <div className="px-3 py-2 text-sm text-[var(--pv-muted)]" aria-busy="true">
                Carregando…
              </div>
            ) : filtered.length === 0 ? (
              <div className="px-3 py-2 text-sm text-[var(--pv-muted)]">
                {emptyMessage ?? 'Nenhum código vigente para esta competência'}
                {onViewParams ? (
                  <button
                    type="button"
                    className="ml-2 text-[var(--pv-accent)] underline"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      onViewParams()
                    }}
                  >
                    {viewParamsLabel}
                  </button>
                ) : null}
              </div>
            ) : (
              filtered.map((option, index) => (
                <div
                  key={`${option.code}-${index}`}
                  id={`${listboxId}-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm transition-colors',
                    index === activeIndex
                      ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-text)]'
                      : 'text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)]',
                    option.disabled && 'opacity-50',
                  )}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    if (!option.disabled) commit(option)
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-xs font-semibold text-[var(--pv-text)]">
                      {option.code}
                    </div>
                    <div className="truncate text-sm text-[var(--pv-muted)]">
                      {option.description}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {option.origin ? (
                      <span className="rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-2 py-0.5 text-[10px] font-medium text-[var(--pv-muted)]">
                        {option.origin}
                      </span>
                    ) : null}
                    {option.vigencia ? (
                      <span className="rounded-full border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--pv-accent)]">
                        {option.vigencia}
                      </span>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>
      <div aria-live="polite" className="sr-only">
        {open ? `${filtered.length} sugestões` : ''}
      </div>
      {selected ? (
        <div className="flex flex-wrap gap-1">
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--pv-accent)]">
            {selected.code} · {selected.description}
            {selected.origin ? ` · ${selected.origin}` : ''}
            {selected.vigencia ? ` · ${selected.vigencia}` : ''}
          </span>
        </div>
      ) : null}
    </div>
  )
}

export default ComboboxCatalogo
