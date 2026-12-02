'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, SlidersHorizontal } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useNfseInvalidate } from '@/lib/nfse-queries'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export interface ProfileFormValues {
  name: string
  slug: string
  cTribNac: string
  cTribMun: string
  nbs: string
  cIndOp: string
  cst: string
  cClassTrib: string
  aliquotaIss: string
  descricaoPadrao: string
  validFrom: string
}

const EMPTY: ProfileFormValues = {
  name: '',
  slug: '',
  cTribNac: '',
  cTribMun: '',
  nbs: '',
  cIndOp: '',
  cst: '',
  cClassTrib: '',
  aliquotaIss: '',
  descricaoPadrao: '',
  validFrom: new Date().toISOString().slice(0, 7),
}

function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

export function ProfileFormDialog({
  open,
  onOpenChange,
  clientId,
  clientName,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  clientId: string
  clientName?: string
  onSaved?: (profile: { id: string; name: string }) => void
}) {
  const invalidate = useNfseInvalidate()
  const [form, setForm] = React.useState<ProfileFormValues>(EMPTY)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open) {
      setForm(EMPTY)
      setError(null)
    }
  }, [open])

  const set = <K extends keyof ProfileFormValues>(key: K, value: ProfileFormValues[K]) =>
    setForm((current) => ({ ...current, [key]: value }))

  const submit = async () => {
    if (!form.name.trim()) {
      setError('Informe o nome do perfil.')
      return
    }
    if (!form.cTribNac.trim()) {
      setError('Informe o código de tributação nacional (cTribNac).')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = (await aurumBitPortal().nfse?.profiles?.create?.({
        clientId,
        name: form.name.trim(),
        slug: form.slug.trim() || slugify(form.name),
      })) as { id?: string; name?: string } | undefined
      if (!created?.id) throw new Error('Perfil criado sem identificador.')
      await aurumBitPortal().nfse?.profiles?.createVersion?.({
        profileId: created.id,
        validFrom: `${form.validFrom || new Date().toISOString().slice(0, 7)}-01`,
        payloadJson: {
          cTribNac: form.cTribNac.trim(),
          cTribMun: form.cTribMun.trim() || null,
          nbs: form.nbs.trim() || null,
          cIndOp: form.cIndOp.trim() || null,
          cst: form.cst.trim() || null,
          cClassTrib: form.cClassTrib.trim() || null,
          aliquotaIss: form.aliquotaIss.trim() || null,
          descricaoPadrao: form.descricaoPadrao.trim() || null,
        },
      })
      toast.success('Perfil de serviço criado com a versão vigente.')
      await invalidate()
      onSaved?.({ id: created.id, name: created.name ?? form.name.trim() })
      onOpenChange(false)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4" />
            Novo perfil de serviço
          </DialogTitle>
          <DialogDescription>
            {clientName ? `Vinculado a ${clientName}. ` : ''}
            Preencha os dados obrigatórios e as tributações usadas na emissão.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nome do perfil" required>
              <Input
                value={form.name}
                onChange={(event) => set('name', event.target.value)}
                placeholder="Consultoria fiscal mensal"
                autoFocus
              />
            </Field>
            <Field label="Slug" hint="Gerado automaticamente se vazio.">
              <Input
                value={form.slug}
                onChange={(event) => set('slug', event.target.value)}
                placeholder="consultoria-fiscal"
              />
            </Field>
            <Field label="Vigência a partir de" hint="Competência (AAAA-MM).">
              <Input
                type="month"
                value={form.validFrom}
                onChange={(event) => set('validFrom', event.target.value)}
              />
            </Field>
            <Field label="Alíquota ISS (%)">
              <Input
                value={form.aliquotaIss}
                onChange={(event) => set('aliquotaIss', event.target.value)}
                inputMode="decimal"
                placeholder="5,00"
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="cTribNac" required>
              <Input
                value={form.cTribNac}
                onChange={(event) => set('cTribNac', event.target.value)}
                placeholder="01.02.99"
              />
            </Field>
            <Field label="cTribMun">
              <Input
                value={form.cTribMun}
                onChange={(event) => set('cTribMun', event.target.value)}
                placeholder="0012"
              />
            </Field>
            <Field label="NBS">
              <Input
                value={form.nbs}
                onChange={(event) => set('nbs', event.target.value)}
                placeholder="01.02.99"
              />
            </Field>
            <Field label="cIndOp">
              <Input
                value={form.cIndOp}
                onChange={(event) => set('cIndOp', event.target.value)}
                placeholder="IND-01"
              />
            </Field>
            <Field label="CST">
              <Input
                value={form.cst}
                onChange={(event) => set('cst', event.target.value)}
                placeholder="00"
              />
            </Field>
            <Field label="cClassTrib">
              <Input
                value={form.cClassTrib}
                onChange={(event) => set('cClassTrib', event.target.value)}
                placeholder="000001"
              />
            </Field>
          </div>

          <Field label="Descrição padrão do serviço">
            <Textarea
              value={form.descricaoPadrao}
              onChange={(event) => set('descricaoPadrao', event.target.value)}
              placeholder="Assessoria tributária mensal — competência …"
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
                <SlidersHorizontal className="h-4 w-4" />
              )}
              Criar perfil
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
