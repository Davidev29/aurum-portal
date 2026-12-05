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
  simplesSistematica?: string | null
  ibsAliquota?: string | null
  cbsAliquota?: string | null
  pisAliquota?: string | null
  cofinsAliquota?: string | null
  csllAliquota?: string | null
  irrfAliquota?: string | null
  inssAliquota?: string | null
  issRetidoPadrao?: string | null
  prestadorCMun?: string | null
  prestadorUf?: string | null
  prestadorInscricaoMunicipal?: string | null
  prestadorLogradouro?: string | null
  prestadorNumero?: string | null
  prestadorComplemento?: string | null
  prestadorBairro?: string | null
  prestadorCep?: string | null
  prestadorMunicipio?: string | null
}

const EMPTY: TaxSettings = {
  regimeTributario: 'simples_nacional',
  issAliquota: '',
  simplesAnexo: '',
  simplesFaixa: '',
  simplesAliquota: '',
  simplesParcelaDeducao: '',
  simplesFatorR: '',
  simplesSistematica: 'simples_das',
  ibsAliquota: '',
  cbsAliquota: '',
  pisAliquota: '',
  cofinsAliquota: '',
  csllAliquota: '',
  irrfAliquota: '',
  inssAliquota: '',
  issRetidoPadrao: '',
  prestadorCMun: '',
  prestadorUf: '',
  prestadorInscricaoMunicipal: '',
  prestadorLogradouro: '',
  prestadorNumero: '',
  prestadorComplemento: '',
  prestadorBairro: '',
  prestadorCep: '',
  prestadorMunicipio: '',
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
        simplesAnexo: d.simplesAnexo ?? '',
        simplesFaixa: d.simplesFaixa ?? '',
        simplesAliquota: d.simplesAliquota ?? '',
        simplesParcelaDeducao: d.simplesParcelaDeducao ?? '',
        simplesFatorR: d.simplesFatorR ?? '',
        simplesSistematica: d.simplesSistematica ?? 'simples_das',
        ibsAliquota: d.ibsAliquota ?? '',
        cbsAliquota: d.cbsAliquota ?? '',
        pisAliquota: d.pisAliquota ?? '',
        cofinsAliquota: d.cofinsAliquota ?? '',
        csllAliquota: d.csllAliquota ?? '',
        irrfAliquota: d.irrfAliquota ?? '',
        inssAliquota: d.inssAliquota ?? '',
        issRetidoPadrao: d.issRetidoPadrao ?? '',
        prestadorCMun: d.prestadorCMun ?? '',
        prestadorUf: d.prestadorUf ?? '',
        prestadorInscricaoMunicipal: d.prestadorInscricaoMunicipal ?? '',
        prestadorLogradouro: d.prestadorLogradouro ?? '',
        prestadorNumero: d.prestadorNumero ?? '',
        prestadorComplemento: d.prestadorComplemento ?? '',
        prestadorBairro: d.prestadorBairro ?? '',
        prestadorCep: d.prestadorCep ?? '',
        prestadorMunicipio: d.prestadorMunicipio ?? '',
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
  const imune = regime === 'imune_isento'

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
          Cadastro alinhado ao portal nacional: regime, sistemática IBS/CBS e dados do prestador.
        </p>
      </div>

      <div className="grid gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Regime tributário">
          <Select
            value={regime}
            onChange={(event) => set('regimeTributario', event.target.value)}
          >
            <option value="simples_nacional">Simples Nacional</option>
            <option value="mei">MEI</option>
            <option value="lucro_presumido">Lucro Presumido</option>
            <option value="lucro_real">Lucro Real</option>
            <option value="imune_isento">Imune / Isento</option>
          </Select>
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
                {[1, 2, 3, 4, 5, 6].map((f) => (
                  <option key={f} value={String(f)}>
                    {f}ª faixa
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Alíquota efetiva (%)">
              <Input
                value={form.simplesAliquota ?? ''}
                onChange={(e) => set('simplesAliquota', e.target.value)}
                inputMode="decimal"
                placeholder="6,00"
              />
            </Field>
            <Field label="Parcela a deduzir (R$)">
              <Input
                value={form.simplesParcelaDeducao ?? ''}
                onChange={(e) => set('simplesParcelaDeducao', e.target.value)}
                inputMode="decimal"
                placeholder="0,00"
              />
            </Field>
            <Field label="Fator R">
              <Input
                value={form.simplesFatorR ?? ''}
                onChange={(e) => set('simplesFatorR', e.target.value)}
                inputMode="decimal"
                placeholder="0,28"
              />
            </Field>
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
          </>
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
            <Field label="ISS retido padrão (%)" hint="Alíquota do município (2%–5%).">
              <Input
                value={form.issRetidoPadrao ?? ''}
                onChange={(e) => set('issRetidoPadrao', e.target.value)}
                inputMode="decimal"
                placeholder="5,00"
              />
            </Field>
          </>
        ) : null}

        {imune ? (
          <Field label="Sistemática IBS/CBS">
            <Select
              value={form.simplesSistematica ?? 'imune_isenta'}
              onChange={(event) => set('simplesSistematica', event.target.value)}
            >
              <option value="imune_isenta">Imune / isenta / exportação</option>
            </Select>
          </Field>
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

        <Field label="IBS simulado (%)">
          <Input
            value={form.ibsAliquota ?? ''}
            onChange={(e) => set('ibsAliquota', e.target.value)}
            inputMode="decimal"
            placeholder="0,10"
          />
        </Field>
        <Field label="CBS simulada (%)">
          <Input
            value={form.cbsAliquota ?? ''}
            onChange={(e) => set('cbsAliquota', e.target.value)}
            inputMode="decimal"
            placeholder="0,90"
          />
        </Field>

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
            placeholder="IM"
          />
        </Field>
        <Field label="Município (nome)">
          <Input
            value={form.prestadorMunicipio ?? ''}
            onChange={(e) => set('prestadorMunicipio', e.target.value)}
            placeholder="Fortaleza"
          />
        </Field>
        <Field label="CEP">
          <Input
            value={form.prestadorCep ?? ''}
            onChange={(e) => set('prestadorCep', e.target.value.replace(/\D/g, '').slice(0, 8))}
            inputMode="numeric"
            placeholder="60000000"
          />
        </Field>
        <Field label="Logradouro">
          <Input
            value={form.prestadorLogradouro ?? ''}
            onChange={(e) => set('prestadorLogradouro', e.target.value)}
            placeholder="Rua"
          />
        </Field>
        <Field label="Número">
          <Input
            value={form.prestadorNumero ?? ''}
            onChange={(e) => set('prestadorNumero', e.target.value)}
            placeholder="123"
          />
        </Field>
        <Field label="Complemento">
          <Input
            value={form.prestadorComplemento ?? ''}
            onChange={(e) => set('prestadorComplemento', e.target.value)}
            placeholder="Sala"
          />
        </Field>
        <Field label="Bairro">
          <Input
            value={form.prestadorBairro ?? ''}
            onChange={(e) => set('prestadorBairro', e.target.value)}
            placeholder="Centro"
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