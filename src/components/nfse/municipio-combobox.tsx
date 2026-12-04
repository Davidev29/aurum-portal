'use client'

import * as React from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { type NfseMunicipioOption, findMunicipio, searchMunicipio } from '@shared/nfse-catalogo'

export interface MunicipioComboboxProps {
  value: string
  onChange: (value: string, option: NfseMunicipioOption | null) => void
  id?: string
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
}

/**
 * Combobox de município (IBGE 7 dígitos) com sugestão conforme digita
 * cidade/estado. Usado no campo "Local da prestação" da NFS-e.
 */
export function MunicipioCombobox({
  value,
  onChange,
  id,
  placeholder = 'Digite a cidade ou o estado…',
  disabled,
  'aria-label': ariaLabel = 'Local da prestação',
}: MunicipioComboboxProps) {
  const listboxId = React.useId()
  const generatedInputId = React.useId()
  const inputId = id ?? generatedInputId

  const selected = React.useMemo(() => findMunicipio(value), [value])

  const [input, setInput] = React.useState(
    selected ? `${selected.municipio} - ${selected.uf}` : value,
  )
  const [open, setOpen] = React.useState(false)
  const [active, setActive] = React.useState(0)

  React.useEffect(() => {
    if (!open) {
      const found = findMunicipio(value)
      setInput(found ? `${found.municipio} - ${found.uf}` : value)
    }
  }, [value, open])

  const options = React.useMemo(() => searchMunicipio(input, 10), [input])

  const commit = (option: NfseMunicipioOption) => {
    setInput(`${option.municipio} - ${option.uf}`)
    onChange(option.code, option)
    setOpen(false)
  }

  const handleChange = (raw: string) => {
    setInput(raw)
    setOpen(true)
    setActive(0)
    const found = findMunicipio(raw)
    if (found) {
      onChange(found.code, found)
    } else {
      // permite digitar código IBGE diretamente
      const digits = raw.replace(/\D/g, '').slice(0, 7)
      onChange(digits, null)
    }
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
        className="h-11 w-full rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 pr-10 text-sm text-[var(--pv-text)] outline-none transition-colors focus-visible:border-[var(--pv-accent-solid)] focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-soft-border)] disabled:opacity-50"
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
          aria-label="Sugestões de município"
          className="absolute z-50 mt-1 max-h-64 w-full overflow-auto rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] p-1 shadow-[var(--pv-shadow-lg)]"
        >
          {options.map((option, index) => (
            <li key={option.code}>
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
                <span className="mt-0.5 font-mono font-semibold">{option.code}</span>
                <span className="min-w-0 flex-1 leading-snug text-[var(--pv-text)]">
                  {option.municipio} - {option.uf}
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

export default MunicipioCombobox
