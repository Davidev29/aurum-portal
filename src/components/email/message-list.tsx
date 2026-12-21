'use client'

import * as React from 'react'
import { Inbox, Paperclip, RefreshCw, Search } from 'lucide-react'
import type { EmailMessageSummary } from '@shared/types'
import { errorMessage } from '@/lib/api'
import { formatEmailAddress } from '@/lib/email-queries'
import { cn } from '@/lib/utils'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

function formatMessageDate(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
  }
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })
}

export function MessageList({
  messages,
  isLoading,
  isError,
  error,
  isFetching,
  onRetry,
  selectedId,
  onSelect,
  search,
  onSearchChange,
  accountFilter,
  title = 'Mensagens',
  searchPlaceholder = 'Buscar por assunto ou remetente',
}: {
  messages: EmailMessageSummary[] | undefined
  isLoading: boolean
  isError: boolean
  error: unknown
  isFetching: boolean
  onRetry: () => void
  selectedId: string | null
  onSelect: (id: string) => void
  search: string
  onSearchChange: (value: string) => void
  accountFilter?: React.ReactNode
  title?: string
  searchPlaceholder?: string
}) {
  return (
    <Card className="flex h-[480px] min-h-0 flex-col overflow-hidden lg:h-auto">
      <div className="shrink-0 space-y-2.5 border-b border-[var(--pv-border)] p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold">
            {title}
            {messages ? (
              <Badge variant="secondary" className="tabular-nums">
                {messages.length}
              </Badge>
            ) : null}
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onRetry}
            disabled={isFetching}
            aria-label="Atualizar mensagens"
            title="Atualizar mensagens"
          >
            <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
          </Button>
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-faint)]"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={searchPlaceholder}
            className="h-9 pl-9"
            aria-label="Buscar mensagens"
          />
        </div>
        {accountFilter}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pv-scroll">
        {isLoading ? (
          <div className="space-y-2 p-3" role="status" aria-busy="true">
            <span className="sr-only">Carregando mensagens…</span>
            {Array.from({ length: 6 }).map((_, index) => (
              <div
                key={index}
                className="pv-skeleton h-14 w-full rounded-[var(--pv-radius-control)]"
              />
            ))}
          </div>
        ) : isError ? (
          <div className="p-3">
            <Alert
              variant="danger"
              title="Não foi possível carregar as mensagens"
              action={
                <Button size="sm" variant="secondary" onClick={onRetry}>
                  Tentar de novo
                </Button>
              }
            >
              {errorMessage(error)}
            </Alert>
          </div>
        ) : !messages?.length ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <Inbox className="h-8 w-8 text-[var(--pv-faint)]" aria-hidden="true" />
            <p className="text-sm font-medium">Nenhuma mensagem</p>
            <p className="text-xs text-[var(--pv-muted)]">Caixa vazia para este filtro.</p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--pv-border-subtle)]" aria-label="Lista de mensagens">
            {messages.map((message) => {
              const selected = message.id === selectedId
              const from = formatEmailAddress(message.from)
              return (
                <li key={message.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(message.id)}
                    aria-current={selected ? 'true' : undefined}
                    className={cn(
                      'w-full px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500',
                      selected ? 'bg-[var(--pv-accent-soft)]' : 'hover:bg-[var(--pv-panel-2)]',
                    )}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={cn(
                          'flex min-w-0 items-center gap-1.5 truncate text-[13px]',
                          message.seen ? 'font-medium' : 'font-semibold',
                        )}
                      >
                        {!message.seen && message.direction === 'in' ? (
                          <>
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--pv-accent-solid)]"
                              aria-hidden="true"
                            />
                            <span className="sr-only">Não lida: </span>
                          </>
                        ) : null}
                        <span className="truncate">{from}</span>
                      </span>
                      <span className="shrink-0 text-[10.5px] tabular-nums text-[var(--pv-faint)]">
                        {formatMessageDate(message.sentAt)}
                      </span>
                    </div>
                    <div
                      className={cn(
                        'mt-0.5 truncate text-[12.5px]',
                        message.seen ? '' : 'font-semibold',
                      )}
                    >
                      {message.subject?.trim() || '(sem assunto)'}
                    </div>
                    {message.snippet ? (
                      <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-[var(--pv-muted)]">
                        {message.snippet}
                      </p>
                    ) : null}
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--pv-faint)]">
                      {message.direction === 'out' ? (
                        <Badge variant="outline">Enviada</Badge>
                      ) : null}
                      {message.hasAttachments ? (
                        <span className="inline-flex items-center gap-0.5">
                          <Paperclip className="h-3 w-3" aria-hidden="true" />
                          Anexo
                        </span>
                      ) : null}
                      {message.folder ? <span className="truncate">{message.folder}</span> : null}
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </Card>
  )
}
