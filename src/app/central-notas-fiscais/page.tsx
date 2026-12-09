'use client'

import * as React from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import {
  Building2,
  Download,
  FileText,
  Inbox,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { toast } from 'sonner'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { ErrorBoundary } from '@/components/error-boundary'
import {
  DfeSyncProgressPanel,
  type DfeCnpjSyncTrackerItem,
} from '@/components/dfe/dfe-sync-progress-panel'
import { DfeCollectionHealthPanel } from '@/components/dfe/dfe-collection-health-panel'
import { DfeDocumentsTable } from '@/components/dfe/dfe-documents-table'
import { DfeCombobox } from '@/components/dfe/dfe-combobox'
import { formatCnpjFull } from '@/components/dfe/dfe-pdf-preview-dialog'
import { aurumBitPortal } from '@/lib/api'
import {
  dfeSaidasBaixarPortal,
  dfeSaidasImportar,
  dfeSaidasSolicitarPortal,
  type DfeProgressEvent,
} from '@/lib/dfe-api'
import { useDfeCounts, useDfeRealtimeBridge, useDfeSync, useDfeSyncAll } from '@/lib/dfe-queries'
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
const AbaCTeOS = dynamic(() => import('@/components/dfe/aba-cte-os').then((m) => m.AbaCTeOS), {
  ssr: false,
  loading: () => <ScreenSkeleton variant="table" />,
})
const AbaNfse = dynamic(
  () => import('@/components/central/nfse-coletas-read-panel').then((m) => m.NfseColetasReadPanel),
  { ssr: false, loading: () => <ScreenSkeleton variant="table" /> },
)

const TIPOS = [
  { value: 'todos', label: 'Todos os documentos', modelo: undefined, Component: null },
  { value: 'nfse', label: 'NFS-e', modelo: undefined, Component: null },
  { value: 'nfe', label: 'NF-e (55)', modelo: '55', Component: AbaNFe },
  { value: 'nfce', label: 'NFC-e (65)', modelo: '65', Component: AbaNFCe },
  { value: 'cte', label: 'CT-e (57)', modelo: '57', Component: AbaCTe },
  { value: 'cte-os', label: 'CT-e OS (67)', modelo: '67', Component: AbaCTeOS },
  { value: 'mdfe', label: 'MDF-e (58)', modelo: '58', Component: AbaMDFe },
] as const

/** Tipos sem contagem no acervo DF-e (fonte própria, ex.: NFS-e). */
const SEM_CONTAGEM_DFE: ReadonlySet<string> = new Set(['nfse'])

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

export default function CentralNotasFiscaisPage() {
  const clientId = useSearchParam('clientId') ?? ''
  const tipo = parseTipo(useSearchParam('tipo'))
  const { data: clients } = useClients({ includePartners: true })
  const { data: settings } = useSettings()
  const dfeAvailable = useDfePreloadAvailable()

  const [liveProgress, setLiveProgress] = React.useState<DfeProgressEvent | null>(null)
  const [syncPanelVisible, setSyncPanelVisible] = React.useState(false)
  const [cnpjTrackers, setCnpjTrackers] = React.useState<DfeCnpjSyncTrackerItem[]>([])
  const [syncTotals, setSyncTotals] = React.useState({
    totalCompanies: 0,
    processedCompanies: 0,
    totalLocated: 0,
    totalSaved: 0,
  })
  const autoDismissTimerRef = React.useRef<number | null>(null)

  const syncAllMutation = useDfeSyncAll()
  const singleSyncMutation = useDfeSync()
  const isAnySyncRunning = syncAllMutation.isPending || singleSyncMutation.isPending

  const { data: countsData } = useDfeCounts(clientId || 'all')
  const countsByModelo = React.useMemo(() => {
    const map = new Map<string, number>()
    for (const c of countsData ?? []) map.set(c.modelo, c.total)
    return map
  }, [countsData])
  const acervoTotalCount = React.useMemo(
    () => [...countsByModelo.values()].reduce((acc, n) => acc + n, 0),
    [countsByModelo],
  )

  React.useEffect(() => {
    return () => {
      if (autoDismissTimerRef.current) {
        window.clearTimeout(autoDismissTimerRef.current)
      }
    }
  }, [])

  const applyProgressToTrackers = React.useCallback((ev: DfeProgressEvent) => {
    setLiveProgress(ev)
    const stage = ev.stage ?? ev.phase
    const targetId = ev.companyId ?? ev.currentCompanyId
    const targetCnpj = (ev.cnpj ?? ev.currentCnpj ?? '').replace(/\D+/g, '')
    const targetName = ev.companyName ?? ev.currentCompanyName

    setSyncTotals((prev) => ({
      totalCompanies: ev.totalCompanies ?? prev.totalCompanies,
      processedCompanies:
        typeof ev.processedCompanies === 'number'
          ? ev.processedCompanies
          : typeof ev.currentCompanyIndex === 'number'
            ? Math.max(0, ev.currentCompanyIndex - 1)
            : prev.processedCompanies,
      totalLocated: ev.locatedCount ?? prev.totalLocated,
      totalSaved: ev.savedCount ?? prev.totalSaved,
    }))

    if (!targetId && !targetCnpj) return

    setCnpjTrackers((prev) => {
      const matchIndex = prev.findIndex(
        (it) => (targetId && it.companyId === targetId) || (targetCnpj && it.cnpj === targetCnpj),
      )

      const nextList = prev.map((it, idx) => {
        if (idx === matchIndex) {
          const nextState =
            stage === 'throttled' || ev.cStat === '656'
              ? 'throttled'
              : stage === 'error'
                ? 'error'
                : stage === 'saving'
                  ? 'saving'
                  : stage === 'completed'
                    ? 'completed'
                    : 'consulting'
          return {
            ...it,
            companyName: targetName || it.companyName,
            cnpj: targetCnpj || it.cnpj,
            state: nextState as DfeCnpjSyncTrackerItem['state'],
            cStat: ev.cStat ?? it.cStat,
            qtdDocumentos:
              stage === 'saving'
                ? Math.max(it.qtdDocumentos, ev.savedCount ?? ev.locatedCount ?? 0)
                : it.qtdDocumentos,
            statusDetail: ev.message || it.statusDetail,
          }
        }
        // Quando o backend avança para a próxima empresa, marca a anterior que
        // estava "consulting" ou "saving" como concluída.
        if (
          matchIndex >= 0 &&
          idx < matchIndex &&
          (it.state === 'consulting' || it.state === 'saving')
        ) {
          return {
            ...it,
            state: 'completed' as const,
            statusDetail:
              it.qtdDocumentos > 0
                ? `${it.qtdDocumentos} XML(s) salvo(s) no disco`
                : 'Sincronizado com a SEFAZ (acervo em dia)',
          }
        }
        return it
      })

      if (matchIndex === -1 && (targetId || targetCnpj)) {
        nextList.push({
          companyId: targetId || targetCnpj,
          companyName: targetName || `CNPJ ${formatCnpjFull(targetCnpj)}`,
          cnpj: targetCnpj,
          state: stage === 'throttled' ? 'throttled' : stage === 'saving' ? 'saving' : 'consulting',
          cStat: ev.cStat,
          qtdDocumentos: ev.savedCount ?? 0,
          qtdEventos: 0,
          statusDetail: ev.message,
        })
      }

      return nextList
    })
  }, [])

  useDfeRealtimeBridge((ev) => {
    applyProgressToTrackers(ev)
  })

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
    }
  }, [requireSelectedCompany])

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
    }
  }, [requireSelectedCompany, saidaCompetencia])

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
    }
  }, [requireSelectedCompany, saidaCompetencia])

  const schedulePanelAutoDismiss = React.useCallback((delayMs = 9000) => {
    if (autoDismissTimerRef.current) {
      window.clearTimeout(autoDismissTimerRef.current)
    }
    autoDismissTimerRef.current = window.setTimeout(() => {
      setSyncPanelVisible(false)
    }, delayMs)
  }, [])

  const handleManualSyncAll = React.useCallback(async () => {
    if (autoDismissTimerRef.current) {
      window.clearTimeout(autoDismissTimerRef.current)
    }

    const companyList = (clients ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      document: c.document,
    }))
    const initialTrackers: DfeCnpjSyncTrackerItem[] = pjClients.map((c, index) => ({
      companyId: c.id,
      companyName: c.name,
      cnpj: (c.document ?? '').replace(/\D+/g, ''),
      state: index === 0 ? 'consulting' : 'waiting',
      qtdDocumentos: 0,
      qtdEventos: 0,
      statusDetail:
        index === 0 ? 'Iniciando handshake mTLS com a SEFAZ…' : 'Aguardando vez no lote mTLS…',
    }))

    setCnpjTrackers(initialTrackers)
    setSyncTotals({
      totalCompanies: initialTrackers.length,
      processedCompanies: 0,
      totalLocated: 0,
      totalSaved: 0,
    })
    setSyncPanelVisible(true)

    const toastId = 'dfe-sync-all'
    toast.loading('Sincronizando e-CNPJs com a SEFAZ…', {
      id: toastId,
      description:
        initialTrackers.length > 0
          ? `Preparando consulta mTLS para ${initialTrackers.length} CNPJ(s) cadastrado(s).`
          : 'Iniciando verificação de lotes NSU na distribuição DF-e.',
    })

    try {
      const result = await syncAllMutation.mutateAsync({
        ambiente: 'producao',
        companies: companyList,
        onProgress: (ev) => {
          applyProgressToTrackers(ev)
          const idx = ev.currentCompanyIndex ?? 1
          const total = ev.totalCompanies ?? Math.max(1, initialTrackers.length)
          const located = ev.locatedCount ?? 0
          const saved = ev.savedCount ?? 0

          toast.loading(
            ev.companyName
              ? `Consultando SEFAZ (${idx}/${total}): ${ev.companyName}`
              : 'Sincronizando e-CNPJs com a SEFAZ…',
            {
              id: toastId,
              description: ev.cnpj
                ? `CNPJ ${formatCnpjFull(ev.cnpj)} · ${located} localizada(s) · ${saved} XML(s) salvo(s) no disco.`
                : `${located} documento(s) localizado(s) · ${saved} XML(s) salvo(s) com hash SHA-256.`,
            },
          )
        },
      })

      const finalResults = result.results ?? []
      if (finalResults.length > 0) {
        setCnpjTrackers(
          finalResults.map((r) => {
            const st: DfeCnpjSyncTrackerItem['state'] =
              r.status === 'no_certificate'
                ? 'no_certificate'
                : r.status === 'throttled' || r.cStat === '656'
                  ? 'throttled'
                  : r.status === 'error' || Boolean(r.erro)
                    ? 'error'
                    : 'completed'
            return {
              companyId: r.companyId,
              companyName:
                r.companyName ||
                (clients ?? []).find((c) => c.id === r.companyId)?.name ||
                `CNPJ ${formatCnpjFull(r.cnpj)}`,
              cnpj: (r.cnpj ?? '').replace(/\D+/g, ''),
              state: st,
              cStat: r.cStat,
              qtdDocumentos: r.qtdDocumentos ?? 0,
              qtdEventos: r.qtdEventos ?? 0,
              statusDetail: r.erro ?? undefined,
            }
          }),
        )
      } else {
        setCnpjTrackers((prev) =>
          prev.map((it) => ({
            ...it,
            state: 'completed',
            statusDetail: 'Sincronizado com a SEFAZ (acervo em dia)',
          })),
        )
      }

      setSyncTotals({
        totalCompanies: result.totalCompanies || initialTrackers.length,
        processedCompanies: result.totalCompanies || initialTrackers.length,
        totalLocated: result.totalLocated,
        totalSaved: result.totalSaved,
      })
      setLiveProgress(null)
      schedulePanelAutoDismiss(10000)

      const noCertCount = finalResults.filter((r) => r.status === 'no_certificate').length
      const errorCount = finalResults.filter(
        (r) =>
          r.status === 'error' ||
          (Boolean(r.erro) && r.status !== 'throttled' && r.status !== 'no_certificate'),
      ).length
      const throttledCount =
        result.throttledCount ||
        finalResults.filter((r) => r.status === 'throttled' || r.cStat === '656').length

      const baseMetrics = `${result.totalCompanies || initialTrackers.length} CNPJ(s) verificado(s) · ${result.totalSaved} XML(s) gravado(s) no disco`

      if (noCertCount > 0 || errorCount > 0) {
        const parts = [baseMetrics]
        if (noCertCount > 0) parts.push(`${noCertCount} sem certificado e-CNPJ no cofre`)
        if (errorCount > 0) parts.push(`${errorCount} com falha de comunicação`)
        if (throttledCount > 0) parts.push(`${throttledCount} em intervalo anti-656`)
        toast.warning('Sincronização concluída com pendências', {
          id: toastId,
          description: `${parts.join(' · ')}. Confira o painel de status por CNPJ.`,
          duration: 8000,
        })
      } else if (throttledCount > 0 && result.totalSaved === 0) {
        toast.info('Sincronização concluída (proteção anti-656 ativa)', {
          id: toastId,
          description: `${baseMetrics} · ${throttledCount} CNPJ(s) aguardando janela obrigatória de 1h da SEFAZ.`,
          duration: 6500,
        })
      } else {
        toast.success(
          result.totalSaved > 0
            ? `Sincronização SEFAZ concluída: ${result.totalSaved} documento(s) salvo(s)`
            : 'Sincronização SEFAZ concluída · acervo em dia',
          {
            id: toastId,
            description: `${baseMetrics}${throttledCount > 0 ? ` · ${throttledCount} em proteção anti-656` : ''}.`,
            duration: 5500,
          },
        )
      }
    } catch (err) {
      setLiveProgress(null)
      setCnpjTrackers((prev) =>
        prev.map((it) =>
          it.state === 'consulting' || it.state === 'waiting'
            ? {
                ...it,
                state: 'error',
                statusDetail: (err as Error)?.message ?? 'Falha na comunicação mTLS',
              }
            : it,
        ),
      )
      schedulePanelAutoDismiss(10000)
      toast.error('Não foi possível concluir a consulta SEFAZ', {
        id: toastId,
        description:
          (err as Error)?.message ??
          'Verifique se o cofre está desbloqueado e se há certificados e-CNPJ válidos.',
      })
    }
  }, [applyProgressToTrackers, clients, pjClients, schedulePanelAutoDismiss, syncAllMutation])

  const handleManualSyncCompany = React.useCallback(
    async (servico: 'nfe' | 'cte' | 'mdfe' = 'nfe') => {
      if (!selectedClient) return
      if (autoDismissTimerRef.current) {
        window.clearTimeout(autoDismissTimerRef.current)
      }

      const cnpj = (selectedClient.document ?? '').replace(/\D+/g, '') || '00000000000000'
      setCnpjTrackers([
        {
          companyId: selectedClient.id,
          companyName: selectedClient.name,
          cnpj,
          state: 'consulting',
          qtdDocumentos: 0,
          qtdEventos: 0,
          statusDetail: 'Autenticando mTLS e consultando lotes NSU na SEFAZ…',
        },
      ])
      setSyncTotals({
        totalCompanies: 1,
        processedCompanies: 0,
        totalLocated: 0,
        totalSaved: 0,
      })
      setSyncPanelVisible(true)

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
          setCnpjTrackers([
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
          ])
          schedulePanelAutoDismiss(9000)
          toast.warning('SEFAZ em intervalo obrigatório (cStat 656)', {
            id: toastId,
            description:
              'A Receita Federal exige aguardar até 1 hora entre consultas ao mesmo CNPJ quando não há novos lotes. O NSU permanece salvo.',
            duration: 7500,
          })
        } else if (result?.erro) {
          setCnpjTrackers([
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
          ])
          schedulePanelAutoDismiss(9000)
          toast.error(`Falha ao consultar ${selectedClient.name}`, {
            id: toastId,
            description: result.erro,
          })
        } else {
          setCnpjTrackers([
            {
              companyId: selectedClient.id,
              companyName: selectedClient.name,
              cnpj,
              state: 'completed',
              cStat: result?.cStat ?? '137',
              qtdDocumentos: qtdDocs,
              qtdEventos: qtdEv,
            },
          ])
          setSyncTotals({
            totalCompanies: 1,
            processedCompanies: 1,
            totalLocated: qtdDocs,
            totalSaved: qtdDocs,
          })
          schedulePanelAutoDismiss(8000)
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
        setCnpjTrackers([
          {
            companyId: selectedClient.id,
            companyName: selectedClient.name,
            cnpj,
            state: isNoCert ? 'no_certificate' : 'error',
            qtdDocumentos: 0,
            qtdEventos: 0,
            statusDetail: msg,
          },
        ])
        schedulePanelAutoDismiss(9000)
        toast.error(`Não foi possível consultar ${selectedClient.name}`, {
          id: toastId,
          description: msg,
        })
      } finally {
        setLiveProgress(null)
      }
    },
    [schedulePanelAutoDismiss, selectedClient, singleSyncMutation],
  )

  const activeTab = TIPOS.find((item) => item.value === tipo) ?? TIPOS[0]
  const ActiveTabComponent = activeTab.Component

  const header = (
    <PageHeader
      eyebrow="Consulta, coleta mTLS e conferência · documentos fiscais eletrônicos"
      title="Central de notas fiscais"
      description={
        selectedClient
          ? `Escopo filtrado: ${selectedClient.name} · ${formatDocumentMasked(selectedClient.document)} · acervo DF-e`
          : 'Acervo unificado dos últimos 90 dias · todas as empresas e certificados e-CNPJ cadastrados.'
      }
      icon={<Inbox className="h-5 w-5" />}
      actions={
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {tipo !== 'nfse' ? (
            <>
              <Button
                variant="default"
                disabled={isAnySyncRunning || dfeAvailable !== true}
                onClick={handleManualSyncAll}
                title="Dispara a consulta de distribuição DF-e na SEFAZ para todos os e-CNPJ cadastrados"
                className="max-w-full"
              >
                {syncAllMutation.isPending ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4 shrink-0" />
                )}
                <span className="truncate">Consultar todos os e-CNPJ (SEFAZ)</span>
                {pjClientsCount > 0 && (
                  <Badge
                    variant="secondary"
                    className="ml-1 shrink-0 border-white/20 bg-white/15 text-[var(--pv-on-accent)]"
                  >
                    {pjClientsCount}
                  </Badge>
                )}
              </Button>

              <div
                className="flex max-w-full flex-wrap items-center gap-1.5"
                title="Notas emitidas (SAÍDA): a SEFAZ não entrega a NF-e ao emitente pela distribuição — a coleta é pelo portal SEFAZ/DT-e ou por importação dos XMLs."
              >
                <input
                  type="month"
                  value={saidaCompetencia}
                  onChange={(ev) => setSaidaCompetencia(ev.target.value)}
                  aria-label="Competência das notas emitidas"
                  className="h-9 rounded-md border border-[var(--pv-border-subtle)] bg-[var(--pv-surface)] px-2 text-sm text-[var(--pv-text)]"
                />
                <Button
                  variant="secondary"
                  disabled={saidasBusy !== null || dfeAvailable !== true}
                  onClick={handleSolicitarSaidasPortal}
                  title="Abre o DT-e/SIGET com o e-CNPJ da empresa e solicita os XMLs das NF-e emitidas na competência"
                >
                  {saidasBusy === 'solicitar' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  <span className="truncate">Solicitar emitidas no portal</span>
                </Button>
                <Button
                  variant="secondary"
                  disabled={saidasBusy !== null || dfeAvailable !== true}
                  onClick={handleBaixarSaidasPortal}
                  title="Baixa os XMLs já processados pela SEFAZ e incorpora como SAÍDA automaticamente"
                >
                  {saidasBusy === 'baixar' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  <span className="truncate">Baixar emitidas solicitadas</span>
                </Button>
                <Button
                  variant="secondary"
                  disabled={saidasBusy !== null || dfeAvailable !== true}
                  onClick={handleImportSaidas}
                  title="Importa XML/ZIP de NF-e emitidas (baixados do portal ou exportados do emissor) para a empresa selecionada"
                >
                  {saidasBusy === 'importar' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  <span className="truncate">Importar notas emitidas</span>
                </Button>
              </div>
            </>
          ) : null}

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

          {tipo !== 'nfse' ? <DfeCollectionHealthPanel companyId={clientId || null} /> : null}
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
        {/* 1. Painel Animado de Pipeline por CNPJ em Tempo Real */}
        <DfeSyncProgressPanel
          visible={syncPanelVisible || isAnySyncRunning}
          isRunning={isAnySyncRunning}
          items={cnpjTrackers}
          totalCompanies={syncTotals.totalCompanies}
          processedCompanies={syncTotals.processedCompanies}
          totalLocated={liveProgress?.locatedCount ?? syncTotals.totalLocated}
          totalSaved={liveProgress?.savedCount ?? syncTotals.totalSaved}
          currentMessage={liveProgress?.message}
          onDismiss={() => setSyncPanelVisible(false)}
        />

        {/* 2. Barra de Abas de Modelo Fiscal + Seletor de Escopo de Empresa */}
        <div className="mb-4 flex min-w-0 flex-col justify-between gap-3 border-b border-[var(--pv-border)] pb-3 sm:flex-row sm:items-center">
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
                  setSearchParams({ tipo: item.value === 'todos' ? null : item.value }, 'replace')
                }
                className={
                  tipo === item.value
                    ? 'pv-pressable rounded-full bg-[var(--pv-accent-solid)] px-4 py-2 text-xs font-semibold text-[var(--pv-on-accent)]'
                    : 'pv-pressable rounded-full px-4 py-2 text-xs font-semibold text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)]'
                }
              >
                {item.label}
                {SEM_CONTAGEM_DFE.has(item.value)
                  ? null
                  : item.modelo
                    ? countsData !== undefined && (
                        <span
                          className={`ml-1.5 rounded-full bg-black/25 px-1.5 py-0 text-[10px] font-bold tabular-nums ${
                            (countsByModelo.get(item.modelo) ?? 0) === 0 ? 'opacity-50' : ''
                          }`}
                        >
                          {countsByModelo.get(item.modelo) ?? 0}
                        </span>
                      )
                    : acervoTotalCount > 0 && (
                        <span className="ml-1.5 rounded-full bg-black/25 px-1.5 py-0 text-[10px] font-bold tabular-nums">
                          {acervoTotalCount}
                        </span>
                      )}
              </button>
            ))}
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
                allLabel="Todas as empresas (últimos 90 dias)"
                searchPlaceholder="Buscar empresa ou CNPJ…"
                hint={`${(clients ?? []).length} clientes cadastrados`}
                align="end"
              />
            </div>

            {selectedClient && (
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

            <Badge
              variant="outline"
              className="hidden shrink-0 gap-1 whitespace-nowrap sm:inline-flex"
            >
              <ShieldCheck className="h-3 w-3 shrink-0 text-[var(--pv-success)]" />
              mTLS e-CNPJ
            </Badge>
          </div>
        </div>

        {/* 3. Tabela Unificada / por Aba */}
        <ErrorBoundary>
          {tipo === 'nfse' ? (
            <AbaNfse clientId={clientId || 'all'} />
          ) : ActiveTabComponent ? (
            <ActiveTabComponent
              key={`${tipo}-${clientId || 'all'}`}
              clientId={clientId || 'all'}
              isActive
              onRequestManualSync={
                tipo === 'cte' || tipo === 'cte-os'
                  ? () => void handleManualSyncCompany('cte')
                  : tipo === 'mdfe'
                    ? () => void handleManualSyncCompany('mdfe')
                    : handleManualSyncAll
              }
              acervoTotalCount={acervoTotalCount}
            />
          ) : (
            <DfeDocumentsTable
              key={`todos-${clientId || 'all'}`}
              companyId={clientId || 'all'}
              modelo={undefined}
              enabled
              onRequestManualSync={handleManualSyncAll}
              acervoTotalCount={acervoTotalCount}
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
