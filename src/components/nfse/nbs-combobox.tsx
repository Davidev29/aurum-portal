'use client'

import * as React from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import { type NfseNbsOption, formatNbs, searchNbs } from '@shared/nfse-catalogo'
import { cn } from '@/lib/utils'

export interface NbsComboboxProps {
  /** Valor em 9 dígitos, como o portal espera. */
  value: string
  onChange: (value: string, option: NfseNbsOption | null) => void
  id?: string
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
}

/**
 * Combobox da NBS 2.0 (9 dígitos) com sugestão conforme digita e
 * auto-formatação de leitura no padrão 1.0101.11.00.
 */
export function NbsCombobox({
  value,
  onChange,
  id,
  placeholder = 'Digite o código NBS ou o serviço…',
  disabled,
  'aria-label': ariaLabel = 'Código NBS',
}: NbsComboboxProps) {
  const listboxId = React.useId()
  const generatedInputId = React.useId()
  const inputId = id ?? generatedInputId
  const [input, setInput] = React.useState(() => formatNbs(value))
  const [open, setOpen] = React.useState(false)
  const [active, setActive] = React.useState(0)

  React.useEffect(() => {
    setInput(formatNbs(value))
  }, [value])

  const options = React.useMemo(() => searchNbs(input, 8), [input])

  const commit = (option: NfseNbsOption) => {
    setInput(option.codigoFormatado)
    onChange(option.codigo, option)
    setOpen(false)
  }

  const handleChange = (raw: string) => {
    const formatted = formatNbs(raw)
    setInput(formatted)
    setOpen(true)
    setActive(0)
    const digits = formatted.replace(/\D/g, '')
    const option = digits.length === 9 ? searchNbs(formatted, 1)[0] : null
    onChange(digits, option ?? null)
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
          aria-label="Sugestões de NBS"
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
                <span className="mt-0.5 shrink-0 font-mono font-semibold">
                  {option.codigoFormatado}
                </span>
                <span className="min-w-0 flex-1 leading-snug text-[var(--pv-text)]">
                  {option.descricao}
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
