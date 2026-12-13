'use client'

import * as React from 'react'
import { Mail, MailOpen, Paperclip, RefreshCw } from 'lucide-react'
import type { EmailMessageDetail } from '@shared/types'
import { errorMessage } from '@/lib/api'
import { addressesToText, formatEmailAddress } from '@/lib/email-queries'
import { formatBytes, formatDateTime } from '@/lib/utils'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { AttachmentScanBadge } from './email-badges'
import { SafeEmailBody } from './safe-email-body'

function AddressLine({ label, value }: { label: string; value: string }) {
  if (!value) return null
  return (
    <div className="flex gap-1.5 text-xs">
      <span className="shrink-0 font-semibold text-[var(--pv-muted)]">{label}:</span>
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">{value}</span>
    </div>
  )
}

export function MessageReader({
  selectedId,
  message,
  isLoading,
  isError,
  error,
  onRetry,
}: {
  selectedId: string | null
  message: EmailMessageDetail | undefined
  isLoading: boolean
  isError: boolean
  error: unknown
  onRetry: () => void
}) {
  return (
    <Card className="flex min-h-[420px] flex-col overflow-hidden lg:min-h-0">
      {!selectedId ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--pv-accent-soft)] text-[var(--pv-accent)] ring-1 ring-[var(--pv-accent-soft-border)]">
            <MailOpen className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <p className="font-semibold">Selecione uma mensagem</p>
            <p className="mt-1 text-sm text-[var(--pv-muted)]">
              O conteúdo é exibido como texto, sem executar HTML.
            </p>
          </div>
        </div>
      ) : isLoading ? (
        <div className="space-y-3 p-5" role="status" aria-busy="true">
          <span className="sr-only">Carregando mensagem…</span>
          <div className="pv-skeleton h-5 w-2/3 rounded-full" />
          <div className="pv-skeleton h-3 w-1/2 rounded-full" />
          <div className="pv-skeleton h-3 w-1/3 rounded-full" />
          <div className="pv-skeleton mt-4 h-64 w-full rounded-[var(--pv-radius-control)]" />
        </div>
      ) : isError ? (
        <div className="p-4">
          <Alert
            variant="danger"
            title="Não foi possível abrir a mensagem"
            action={
              <Button size="sm" variant="secondary" onClick={onRetry}>
                Tentar de novo
              </Button>
            }
          >
            {errorMessage(error)}
          </Alert>
        </div>
      ) : message ? (
        <>
          <div className="shrink-0 space-y-2 border-b border-[var(--pv-border)] p-4">
            <div className="flex items-start justify-between gap-3">
              <h2 className="min-w-0 break-words text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]">
                {message.subject?.trim() || '(sem assunto)'}
              </h2>
              <div className="flex shrink-0 items-center gap-1.5">
                <Badge variant={message.direction === 'out' ? 'outline' : 'secondary'}>
                  {message.direction === 'out' ? 'Enviada' : 'Recebida'}
                </Badge>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={onRetry}
                  aria-label="Recarregar mensagem"
                  title="Recarregar mensagem"
                >
                  <RefreshCw className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div className="space-y-1">
              <AddressLine label="De" value={formatEmailAddress(message.from)} />
              <AddressLine label="Para" value={addressesToText(message.to)} />
              <AddressLine label="Cc" value={addressesToText(message.cc)} />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--pv-faint)]">
                <span>{formatDateTime(message.sentAt)}</span>
                {message.folder ? <span>Pasta: {message.folder}</span> : null}
                {message.hasAttachments ? (
                  <span className="inline-flex items-center gap-0.5">
                    <Paperclip className="h-3 w-3" aria-hidden="true" />
                    {message.attachments.length} anexo(s)
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pv-scroll p-4">
            <SafeEmailBody bodyText={message.bodyText} bodyHtml={message.bodyHtml} />

            {message.attachments.length ? (
              <section className="mt-4" aria-label="Anexos">
                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Anexos
                </h3>
                <ul className="space-y-1.5">
                  {message.attachments.map((attachment) => (
                    <li
                      key={attachment.id}
                      className="flex flex-wrap items-center gap-2 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 px-3 py-2"
                    >
                      <Paperclip
                        className="h-4 w-4 shrink-0 text-[var(--pv-muted)]"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                        {attachment.filename}
                      </span>
                      <span className="text-[11px] tabular-nums text-[var(--pv-faint)]">
                        {formatBytes(attachment.sizeBytes)}
                      </span>
                      <AttachmentScanBadge status={attachment.scanStatus} />
                    </li>
                  ))}
                </ul>
                <p className="mt-1.5 flex items-center gap-1 text-[11px] text-[var(--pv-faint)]">
                  <Mail className="h-3 w-3" aria-hidden="true" />
                  Anexos são apenas listados nesta tela; a abertura é feita pelos fluxos de
                  documentos.
                </p>
              </section>
            ) : null}
          </div>
        </>
      ) : null}
    </Card>
  )
}
