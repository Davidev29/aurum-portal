'use client'

import * as React from 'react'
import { ChevronDown } from 'lucide-react'
import { cn, formatDocumentMasked } from '@/lib/utils'

export interface TomadorOption {
  id: string
  nome: string
  documento: string
  municipio?: string
  recent?: boolean
}

export interface TomadorComboboxProps {
  tomadores?: TomadorOption[]
  options?: TomadorOption[]
  value?: string | null
  defaultValue?: string | null
  onChange?: (tomador: TomadorOption | null) => void
  onSelect?: (tomador: TomadorOption | null) => void
  onValueChange?: (value: string | null) => void
  placeholder?: string
  label?: string
  disabled?: boolean
  loading?: boolean
  emptyMessage?: string
  recentFirst?: boolean
  minChars?: number
  debounceMs?: number
  maxResults?: number
  id?: string
  className?: string
  'aria-label'?: string
}

function digitsOnly(v: string): string {
  return v.replace(/\D+/g, '')
}

export function TomadorCombobox({
  tomadores,
  options,
  value: valueProp,
  defaultValue = null,
  onChange,
  onSelect,
  onValueChange,
  placeholder = 'Buscar nome ou documento…',
  label,
  disabled = false,
  loading = false,
  emptyMessage,
  recentFirst = true,
  minChars = 2,
  debounceMs = 250,
  maxResults = 8,
  id,
  className,
  'aria-label': ariaLabel,
}: TomadorComboboxProps) {
  const resolved = React.useMemo(() => options ?? tomadores ?? [], [options, tomadores])

  const sorted = React.useMemo(() => {
    if (!recentFirst) return resolved
    return [...resolved].sort((a, b) => {
      if (a.recent === b.recent) return 0
      return a.recent ? -1 : 1
    })
  }, [resolved, recentFirst])

  const [internalValue, setInternalValue] = React.useState<string | null>(defaultValue)
  const selectedId = valueProp !== undefined ? (valueProp ?? null) : internalValue
  const selected = React.useMemo(
    () => sorted.find((t) => t.id === selectedId) ?? null,
    [sorted, selectedId],
  )

  const listboxId = React.useId()
  const generatedInputId = React.useId()
  const inputId = id ?? generatedInputId

  const [open, setOpen] = React.useState(false)
  const [inputValue, setInputValue] = React.useState(selected ? selected.nome : '')
  const [debounced, setDebounced] = React.useState('')
  const [activeIndex, setActiveIndex] = React.useState(0)

  React.useEffect(() => {
    if (!open) setInputValue(selected ? selected.nome : '')
  }, [selectedId, open, selected])

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(inputValue), debounceMs)
    return () => window.clearTimeout(timer)
  }, [inputValue, debounceMs])

  const filtered = React.useMemo<TomadorOption[]>(() => {
    const q = debounced.trim().toLowerCase()
    const qDigits = digitsOnly(debounced)
    if (q.length < minChars && qDigits.length < minChars) {
      return sorted.slice(0, Math.min(5, sorted.length))
    }
    return sorted
      .filter((t) => {
        if (q && t.nome.toLowerCase().includes(q)) return true
        if (qDigits && digitsOnly(t.documento).includes(qDigits)) return true
        if (q && (t.municipio ?? '').toLowerCase().includes(q)) return true
        return false
      })
      .slice(0, maxResults)
  }, [debounced, sorted, minChars, maxResults])

  React.useEffect(() => {
    setActiveIndex(0)
  }, [filtered.length, debounced])

  const commit = React.useCallback(
    (tomador: TomadorOption | null) => {
      if (valueProp === undefined) setInternalValue(tomador?.id ?? null)
      setInputValue(tomador ? tomador.nome : '')
      setDebounced('')
      setOpen(false)
      onChange?.(tomador)
      onSelect?.(tomador)
      onValueChange?.(tomador?.id ?? null)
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
      setInputValue(selected ? selected.nome : '')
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
          className="flex h-10 w-full rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-3.5 py-1 pr-9 text-sm text-[var(--pv-text)] transition-[border-color,box-shadow] duration-150 ease placeholder:text-[var(--pv-faint)] hover:border-[var(--pv-accent-solid)] focus-visible:border-[var(--pv-accent-solid)] focus-visible:ring-2 focus-visible:ring-brand-600/25 disabled:cursor-not-allowed disabled:opacity-60"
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
                {emptyMessage ?? 'Nenhum tomador encontrado'}
              </div>
            ) : (
              filtered.map((tomador, index) => (
                <div
                  key={tomador.id}
                  id={`${listboxId}-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm transition-colors',
                    index === activeIndex
                      ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-text)]'
                      : 'text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)]',
                  )}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    commit(tomador)
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-[var(--pv-text)]">
                      {tomador.nome}
                    </div>
                    <div className="text-xs text-[var(--pv-muted)]">
                      {formatDocumentMasked(tomador.documento)}
                      {tomador.municipio ? ` · ${tomador.municipio}` : ''}
                    </div>
                  </div>
                  {tomador.recent ? (
                    <span className="rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-2 py-0.5 text-[10px] font-medium text-[var(--pv-muted)]">
                      recente
                    </span>
                  ) : null}
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>
      <div aria-live="polite" className="sr-only">
        {open ? `${filtered.length} resultados` : ''}
      </div>
      {selected ? (
        <div className="text-xs text-[var(--pv-muted)]">
          {selected.nome} · {formatDocumentMasked(selected.documento)}
          {selected.municipio ? ` · ${selected.municipio}` : ''}
        </div>
      ) : null}
    </div>
  )
}

export default TomadorCombobox
