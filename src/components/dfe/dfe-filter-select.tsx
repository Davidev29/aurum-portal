'use client'

import * as React from 'react'
import { ChevronDown } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

export interface DfeFilterSelectOption {
  value: string
  label: string
  /** Contador/a dica exibida à direita do rótulo. */
  hint?: string
}

export interface DfeFilterSelectProps {
  value: string
  onChange: (value: string) => void
  options: DfeFilterSelectOption[]
  /** Rótulo acessível do controle. */
  ariaLabel: string
  /** Texto miúdo acima das opções no menu. */
  menuLabel?: string
  className?: string
  triggerClassName?: string
  align?: 'start' | 'end'
}

/**
 * Select customizado (Radix DropdownMenu radio) — substitui os `<select>`
 * nativos dos filtros da Central DFe, mantendo o mesmo vocabulário visual
 * dos demais menus do app.
 */
export function DfeFilterSelect({
  value,
  onChange,
  options,
  ariaLabel,
  menuLabel,
  className,
  triggerClassName,
  align = 'start',
}: DfeFilterSelectProps) {
  const selected = options.find((o) => o.value === value) ?? options[0]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className={cn(
            'inline-flex h-9 min-w-0 items-center justify-between gap-2 rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-3 text-xs font-semibold text-[var(--pv-text)] shadow-sm transition-colors hover:border-[var(--pv-accent-solid)] hover:bg-[var(--pv-accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-solid)]',
            className,
            triggerClassName,
          )}
        >
          <span className="truncate">{selected?.label ?? 'Selecionar'}</span>
          {selected?.hint ? (
            <span className="shrink-0 rounded-full bg-[var(--pv-panel-2)] px-1.5 py-px text-[10px] font-bold tabular-nums text-[var(--pv-muted)]">
              {selected.hint}
            </span>
          ) : null}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--pv-muted)]" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="min-w-48 p-1.5">
        {menuLabel ? <DropdownMenuLabel>{menuLabel}</DropdownMenuLabel> : null}
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next)}>
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              className="text-xs"
              onSelect={(event) => event.preventDefault()}
            >
              <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                <span className="truncate">{option.label}</span>
                {option.hint ? (
                  <span className="shrink-0 text-[10px] font-bold tabular-nums text-[var(--pv-faint)]">
                    {option.hint}
                  </span>
                ) : null}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
