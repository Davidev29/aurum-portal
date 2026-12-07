'use client'

import * as React from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import {
  Building2,
  CheckCircle2,
  FileText,
  HardDriveDownload,
  Inbox,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { toast } from 'sonner'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { ErrorBoundary } from '@/components/error-boundary'
import { DfeWorkerStatusBar } from '@/components/dfe/dfe-worker-status-bar'
import { DfeDocumentsTable } from '@/components/dfe/dfe-documents-table'
import { aurumBitPortal } from '@/lib/api'
import type { DfeProgressEvent } from '@/lib/dfe-api'
import { useDfeRealtimeBridge, useDfeSyncAll } from '@/lib/dfe-queries'
import { setSearchParams, useSearchParam } from '@/lib/hooks'
import { useClients, useSettings } from '@/lib/queries'
import { formatDocumentMasked } from '@/lib/utils'

const AbaNFe = dynamic(() => import('@/components/dfe/aba-nfe').then((m) => m.AbaNFe), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaNFCe = dynamic(() => import('@/components/dfe/aba-nfce').then((m) => m.AbaNFCe), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaCTe = dynamic(() => import('@/components/dfe/aba-cte').then((m) => m.AbaCTe), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaMDFe = dynamic(() => import('@/components/dfe/aba-mdfe').then((m) => m.AbaMDFe), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})

const TIPOS = [
  { value: 'todos', label: 'Todos os documentos', modelo: undefined, Component: null },
  { value: 'nfe', label: 'NF-e (55)', modelo: '55', Component: AbaNFe },
  { value: 'nfce', label: 'NFC-e (65)', modelo: '65', Component: AbaNFCe },
  { value: 'cte', label: 'CT-e (57)', modelo: '57', Component: AbaCTe },
  { value: 'mdfe', label: 'MDF-e (58)', modelo: '58', Component: AbaMDFe },
] as const

type Tipo = (typeof TIPOS)[number]['value']

function parseTipo(value: string | null): Tipo {
  return TIPOS.some((item) => item.value === value) ? (value as Tipo) : 'todos'
}

/**
 * Verifica no cliente se o preload expõe o namespace DF-e. A checagem é feita
 * em efeito (e não durante o render) para não lançar no SSR nem quebrar a
 * hidratação quando o preload ainda não está disponível.
 */
function useDfePreloadAvailable(): boolean | null {
  const [available, setAvailable] = React.useState<boolean | null>(null)
  React.useEffect(() => {
    try {
      setAvailable(Boolean(aurumBitPortal().dfe))
    } catch {
      setAvailable(false)
    }
  }, [])
  return available
}

function formatProgressiveCounterSteps(count: number): string {
  const milestones = [10, 20, 40, 100]
  const reached = milestones.filter((m) => count >= m)
  if (reached.length === 0) {
    return count > 0 ? `${count}...` : '10... 20... 40...'
  }
  const trail = reached.map((m) => `${m}...`).join(' ')
  const lastReached = reached[reached.length - 1] ?? 0
  return count > lastReached ? `${trail} ${count}...` : trail
}

export default function CentralNotasFiscaisPage() {
  const clientId = useSearchParam('clientId') ?? ''
  const tipo = parseTipo(useSearchParam('tipo'))
  const { data: clients } = useClients()
  const { data: settings } = useSettings()
  const dfeAvailable = useDfePreloadAvailable()

  const [totalDocsCount, setTotalDocsCount] = React.useState(0)
  const [liveProgress, setLiveProgress] = React.useState<DfeProgressEvent | null>(null)
  const [progressStepsLog, setProgressStepsLog] = React.useState<string[]>([])

  const syncAllMutation = useDfeSyncAll()

  useDfeRealtimeBridge((ev) => {
    setLiveProgress(ev)
  })

  const selectedClient = React.useMemo(
    () => (clients ?? []).find((client) => client.id === clientId) ?? null,
    [clients, clientId],
  )

  const pjClientsCount = React.useMemo(
    () =>
      (clients ?? []).filter((c) => (c.document ?? '').replace(/\D+/g, '').length === 14).length,
    [clients],
  )

  const handleManualSyncAll = React.useCallback(async () => {
    const companyList = (clients ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      document: c.document,
    }))

    setProgressStepsLog(['Iniciando conexão mTLS com WebServices da SEFAZ...'])
    const toastId = toast.loading('Consulta manual SEFAZ (e-CNPJ) iniciada...', {
      description: 'Localizando notas: 10... 20... 40... 100... · Validando lotes NSU.',
    })

    try {
      const result = await syncAllMutation.mutateAsync({
        ambiente: 'homologacao',
        companies: companyList,
        onProgress: (ev) => {
          setLiveProgress(ev)
          const located = ev.locatedCount ?? 0
          const stepCounter = formatProgressiveCounterSteps(located)
          const stepMsg =
            ev.stage === 'saving'
              ? `Localizando notas: ${stepCounter} · Salvando XMLs no disco (${ev.savedCount ?? located} salvo(s))...`
              : `Localizando notas: ${stepCounter} · ${ev.message || 'Consultando distribuição DF-e...'}`

          setProgressStepsLog((prev) => {
            const next = [...prev.slice(-3), stepMsg]
            return next
          })

          toast.loading(
            ev.companyName
              ? `Consultando e-CNPJ: ${ev.companyName} (${ev.currentCompanyIndex ?? 1}/${ev.totalCompanies ?? 1})`
              : 'Consultando todos os e-CNPJ cadastrados na SEFAZ...',
            {
              id: toastId,
              description: stepMsg,
            },
          )
        },
      })

      setLiveProgress(null)
      toast.success('Consulta SEFAZ concluída e XMLs salvos no disco', {
        id: toastId,
        description: `${result.totalCompanies} e-CNPJ consultado(s) · ${result.totalLocated} documento(s) localizado(s) · ${result.totalSaved} XML(s) gravado(s) com hash SHA-256${
          result.throttledCount > 0
            ? ` · ${result.throttledCount} em proteção anti-656`
            : ''
        }.`,
        duration: 6000,
      })
    } catch (err) {
      setLiveProgress(null)
      toast.error('Falha durante a consulta manual SEFAZ', {
        id: toastId,
        description: (err as Error)?.message ?? 'Verifique os certificados e-CNPJ no cofre.',
      })
    }
  }, [clients, syncAllMutation])

  const activeTab = TIPOS.find((item) => item.value === tipo) ?? TIPOS[0]
  const ActiveTabComponent = activeTab.Component

  const header = (
    <PageHeader
      eyebrow="Consulta, coleta mTLS e conferência · documentos fiscais eletrônicos"
      title="Central de notas fiscais"
      description={
        selectedClient
          ? `Escopo filtrado: ${selectedClient.name} · ${formatDocumentMasked(selectedClient.document)} · acervo DF-e`
          : 'Acervo unificado dos últimos 30 dias · todas as empresas e certificados e-CNPJ cadastrados.'
      }
      icon={<Inbox className="h-5 w-5" />}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="default"
            disabled={syncAllMutation.isPending || dfeAvailable !== true}
            onClick={handleManualSyncAll}
            title="Dispara a consulta de distribuição DF-e na SEFAZ para todos os e-CNPJ cadastrados"
          >
            {syncAllMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            Consultar todos os e-CNPJ (SEFAZ)
            {pjClientsCount > 0 && (
              <Badge
                variant="secondary"
                className="ml-1 border-white/20 bg-white/15 text-[var(--pv-on-accent)]"
              >
                {pjClientsCount}
              </Badge>
            )}
          </Button>

          {selectedClient ? (
            <Button
              variant="secondary"
              onClick={() => setSearchParams({ clientId: null }, 'replace')}
            >
              Ver todas as empresas
            </Button>
          ) : null}

          <Link href="/clients?returnTo=/central-notas-fiscais">
            <Button variant="secondary">
              <Building2 className="h-4 w-4" />
              {selectedClient ? 'Trocar empresa' : 'Filtrar empresa'}
            </Button>
          </Link>
        </div>
      }
    />
  )

  let content: React.ReactNode

  if (settings?.dfeModuleEnabled === false) {
    content = (
      <EmptyState
        icon={<Inbox className="h-6 w-6" />}
        title="Módulo DF-e desativado"
        description="A consulta ao acervo está desligada nas configurações."
        action={
          <Link href="/settings">
            <Button>Abrir Configurações</Button>
          </Link>
        }
      />
    )
  } else if (dfeAvailable === null) {
    content = <ScreenSkeleton variant="table" />
  } else if (dfeAvailable === false) {
    content = (
      <EmptyState
        icon={<FileText className="h-6 w-6" />}
        title="DF-e indisponível nesta janela"
        description="O módulo DF-e não está disponível no preload deste aplicativo."
      />
    )
  } else {
    content = (
      <>
        {/* 1. Barra de Status do Worker Bot Nativo de Coleta & Integridade */}
        <DfeWorkerStatusBar
          totalDocumentsCount={totalDocsCount}
          liveProgress={liveProgress}
          isSyncingAll={syncAllMutation.isPending}
        />

        {/* 2. Toastip / Popover em Tempo Real quando a consulta manual SEFAZ está em execução */}
        {syncAllMutation.isPending && (
          <div
            role="status"
            aria-live="polite"
            className="mb-4 rounded-xl border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] p-3.5 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[var(--pv-accent)]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>
                  Localizando notas:{' '}
                  {formatProgressiveCounterSteps(liveProgress?.locatedCount ?? 0)}
                </span>
              </div>
              <Badge variant="default" className="gap-1">
                <HardDriveDownload className="h-3 w-3" />
                Salvando XMLs no disco em tempo real
              </Badge>
            </div>
            <div className="mt-2 space-y-1 text-xs text-[var(--pv-text)]">
              {progressStepsLog.map((step, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--pv-success)]" />
                  <span>{step}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 3. Barra de Abas de Modelo Fiscal + Seletor de Escopo de Empresa */}
        <div className="mb-4 flex flex-col justify-between gap-3 border-b border-[var(--pv-border)] pb-3 sm:flex-row sm:items-center">
          <div
            role="tablist"
            aria-label="Tipo de documento fiscal"
            className="flex flex-wrap gap-1.5"
          >
            {TIPOS.map((item) => (
              <button
                key={item.value}
                role="tab"
                type="button"
                aria-selected={tipo === item.value}
                onClick={() =>
                  setSearchParams(
                    { tipo: item.value === 'todos' ? null : item.value },
                    'replace',
                  )
                }
                className={
                  tipo === item.value
                    ? 'pv-pressable rounded-full bg-[var(--pv-accent-solid)] px-4 py-2 text-xs font-semibold text-[var(--pv-on-accent)]'
                    : 'pv-pressable rounded-full px-4 py-2 text-xs font-semibold text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)]'
                }
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="dfe-company-scope"
              className="text-xs font-semibold text-[var(--pv-muted)]"
            >
              Escopo:
            </label>
            <select
              id="dfe-company-scope"
              value={clientId || 'all'}
              onChange={(e) => {
                const val = e.target.value
                setSearchParams({ clientId: val === 'all' ? null : val }, 'replace')
              }}
              className="h-8 max-w-[260px] truncate rounded-lg border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-2.5 text-xs font-semibold text-[var(--pv-text)]"
            >
              <option value="all">Todas as empresas (Últimos 30 dias)</option>
              {(clients ?? []).map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name} ({formatDocumentMasked(client.document)})
                </option>
              ))}
            </select>

            <Badge variant="outline" className="hidden gap-1 sm:inline-flex">
              <ShieldCheck className="h-3 w-3 text-[var(--pv-success)]" />
              mTLS e-CNPJ
            </Badge>
          </div>
        </div>

        {/* 4. Tabela Unificada / por Aba */}
        <ErrorBoundary>
          {ActiveTabComponent ? (
            <ActiveTabComponent
              key={`${tipo}-${clientId || 'all'}`}
              clientId={clientId || 'all'}
              isActive
              onTotalCountChange={setTotalDocsCount}
              onRequestManualSync={handleManualSyncAll}
            />
          ) : (
            <DfeDocumentsTable
              key={`todos-${clientId || 'all'}`}
              companyId={clientId || 'all'}
              modelo={undefined}
              enabled
              onTotalCountChange={setTotalDocsCount}
              onRequestManualSync={handleManualSyncAll}
            />
          )}
        </ErrorBoundary>
      </>
    )
  }

  return (
    <AppShell>
      {header}
      {content}
    </AppShell>
  )
}
