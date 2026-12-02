'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  ArrowUpRight,
  Building2,
  FileText,
  Plus,
  Receipt,
  Search,
  Settings2,
  ShieldCheck,
} from 'lucide-react'
import type { Client } from '@shared/types'
import { useClients } from '@/lib/queries'
import { useNfseStatus } from '@/lib/nfse-queries'
import { nfseApi } from '@/lib/nfse-api'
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
import { Switch } from '@/components/ui/switch'
import { NfseStateBadge } from '@/components/nfse/nfse-state-badge'

/**
 * Tela inicial do módulo NFS-e: cards das empresas habilitadas a emitir.
 * O detalhe (dashboard) abre em `/nfse/painel?clientId=…` e também pode ser aberto
 * em uma janela separada pelo botão "Abrir em nova janela".
 */
export default function NfseEmpresasPage() {
  const router = useRouter()
  const { data: clients, isLoading, error, refetch } = useClients({ status: 'active' })
  const { data: status } = useNfseStatus()
  const [query, setQuery] = React.useState('')

  const habilitadas = React.useMemo(
    () => (clients ?? []).filter((client: Client) => client.nfseEmissionEnabled),
    [clients],
  )

  const filtered = React.useMemo(() => {
    const search = query.trim().toLowerCase()
    if (!search) return habilitadas
    return habilitadas.filter((client) =>
      [client.name, client.document].join(' ').toLowerCase().includes(search),
    )
  }, [habilitadas, query])

  const abrirPainel = (client: Client) => {
    router.push(`/nfse/painel?clientId=${encodeURIComponent(client.id)}`)
  }

  const abrirNovaJanela = async (client: Client) => {
    try {
      // No Electron, o Main cria uma BrowserWindow filha com o mesmo preload.
      await nfseApi().windowOpen(client.id)
    } catch {
      // Fallback web (dev/browser sem preload): janela do navegador.
      const win = window.open(
        `/nfse/painel?clientId=${encodeURIComponent(client.id)}`,
        `nfse-${client.id}`,
        'width=1280,height=900',
      )
      if (!win) {
        toast.info('O bloqueador de pop-up impediu a janela. Abrindo no painel atual.')
        abrirPainel(client)
      }
    }
  }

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
        title="Empresas emissoras"
        description="Escolha uma empresa habilitada para abrir o painel de emissão, consultar notas e coletar documentos fiscais."
        icon={<Receipt className="h-5 w-5" />}
        actions={
          <>
            <Link href="/clients">
              <Button variant="secondary">
                <Settings2 className="h-4 w-4" />
                Habilitar empresas
              </Button>
            </Link>
            <Link href="/nfse/emitir">
              <Button>
                <Plus className="h-4 w-4" />
                Nova emissão
              </Button>
            </Link>
          </>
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
            aria-label="Buscar empresa emissora"
          />
        </div>
        <Badge variant="outline">{filtered.length} habilitada(s)</Badge>
        <Badge variant={status && (status as { ok?: boolean }).ok ? 'success' : 'secondary'}>
          <ShieldCheck className="mr-1 h-3 w-3" />
          {status && (status as { ok?: boolean }).ok ? 'Módulo ativo' : 'Módulo indisponível'}
        </Badge>
      </div>

      {habilitadas.length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-6 w-6" />}
          title="Nenhuma empresa habilitada"
          description="Abra o cadastro do cliente e ative o emissor nacional para liberar a emissão de NFS-e."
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
          description="Ajuste a busca para localizar a empresa emissora."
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
                  <Badge variant="success">Emissor NFS-e</Badge>
                  <Badge variant="outline">
                    {client.type === 'PJ' ? 'Pessoa jurídica' : 'Pessoa física'}
                  </Badge>
                  <NfseStateBadge state="emitida" />
                </div>

                <div className="flex items-center justify-between gap-3 px-5 pb-3 pt-2">
                  <span className="min-w-0 truncate text-[11px] font-medium leading-none text-[var(--pv-access-ink-2)]">
                    Habilitado em{' '}
                    {client.nfseEnabledAt ? formatDateShort(client.nfseEnabledAt) : '—'}
                  </span>
                  <div className="inline-flex shrink-0 items-center gap-1.5">
                    <Switch
                      id={`nfse-enabled-${client.id}`}
                      checked={client.nfseEmissionEnabled}
                      disabled
                      aria-label={`Emissor nacional habilitado para ${client.name}`}
                    />
                    <label
                      htmlFor={`nfse-enabled-${client.id}`}
                      className="cursor-default select-none text-[10px] font-semibold uppercase tracking-wide text-[var(--pv-access-ink-2)]"
                    >
                      Ativo
                    </label>
                  </div>
                </div>

                <div className="mt-auto flex items-center gap-2 border-t border-[var(--pv-border)]/60 px-5 py-3">
                  <Button className="flex-1" onClick={() => abrirPainel(client)}>
                    <ArrowUpRight className="h-4 w-4" />
                    Abrir painel
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => abrirNovaJanela(client)}
                    title="Abrir o painel em uma janela separada"
                  >
                    Nova janela
                  </Button>
                  <Link href={`/nfse/emitir?clientId=${encodeURIComponent(client.id)}`}>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Nova emissão para ${client.name}`}
                    >
                      <FileText className="h-4 w-4" />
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

function formatDateShort(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date)
}
