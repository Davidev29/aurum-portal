'use client'

import * as React from 'react'
import { Check, ChevronDown, Search, X } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { normalizeDfeSearchText } from '@shared/dfe-direcao'
import { cn } from '@/lib/utils'

export interface DfeComboboxOption {
  /** Chave estável (ex.: CNPJ só dígitos ou id do cliente). */
  id: string
  name: string
  document?: string | null
}

export function formatDfeDocument(document: string | null | undefined): string {
  const digits = (document ?? '').replace(/\D/g, '')
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12, 14)}`
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`
  }
  return document ?? ''
}

// Seleção/busca de contraparte: lógica pura em shared/dfe-direcao.ts.
export { matchesSelectedParty, normalizeDfeSearchText, partyOptionId } from '@shared/dfe-direcao'

export interface DfeComboboxProps {
  options: DfeComboboxOption[]
  /** id selecionado; '' = nenhum/todos. */
  value: string
  onChange: (id: string) => void
  /** Rótulo da opção "todos" exibido quando nada está selecionado. */
  allLabel: string
  searchPlaceholder?: string
  /** Texto auxiliar sob a busca (ex.: "37 clientes cadastrados"). */
  hint?: string
  /** Chamado quando o texto de busca muda (para buscar opções no servidor). */
  onSearchQueryChange?: (query: string) => void
  ariaLabel: string
  className?: string
  triggerClassName?: string
  align?: 'start' | 'end'
}

const RENDER_CAP = 300

/**
 * Combobox pesquisável da Central DFe: lista TODAS as opções cadastradas
 * (sem o corte silencioso do antigo <datalist>), com busca instantânea por
 * nome (sem acento) ou trecho do CNPJ/CPF, teclado (↑/↓/Enter/Esc) e limpeza.
 */
