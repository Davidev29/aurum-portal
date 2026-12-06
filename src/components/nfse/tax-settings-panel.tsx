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

/**
 * Configuração fiscal usada pela emissão NFS-e: regime e alíquotas.
 *
 * Endereço, inscrição municipal e sistemática IBS/CBS não são digitados aqui:
 * já vêm do cadastro da empresa (aba Tributária do cliente), que é a fonte
 * única desses dados. A sistemática fica no cadastro e a emissão apenas a
 * exibe — por isso não há opção "Híbrido" nesta tela.
 */
interface TaxSettings {
  regimeTributario?: string
  issAliquota?: string | null
  simplesAliquota?: string | null
  pisAliquota?: string | null
  cofinsAliquota?: string | null
  csllAliquota?: string | null
  irrfAliquota?: string | null
  inssAliquota?: string | null
  issRetidoPadrao?: string | null
}

const EMPTY: TaxSettings = {
  regimeTributario: 'simples_nacional',
  issAliquota: '',
  simplesAliquota: '',
  pisAliquota: '',
  cofinsAliquota: '',
  csllAliquota: '',
  irrfAliquota: '',
  inssAliquota: '',
  issRetidoPadrao: '',
}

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
    if (data) {
      const d = data as TaxSettings
      setForm({
        regimeTributario: d.regimeTributario ?? 'simples_nacional',
        issAliquota: d.issAliquota ?? '',
        simplesAliquota: d.simplesAliquota ?? '',
        pisAliquota: d.pisAliquota ?? '',
        cofinsAliquota: d.cofinsAliquota ?? '',
        csllAliquota: d.csllAliquota ?? '',
        irrfAliquota: d.irrfAliquota ?? '',
        inssAliquota: d.inssAliquota ?? '',
        issRetidoPadrao: d.issRetidoPadrao ?? '',
      })
    }
  }, [data])

  const set = <K extends keyof TaxSettings>(key: K, value: TaxSettings[K]) =>
    setForm((current) => ({ ...current, [key]: value }))

  const submit = async () => {
    try {
      const normalized = Object.fromEntries(
        Object.entries({ clientId, ...form }).map(([k, v]) => [k, v === '' ? null : v]),
      )
      await save.mutateAsync(normalized)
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

  const regime = form.regimeTributario ?? 'simples_nacional'
  const simples = regime === 'simples_nacional' || regime === 'mei'
  const lucro = regime === 'lucro_presumido' || regime === 'lucro_real'

  const title =
    regime === 'simples_nacional'
      ? 'Configurações fiscais (Simples Nacional)'
      : regime === 'mei'
        ? 'Configurações fiscais (MEI)'
        : regime === 'lucro_presumido'
          ? 'Configurações fiscais (Lucro Presumido)'
          : regime === 'lucro_real'
            ? 'Configurações fiscais (Lucro Real)'
            : 'Configurações fiscais (Imune / Isento)'

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <SlidersHorizontal className="h-4 w-4" />
          Alíquotas e regime tributário
        </h3>
        <p className="text-xs font-medium text-[var(--pv-muted)]">{title}</p>
        <p className="text-xs text-[var(--pv-muted)]">
          {clientName ? `${clientName}. ` : ''}
          Somente regime e alíquotas usados na nota. Endereço, inscrição e sistemática IBS/CBS já
          vêm do cadastro da empresa.
        </p>
      </div>

      <div className="grid gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Regime tributário">
          <Select value={regime} onChange={(event) => set('regimeTributario', event.target.value)}>
            <option value="simples_nacional">Simples Nacional</option>
            <option value="mei">MEI</option>
            <option value="lucro_presumido">Lucro Presumido</option>
            <option value="lucro_real">Lucro Real</option>
            <option value="imune_isento">Imune / Isento</option>
          </Select>
        </Field>

        {simples ? (
          <Field label="Alíquota efetiva (%)" hint="Alíquota do Simples Nacional.">
            <Input
              value={form.simplesAliquota ?? ''}
              onChange={(e) => set('simplesAliquota', e.target.value)}
              inputMode="decimal"
              placeholder="6,00"
            />
          </Field>
        ) : null}

        {lucro ? (
          <>
            <Field label="PIS (%)" hint="Típico 0,65%.">
              <Input
                value={form.pisAliquota ?? ''}
                onChange={(e) => set('pisAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="0,65"
              />
            </Field>
            <Field label="COFINS (%)" hint="Típico 3,00%.">
              <Input
                value={form.cofinsAliquota ?? ''}
                onChange={(e) => set('cofinsAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="3,00"
              />
            </Field>
            <Field label="CSLL (%)" hint="Típico 1,00%.">
              <Input
                value={form.csllAliquota ?? ''}
                onChange={(e) => set('csllAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="1,00"
              />
            </Field>
            <Field label="IRRF (%)" hint="1,5% regra geral.">
              <Input
                value={form.irrfAliquota ?? ''}
                onChange={(e) => set('irrfAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="1,50"
              />
            </Field>
            <Field label="INSS (%)" hint="11% quando aplicável.">
              <Input
                value={form.inssAliquota ?? ''}
                onChange={(e) => set('inssAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="11,00"
              />
            </Field>
          </>
        ) : null}

        <Field label="Alíquota ISS (%)" hint="Mínima 2% e máxima 5% (LC 116/2003).">
          <Input
            value={form.issAliquota ?? ''}
            onChange={(e) => set('issAliquota', e.target.value)}
            inputMode="decimal"
            placeholder="5,00"
          />
        </Field>

        <Field label="ISS retido padrão (%)" hint="Quando o tomador retém ISS.">
          <Input
            value={form.issRetidoPadrao ?? ''}
            onChange={(e) => set('issRetidoPadrao', e.target.value)}
            inputMode="decimal"
            placeholder="5,00"
          />
        </Field>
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
