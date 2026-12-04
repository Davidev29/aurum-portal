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
          Alíquotas e regime tributário
        </h3>
        <p className="text-xs text-[var(--pv-muted)]">
          {clientName ? `${clientName}. ` : ''}Este é o cadastro fiscal da empresa: regime e
          sistemática são herdados pelo perfil de serviço e pela emissão (que só exibem, não
          perguntam). Retenções aqui são os padrões aplicados na nota.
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
        <Field label="IBS simulado (%)" hint="Pré-2027: alíquota-teste para destaque informativo.">
          <Input
            value={form.ibsAliquota ?? ''}
            onChange={(event) => set('ibsAliquota', event.target.value)}
            inputMode="decimal"
            placeholder="0,10"
          />
        </Field>
        <Field label="CBS simulada (%)" hint="Pré-2027: alíquota-teste para destaque informativo.">
          <Input
            value={form.cbsAliquota ?? ''}
            onChange={(event) => set('cbsAliquota', event.target.value)}
            inputMode="decimal"
            placeholder="0,90"
          />
        </Field>
      </div>

      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <SlidersHorizontal className="h-4 w-4" />
          Retenções padrão (% sobre o bruto)
        </h3>
        <p className="text-xs text-[var(--pv-muted)]">
          Sugestões aplicadas na emissão. PIS/COFINS próprios são informativos; IRRF/INSS/CSLL e ISS
          retido abatem o líquido. ISS próprio fica no perfil de serviço.
        </p>
      </div>
      <div className="grid gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="PIS (%)" hint="Típico 0,65%.">
          <Input
            value={form.pisAliquota ?? ''}
            onChange={(event) => set('pisAliquota', event.target.value)}
            inputMode="decimal"
            placeholder="0,65"
          />
        </Field>
        <Field label="COFINS (%)" hint="Típico 3,00%.">
          <Input
            value={form.cofinsAliquota ?? ''}
            onChange={(event) => set('cofinsAliquota', event.target.value)}
            inputMode="decimal"
            placeholder="3,00"
          />
        </Field>
        <Field label="CSLL (%)" hint="Típico 1,00%.">
          <Input
            value={form.csllAliquota ?? ''}
            onChange={(event) => set('csllAliquota', event.target.value)}
            inputMode="decimal"
            placeholder="1,00"
          />
        </Field>
        <Field label="IRRF (%)" hint="1,5% regra geral; 1% limpeza/segurança.">
          <Input
            value={form.irrfAliquota ?? ''}
            onChange={(event) => set('irrfAliquota', event.target.value)}
            inputMode="decimal"
            placeholder="1,50"
          />
        </Field>
        <Field label="INSS (%)" hint="11% cessão/empreitada, quando aplicável.">
          <Input
            value={form.inssAliquota ?? ''}
            onChange={(event) => set('inssAliquota', event.target.value)}
            inputMode="decimal"
            placeholder="11,00"
          />
        </Field>
        <Field label="ISS retido padrão (%)" hint="Alíquota do município (2%–5%).">
          <Input
            value={form.issRetidoPadrao ?? ''}
            onChange={(event) => set('issRetidoPadrao', event.target.value)}
            inputMode="decimal"
            placeholder="5,00"
          />
        </Field>
      </div>

      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <SlidersHorizontal className="h-4 w-4" />
          Dados do prestador (emissor)
        </h3>
        <p className="text-xs text-[var(--pv-muted)]">
          Obrigatórios para emitir no padrão nacional. O município/UF entram na DPS como local do
          prestador; para Fortaleza (2304400-CE), o sistema aplica as regras do Comunicado SEFIN
          06/2026.
        </p>
      </div>
      <div className="grid gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 sm:grid-cols-2 lg:grid-cols-3">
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
            placeholder="Rua..."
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
            placeholder="Sala..."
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
