'use client'

import * as React from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { useQueryClient } from '@tanstack/react-query'
import {
  Building2,
  Download,
  FileText,
  Inbox,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { ErrorBoundary } from '@/components/error-boundary'
import { DfeDocumentsTable } from '@/components/dfe/dfe-documents-table'
import { DfeBuscaNotasDialog } from '@/components/dfe/dfe-busca-notas-dialog'
import {
  loadAbaCte,
  loadAbaCteOs,
  loadAbaMdfe,
  loadAbaNfce,
  loadAbaNfe,
  loadNfseColetasReadPanel,
  warmRoute,
} from '@/lib/route-prefetch'
import { DfeCombobox } from '@/components/dfe/dfe-combobox'
import { formatCnpjFull } from '@/lib/dfe-format'
import { aurumBitPortal } from '@/lib/api'
import { dfeSaidasBaixarPortal, dfeSaidasImportar, dfeSaidasSolicitarPortal } from '@/lib/dfe-api'
import { useDfeCounts, useDfeSync } from '@/lib/dfe-queries'
import { useNfseColetasCounts } from '@/lib/nfse-queries'
import { useDfeSyncStore } from '@/lib/dfe-sync-store'
import { buscarNovasNotas, type BuscaNotasOpcoes } from '@/lib/busca-notas'
import { useBuscaNotasStore } from '@/lib/busca-notas-store'
import { setSearchParams, useSearchParam } from '@/lib/hooks'
import { useClients, useSettings } from '@/lib/queries'
import { formatDocumentMasked } from '@/lib/utils'

const AbaNFe = dynamic(() => loadAbaNfe().then((m) => m.AbaNFe), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaNFCe = dynamic(() => loadAbaNfce().then((m) => m.AbaNFCe), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaCTe = dynamic(() => loadAbaCte().then((m) => m.AbaCTe), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaMDFe = dynamic(() => loadAbaMdfe().then((m) => m.AbaMDFe), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaCTeOS = dynamic(() => loadAbaCteOs().then((m) => m.AbaCTeOS), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaNfse = dynamic(() => loadNfseColetasReadPanel().then((m) => m.NfseColetasReadPanel), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})

const TIPOS = [
  { value: 'todos', label: 'Todos os documentos', modelo: undefined, Component: null },
  { value: 'nfse', label: 'NFS-e', modelo: undefined, Component: null },
  { value: 'nfe', label: 'NF-e (55)', modelo: '55', Component: AbaNFe },
  { value: 'nfce', label: 'NFC-e (65)', modelo: '65', Component: AbaNFCe },
  { value: 'cte', label: 'CT-e (57)', modelo: '57', Component: AbaCTe },
  { value: 'cte-os', label: 'CT-e OS (67)', modelo: '67', Component: AbaCTeOS },
  { value: 'mdfe', label: 'MDF-e (58)', modelo: '58', Component: AbaMDFe },
] as const

type Tipo = (typeof TIPOS)[number]['value']

function parseTipo(value: string | null): Tipo {
  return TIPOS.some((item) => item.value === value) ? (value as Tipo) : 'todos'
}

const DfeRecoveryDialog = dynamic(
  () => import('@/components/dfe/dfe-recovery-dialog').then((m) => m.DfeRecoveryDialog),
  { ssr: false },
)

/**
 * Verifica se o preload expõe um namespace (DF-e ou NFS-e). Síncrono via
 * `useSyncExternalStore` (snapshot do servidor = `null`, sem flash de
 * hidratação): antes eram dois renders extras esperando o `useEffect` só
 * para descobrir o que já se sabia na primeira pintura.
 */
function preloadNamespaceAvailable(namespace: 'dfe' | 'nfse'): boolean {
  try {
    return Boolean(aurumBitPortal()[namespace])
  } catch {
    return false
  }
}

const noopSubscribe = (): (() => void) => () => undefined

function usePreloadNamespaceAvailable(namespace: 'dfe' | 'nfse'): boolean | null {
  return React.useSyncExternalStore<boolean | null>(
    noopSubscribe,
    () => preloadNamespaceAvailable(namespace),
    () => null,
  )
}

export default function CentralNotasFiscaisPage() {
  const clientId = useSearchParam('clientId') ?? ''
  const tipo = parseTipo(useSearchParam('tipo'))
  const { data: clients } = useClients({ includePartners: true })
  const { data: settings } = useSettings()
  const dfeAvailable = usePreloadNamespaceAvailable('dfe')
  const nfseAvailable = usePreloadNamespaceAvailable('nfse')
  const nfseEnabled = settings?.nfseModuleEnabled !== false
  const tiposVisiveis = React.useMemo(
    () => TIPOS.filter((item) => item.value !== 'nfse' || nfseEnabled),
    [nfseEnabled],
  )

  // O painel do pipeline agora vive no Bot do header; a página só alimenta o
  // store compartilhado ao disparar/acompanhar a sincronização.
  const beginSync = useDfeSyncStore((s) => s.begin)
  const finishSync = useDfeSyncStore((s) => s.finish)
  const scheduleDismiss = useDfeSyncStore((s) => s.scheduleDismiss)

  const singleSyncMutation = useDfeSync()
  const buscaRunning = useBuscaNotasStore((s) => s.executando)
  const isAnySyncRunning = buscaRunning || singleSyncMutation.isPending

  const { data: countsData } = useDfeCounts(clientId || 'all')
  const { data: nfseCounts } = useNfseColetasCounts(
    clientId || null,
    nfseEnabled && nfseAvailable !== false,
  )
  const countsByModelo = React.useMemo(() => {
    const map = new Map<string, number>()
    for (const c of countsData ?? []) map.set(c.modelo, c.total)
    return map
  }, [countsData])
  const acervoTotalCount = React.useMemo(
    () => [...countsByModelo.values()].reduce((acc, n) => acc + n, 0),
    [countsByModelo],
  )

  const selectedClient = React.useMemo(
    () => (clients ?? []).find((client) => client.id === clientId) ?? null,
    [clients, clientId],
  )

  const pjClients = React.useMemo(
    () => (clients ?? []).filter((c) => (c.document ?? '').replace(/\D+/g, '').length === 14),
    [clients],
  )
  const pjClientsCount = pjClients.length

  // Notas EMITIDAS (SAÍDA): a distribuição nacional não entrega a NF-e ao
  // emitente (NT 2014.002) — coleta pelo portal SEFAZ/DT-e ou importação.
  const [saidaCompetencia, setSaidaCompetencia] = React.useState(() =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date()),
  )
  const [saidasBusy, setSaidasBusy] = React.useState<'importar' | 'solicitar' | 'baixar' | null>(
    null,
  )
  const [recoveryOpen, setRecoveryOpen] = React.useState(false)
  const [buscaOpen, setBuscaOpen] = React.useState(false)
  const queryClient = useQueryClient()
  const refreshDfeQueries = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['dfe'] })
  }, [queryClient])

  const requireSelectedCompany = React.useCallback((): string | null => {
    if (!selectedClient) {
      toast.warning('Selecione uma empresa no filtro', {
        description:
          'A coleta de notas emitidas é por empresa (certificado da própria emitente). Use "Filtrar empresa" e escolha o cliente.',
      })
      return null
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(saidaCompetencia)) {
      toast.warning('Competência inválida', { description: 'Informe o mês no formato AAAA-MM.' })
      return null
    }
    return selectedClient.id
  }, [selectedClient, saidaCompetencia])

  const handleImportSaidas = React.useCallback(async () => {
    const companyId = requireSelectedCompany()
    if (!companyId) return
    setSaidasBusy('importar')
    try {
      const res = await dfeSaidasImportar(companyId)
      if (res.cancelado) return
      const total = res.importados + res.atualizados
      toast.success('Notas emitidas importadas', {
        description: `${total} nota(s) de saída incorporada(s) · ${res.duplicados} duplicada(s) · ${res.rejeitados.length} rejeitada(s) (emitente divergente/inválida).`,
      })
    } catch (err) {
      toast.error('Falha ao importar notas emitidas', {
        description: (err as Error)?.message ?? 'Tente novamente.',
      })
    } finally {
      setSaidasBusy(null)
      refreshDfeQueries()
    }
  }, [requireSelectedCompany, refreshDfeQueries])

  const handleSolicitarSaidasPortal = React.useCallback(async () => {
    const companyId = requireSelectedCompany()
    if (!companyId) return
    setSaidasBusy('solicitar')
    try {
      const res = await dfeSaidasSolicitarPortal({ companyId, competencia: saidaCompetencia })
      if (res.ok) {
        toast.success('Solicitação enviada à SEFAZ', { description: res.message })
      } else {
        toast.warning('Robô pausado no portal — conclua manualmente', {
          description: res.message,
        })
      }
    } catch (err) {
      toast.error('Falha ao solicitar no portal', {
        description: (err as Error)?.message ?? 'Tente novamente.',
      })
    } finally {
      setSaidasBusy(null)
      refreshDfeQueries()
    }
  }, [requireSelectedCompany, saidaCompetencia, refreshDfeQueries])

  const handleBaixarSaidasPortal = React.useCallback(async () => {
    const companyId = requireSelectedCompany()
    if (!companyId) return
    setSaidasBusy('baixar')
    try {
      const res = await dfeSaidasBaixarPortal({ companyId, competencia: saidaCompetencia })
      if (res.ok) {
        toast.success('Download das emitidas iniciado', { description: res.message })
      } else {
        toast.warning('Nenhum download iniciado — verifique o portal', {
          description: res.message,
        })
      }
    } catch (err) {
      toast.error('Falha ao baixar do portal', {
        description: (err as Error)?.message ?? 'Tente novamente.',
      })
    } finally {
      setSaidasBusy(null)
      refreshDfeQueries()
    }
  }, [requireSelectedCompany, saidaCompetencia, refreshDfeQueries])

  // Busca de novas notas (todos os modelos): abre o diálogo de opções
  // (empresa, documentos, período). O orquestrador roda fora da tela, então
  // continua mesmo se o usuário sair da Central.
  const handleBuscarNovasNotas = React.useCallback(() => {
    setBuscaOpen(true)
  }, [])

  const handleConfirmBusca = React.useCallback(
    (opcoes: BuscaNotasOpcoes) => {
      void buscarNovasNotas(opcoes).finally(() => {
        // Fechamento garantido: os eventos mantêm a UI viva durante a coleta,
        // mas o resultado final é a fonte de verdade das duas árvores.
        void queryClient.invalidateQueries({ queryKey: ['dfe'] })
        void queryClient.invalidateQueries({ queryKey: ['nfse'] })
      })
    },
    [queryClient],
  )

  const handleManualSyncCompany = React.useCallback(
    async (servico: 'nfe' | 'cte' | 'mdfe' = 'nfe') => {
      if (!selectedClient) return

      const cnpj = (selectedClient.document ?? '').replace(/\D+/g, '') || '00000000000000'
      beginSync(
        [
          {
            companyId: selectedClient.id,
            companyName: selectedClient.name,
            cnpj,
            state: 'consulting',
            qtdDocumentos: 0,
            qtdEventos: 0,
            statusDetail: 'Autenticando mTLS e consultando lotes NSU na SEFAZ…',
          },
        ],
        { totalCompanies: 1, processedCompanies: 0, totalLocated: 0, totalSaved: 0 },
      )

      const toastId = `dfe-sync-company-${selectedClient.id}`
      toast.loading(`Consultando SEFAZ: ${selectedClient.name}`, {
        id: toastId,
        description: `CNPJ ${formatCnpjFull(cnpj)} · verificando novos documentos a partir do último NSU.`,
      })

      try {
        const result = (await singleSyncMutation.mutateAsync({
          companyId: selectedClient.id,
          cnpj,
          ambiente: 'producao',
          servico,
        })) as
          { cStat?: string; qtdDocumentos?: number; qtdEventos?: number; erro?: string } | undefined

        const qtdDocs = result?.qtdDocumentos ?? 0
        const qtdEv = result?.qtdEventos ?? 0

        if (result?.erro === 'backoff' || result?.cStat === '656' || result?.cStat === '678') {
          finishSync({
            items: [
              {
                companyId: selectedClient.id,
                companyName: selectedClient.name,
                cnpj,
                state: 'throttled',
                cStat: '656',
                qtdDocumentos: qtdDocs,
                qtdEventos: qtdEv,
                statusDetail: 'Intervalo obrigatório da SEFAZ (cStat 656 · aguardar até 1h).',
              },
            ],
          })
          scheduleDismiss(9000)
          toast.warning('SEFAZ em intervalo obrigatório (cStat 656)', {
            id: toastId,
            description:
              'A Receita Federal exige aguardar até 1 hora entre consultas ao mesmo CNPJ quando não há novos lotes. O NSU permanece salvo.',
            duration: 7500,
          })
        } else if (result?.erro) {
          finishSync({
            items: [
              {
                companyId: selectedClient.id,
                companyName: selectedClient.name,
                cnpj,
                state: 'error',
                cStat: result.cStat,
                qtdDocumentos: qtdDocs,
                qtdEventos: qtdEv,
                statusDetail: result.erro,
              },
            ],
          })
          scheduleDismiss(9000)
          toast.error(`Falha ao consultar ${selectedClient.name}`, {
            id: toastId,
            description: result.erro,
          })
        } else {
          finishSync({
            items: [
              {
                companyId: selectedClient.id,
                companyName: selectedClient.name,
                cnpj,
                state: 'completed',
                cStat: result?.cStat ?? '137',
                qtdDocumentos: qtdDocs,
                qtdEventos: qtdEv,
              },
            ],
            totals: {
              totalCompanies: 1,
              processedCompanies: 1,
              totalLocated: qtdDocs,
              totalSaved: qtdDocs,
            },
          })
          scheduleDismiss(8000)
          if (qtdDocs > 0) {
            toast.success(`Novos documentos coletados para ${selectedClient.name}`, {
              id: toastId,
              description: `${qtdDocs} documento(s) fiscal(is) gravado(s) no disco com verificação SHA-256.`,
              duration: 5500,
            })
          } else {
            toast.info(`Acervo em dia para ${selectedClient.name}`, {
              id: toastId,
              description: `Nenhum novo documento distribuído pela SEFAZ desde o último NSU (cStat ${result?.cStat || '137'}).`,
              duration: 5000,
            })
          }
        }
      } catch (err) {
        const msg = (err as Error)?.message ?? 'Verifique o certificado e-CNPJ da empresa no cofre.'
        const isNoCert = /certificado|indispon/i.test(msg)
        finishSync({
          items: [
            {
              companyId: selectedClient.id,
              companyName: selectedClient.name,
              cnpj,
              state: isNoCert ? 'no_certificate' : 'error',
              qtdDocumentos: 0,
              qtdEventos: 0,
              statusDetail: msg,
            },
          ],
        })
        scheduleDismiss(9000)
        toast.error(`Não foi possível consultar ${selectedClient.name}`, {
          id: toastId,
          description: msg,
        })
      }
    },
    [beginSync, finishSync, scheduleDismiss, selectedClient, singleSyncMutation],
  )

  const activeTab = TIPOS.find((item) => item.value === tipo) ?? TIPOS[0]
  const ActiveTabComponent = activeTab.Component

  const header = (
    <PageHeader
      eyebrow="Documentos fiscais eletrônicos"
      title="Central de notas fiscais"
      description={
        selectedClient
          ? `Escopo: ${selectedClient.name} · ${formatDocumentMasked(selectedClient.document)}`
          : 'Acervo dos últimos 90 dias de todas as empresas.'
      }
      icon={<Inbox className="h-5 w-5" />}
      actions={
        // Uma única barra: sem quebra de linha em telas normais; em telas
        // estreitas a barra rola na horizontal em vez de virar duas fileiras.
        <div className="flex w-full min-w-0 items-center gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tipo !== 'nfse' ? (
            <>
              <Button
                size="sm"
                variant="default"
                disabled={isAnySyncRunning || dfeAvailable !== true}
                onClick={handleBuscarNovasNotas}
                title="Busca novas notas de todos os modelos (NF-e, CT-e, NFS-e) e dispara as emitidas disponíveis"
                className="shrink-0"
              >
                {buscaRunning ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4 shrink-0" />
                )}
                <span>Buscar novas notas</span>
                {pjClientsCount > 0 && (
                  <Badge
                    variant="secondary"
                    className="ml-1 shrink-0 border-white/20 bg-white/15 text-[var(--pv-on-accent)]"
                  >
                    {pjClientsCount}
                  </Badge>
                )}
              </Button>

              <span aria-hidden className="h-5 w-px shrink-0 bg-[var(--pv-border)]" />

              <div
                className="flex shrink-0 items-center gap-1.5"
                title="Notas emitidas (SAÍDA): a SEFAZ não entrega a NF-e ao emitente pela distribuição — a coleta é pelo portal SEFAZ/DT-e ou por importação dos XMLs."
              >
                <span className="hidden shrink-0 text-xs font-semibold text-[var(--pv-muted)] lg:inline">
                  Emitidas:
                </span>
                <input
                  type="month"
                  value={saidaCompetencia}
                  onChange={(ev) => setSaidaCompetencia(ev.target.value)}
                  aria-label="Competência das notas emitidas"
                  className="h-9 w-[122px] shrink-0 rounded-md border border-[var(--pv-border-subtle)] bg-[var(--pv-surface)] px-2 text-xs text-[var(--pv-text)]"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={saidasBusy !== null || dfeAvailable !== true}
                  onClick={handleSolicitarSaidasPortal}
                  title="Abre o DT-e/SIGET com o e-CNPJ da empresa e solicita os XMLs das NF-e emitidas na competência"
                  aria-label="Solicitar emitidas no portal"
                >
                  {saidasBusy === 'solicitar' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  <span>Solicitar</span>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={saidasBusy !== null || dfeAvailable !== true}
                  onClick={handleBaixarSaidasPortal}
                  title="Baixa os XMLs já processados pela SEFAZ e incorpora como SAÍDA automaticamente"
                  aria-label="Baixar emitidas solicitadas"
                >
                  {saidasBusy === 'baixar' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  <span>Baixar</span>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={saidasBusy !== null || dfeAvailable !== true}
                  onClick={handleImportSaidas}
                  title="Importa XML/ZIP de NF-e emitidas (baixados do portal ou exportados do emissor) para a empresa selecionada"
                  aria-label="Importar notas emitidas"
                >
                  {saidasBusy === 'importar' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  <span>Importar</span>
                </Button>
              </div>

              <Button
                size="sm"
                variant="secondary"
                disabled={dfeAvailable !== true}
                onClick={() => setRecoveryOpen(true)}
                title="Baixar notas por chave de acesso ou recuperar períodos antigos (fila controlada por item)"
                className="shrink-0"
              >
                <KeyRound className="h-4 w-4" />
                <span>Recuperar</span>
              </Button>
            </>
          ) : null}

          {selectedClient ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSearchParams({ clientId: null }, 'replace')}
              title="Ver todas as empresas"
              className="shrink-0"
            >
              <X className="h-4 w-4" />
              <span>Todas</span>
            </Button>
          ) : null}

          <Link href="/clients?returnTo=/central-notas-fiscais" className="shrink-0">
            <Button size="sm" variant="secondary">
              <Building2 className="h-4 w-4" />
              {selectedClient ? 'Trocar empresa' : 'Filtrar empresa'}
            </Button>
          </Link>
        </div>
      }
    />
  )

  // Barra de abas + seletor de empresa compartilhada por TODOS os modelos,
  // inclusive NFS-e (a aba NFS-e não depende do preload DF-e).
  const tabsBar = (
    <div className="mb-4 flex min-w-0 flex-col justify-between gap-3 border-b border-[var(--pv-border)] pb-3 sm:flex-row sm:items-center">
      <div role="tablist" aria-label="Tipo de documento fiscal" className="flex flex-wrap gap-1.5">
        {tiposVisiveis.map((item) => {
          const badgeCount =
            item.value === 'nfse'
              ? nfseCounts?.todas
              : item.modelo
                ? countsData !== undefined
                  ? (countsByModelo.get(item.modelo) ?? 0)
                  : undefined
                : acervoTotalCount > 0
                  ? acervoTotalCount
                  : undefined
          const nfseTitle =
            item.value === 'nfse' && nfseCounts
              ? `Entradas (tomadas): ${nfseCounts.entrada} · Saídas (prestadas): ${nfseCounts.saida} · Sem direção: ${nfseCounts.indefinida}`
              : undefined
          return (
            <button
              key={item.value}
              role="tab"
              type="button"
              aria-selected={tipo === item.value}
              title={nfseTitle}
              onClick={() =>
                setSearchParams({ tipo: item.value === 'todos' ? null : item.value }, 'replace')
              }
              onMouseEnter={() => warmRoute('/central-notas-fiscais')}
              onFocus={() => warmRoute('/central-notas-fiscais')}
              className={
                tipo === item.value
                  ? 'pv-pressable rounded-full bg-[var(--pv-accent-solid)] px-4 py-2 text-xs font-semibold text-[var(--pv-on-accent)]'
                  : 'pv-pressable rounded-full px-4 py-2 text-xs font-semibold text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)]'
              }
            >
              {item.label}
              {badgeCount !== undefined ? (
                <span
                  className={`ml-1.5 rounded-full bg-black/25 px-1.5 py-0 text-[10px] font-bold tabular-nums ${
                    badgeCount === 0 ? 'opacity-50' : ''
                  }`}
                >
                  {badgeCount}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>

      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        <span className="shrink-0 text-xs font-semibold text-[var(--pv-muted)]">Empresa:</span>
        <div className="min-w-0 flex-1 sm:w-64 sm:flex-initial">
          <DfeCombobox
            ariaLabel="Escopo de empresa da Central de notas fiscais"
            options={(clients ?? []).map((client) => ({
              id: client.id,
              name: client.name,
              document: client.document,
            }))}
            value={clientId}
            onChange={(id) => setSearchParams({ clientId: id ? id : null }, 'replace')}
            allLabel={tipo === 'nfse' ? 'Todas as empresas' : 'Todas as empresas (últimos 90 dias)'}
            searchPlaceholder="Buscar empresa ou CNPJ…"
            hint={`${(clients ?? []).length} clientes cadastrados`}
            align="end"
          />
        </div>

        {selectedClient && tipo !== 'nfse' && (
          <Button
            size="sm"
            variant="default"
            disabled={isAnySyncRunning}
            onClick={() => void handleManualSyncCompany()}
            title="Consulta apenas esta empresa: últimos 3 meses na primeira coleta; depois incremental pelo último NSU salvo"
          >
            {singleSyncMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Consultar empresa
          </Button>
        )}

        <Badge variant="outline" className="hidden shrink-0 gap-1 whitespace-nowrap sm:inline-flex">
          <ShieldCheck className="h-3 w-3 shrink-0 text-[var(--pv-success)]" />
          mTLS e-CNPJ
        </Badge>
      </div>
    </div>
  )

  let body: React.ReactNode

  if (tipo === 'nfse') {
    body = !nfseEnabled ? (
      <EmptyState
        icon={<Inbox className="h-6 w-6" />}
        title="Módulo NFS-e desativado"
        description="A coleta e a consulta de NFS-e estão desligadas nas configurações."
        action={
          <Link href="/nfse/integracao">
            <Button>Abrir integração NFS-e</Button>
          </Link>
        }
      />
    ) : nfseAvailable === null ? (
      <ScreenSkeleton variant="table" />
    ) : nfseAvailable === false ? (
      <EmptyState
        icon={<FileText className="h-6 w-6" />}
        title="NFS-e indisponível nesta janela"
        description="O módulo NFS-e não está disponível no preload deste aplicativo."
      />
    ) : (
      <ErrorBoundary key={`nfse-${clientId || 'all'}`}>
        <AbaNfse clientId={clientId || 'all'} />
      </ErrorBoundary>
    )
  } else if (settings?.dfeModuleEnabled === false) {
    body = (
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
    body = <ScreenSkeleton variant="table" />
  } else if (dfeAvailable === false) {
    body = (
      <EmptyState
        icon={<FileText className="h-6 w-6" />}
        title="DF-e indisponível nesta janela"
        description="O módulo DF-e não está disponível no preload deste aplicativo."
      />
    )
  } else {
    body = (
      // Key por aba/empresa: trocar de aba remonta o boundary (recupera de um
      // erro de chunk sem precisar recarregar a página inteira).
      <ErrorBoundary key={`${tipo}-${clientId || 'all'}`}>
        {ActiveTabComponent ? (
          <ActiveTabComponent
            key={`${tipo}-${clientId || 'all'}`}
            clientId={clientId || 'all'}
            isActive
            onRequestManualSync={
              tipo === 'cte' || tipo === 'cte-os'
                ? () => void handleManualSyncCompany('cte')
                : tipo === 'mdfe'
                  ? () => void handleManualSyncCompany('mdfe')
                  : handleBuscarNovasNotas
            }
            acervoTotalCount={acervoTotalCount}
          />
        ) : (
          <DfeDocumentsTable
            key={`todos-${clientId || 'all'}`}
            companyId={clientId || 'all'}
            modelo={undefined}
            enabled
            onRequestManualSync={handleBuscarNovasNotas}
            acervoTotalCount={acervoTotalCount}
          />
        )}
      </ErrorBoundary>
    )
  }

  const content = (
    <>
      {tabsBar}
      {body}
    </>
  )

  return (
    <AppShell>
      {header}
      {content}
      <DfeRecoveryDialog
        open={recoveryOpen}
        onOpenChange={setRecoveryOpen}
        initialCompanyId={clientId}
      />
      <DfeBuscaNotasDialog
        open={buscaOpen}
        onOpenChange={setBuscaOpen}
        initialCompanyId={clientId}
        running={buscaRunning}
        onConfirm={handleConfirmBusca}
      />
    </AppShell>
  )
}
