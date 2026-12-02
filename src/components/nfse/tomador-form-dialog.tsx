'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, Search, UserPlus } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { isValidDocument } from '@shared/validation'
import { useNfseInvalidate } from '@/lib/nfse-queries'
import { consultarCnpjBrasilApi } from '@/lib/brasil-api'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

/** Modelo completo do tomador (cadastro + lote + BrasilAPI). */
export interface TomadorCompleto {
  name: string
  document: string
  email: string
  phone: string
  tipo: string
  cep: string
  logradouro: string
  numero: string
  complemento: string
  bairro: string
  municipio: string
  cMun: string
  uf: string
  observacao: string
  descricaoExtra: string
}

const EMPTY: TomadorCompleto = {
  name: '',
  document: '',
  email: '',
  phone: '',
  tipo: 'PJ',
  cep: '',
  logradouro: '',
  numero: '',
  complemento: '',
  bairro: '',
  municipio: '',
  cMun: '',
  uf: '',
  observacao: '',
  descricaoExtra: '',
}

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
  const [form, setForm] = React.useState<TomadorCompleto>(EMPTY)
  const [busy, setBusy] = React.useState(false)
  const [lookingUp, setLookingUp] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open) {
      setForm(EMPTY)
      setError(null)
    }
  }, [open])

  const set = <K extends keyof TomadorCompleto>(key: K, value: TomadorCompleto[K]) =>
    setForm((current) => ({ ...current, [key]: value }))

  const buscarCnpj = async () => {
    const digits = form.document.replace(/\D/g, '')
    if (digits.length !== 14) {
      setError('Para buscar na BrasilAPI, informe um CNPJ com 14 dígitos.')
      return
    }
    setLookingUp(true)
    try {
      const sugestao = await consultarCnpjBrasilApi(digits)
      if (!sugestao) {
        toast.info('CNPJ não encontrado na BrasilAPI — preencha manualmente.')
        return
      }
      setForm((current) => ({
        ...current,
        name: current.name.trim() || sugestao.nome,
        logradouro: current.logradouro || sugestao.logradouro || '',
        numero: current.numero || sugestao.numero || '',
        complemento: current.complemento || sugestao.complemento || '',
        bairro: current.bairro || sugestao.bairro || '',
        municipio: current.municipio || sugestao.municipio || '',
        uf: current.uf || sugestao.uf || '',
        cep: current.cep || sugestao.cep || '',
        cMun: current.cMun || sugestao.cMun || '',
        email: current.email || sugestao.email || '',
        phone: current.phone || sugestao.telefone || '',
        tipo: 'PJ',
      }))
      toast.success('Dados do CNPJ preenchidos — confira antes de salvar.')
    } finally {
      setLookingUp(false)
    }
  }

  const submit = async () => {
    if (!form.name.trim()) {
      setError('Informe o nome do tomador.')
      return
    }
    if (!isValidDocument(form.document)) {
      setError('Informe um CPF/CNPJ válido.')
      return
    }
    if (form.cMun && !/^\d{7}$/.test(form.cMun.replace(/\D/g, ''))) {
      setError('cMun (IBGE) deve ter 7 dígitos.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = (await aurumBitPortal().nfse?.tomadores?.create?.({
        clientId,
        document: form.document,
        name: form.name.trim(),
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        tipo: form.tipo || null,
        cep: form.cep.replace(/\D/g, '') || null,
        logradouro: form.logradouro.trim() || null,
        numero: form.numero.trim() || null,
        complemento: form.complemento.trim() || null,
        bairro: form.bairro.trim() || null,
        municipio: form.municipio.trim() || null,
        cMun: form.cMun.replace(/\D/g, '') || null,
        uf: form.uf.trim().toUpperCase() || null,
        observacao: form.observacao.trim() || null,
        descricaoExtra: form.descricaoExtra.trim() || null,
      })) as { id?: string; name?: string } | undefined
      toast.success('Tomador cadastrado.')
      await invalidate()
      onSaved?.({ id: created?.id ?? '', name: created?.name ?? form.name.trim() })
      onOpenChange(false)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] max-w-2xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-[var(--pv-border)] px-5 py-4 pr-14 sm:px-6 sm:py-5">
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-4 w-4" />
            Novo tomador
          </DialogTitle>
          <DialogDescription>
            Cliente do prestador (quem recebe a NFS-e). CNPJ preenche endereço via BrasilAPI; CPF
            preenche manualmente.
          </DialogDescription>
        </DialogHeader>
        <div className="pv-scroll flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6 sm:py-6">
          <form
            id="nfse-tomador-form"
            className="grid gap-4 sm:gap-5"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            {error ? (
              <p
                role="alert"
                className="rounded-[var(--pv-radius-control)] border border-[var(--pv-danger)] bg-[var(--pv-danger)]/5 p-3 text-sm font-medium text-[var(--pv-danger)]"
              >
                {error}
              </p>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2 sm:gap-5">
              <div className="sm:col-span-2">
                <Field label="Nome / razão social" required>
                  <Input
                    value={form.name}
                    onChange={(event) => set('name', event.target.value)}
                    maxLength={150}
                    autoFocus
                  />
                </Field>
              </div>
              <Field label="CPF / CNPJ" required hint="Aceita CNPJ alfanumérico (pós-10/08/2026).">
                <div className="flex items-stretch gap-2">
                  <Input
                    value={form.document}
                    onChange={(event) => set('document', event.target.value)}
                    inputMode="text"
                    maxLength={18}
                    placeholder="00.000.000/0000-00"
                    className="min-w-0 flex-1"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void buscarCnpj()}
                    disabled={lookingUp}
                    title="Buscar dados do CNPJ na BrasilAPI"
                    className="h-10 shrink-0"
                  >
                    {lookingUp ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Search className="h-4 w-4" />
                    )}
                    CNPJ
                  </Button>
                </div>
              </Field>
              <Field label="Tipo">
                <Select value={form.tipo} onChange={(event) => set('tipo', event.target.value)}>
                  <option value="PJ">Pessoa jurídica</option>
                  <option value="PF">Pessoa física</option>
                  <option value="EXTERIOR">Exterior</option>
                  <option value="NAO_IDENTIFICADO">Não identificado</option>
                </Select>
              </Field>
              <Field label="E-mail">
                <Input
                  type="email"
                  value={form.email}
                  onChange={(event) => set('email', event.target.value)}
                  placeholder="financeiro@tomador.com.br"
                />
              </Field>
              <Field label="Telefone">
                <Input
                  value={form.phone}
                  onChange={(event) => set('phone', event.target.value)}
                  placeholder="(11) 99999-0000"
                />
              </Field>
              <Field label="CEP" hint="8 dígitos.">
                <Input
                  value={form.cep}
                  onChange={(event) => set('cep', event.target.value)}
                  inputMode="numeric"
                  maxLength={9}
                  placeholder="01310-100"
                />
              </Field>
              <Field label="cMun (IBGE)" hint="7 dígitos.">
                <Input
                  value={form.cMun}
                  onChange={(event) => set('cMun', event.target.value)}
                  inputMode="numeric"
                  maxLength={7}
                  placeholder="3550308"
                />
              </Field>
              <Field label="Logradouro">
                <Input
                  value={form.logradouro}
                  onChange={(event) => set('logradouro', event.target.value)}
                  placeholder="Av. Paulista"
                />
              </Field>
              <Field label="Número">
                <Input
                  value={form.numero}
                  onChange={(event) => set('numero', event.target.value)}
                  placeholder="1000"
                />
              </Field>
              <Field label="Complemento">
                <Input
                  value={form.complemento}
                  onChange={(event) => set('complemento', event.target.value)}
                  placeholder="Sala 1"
                />
              </Field>
              <Field label="Bairro">
                <Input
                  value={form.bairro}
                  onChange={(event) => set('bairro', event.target.value)}
                />
              </Field>
              <Field label="Município">
                <Input
                  value={form.municipio}
                  onChange={(event) => set('municipio', event.target.value)}
                  placeholder="São Paulo"
                />
              </Field>
              <Field label="UF">
                <Input
                  value={form.uf}
                  onChange={(event) => set('uf', event.target.value.toUpperCase())}
                  maxLength={2}
                  placeholder="SP"
                />
              </Field>
              <div className="sm:col-span-2">
                <Field label="Observação" hint="Visível só no cadastro (não vai à nota).">
                  <Input
                    value={form.observacao}
                    onChange={(event) => set('observacao', event.target.value)}
                    placeholder="Ex.: faturar até dia 5"
                  />
                </Field>
              </div>
              <div className="sm:col-span-2">
                <Field
                  label="Descrição extra"
                  hint="Texto livre para compor a descrição do serviço na emissão."
                >
                  <Textarea
                    value={form.descricaoExtra}
                    onChange={(event) => set('descricaoExtra', event.target.value)}
                    placeholder="Ex.: contrato 123, centro de custo XPTO"
                  />
                </Field>
              </div>
            </div>
          </form>
        </div>
        <DialogFooter className="mx-0 mb-0 shrink-0 gap-2 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-5 py-3 sm:px-6 sm:py-4">
          <p className="mr-auto hidden pr-4 text-xs leading-relaxed text-[var(--pv-muted)] sm:block">
            CNPJ preenche via BrasilAPI (opt-in); CPF preenche manualmente.
          </p>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            className="h-10 px-4"
          >
            Cancelar
          </Button>
          <Button type="submit" form="nfse-tomador-form" disabled={busy} className="h-10 px-4">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
            Salvar tomador
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
