'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Building2, Landmark, Loader2, RefreshCw } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useNfseInvalidate, useNfseTaxSettings, useNfseTaxSettingsSave } from '@/lib/nfse-queries'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { InlineEditField, type InlineEditOption } from '@/components/clients/inline-edit-field'

type TaxRow = Record<string, unknown>

const REGIME_OPTIONS: InlineEditOption[] = [
  { value: 'simples_nacional|simples_das', label: 'Simples Nacional — Puro (DAS)' },
  { value: 'simples_nacional|hibrido', label: 'Simples Nacional — Híbrido' },
  { value: 'mei|', label: 'MEI' },
  { value: 'lucro_presumido|', label: 'Lucro Presumido' },
  { value: 'lucro_real|', label: 'Lucro Real' },
  { value: 'imune_isento|', label: 'Imune / Isento' },
]

const SIMPLES_SYSTEM_OPTIONS: InlineEditOption[] = [
  { value: 'simples_das', label: 'Puro — DAS, sem destaque' },
  { value: 'hibrido', label: 'Híbrido' },
  { value: 'regime_regular', label: 'Regular, com destaque' },
  { value: 'imune_isenta', label: 'Imune / isenta / exportação' },
]

const PROVIDER_FIELDS: Array<{ key: string; label: string; source: string; placeholder?: string }> =
  [
    {
      key: 'prestadorCMun',
      label: 'Município IBGE (cMun)',
      source: 'codigoMunicipioIbge',
      placeholder: '2304400',
    },
    { key: 'prestadorUf', label: 'UF', source: 'uf', placeholder: 'CE' },
    {
      key: 'prestadorInscricaoMunicipal',
      label: 'Inscrição Municipal',
      source: 'municipalRegistration',
      placeholder: 'IM',
    },
    { key: 'prestadorLogradouro', label: 'Logradouro', source: 'logradouro' },
    { key: 'prestadorNumero', label: 'Número', source: 'numero' },
    { key: 'prestadorComplemento', label: 'Complemento', source: 'complemento' },
    { key: 'prestadorBairro', label: 'Bairro', source: 'bairro' },
    {
      key: 'prestadorMunicipio',
      label: 'Município',
      source: 'municipio',
      placeholder: 'Fortaleza',
    },
    { key: 'prestadorCep', label: 'CEP', source: 'cep', placeholder: '60000000' },
  ]

const text = (row: TaxRow | undefined, key: string): string => {
  const value = row?.[key]
  return value === null || value === undefined ? '' : String(value)
}

