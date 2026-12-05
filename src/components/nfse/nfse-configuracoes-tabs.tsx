'use client'

import * as React from 'react'
import { useSearchParam } from '@/lib/hooks'
import { useClient } from '@/lib/queries'
import NfseDiagnosticoPage from '@/app/nfse/diagnostico/page'
import NfseHomologacaoPage from '@/app/nfse/homologacao/page'
import NfseIntegracaoPage from '@/app/nfse/integracao/page'
import NfseParamMunicipalPage from '@/app/nfse/parametrizacao-municipal/page'
import { NfseTaxSettingsPanel } from '@/components/nfse/tax-settings-panel'

const TABS = [
  { id: 'aliquotas', label: 'Alíquotas e regime' },
  { id: 'diagnostico', label: 'Diagnóstico' },
  { id: 'homologacao', label: 'Homologação' },
  { id: 'integracao', label: 'Integração' },
  { id: 'param-municipal', label: 'Param. Municipal' },
] as const

type TabId = (typeof TABS)[number]['id']

export function NfseConfiguracoesTabs() {
  const clientId = useSearchParam('clientId') ?? ''
  const { data: client } = useClient(clientId || null)
  const [tab, setTab] = React.useState<TabId>('aliquotas')
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 border-b border-[var(--pv-border)] pb-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-[var(--pv-radius-control)] px-3 py-1.5 text-sm font-medium ${
              tab === t.id
                ? 'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                : 'text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div>
        {tab === 'aliquotas' ? (
          <NfseTaxSettingsPanel clientId={clientId} clientName={client?.name} />
        ) : null}
        {tab === 'diagnostico' ? <NfseDiagnosticoPage /> : null}
        {tab === 'homologacao' ? <NfseHomologacaoPage /> : null}
        {tab === 'integracao' ? <NfseIntegracaoPage /> : null}
        {tab === 'param-municipal' ? <NfseParamMunicipalPage /> : null}
      </div>
    </div>
  )
}
