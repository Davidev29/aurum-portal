'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, UserPlus } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { isValidDocument } from '@shared/validation'
import { useNfseInvalidate } from '@/lib/nfse-queries'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export function TomadorFormDialog({
  open,
  onOpenChange,
  clientId,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  clientId: string
  onSaved?: (tomador: { id: string; name: string }) => void
}) {
  const invalidate = useNfseInvalidate()
  const [name, setName] = React.useState('')
  const [document, setDocument] = React.useState('')
  const [email, setEmail] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open) {
      setName('')
      setDocument('')
      setEmail('')
      setError(null)
    }
  }, [open])

  const submit = async () => {
    if (!name.trim()) {
      setError('Informe o nome do tomador.')
      return
    }
    if (!isValidDocument(document)) {
      setError('Informe um CPF/CNPJ válido.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = await aurumBitPortal().nfse?.tomadores?.create?.({
        clientId,
        name: name.trim(),
        document,
        email: email.trim() || null,
      })
      toast.success('Tomador cadastrado.')
      await invalidate()
      const result = created as { id?: string; name?: string } | undefined
      onSaved?.({ id: result?.id ?? '', name: result?.name ?? name.trim() })
      onOpenChange(false)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-4 w-4" />
            Novo tomador
          </DialogTitle>
          <DialogDescription>
            Cadastre o cliente do prestador (quem recebe a NFS-e). O tomador fica vinculado a esta
            empresa.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Field label="Nome / razão social" required>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={150}
              autoFocus
            />
          </Field>
          <Field label="CPF / CNPJ" required hint="Aceita CNPJ alfanumérico (pós-10/08/2026).">
            <Input
              value={document}
              onChange={(event) => setDocument(event.target.value)}
              inputMode="text"
              maxLength={18}
              placeholder="00.000.000/0000-00"
            />
          </Field>
          <Field label="E-mail">
            <Input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="financeiro@tomador.com.br"
            />
          </Field>
          {error ? (
            <p role="alert" className="text-sm font-medium text-[var(--pv-danger)]">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <UserPlus className="h-4 w-4" />
              )}
              Salvar tomador
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