function TaxCard({
  icon,
  title,
  action,
  children,
}: {
  icon: React.ReactNode
  title: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
              {icon}
            </span>
            <CardTitle className="text-base">{title}</CardTitle>
          </div>
          {action}
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

/**
 * Aba Tributária do detalhe do cliente. Dois cards lado a lado (regime e
 * prestador) evitam o scroll longo. O preenchimento do prestador usa a mesma
 * consulta pública à Brasil API/IBGE já auditada no cadastro, mediante ação
 * explícita do operador.
 */
export function ClientTaxSection({ clientId, document }: { clientId: string; document: string }) {
  const { data, isLoading, isError, error, refetch } = useNfseTaxSettings(clientId)
  const saveTax = useNfseTaxSettingsSave()
  const invalidateNfse = useNfseInvalidate()
  const tax = (data ?? undefined) as TaxRow | undefined
  const [lookupBusy, setLookupBusy] = React.useState(false)

  const regime = text(tax, 'regimeTributario') || 'simples_nacional'
  const sistematica = text(tax, 'simplesSistematica') || 'simples_das'
  const regimeValue = `${regime}|${regime === 'simples_nacional' ? sistematica : ''}`
  const isSimples = regime === 'simples_nacional' || regime === 'mei'
  const isCnpj = document.replace(/\D/g, '').length === 14

  const saveField = async (field: string, next: string) => {
    const payload: Record<string, string | null> = {
      clientId,
      [field]: next.trim() === '' ? null : next.trim(),
    }
    if (field === 'regimeTributario') {
      const [nextRegime, nextSistematica] = next.split('|')
      payload.regimeTributario = nextRegime ?? 'simples_nacional'
      payload.simplesSistematica = nextSistematica || null
    }
    try {
      await saveTax.mutateAsync(payload)
      await invalidateNfse()
      toast.success('Informação tributária atualizada.')
    } catch (caught) {
      toast.error(errorMessage(caught))
      throw caught
    }
  }

  const fillFromBrasilApi = async () => {
    if (lookupBusy || !isCnpj) return
    setLookupBusy(true)
    try {
      const company = await aurumBitPortal().clients.cnpjLookup({ document })
      const source = company as unknown as Record<string, unknown>
      const payload: Record<string, string | null> = { clientId }
      let filled = 0
      for (const candidate of PROVIDER_FIELDS) {
        if (text(tax, candidate.key)) continue
        const incoming = source[candidate.source]
        if (incoming === null || incoming === undefined || String(incoming).trim() === '') continue
        payload[candidate.key] = String(incoming).trim()
        filled += 1
      }
      if (filled === 0) {
        toast.info('Não havia campos vazios para preencher com os dados da Brasil API.')
        return
      }
      await saveTax.mutateAsync(payload)
      await invalidateNfse()
      toast.success(`${filled} dado(s) do prestador preenchido(s) pela Brasil API/IBGE.`, {
        description: 'Consulta registrada na auditoria. Confira os campos antes de emitir.',
      })
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setLookupBusy(false)
    }
  }

  const field = (
    key: string,
    label: string,
    extra?: { options?: InlineEditOption[]; placeholder?: string; hint?: string },
  ) => (
    <InlineEditField
      key={key}
      label={label}
      value={text(tax, key)}
      options={extra?.options}
      placeholder={extra?.placeholder}
      hint={extra?.hint}
      onSave={(next) => saveField(key, next)}
    />
  )

  if (isLoading) {
    return <p className="text-sm text-[var(--pv-muted)]">Carregando informações tributárias…</p>
  }

  if (isError) {
    return (
      <Alert variant="warning" title="Informações tributárias indisponíveis">
        {errorMessage(error) || 'Não foi possível carregar. Tente novamente.'}
        <button
          type="button"
          onClick={() => void refetch()}
          className="ml-2 font-semibold text-[var(--pv-accent)] hover:underline"
        >
          Tentar novamente
        </button>
      </Alert>
    )
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <TaxCard icon={<Landmark className="h-3.5 w-3.5" />} title="Regime tributário">
        <InlineEditField
          label="Regime do cliente"
          value={regimeValue}
          displayValue={REGIME_OPTIONS.find((option) => option.value === regimeValue)?.label}
          options={REGIME_OPTIONS}
          onSave={(next) => saveField('regimeTributario', next)}
        />
        <InlineEditField
          label="Sistemática IBS/CBS"
          value={sistematica}
          options={SIMPLES_SYSTEM_OPTIONS}
          onSave={(next) => saveField('simplesSistematica', next)}
        />
        {isSimples ? (
          <>{field('simplesAliquota', 'Alíquota efetiva (%)', { placeholder: '6,00' })}</>
        ) : null}
      </TaxCard>

      <TaxCard
        icon={<Building2 className="h-3.5 w-3.5" />}
        title="Dados do prestador"
        action={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void fillFromBrasilApi()}
            disabled={lookupBusy || !isCnpj}
            title={
              isCnpj
                ? 'Consultar Brasil API/IBGE e preencher campos vazios'
                : 'Disponível somente para CNPJ'
            }
          >
            {lookupBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {lookupBusy ? 'Buscando…' : 'Buscar dados'}
          </Button>
        }
      >
        {!isCnpj ? (
          <p className="mb-2 text-[11px] text-[var(--pv-muted)]">
            A consulta pública está disponível apenas para pessoas jurídicas (CNPJ).
          </p>
        ) : null}
        <div className="grid gap-x-4 sm:grid-cols-2">
          {PROVIDER_FIELDS.map((candidate) =>
            field(candidate.key, candidate.label, { placeholder: candidate.placeholder }),
          )}
        </div>
      </TaxCard>
    </div>
  )
}
