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
  simplesSistematica?: string | null
  prestadorCMun?: string | null
  prestadorUf?: string | null
  prestadorInscricaoMunicipal?: string | null
}

const EMPTY: TaxSettings = {
  regimeTributario: 'simples_nacional',
  simplesSistematica: 'simples_das',
  prestadorCMun: '',
  prestadorUf: '',
  prestadorInscricaoMunicipal: '',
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
        simplesSistematica: d.simplesSistematica ?? 'simples_das',
        prestadorCMun: d.prestadorCMun ?? '',
        prestadorUf: d.prestadorUf ?? '',
        prestadorInscricaoMunicipal: d.prestadorInscricaoMunicipal ?? '',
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

  const simples = form.regimeTributario === 'simples_nacional' || form.regimeTributario === 'mei'

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <SlidersHorizontal className="h-4 w-4" />
          Configurações fiscais (Simples Nacional)
        </h3>
        <p className="text-xs text-[var(--pv-muted)]">
          {clientName ? `${clientName}. ` : ''}
          Cadastro mínimo alinhado ao portal nacional: regime, sistemática IBS/CBS e município do
          prestador. Alíquotas de ISS e demais tributos são resolvidos pela parametrização municipal
          e pelo perfil de serviço.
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
          </Select>
        </Field>

        {simples ? (
          <Field
            label="Sistemática IBS/CBS (Simples)"
            hint="1-DAS sem destaque · 2-híbrido · 3-regular com destaque (NT 009 v1.01)."
          >
            <Select
              value={form.simplesSistematica ?? 'simples_das'}
              onChange={(event) => set('simplesSistematica', event.target.value)}
            >
              <option value="simples_das">1 — DAS, sem destaque</option>
              <option value="hibrido">2 — Híbrido (CBS no DAS + IBS regular)</option>
              <option value="regime_regular">3 — Regular, com destaque</option>
              <option value="imune_isenta">Imune / isenta / exportação</option>
            </Select>
          </Field>
        ) : null}

        <Field label="Município IBGE (cMun)" hint="7 dígitos. Ex.: Fortaleza = 2304400.">
          <Input
            value={form.prestadorCMun ?? ''}
            onChange={(e) => set('prestadorCMun', e.target.value.replace(/\D/g, '').slice(0, 7))}
            inputMode="numeric"
            placeholder="2304400"
          />
        </Field>
        <Field label="UF">
          <Input
            value={form.prestadorUf ?? ''}
            onChange={(e) => set('prestadorUf', e.target.value.toUpperCase().slice(0, 2))}
            placeholder="CE"
          />
        </Field>
        <Field label="Inscrição Municipal (IM)">
          <Input
            value={form.prestadorInscricaoMunicipal ?? ''}
            onChange={(e) => set('prestadorInscricaoMunicipal', e.target.value)}
            placeholder="Opcional"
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
