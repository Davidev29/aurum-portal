'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, SlidersHorizontal } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useNfseInvalidate } from '@/lib/nfse-queries'
import { isConstrucaoCivilCode } from '@shared/nfse-catalogo'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { CtribNacCombobox } from '@/components/nfse/ctribnac-combobox'
import { NbsCombobox } from '@/components/nfse/nbs-combobox'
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
  construcaoCivil: boolean
  obraCno: string
  obraInscricaoImobiliaria: string
  obraCep: string
  obraLogradouro: string
  obraNumero: string
  obraComplemento: string
  obraBairro: string
  obraCidade: string
  obraUf: string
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
  construcaoCivil: false,
  obraCno: '',
  obraInscricaoImobiliaria: '',
  obraCep: '',
  obraLogradouro: '',
  obraNumero: '',
  obraComplemento: '',
  obraBairro: '',
  obraCidade: '',
  obraUf: '',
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
          construcaoCivil: form.construcaoCivil
            ? {
                cno: form.obraCno.trim() || null,
                inscricaoImobiliaria: form.obraInscricaoImobiliaria.trim() || null,
                endereco: {
                  cep: form.obraCep.trim() || null,
                  logradouro: form.obraLogradouro.trim() || null,
                  numero: form.obraNumero.trim() || null,
                  complemento: form.obraComplemento.trim() || null,
                  bairro: form.obraBairro.trim() || null,
                  cidade: form.obraCidade.trim() || null,
                  uf: form.obraUf.trim() || null,
                },
              }
            : null,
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
            <Field
              label="cTribNac"
              required
              hint="Sugestão conforme digita; auto-formatado no padrão 00.00.00."
            >
              <CtribNacCombobox
                value={form.cTribNac}
                onChange={(value, option) => {
                  set('cTribNac', value)
                  if (option?.construcaoCivil || isConstrucaoCivilCode(value)) {
                    set('construcaoCivil', true)
                  }
                }}
                aria-label="Código de tributação nacional"
              />
            </Field>
            <Field label="cTribMun">
              <Input
                value={form.cTribMun}
                onChange={(event) => set('cTribMun', event.target.value)}
                placeholder="0012"
              />
            </Field>
            <Field label="NBS" hint="NBS 2.0, 9 dígitos; sugestão conforme digita.">
              <NbsCombobox value={form.nbs} onChange={(value) => set('nbs', value)} />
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

          <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold">Construção civil</div>
                <p className="text-xs text-[var(--pv-muted)]">
                  Ative quando o serviço for de obra (cTribNac 07.x). Preencha os dados exigidos
                  pelo portal.
                </p>
              </div>
              <Switch
                checked={form.construcaoCivil}
                onCheckedChange={(checked) => set('construcaoCivil', checked === true)}
                aria-label="Indicar serviço de construção civil"
              />
            </div>

            {form.construcaoCivil ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label="Código de obra (CNO/CEI)">
                  <Input
                    value={form.obraCno}
                    onChange={(event) => set('obraCno', event.target.value)}
                    placeholder="Cadastro Nacional de Obras"
                  />
                </Field>
                <Field label="Inscrição imobiliária">
                  <Input
                    value={form.obraInscricaoImobiliaria}
                    onChange={(event) => set('obraInscricaoImobiliaria', event.target.value)}
                    placeholder="Conforme documentação da prefeitura"
                  />
                </Field>
                <Field label="CEP da obra">
                  <Input
                    value={form.obraCep}
                    onChange={(event) => set('obraCep', event.target.value)}
                    inputMode="numeric"
                    maxLength={9}
                    placeholder="00000-000"
                  />
                </Field>
                <Field label="Logradouro">
                  <Input
                    value={form.obraLogradouro}
                    onChange={(event) => set('obraLogradouro', event.target.value)}
                    placeholder="Rua / avenida"
                  />
                </Field>
                <Field label="Número">
                  <Input
                    value={form.obraNumero}
                    onChange={(event) => set('obraNumero', event.target.value)}
                  />
                </Field>
                <Field label="Complemento">
                  <Input
                    value={form.obraComplemento}
                    onChange={(event) => set('obraComplemento', event.target.value)}
                  />
                </Field>
                <Field label="Bairro">
                  <Input
                    value={form.obraBairro}
                    onChange={(event) => set('obraBairro', event.target.value)}
                  />
                </Field>
                <Field label="Cidade">
                  <Input
                    value={form.obraCidade}
                    onChange={(event) => set('obraCidade', event.target.value)}
                  />
                </Field>
                <Field label="UF">
                  <Input
                    value={form.obraUf}
                    onChange={(event) => set('obraUf', event.target.value.toUpperCase())}
                    maxLength={2}
                    placeholder="SP"
                  />
                </Field>
              </div>
            ) : null}
          </div>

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
