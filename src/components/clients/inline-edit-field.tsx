'use client'

import * as React from 'react'
import { Check, Pencil, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export type InlineEditOption = { value: string; label: string }

/**
 * Campo de leitura com edição pontual: o lápis aparece no hover/foco e, ao
 * entrar em edição, o campo ganha ações de salvar (✓) e cancelar (×).
 * Um campo por vez é alterado — o restante da tela permanece visível.
 */
export function InlineEditField({
  label,
  value,
  displayValue,
  options,
  placeholder,
  hint,
  onSave,
}: {
  label: string
  value: string
  displayValue?: string
  options?: InlineEditOption[]
  placeholder?: string
  hint?: string
  onSave: (next: string) => Promise<void> | void
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(value)
  const [busy, setBusy] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement & HTMLSelectElement>(null)

  React.useEffect(() => {
    if (!editing) setDraft(value)
  }, [value, editing])

  React.useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  const selected = options?.find((option) => option.value === value)
  const shown = displayValue ?? selected?.label ?? value ?? '—'

  const cancel = () => {
    setDraft(value)
    setEditing(false)
  }

  const commit = async () => {
    if (busy || draft === value) {
      setEditing(false)
      return
    }
    setBusy(true)
    try {
      await onSave(draft)
      setEditing(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="group flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--pv-border)] py-1.5 last:border-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-medium uppercase tracking-[0.05em] text-[var(--pv-faint)]">
          {label}
        </p>
        {editing ? (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {options ? (
              <select
                ref={inputRef}
                aria-label={label}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                className="h-9 min-w-0 max-w-full rounded-[var(--pv-radius-control)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-3 text-sm text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                ref={inputRef}
                aria-label={label}
                value={draft}
                placeholder={placeholder}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void commit()
                  if (event.key === 'Escape') cancel()
                }}
                className="h-9 max-w-xs"
              />
            )}
            <Button
              type="button"
              size="icon-sm"
              aria-label={`Salvar ${label}`}
              title={`Salvar ${label}`}
              onClick={() => void commit()}
              disabled={busy}
              className="text-[var(--pv-success)]"
            >
              <Check className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Cancelar edição de ${label}`}
              title="Cancelar"
              onClick={cancel}
              disabled={busy}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        ) : (
          <p className="mt-0.5 break-words text-sm font-medium text-[var(--pv-text)]">{shown}</p>
        )}
        {!editing && hint ? (
          <p className="mt-0.5 text-[11px] text-[var(--pv-muted)]">{hint}</p>
        ) : null}
      </div>

      {!editing ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-label={`Editar ${label}`}
          title={`Editar ${label}`}
          className={cn(
            'pv-icon-btn inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--pv-muted)]',
            'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100',
            'hover:bg-[var(--pv-accent-soft)] hover:text-[var(--pv-accent)] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-brand-500',
          )}
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  )
}
