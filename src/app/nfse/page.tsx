'use client'

import * as React from 'react'
import Link from 'next/link'
import { Building2, Inbox, ListChecks, Receipt, Search, Settings2 } from 'lucide-react'
import { useClients } from '@/lib/queries'
import { errorMessage } from '@/lib/api'
import { formatDocumentMasked, initials } from '@/lib/utils'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import { Alert } from '@/components/ui/alert'

/**
 * Tela inicial do módulo NFS-e: cards das empresas ativas para coleta de
 * documentos fiscais (XML/PDF) no ADN Contribuintes. A central de notas abre
 * em `/central-notas-fiscais?tipo=nfse` e a gestão da coleta em
 * `/nfse/coletas?clientId=…`.
 */
export default function NfseEmpresasPage() {
  const { data: clients, isLoading, error, refetch } = useClients({ status: 'active' })
  const [query, setQuery] = React.useState('')

  const empresas = React.useMemo(() => clients ?? [], [clients])

  const filtered = React.useMemo(() => {
    const search = query.trim().toLowerCase()
    if (!search) return empresas
    return empresas.filter((client) =>
      [client.name, client.document].join(' ').toLowerCase().includes(search),
    )
  }, [empresas, query])

  if (isLoading) {
    return (
      <AppShell>
        <PageHeader title="NFS-e" icon={<Receipt className="h-5 w-5" />} />
        <ScreenSkeleton variant="access" />
      </AppShell>
    )
  }

  return (
    <AppShell>
      <PageHeader
        eyebrow="Módulo NFS-e"
        title="Coleta de documentos fiscais"
        description="Escolha uma empresa para coletar NFS-e (XML e PDF) no ADN Contribuintes e consultar a central de notas."
        icon={<Receipt className="h-5 w-5" />}
        actions={
          <Link href="/clients">
            <Button variant="secondary">
              <Settings2 className="h-4 w-4" />
              Gerenciar empresas
            </Button>
          </Link>
        }
      />

      {error ? (
        <Alert
          variant="danger"
          action={
            <Button variant="secondary" size="sm" onClick={() => void refetch()}>
              Tentar novamente
            </Button>
          }
        >
          Não foi possível carregar as empresas: {errorMessage(error)}
        </Alert>
      ) : null}

      <div className="mb-5 flex flex-wrap items-center gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 shadow-[var(--pv-shadow)]">
        <div className="relative min-w-0 flex-1 basis-full sm:basis-auto">
          <Search
            className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar empresa por razão social ou CNPJ…"
            className="pl-10"
            aria-label="Buscar empresa"
          />
        </div>
        <Badge variant="outline">{filtered.length} empresa(s)</Badge>
      </div>

      {empresas.length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-6 w-6" />}
          title="Nenhuma empresa cadastrada"
          description="Cadastre uma empresa para coletar documentos fiscais NFS-e (XML e PDF) no ADN Contribuintes."
          action={
            <Link href="/clients">
              <Button>
                <Settings2 className="h-4 w-4" />
                Ir para clientes
              </Button>
            </Link>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Search className="h-6 w-6" />}
          title="Nenhuma empresa encontrada"
          description="Ajuste a busca para localizar a empresa."
        />
      ) : (
        <div className="@container">
          <div className="pv-stagger grid grid-cols-1 gap-5 @min-[600px]:grid-cols-2 @min-[1080px]:grid-cols-3">
            {filtered.map((client) => (
              <article
                key={client.id}
                className="pv-access-card group relative flex min-h-[236px] flex-col overflow-hidden rounded-[var(--pv-radius)]"
              >
                <div className="flex items-start gap-4 px-5 pb-3 pt-5">
                  <div className="flex h-[72px] w-[72px] shrink-0 items-center justify-center rounded-[18px] bg-gradient-to-br from-brand-600 via-brand-700 to-brand-800 text-base font-bold tracking-wide text-brand-50 shadow-md ring-1 ring-brand-800/30">
                    {initials(client.name)}
                  </div>
                  <div className="min-w-0 flex-1 pt-0.5">
                    <h3
                      className="line-clamp-2 min-w-0 text-[16px] font-medium leading-snug tracking-[0.01em] text-[var(--pv-access-ink)]"
                      title={client.name}
                    >
                      {client.name}
                    </h3>
                    <p className="mt-1.5 truncate text-[10px] font-medium uppercase leading-none tracking-[0.14em] text-[var(--pv-access-ink-2)]">
                      {formatDocumentMasked(client.document)}
                    </p>
                  </div>
                </div>

                <div className="flex min-h-[26px] flex-wrap items-center gap-1.5 px-5">
                  <Badge variant="outline">
                    {client.type === 'PJ' ? 'Pessoa jurídica' : 'Pessoa física'}
                  </Badge>
                </div>

                <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-[var(--pv-border)]/60 px-5 py-3">
                  <Link
                    href={`/nfse/coletas?clientId=${encodeURIComponent(client.id)}`}
                    className="min-w-0 flex-1"
                  >
                    <Button className="w-full">
                      <Inbox className="h-4 w-4" />
                      Abrir coletas
                    </Button>
                  </Link>
                  <Link
                    href={`/central-notas-fiscais?clientId=${encodeURIComponent(client.id)}&tipo=nfse`}
                  >
                    <Button variant="secondary" title="Consultar notas na Central de notas fiscais">
                      <ListChecks className="h-4 w-4" />
                      Central de notas
                    </Button>
                  </Link>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}
    </AppShell>
  )
}
