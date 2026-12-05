'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, Mail, Pencil, Phone, Plus, Smartphone, Trash2, UserRound } from 'lucide-react'
import type { ClientContact, ClientContactInput } from '@shared/types'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useClientContacts, useInvalidate } from '@/lib/queries'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ConfirmDialog } from '@/components/confirm-dialog'

const EMPTY: ClientContactInput = { name: '', phoneFixed: '', mobile: '', email: '' }

export function ClientContactsManager({ clientId }: { clientId: string }) {
  const invalidate = useInvalidate()
  const { data: contacts = [], isLoading, isError, error, refetch } = useClientContacts(clientId)
  const [draft, setDraft] = React.useState<ClientContactInput>(EMPTY)
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [deleting, setDeleting] = React.useState<ClientContact | null>(null)

  const setField = (key: keyof ClientContactInput, value: string) =>
    setDraft((current) => ({ ...current, [key]: value }))

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || !draft.name.trim()) return
    setBusy(true)
    try {
      if (editingId) {
        await aurumBitPortal().clients.updateContact(editingId, draft)
        toast.success('Contato atualizado.')
      } else {
        await aurumBitPortal().clients.createContact({ ...draft, clientId })
        toast.success('Contato adicionado.')
      }
      setDraft(EMPTY)
      setEditingId(null)
      await Promise.all([invalidate.clientContacts(clientId), invalidate.audit()])
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const startEdit = (contact: ClientContact) => {
    setEditingId(contact.id)
    setDraft({
      name: contact.name,
      phoneFixed: contact.phoneFixed ?? '',
      mobile: contact.mobile ?? '',
      email: contact.email ?? '',
    })
  }

  const cancel = () => {
    setEditingId(null)
    setDraft(EMPTY)
  }

  const remove = async () => {
    if (!deleting || busy) return
    setBusy(true)
    try {
      await aurumBitPortal().clients.deleteContact(deleting.id)
      toast.success('Contato removido.')
      if (editingId === deleting.id) cancel()
      setDeleting(null)
      await Promise.all([invalidate.clientContacts(clientId), invalidate.audit()])
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const whatsappHref = (mobile: string | null) => {
    const digits = (mobile ?? '').replace(/\D/g, '')
    return digits.length >= 10 ? `https://wa.me/55${digits}` : null
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
            <UserRound className="h-4 w-4" />
          </span>
          <CardTitle>Contatos</CardTitle>
          {!isLoading && contacts.length > 0 ? (
            <Badge variant="outline">{contacts.length}</Badge>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <p className="text-sm text-[var(--pv-muted)]">Carregando contatos…</p>
        ) : isError ? (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-[var(--pv-danger)]">
              {errorMessage(error) || 'Não foi possível carregar os contatos.'}
            </p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : contacts.length === 0 ? (
          <p className="text-sm text-[var(--pv-muted)]">Nenhum contato cadastrado.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {contacts.map((contact) => (
              <li
                key={contact.id}
                className="group flex min-w-0 flex-col rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3 shadow-sm transition-colors hover:border-[var(--pv-accent-solid)]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
                      <UserRound className="h-4 w-4" />
                    </span>
                    <p className="truncate text-sm font-semibold" title={contact.name}>
                      {contact.name}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Editar contato ${contact.name}`}
                      title="Editar"
                      onClick={() => startEdit(contact)}
                      disabled={busy}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Excluir contato ${contact.name}`}
                      title="Excluir"
                      onClick={() => setDeleting(contact)}
                      disabled={busy}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-[var(--pv-danger)]" />
                    </Button>
                  </div>
                </div>

                <div className="mt-2 space-y-1 text-xs text-[var(--pv-muted)]">
                  {contact.phoneFixed ? (
                    <p className="flex items-center gap-1.5">
                      <Phone className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{contact.phoneFixed}</span>
                    </p>
                  ) : null}
                  {contact.mobile ? (
                    <p className="flex items-center gap-1.5">
                      <Smartphone className="h-3.5 w-3.5 shrink-0" />
                      {whatsappHref(contact.mobile) ? (
                        <a
                          href={whatsappHref(contact.mobile)!}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate hover:text-[var(--pv-accent)] hover:underline"
                        >
                          {contact.mobile}
                        </a>
                      ) : (
                        <span className="truncate">{contact.mobile}</span>
                      )}
                    </p>
                  ) : null}
                  {contact.email ? (
                    <p className="flex items-center gap-1.5">
                      <Mail className="h-3.5 w-3.5 shrink-0" />
                      <a
                        href={`mailto:${contact.email}`}
                        className="truncate hover:text-[var(--pv-accent)] hover:underline"
                        title={contact.email}
                      >
                        {contact.email}
                      </a>
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}

        <form
          onSubmit={(event) => void submit(event)}
          className="space-y-3 border-t border-[var(--pv-border)] pt-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">{editingId ? 'Editar contato' : 'Novo contato'}</p>
            {!editingId ? (
              <span className="text-[11px] text-[var(--pv-muted)]">
                Cadastre quantos contatos forem necessários.
              </span>
            ) : null}
            {editingId ? (
              <Button type="button" variant="ghost" size="sm" onClick={cancel} disabled={busy}>
                Cancelar
              </Button>
            ) : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="relative">
              <UserRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]" />
              <Input
                aria-label="Contato"
                placeholder="Nome do responsável"
                value={draft.name ?? ''}
                onChange={(event) => setField('name', event.target.value)}
                className="pl-10"
                maxLength={120}
              />
            </div>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]" />
              <Input
                aria-label="Telefone Fixo"
                placeholder="Telefone fixo"
                value={draft.phoneFixed ?? ''}
                onChange={(event) => setField('phoneFixed', event.target.value)}
                className="pl-10"
                maxLength={120}
              />
            </div>
            <div className="relative">
              <Smartphone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]" />
              <Input
                aria-label="Celular com DDD (WhatsApp)"
                placeholder="Celular com DDD (WhatsApp)"
                value={draft.mobile ?? ''}
                onChange={(event) => setField('mobile', event.target.value)}
                className="pl-10"
                maxLength={120}
              />
            </div>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]" />
              <Input
                type="email"
                aria-label="E-mail"
                placeholder="email@empresa.com.br"
                value={draft.email ?? ''}
                onChange={(event) => setField('email', event.target.value)}
                className="pl-10"
                maxLength={160}
              />
            </div>
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || !draft.name?.trim()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {editingId ? 'Salvar' : 'Adicionar'}
            </Button>
          </div>
        </form>
      </CardContent>

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Excluir contato?"
        description={`O contato ${deleting?.name ?? ''} será removido deste cliente.`}
        confirmLabel="Excluir"
        busy={busy}
        onConfirm={() => void remove()}
      />
    </Card>
  )
}
