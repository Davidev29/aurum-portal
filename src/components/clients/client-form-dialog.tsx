'use client'

import * as React from 'react'
import { UserPlus, UserRound } from 'lucide-react'
import type { Client } from '@shared/types'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ClientForm } from '@/components/clients/client-form'

/**
 * Dialog de cadastro/edição usado na lista de clientes e no detalhe.
 * Cabeçalho e rodapé ficam fixos; apenas o corpo do formulário rola.
 */
export function ClientFormDialog({
  open,
  onOpenChange,
  client,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  client?: Client | null
  onSaved?: (client: Client) => void
}) {
  const editing = Boolean(client)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(92vh,840px)] w-[calc(100vw-2rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 gap-0 border-b border-[var(--pv-border)] py-4 pl-5 pr-14 sm:pl-6">
          <div className="flex items-start gap-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
              {editing ? (
                <UserRound className="h-5 w-5" aria-hidden="true" />
              ) : (
                <UserPlus className="h-5 w-5" aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-lg leading-tight">
                {editing ? 'Editar cliente' : 'Novo cliente'}
              </DialogTitle>
              <DialogDescription className="mt-1 text-[13px] leading-snug">
                {editing
                  ? 'Atualize os dados cadastrais, o endereço e o consentimento do titular.'
                  : 'Cadastro manual de um titular PF ou PJ para vincular certificados e acessos.'}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <ClientForm
          variant="dialog"
          client={client}
          onSaved={(saved) => {
            onSaved?.(saved)
            onOpenChange(false)
          }}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}
