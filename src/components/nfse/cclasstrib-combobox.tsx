'use client'

import * as React from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import {
  type NfseCclassTribOption,
  formatCclassTrib,
  searchCclassTrib,
} from '@shared/nfse-catalogo'
import { cn } from '@/lib/utils'

export interface CclassTribComboboxProps {
  /** 6 dígitos, sem máscara, como o portal espera. */
  value: string
  onChange: (value: string, option: NfseCclassTribOption | null) => void
  id?: string
  placeholder?: string
  disabled?: boolean
  /** CST pai para filtrar a lista. Quando válido (3 dígitos), restringe as opções. */
  cst?: string | null
  'aria-label'?: string
}

/**
 * Combobox do cClassTrib do IBS/CBS (6 dígitos, recorte NFS-e) com
 * sugestão conforme digita e filtro opcional pelo CST.
 */
export function CclassTribCombobox({
  value,
  onChange,
  id,
  placeholder = 'Digite o cClassTrib ou a descrição…',
  disabled,
  cst,
  'aria-label': ariaLabel = 'Código de classificação tributária',
}: CclassTribComboboxProps) {
  const listboxId = React.useId()
  const generatedInputId = React.useId()
  const inputId = id ?? generatedInputId
  const [input, setInput] = React.useState(value)
  const [open, setOpen] = React.useState(false)
  const [active, setActive] = React.useState(0)

  React.useEffect(() => {
    setInput(value)
  }, [value])

  const options = React.useMemo(() => searchCclassTrib(input, 8, { cst }), [input, cst])

  const commit = (option: NfseCclassTribOption) => {
    setInput(option.codigo)
    onChange(option.codigo, option)
    setOpen(false)
  }

  const handleChange = (raw: string) => {
    const formatted = formatCclassTrib(raw)
    setInput(formatted)
    setOpen(true)
    setActive(0)
    const option = formatted.length === 6 ? searchCclassTrib(formatted, 1, { cst })[0] : null
    onChange(formatted, option ?? null)
  }

  return (
    <div className="relative">
      <input
        id={inputId}
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${listboxId}-${active}` : undefined}
        aria-label={ariaLabel}
        value={input}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        className="h-11 w-full rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 pr-10 font-mono text-sm text-[var(--pv-text)] outline-none transition-colors focus-visible:border-[var(--pv-accent-solid)] focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-soft-border)] disabled:opacity-50"
        onChange={(event) => handleChange(event.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setOpen(true)
            setActive((current) => Math.min(current + 1, options.length - 1))
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setActive((current) => Math.max(current - 1, 0))
          } else if (event.key === 'Enter' && open && options[active]) {
            event.preventDefault()
            commit(options[active]!)
          } else if (event.key === 'Escape') {
            setOpen(false)
          }
        }}
      />
      <ChevronsUpDown
        className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
        aria-hidden="true"
      />
      {open && options.length > 0 ? (
        <ul
          id={listboxId}
          role="listbox"
          aria-label="Sugestões de classificação tributária"
          className="absolute z-50 mt-1 max-h-64 w-full overflow-auto rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] p-1 shadow-[var(--pv-shadow-lg)]"
        >
          {options.map((option, index) => (
            <li key={option.codigo}>
              <button
                type="button"
                id={`${listboxId}-${index}`}
                role="option"
                aria-selected={index === active}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => commit(option)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-[var(--pv-radius-xs)] px-2 py-2 text-left text-xs',
                  index === active
                    ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                    : 'hover:bg-[var(--pv-panel-2)]',
                )}
              >
                <span className="mt-0.5 shrink-0 font-mono font-semibold">{option.codigo}</span>
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="block text-[var(--pv-text)]">{option.descricao}</span>
                  <span className="mt-0.5 block text-[var(--pv-muted)]">
                    CST {option.cst} · {option.descricaoCst}
                  </span>
                </span>
                {index === active ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
