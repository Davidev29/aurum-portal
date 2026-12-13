'use client'

import * as React from 'react'
import { Eye, Megaphone } from 'lucide-react'
import { toast } from 'sonner'
import type { EmailBroadcast } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  BROADCAST_CHANNEL_LABELS,
  useEmailBroadcastCreate,
  useEmailBroadcastPreview,
  type EmailBroadcastChannel,
  type EmailBroadcastInput,
} from '@/lib/email-campaign-queries'
import { Alert } from '@/components/ui/alert'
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

const CHANNEL_OPTIONS: EmailBroadcastChannel[] = ['email', 'whatsapp', 'both']

interface ComposerErrors {
  title?: string
  body?: string
  scheduledAt?: string
}

function AudienceCounter({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2">
      <div className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-[var(--pv-faint)]">
        {label}
      </div>
      <div className="pv-num mt-0.5 text-lg font-semibold leading-none tabular-nums">{value}</div>
    </div>
  )
}

export function BroadcastComposer({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated?: (broadcast: EmailBroadcast) => void
}) {
  const create = useEmailBroadcastCreate()
  const preview = useEmailBroadcastPreview()

  const [title, setTitle] = React.useState('')
  const [channel, setChannel] = React.useState<EmailBroadcastChannel>('email')
  const [subject, setSubject] = React.useState('')
  const [body, setBody] = React.useState('')
  const [templateKey, setTemplateKey] = React.useState('')
  const [scheduledAt, setScheduledAt] = React.useState('')
  const [errors, setErrors] = React.useState<ComposerErrors>({})

  React.useEffect(() => {
    if (!open) return
    setTitle('')
    setChannel('email')
    setSubject('')
    setBody('')
    setTemplateKey('')
    setScheduledAt('')
    setErrors({})
    preview.reset()
    // Reset apenas na abertura: refetch não pode apagar o rascunho em digitação.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const changeChannel = (next: EmailBroadcastChannel) => {
    setChannel(next)
    // A prévia é por canal: descarta o número antigo para não mentir.
    preview.reset()
  }

  const handlePreview = () => {
    preview.mutate(channel, {
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const nextErrors: ComposerErrors = {}
    if (!title.trim()) nextErrors.title = 'Informe o título do comunicado.'
    if (!body.trim()) nextErrors.body = 'Escreva o conteúdo do comunicado.'

    let scheduledIso: string | null = null
    if (scheduledAt) {
      const date = new Date(scheduledAt)
      if (Number.isNaN(date.getTime())) nextErrors.scheduledAt = 'Data de agendamento inválida.'
      else if (date.getTime() <= Date.now())
        nextErrors.scheduledAt = 'Escolha um horário no futuro.'
      else scheduledIso = date.toISOString()
    }

    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return

    const payload: EmailBroadcastInput = {
      title: title.trim(),
      channel,
      subject: channel === 'whatsapp' ? null : subject.trim() || null,
      body,
      templateKey: templateKey.trim() || null,
      scheduledAt: scheduledIso,
    }
    create.mutate(payload, {
      onSuccess: (broadcast) => {
        toast.success('Comunicado criado.')
        onCreated?.(broadcast)
        onOpenChange(false)
      },
      onError: (error) => toast.error(errorMessage(error)),
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Novo comunicado</DialogTitle>
          <DialogDescription>
            O comunicado é criado como rascunho. Depois de aprovar o público, ele pode ser iniciado,
            pausado ou processado em lotes.
          </DialogDescription>
        </DialogHeader>

        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]">
            <Field label="Título" required error={errors.title}>
              <Input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={160}
                placeholder="Ex.: Aviso de férias coletivas"
              />
            </Field>
            <Field label="Canal" hint="Padrão do escritório: e-mail.">
              <Select
                value={channel}
                onChange={(event) => changeChannel(event.target.value as EmailBroadcastChannel)}
              >
                {CHANNEL_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {BROADCAST_CHANNEL_LABELS[option]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {channel !== 'whatsapp' ? (
            <Field
              label="Assunto"
              hint="Usado no e-mail. Se ficar vazio, o título é usado como assunto."
            >
              <Input
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                maxLength={300}
              />
            </Field>
          ) : null}

          <Field label="Conteúdo" required error={errors.body}>
            <Textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={7}
              className="min-h-[150px]"
              placeholder="Escreva a mensagem que os clientes vão receber…"
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Template (opcional)"
              hint="Chave do template aprovado; necessária para WhatsApp fora da janela de 24 h."
            >
              <Input
                value={templateKey}
                onChange={(event) => setTemplateKey(event.target.value)}
                maxLength={120}
                placeholder="ex.: broadcast.aviso"
              />
            </Field>
            <Field label="Agendamento (opcional)" error={errors.scheduledAt}>
              <Input
                type="datetime-local"
                value={scheduledAt}
                onChange={(event) => setScheduledAt(event.target.value)}
              />
            </Field>
          </div>

          {channel !== 'email' ? (
            <Alert variant="warning" title="WhatsApp em massa">
              O envio por WhatsApp depende de template aprovado e pode ter custo.
            </Alert>
          ) : null}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handlePreview}
                disabled={preview.isPending}
              >
                <Eye className="h-4 w-4" aria-hidden="true" />
                {preview.isPending ? 'Calculando…' : 'Pré-visualizar público'}
              </Button>
              {preview.isError ? (
                <span className="text-xs text-[var(--pv-danger)]" role="alert">
                  {errorMessage(preview.error)}
                </span>
              ) : null}
            </div>
            {preview.data ? (
              <div className="grid grid-cols-3 gap-2" role="status">
                <AudienceCounter label="Total" value={preview.data.total} />
                <AudienceCounter label="E-mail" value={preview.data.email} />
                <AudienceCounter label="WhatsApp" value={preview.data.whatsapp} />
              </div>
            ) : (
              <p className="text-xs text-[var(--pv-muted)]">
                Conta apenas clientes ativos com endereço válido para o canal escolhido.
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={create.isPending}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={create.isPending}>
              <Megaphone className="h-4 w-4" aria-hidden="true" />
              {create.isPending ? 'Criando…' : 'Criar comunicado'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
