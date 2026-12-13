'use client'

import * as React from 'react'
import { Badge } from '@/components/ui/badge'
import type { EmailAccountStatus, EmailAttachmentSummary, EmailOutboxItem } from '@shared/types'

type BadgeVariant = React.ComponentProps<typeof Badge>['variant']

const ACCOUNT_STATUS: Record<EmailAccountStatus, { label: string; variant: BadgeVariant }> = {
  connected: { label: 'Conectada', variant: 'success' },
  disconnected: { label: 'Desconectada', variant: 'secondary' },
  auth_error: { label: 'Falha de autenticação', variant: 'danger' },
  offline: { label: 'Offline', variant: 'warning' },
  disabled: { label: 'Desativada', variant: 'outline' },
}

export function AccountStatusBadge({
  status,
  className,
}: {
  status: EmailAccountStatus
  className?: string
}) {
  const meta = ACCOUNT_STATUS[status]
  return (
    <Badge variant={meta.variant} className={className}>
      {meta.label}
    </Badge>
  )
}

const OUTBOX_STATUS: Record<EmailOutboxItem['status'], { label: string; variant: BadgeVariant }> = {
  queued: { label: 'Na fila', variant: 'info' },
  sending: { label: 'Enviando', variant: 'default' },
  sent: { label: 'Enviado', variant: 'success' },
  failed: { label: 'Falhou', variant: 'danger' },
  attention: { label: 'Atenção', variant: 'warning' },
  cancelled: { label: 'Cancelado', variant: 'secondary' },
}

export function OutboxStatusBadge({ status }: { status: EmailOutboxItem['status'] }) {
  const meta = OUTBOX_STATUS[status]
  return <Badge variant={meta.variant}>{meta.label}</Badge>
}

export const OUTBOX_KIND_LABELS: Record<EmailOutboxItem['kind'], string> = {
  document_notice: 'Aviso de documento',
  broadcast: 'Disparo',
  reply: 'Mensagem',
  test: 'Teste',
}

const ATTACHMENT_SCAN: Record<
  EmailAttachmentSummary['scanStatus'],
  { label: string; variant: BadgeVariant }
> = {
  pending: { label: 'Verificando', variant: 'warning' },
  clean: { label: 'Verificado', variant: 'success' },
  blocked: { label: 'Bloqueado', variant: 'danger' },
}

export function AttachmentScanBadge({ status }: { status: EmailAttachmentSummary['scanStatus'] }) {
  const meta = ATTACHMENT_SCAN[status]
  return <Badge variant={meta.variant}>{meta.label}</Badge>
}