export function DfeCombobox({
  options,
  value,
  onChange,
  allLabel,
  searchPlaceholder,
  hint,
  onSearchQueryChange,
  ariaLabel,
  className,
  triggerClassName,
  align = 'start',
}: DfeComboboxProps) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [activeIndex, setActiveIndex] = React.useState(0)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const listRef = React.useRef<HTMLUListElement | null>(null)

  const selected = React.useMemo(
    () => options.find((o) => o.id === value) ?? null,
    [options, value],
  )

  const filtered = React.useMemo(() => {
    const q = normalizeDfeSearchText(query)
    const qDigits = query.replace(/\D/g, '')
    if (!q && !qDigits) return options
    return options.filter((o) => {
      const docDigits = (o.document ?? '').replace(/\D/g, '')
      if (qDigits && docDigits.includes(qDigits)) return true
      return (
        normalizeDfeSearchText(o.name).includes(q) ||
        normalizeDfeSearchText(formatDfeDocument(o.document)).includes(q)
      )
    })
  }, [options, query])

  const rendered = filtered.slice(0, RENDER_CAP)

  React.useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIndex(0)
      const t = window.setTimeout(() => inputRef.current?.focus(), 30)
      return () => window.clearTimeout(t)
    }
  }, [open])

  React.useEffect(() => {
    setActiveIndex(0)
    onSearchQueryChange?.(query)
  }, [query, onSearchQueryChange])

  React.useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open])

  const choose = React.useCallback(
    (id: string) => {
      onChange(id)
      setOpen(false)
      setQuery('')
    },
    [onChange],
  )

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((i) => Math.min(i + 1, rendered.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((i) => Math.max(i - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const option = rendered[activeIndex]
      if (option) choose(option.id)
    } else if (event.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={cn(
            'inline-flex h-9 w-full min-w-0 items-center gap-2 rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-3 text-xs shadow-sm transition-colors hover:border-[var(--pv-accent-solid)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-solid)]',
            className,
            triggerClassName,
          )}
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--pv-faint)]" aria-hidden />
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-left font-semibold',
              selected ? 'text-[var(--pv-text)]' : 'text-[var(--pv-muted)]',
            )}
            title={selected ? `${selected.name} ${formatDfeDocument(selected.document)}` : allLabel}
          >
            {selected
              ? `${selected.name}${selected.document ? ` · ${formatDfeDocument(selected.document)}` : ''}`
              : allLabel}
          </span>
          {selected ? (
            <span
              role="button"
              aria-label="Limpar seleção"
              tabIndex={-1}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)] hover:text-[var(--pv-text)]"
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                choose('')
              }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <X className="h-3 w-3" aria-hidden />
            </span>
          ) : null}
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-[var(--pv-muted)] transition-transform duration-200',
              open && 'rotate-180',
            )}
            aria-hidden
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        sideOffset={6}
        style={{ width: 'var(--radix-popover-trigger-width)' }}
        className="min-w-64 p-1.5"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="relative mb-1.5">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--pv-faint)]"
            aria-hidden
          />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={searchPlaceholder ?? 'Buscar por nome ou CNPJ/CPF...'}
            aria-label="Buscar cliente"
            className="h-9 w-full rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-inset)] pl-8 pr-2.5 text-xs font-medium text-[var(--pv-text)] outline-none placeholder:text-[var(--pv-faint)] focus:border-[var(--pv-accent-solid)]"
          />
        </div>
        {hint ? (
          <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--pv-faint)]">
            {hint}
          </p>
        ) : null}
        <ul
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          className="pv-scroll max-h-72 overflow-y-auto"
        >
          <li>
            <button
              type="button"
              role="option"
              aria-selected={!selected}
              data-idx={-1}
              onMouseEnter={() => setActiveIndex(-1)}
              onClick={() => choose('')}
              className={cn(
                'flex w-full items-center gap-2 rounded-[var(--pv-radius-control)] px-2.5 py-2 text-left text-xs font-semibold',
                !selected
                  ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                  : activeIndex === -1
                    ? 'bg-[var(--pv-panel-2)] text-[var(--pv-text)]'
                    : 'text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)]',
              )}
            >
              <Check
                className={cn('h-3.5 w-3.5 shrink-0', !selected ? 'opacity-100' : 'opacity-0')}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">{allLabel}</span>
            </button>
          </li>
          {rendered.map((option, idx) => {
            const isSelected = selected?.id === option.id
            const isActive = idx === activeIndex
            return (
              <li key={option.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-idx={idx}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => choose(option.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-[var(--pv-radius-control)] px-2.5 py-2 text-left text-xs',
                    isSelected
                      ? 'bg-[var(--pv-accent-soft)] font-semibold text-[var(--pv-accent)]'
                      : isActive
                        ? 'bg-[var(--pv-panel-2)] text-[var(--pv-text)]'
                        : 'text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)]',
                  )}
                >
                  <Check
                    className={cn('h-3.5 w-3.5 shrink-0', isSelected ? 'opacity-100' : 'opacity-0')}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={option.name}>
                      {option.name}
                    </span>
                    {option.document ? (
                      <span className="block truncate font-mono text-[11px] text-[var(--pv-faint)]">
                        {formatDfeDocument(option.document)}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            )
          })}
          {rendered.length === 0 ? (
            <li className="px-2.5 py-4 text-center text-xs text-[var(--pv-muted)]">
              Nenhum cliente encontrado para “{query}”.
              <span className="mt-0.5 block text-[11px] text-[var(--pv-faint)]">
                Tente o CNPJ sem máscara ou parte da razão social.
              </span>
            </li>
          ) : null}
        </ul>
        {filtered.length > RENDER_CAP ? (
          <p className="border-t border-[var(--pv-border-subtle)] px-2.5 pt-1.5 text-[10px] text-[var(--pv-faint)]">
            {filtered.length} resultados — refine a busca para ver os demais.
          </p>
        ) : filtered.length > 0 ? (
          <p className="border-t border-[var(--pv-border-subtle)] px-2.5 pt-1.5 text-[10px] text-[var(--pv-faint)]">
            {filtered.length} {filtered.length === 1 ? 'cliente' : 'clientes'}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
