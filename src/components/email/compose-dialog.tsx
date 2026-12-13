'use client'

import * as React from 'react'
import { Send } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailAccount } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  isValidEmailAddress,
  parseEmailAddressList,
  useEmailSend,
  type EmailSendInput,
} from '@/lib/email-queries'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'

interface ComposeErrors {
  to?: string
  cc?: string
  bcc?: string
  subject?: string
  body?: string
}

function validateRecipients(value: string, label: string): string | undefined {
  const list = parseEmailAddressList(value)
  if (list.some((address) => !isValidEmailAddress(address))) {
    return `Há um endereço inválido em ${label}.`
  }
  return undefined
}

export function ComposeDialog({
  open,
  onOpenChange,
  accounts,
  defaultAccountId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  accounts: EmailAccount[]
  defaultAccountId?: string
}) {
  const send = useEmailSend()
  const [accountId, setAccountId] = React.useState('')
  const [to, setTo] = React.useState('')
  const [cc, setCc] = React.useState('')
  const [bcc, setBcc] = React.useState('')
  const [subject, setSubject] = React.useState('')
  const [body, setBody] = React.useState('')
  const [errors, setErrors] = React.useState<ComposeErrors>({})

  React.useEffect(() => {
    if (!open) return
    const fallback =
      defaultAccountId ?? accounts.find((account) => account.isDefault)?.id ?? accounts[0]?.id ?? ''
    setAccountId(fallback)
    setTo('')
    setCc('')
    setBcc('')
    setSubject('')
    setBody('')
    setErrors({})
    // Reset apenas na abertura: mudanças de contas em segundo plano não devem
    // apagar o rascunho em digitação.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const toList = parseEmailAddressList(to)
    const ccList = parseEmailAddressList(cc)
    const bccList = parseEmailAddressList(bcc)
    const nextErrors: ComposeErrors = {
      to: !toList.length ? 'Informe ao menos um destinatário.' : validateRecipients(to, 'Para'),
      cc: validateRecipients(cc, 'Cc'),
      bcc: validateRecipients(bcc, 'Bcc'),
      subject: subject.trim() ? undefined : 'Informe o assunto.',
      body: body.trim() ? undefined : 'Escreva a mensagem.',
    }
    setErrors(nextErrors)
    if (Object.values(nextErrors).some(Boolean)) return

    const payload: EmailSendInput = {
      accountId: accountId || undefined,
      to: toList,
      cc: ccList.length ? ccList : undefined,
      bcc: bccList.length ? bccList : undefined,
      subject: subject.trim(),
      body,
    }
    send.mutate(payload, {
      onSuccess: () => {
        toast.success('E-mail enfileirado para envio.', {
          description: 'Acompanhe o envio na aba Fila.',
        })
        onOpenChange(false)
      },
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Novo e-mail</DialogTitle>
          <DialogDescription>
            A mensagem entra na fila e é enviada pelo servidor da conta escolhida.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <Field label="Conta de envio" hint="A conta padrão é usada quando nenhuma é escolhida.">
            <Select
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              aria-label="Conta de envio"
            >
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.label} · {account.emailAddress}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Para"
            required
            error={errors.to}
            hint="Separe vários destinatários por vírgula."
          >
            <Input
              value={to}
              onChange={(event) => setTo(event.target.value)}
              placeholder="cliente@exemplo.com"
              inputMode="email"
              autoComplete="off"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Cc" error={errors.cc}>
              <Input
                value={cc}
                onChange={(event) => setCc(event.target.value)}
                placeholder="opcional"
                inputMode="email"
                autoComplete="off"
              />
            </Field>
            <Field label="Bcc" error={errors.bcc}>
              <Input
                value={bcc}
                onChange={(event) => setBcc(event.target.value)}
                placeholder="opcional"
                inputMode="email"
                autoComplete="off"
              />
            </Field>
          </div>
          <Field label="Assunto" required error={errors.subject}>
            <Input
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              maxLength={300}
            />
          </Field>
          <Field label="Mensagem" required error={errors.body}>
            <Textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={8}
              className="min-h-[180px]"
            />
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={send.isPending}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={send.isPending}>
              <Send className="h-4 w-4" aria-hidden="true" />
              {send.isPending ? 'Enviando…' : 'Enviar'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
