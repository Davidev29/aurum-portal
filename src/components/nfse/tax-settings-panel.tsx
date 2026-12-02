'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, Save, SlidersHorizontal } from 'lucide-react'
import { useNfseTaxSettings, useNfseTaxSettingsSave } from '@/lib/nfse-queries'
import { errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Alert } from '@/components/ui/alert'

interface TaxSettings {
  regimeTributario?: string
  issAliquota?: string | null
  simplesAnexo?: string | null
  simplesFaixa?: string | null
  simplesAliquota?: string | null
  simplesParcelaDeducao?: string | null
  simplesFatorR?: string | null
}

const EMPTY: TaxSettings = {
  regimeTributario: 'simples_nacional',
  issAliquota: '',
  simplesAnexo: '',
  simplesFaixa: '',
  simplesAliquota: '',
  simplesParcelaDeducao: '',
  simplesFatorR: '',
}

/**
 * Aba de configurações fiscais separada do perfil de serviço:
 * alíquotas do Simples Nacional e ISS por empresa emissora.
 */
export function NfseTaxSettingsPanel({
  clientId,
  clientName,
}: {
  clientId: string
  clientName?: string
}) {
  const { data, isLoading, isError, error } = useNfseTaxSettings(clientId || null)
  const save = useNfseTaxSettingsSave()
  const [form, setForm] = React.useState<TaxSettings>(EMPTY)

  React.useEffect(() => {
    if (data) setForm({ ...EMPTY, ...(data as TaxSettings) })
  }, [data])

  const set = <K extends keyof TaxSettings>(key: K, value: TaxSettings[K]) =>
    setForm((current) => ({ ...current, [key]: value }))

  const submit = async () => {
    try {
      await save.mutateAsync({ clientId, ...form })
      toast.success('Configurações fiscais salvas.')
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  if (isLoading) {
    return <p className="text-sm text-[var(--pv-muted)]">Carregando configurações fiscais…</p>
  }

  if (isError) {
    return <Alert variant="danger">Não foi possível carregar: {errorMessage(error)}</Alert>
  }

  const simples = form.regimeTributario === 'simples_nacional' || form.regimeTributario === 'mei'

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <SlidersHorizontal className="h-4 w-4" />
          Alíquotas e regime tributário
        </h3>
        <p className="text-xs text-[var(--pv-muted)]">
          {clientName ? `${clientName}. ` : ''}Estes dados ficam separados do perfil de serviço e
          são usados no cálculo da nota.
        </p>
      </div>

      <div className="grid gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Regime tributário">
          <Select
            value={form.regimeTributario ?? 'simples_nacional'}
            onChange={(event) => set('regimeTributario', event.target.value)}
          >
            <option value="simples_nacional">Simples Nacional</option>
            <option value="mei">MEI</option>
            <option value="lucro_presumido">Lucro Presumido</option>
            <option value="lucro_real">Lucro Real</option>
            <option value="imune_isento">Imune / Isento</option>
          </Select>
        </Field>
        <Field label="Alíquota ISS (%)" hint="Mínima 2% e máxima 5% (LC 116/2003).">
          <Input
            value={form.issAliquota ?? ''}
            onChange={(event) => set('issAliquota', event.target.value)}
            inputMode="decimal"
            placeholder="5,00"
          />
        </Field>
        <Field label="Fator R" hint="Quando aplicável ao Simples Nacional.">
          <Input
            value={form.simplesFatorR ?? ''}
            onChange={(event) => set('simplesFatorR', event.target.value)}
            inputMode="decimal"
            placeholder="0,28"
          />
        </Field>

        {simples ? (
          <>
            <Field label="Anexo do Simples">
              <Select
                value={form.simplesAnexo ?? ''}
                onChange={(event) => set('simplesAnexo', event.target.value)}
              >
                <option value="">Selecione</option>
                <option value="I">Anexo I</option>
                <option value="II">Anexo II</option>
                <option value="III">Anexo III</option>
                <option value="IV">Anexo IV</option>
                <option value="V">Anexo V</option>
              </Select>
            </Field>
            <Field label="Faixa">
              <Select
                value={form.simplesFaixa ?? ''}
                onChange={(event) => set('simplesFaixa', event.target.value)}
              >
                <option value="">Selecione</option>
                {[1, 2, 3, 4, 5, 6].map((faixa) => (
                  <option key={faixa} value={String(faixa)}>
                    {faixa}ª faixa
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Alíquota efetiva do Simples (%)">
              <Input
                value={form.simplesAliquota ?? ''}
                onChange={(event) => set('simplesAliquota', event.target.value)}
                inputMode="decimal"
                placeholder="6,00"
              />
            </Field>
            <Field label="Parcela a deduzir (R$)">
              <Input
                value={form.simplesParcelaDeducao ?? ''}
                onChange={(event) => set('simplesParcelaDeducao', event.target.value)}
                inputMode="decimal"
                placeholder="0,00"
              />
            </Field>
          </>
        ) : null}
      </div>

      <div className="flex justify-end">
        <Button onClick={() => void submit()} disabled={save.isPending}>
          {save.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Save className="h-4 w-4" />
          )}
          Salvar configurações
        </Button>
      </div>
    </div>
  )
}
