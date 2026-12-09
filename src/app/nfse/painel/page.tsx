'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  ArrowLeft,
  Building2,
  Download,
  FileText,
  History,
  Import,
  Pencil,
  Plus,
  RefreshCw,
  Receipt,
  Trash2,
  Users,
} from 'lucide-react'
import { useClient } from '@/lib/queries'
import {
  useNfseColetas,
  useNfseColetasBuscar,
  useNfseColetasImport,
  useNfseColetasRemove,
  useNfseDashboard,
  useNfseNotes,
  useNfseProfileDelete,
  useNfseProfiles,
  useNfseTomadores,
} from '@/lib/nfse-queries'
import { nfseApi } from '@/lib/nfse-api'
import { filesApi } from '@/lib/files-api'
import { errorMessage } from '@/lib/api'
import { setSearchParams, useIsEmitter, useSearchParam } from '@/lib/hooks'
import { formatDocumentMasked, initials } from '@/lib/utils'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ScreenSkeleton, StatCard } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import { NfseStateBadge } from '@/components/nfse/nfse-state-badge'
import { TomadorFormDialog } from '@/components/nfse/tomador-form-dialog'
import {
  ProfileFormDialog,
  type ProfileEditTarget,
  type ProfileVersionLike,
} from '@/components/nfse/profile-form-dialog'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { NfseTaxSettingsPanel } from '@/components/nfse/tax-settings-panel'

interface NoteRow {
  id: string
  dpsId: string
  chaveAcesso: string | null
  competencia: string | null
  situacao: string | null
  protocolo: string | null
  createdAt: string
}

interface ColetaRow {
  id: string
  chaveAcesso: string
  numero: string | null
  competencia: string | null
  emitenteNome: string | null
  emitenteDocumento: string | null
  valorCentavos: number | null
  situacao: string
  origem: string
  xmlRelativePath: string | null
  pdfRelativePath: string | null
  direcao?: 'entrada' | 'saida' | 'indefinida'
  pdfOrigem?: 'oficial' | 'auxiliar' | null
  createdAt: string
}

interface ProfileRow {
  id: string
  name: string
  slug: string
}

interface ProfileVersionRow extends ProfileVersionLike {
  version?: number
  validFrom?: string | null
  validTo?: string | null
  payloadJson?: Record<string, unknown> | null
}

interface TomadorRow {
  id: string
  name: string
  document: string
  email: string | null
}

interface DashboardData {
  resumo: {
    totalNotas: number
    emitidasMes: number
    totalMes: number
    pendentes: number
    falhas: number
    coletas: number
  }
  notas: NoteRow[]
  coletas: ColetaRow[]
}

const TABS = [
  { id: 'overview', label: 'Visão geral' },
  { id: 'notas', label: 'Saídas (emitidas)' },
  { id: 'coletas', label: 'Central de notas' },
  { id: 'perfis', label: 'Perfis de serviço' },
  { id: 'tomadores', label: 'Tomadores' },
  { id: 'relatorios', label: 'Relatórios' },
  { id: 'configuracoes', label: 'Alíquotas e regime' },
] as const

type TabId = (typeof TABS)[number]['id']

export default function NfseEmpresaDashboardPage() {
  const clientId = useSearchParam('clientId') ?? ''
  const emitter = useIsEmitter()
  const viewParam = useSearchParam('view')
  const tab: TabId = React.useMemo(() => {
    if (viewParam && TABS.some((item) => item.id === viewParam)) {
      return viewParam as TabId
    }
    return 'overview'
  }, [viewParam])
  const { data: client, isLoading: clientLoading } = useClient(clientId || null)
  // Queries por aba: cada consulta só roda quando a aba ativa (ou o
  // cabeçalho de resumo, sempre visível no portal e só na visão geral do
  // emissor) realmente exibe o dado. Os hooks já desabilitam com clientId nulo.
  const headerVisible = !emitter || tab === 'overview'
  const {
    data: dashboard,
    isLoading: dashLoading,
    error,
  } = useNfseDashboard(
    headerVisible || tab === 'notas' || tab === 'coletas' ? clientId || null : null,
  )
  const { data: notes } = useNfseNotes(tab === 'notas' ? clientId || null : null)
  const { data: coletas } = useNfseColetas(
    headerVisible || tab === 'coletas' ? clientId || null : null,
  )
  const { data: profiles } = useNfseProfiles(tab === 'perfis' ? clientId || null : null)
  const { data: tomadores } = useNfseTomadores(tab === 'tomadores' ? clientId || null : null)
  const importar = useNfseColetasImport()
  const buscarTomadas = useNfseColetasBuscar()
  const removerColeta = useNfseColetasRemove()
  const [buscando, setBuscando] = React.useState(false)
  const [nsuBusca, setNsuBusca] = React.useState('0')
  // Cursor da última coleta (retorno aditivo do serviço): a próxima coleta
  // retoma de `nsuFinal` no servidor — o campo manual só vale na 1ª coleta.
  const [ultimaColetaNsu, setUltimaColetaNsu] = React.useState<{
    nsuInicial: number
    nsuFinal: number
    hasMore: boolean
  } | null>(null)
  const [coletaFiltro, setColetaFiltro] = React.useState<'todas' | 'entrada' | 'saida'>('todas')
  const [previewColeta, setPreviewColeta] = React.useState<ColetaRow | null>(null)
  const [previewData, setPreviewData] = React.useState<{
    mime: string
    bytesBase64: string
    truncated: boolean
    name: string
  } | null>(null)
  const emitterQuery = emitter ? '&emitter=1' : ''
  const selectTab = React.useCallback((nextTab: TabId) => {
    setSearchParams({ view: nextTab, subview: null }, 'replace')
  }, [])
  const [tomadorDialogOpen, setTomadorDialogOpen] = React.useState(false)
  const [profileDialogOpen, setProfileDialogOpen] = React.useState(false)
  const [editingProfile, setEditingProfile] = React.useState<ProfileEditTarget | null>(null)
  const [editingVersion, setEditingVersion] = React.useState<ProfileVersionLike | null>(null)
  const [versionsProfile, setVersionsProfile] = React.useState<ProfileRow | null>(null)
  const [versions, setVersions] = React.useState<ProfileVersionRow[]>([])
  const [versionsLoading, setVersionsLoading] = React.useState(false)
  const [deletingProfile, setDeletingProfile] = React.useState<ProfileRow | null>(null)
  const [deleting, setDeleting] = React.useState(false)
  const deleteProfile = useNfseProfileDelete()

  const data = dashboard as DashboardData | undefined
  const resumo = data?.resumo
  const notaRows = (notes ?? data?.notas ?? []) as NoteRow[]
  const todasColetas = (coletas ?? data?.coletas ?? []) as ColetaRow[]
  const coletaRows = todasColetas.filter((c) => {
    if (coletaFiltro === 'todas') return true
    // Direção nula/ausente é "indefinida" — nunca tratada como entrada.
    const direcao = c.direcao ?? 'indefinida'
    return direcao === coletaFiltro
  })
  const coletasEntrada = todasColetas.filter(
    (c) => (c.direcao ?? 'indefinida') === 'entrada',
  ).length
  const coletasSaida = todasColetas.filter((c) => c.direcao === 'saida').length
  const coletasIndefinidas = todasColetas.filter(
    (c) => !c.direcao || c.direcao === 'indefinida',
  ).length
  const profileRows = (profiles ?? []) as ProfileRow[]
  const tomadorRows = (tomadores ?? []) as TomadorRow[]

  const fetchProfileVersions = async (profileId: string): Promise<ProfileVersionRow[]> => {
    const result = await nfseApi().profiles.versions(profileId)
    return Array.isArray(result) ? (result as ProfileVersionRow[]) : []
  }

  const openNewProfile = () => {
    setEditingProfile(null)
    setEditingVersion(null)
    setProfileDialogOpen(true)
  }

  const openEditProfile = async (profile: ProfileRow) => {
    try {
      const list = await fetchProfileVersions(profile.id)
      setEditingProfile({ id: profile.id, name: profile.name, slug: profile.slug })
      setEditingVersion(list[0] ?? null)
      setProfileDialogOpen(true)
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  const openVersions = async (profile: ProfileRow) => {
    setVersionsProfile(profile)
    setVersions([])
    setVersionsLoading(true)
    try {
      setVersions(await fetchProfileVersions(profile.id))
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setVersionsLoading(false)
    }
  }

  const removeProfile = async () => {
    if (!deletingProfile) return
    setDeleting(true)
    try {
      await deleteProfile.mutateAsync(deletingProfile.id)
      toast.success('Perfil de serviço removido.')
      setDeletingProfile(null)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setDeleting(false)
    }
  }

  const importarColeta = async () => {
    try {
      const result = await importar.mutateAsync(clientId)
      if ((result as { canceled?: boolean })?.canceled) return
      toast.success(
        'Documento fiscal importado e arquivado na central de notas (Entradas/Saídas conforme classificação, com PDF+XML quando possível).',
      )
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  /** Busca automatizada de tomadas na SEFIN (Entradas, via API). */
  const buscarNaSefin = async () => {
    if (!clientId || buscando) return
    setBuscando(true)
    try {
      const competencia = new Date().toISOString().slice(0, 7)
      const nsu = /^\d{1,18}$/.test(nsuBusca.trim()) ? Number(nsuBusca.trim()) : 0
      const result = (await buscarTomadas.mutateAsync({ clientId, competencia, nsu })) as {
        encontradas: number
        novas: number
        atualizadas: number
        simulado: boolean
        certificateLabel?: string | null
        ambiente?: string
        direcoes?: { entrada: number; saida: number; indefinida: number }
        // Retorno aditivo do cursor persistido (v37): o NSU manual acima só
        // vale na 1ª coleta; havendo cursor, `nsuInicial` é o cursor salvo.
        nsuInicial?: number
        nsuFinal?: number
        hasMore?: boolean
        ignoradosSemXml?: number
        direcaoContagens?: { entrada: number; saida: number; indefinida: number }
      }
      if (typeof result.nsuFinal === 'number') {
        setUltimaColetaNsu({
          nsuInicial: result.nsuInicial ?? nsu,
          nsuFinal: result.nsuFinal,
          hasMore: result.hasMore === true,
        })
      }
      const cursorTexto =
        typeof result.nsuFinal === 'number'
          ? ` Cursor ADN até o NSU ${result.nsuFinal} (próxima coleta retoma daí)${
              result.hasMore ? ' — há mais no ADN: busque novamente para continuar.' : '.'
            }`
          : ''
      const ignoradosTexto = result.ignoradosSemXml
        ? ` ${result.ignoradosSemXml} item(ns) sem XML foram ignorados (cursor avançou por eles).`
        : ''
      if (result.simulado) {
        toast.warning(
          'Nenhuma nota foi consultada no governo: o gateway está em modo simulado. Confira em Integração e flags se o transporte real está ligado e se há certificado A1 com PFX vinculado à empresa.',
        )
      } else if (result.encontradas === 0) {
        toast.info(
          `ADN (${result.ambiente ?? 'produção'}): nenhuma nota tomada a partir do NSU ${result.nsuInicial ?? nsu}${
            result.certificateLabel ? ` — certificado: ${result.certificateLabel}` : ''
          }.${cursorTexto}${ignoradosTexto}`,
        )
      } else {
        const d = result.direcaoContagens ?? result.direcoes
        toast.success(
          `ADN (${result.ambiente ?? 'produção'}): ${result.encontradas} nota(s) — ${d?.entrada ?? 0} entrada(s), ${d?.saida ?? 0} saída(s)${
            d?.indefinida ? `, ${d.indefinida} indefinida(s)` : ''
          }. ${result.novas} nova(s), ${result.atualizadas} atualizada(s). Arquivadas conforme a direção (Entradas/Saídas).${cursorTexto}${ignoradosTexto}`,
        )
      }
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setBuscando(false)
    }
  }

  const baixarRelativo = async (relativePath: string | null, rotulo: string) => {
    if (!relativePath) {
      toast.info(`${rotulo} ainda não disponível para esta nota.`)
      return
    }
    try {
      const explorer = filesApi().explorer
      if (!explorer) throw new Error('Módulo de arquivos indisponível nesta janela.')
      const result = await explorer.download({ relativePath })
      const bytes = Uint8Array.from(atob(result.bytesBase64), (ch) => ch.charCodeAt(0))
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: result.mime })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = result.name
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  /** Visualização interna (auditada) do PDF/XML da nota coletada. */
  const visualizarColeta = async (coleta: ColetaRow, formato: 'pdf' | 'xml') => {
    if (formato === 'pdf') {
      // PDFs auxiliares antigos (versão "em branco") são regenerados com o
      // renderer atual (NT 008). PDFs oficiais do ADN são exibidos como estão.
      const precisaRegenerar = !coleta.pdfRelativePath || coleta.pdfOrigem !== 'oficial'
      if (precisaRegenerar) {
        try {
          const result = await nfseApi().coletas.regenerarPdf(coleta.id)
          setPreviewColeta(coleta)
          setPreviewData({
            mime: result.mime,
            bytesBase64: result.bytesBase64,
            truncated: false,
            name: result.name,
          })
          coleta.pdfRelativePath = result.relativePath
          coleta.pdfOrigem = 'auxiliar'
          return
        } catch (caught) {
          toast.error(errorMessage(caught))
          return
        }
      }
      const relativePath = coleta.pdfRelativePath
      if (!relativePath) {
        toast.info('PDF ainda não disponível para esta nota.')
        return
      }
      try {
        const explorer = filesApi().explorer
        if (!explorer) throw new Error('Módulo de arquivos indisponível nesta janela.')
        const result = await explorer.read({ relativePath })
        setPreviewColeta(coleta)
        setPreviewData({
          mime: result.mime,
          bytesBase64: result.bytesBase64,
          truncated: result.truncated,
          name: result.name,
        })
      } catch (caught) {
        toast.error(errorMessage(caught))
      }
      return
    }
    const relativePath = coleta.xmlRelativePath
    if (!relativePath) {
      toast.info('XML ainda não disponível para esta nota.')
      return
    }
    try {
      const explorer = filesApi().explorer
      if (!explorer) throw new Error('Módulo de arquivos indisponível nesta janela.')
      const result = await explorer.read({ relativePath })
      setPreviewColeta(coleta)
      setPreviewData({
        mime: result.mime,
        bytesBase64: result.bytesBase64,
        truncated: result.truncated,
        name: result.name,
      })
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  const previewUrl = React.useMemo(() => {
    if (!previewData) return null
    const bytes = Uint8Array.from(atob(previewData.bytesBase64), (c) => c.charCodeAt(0))
    return URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: previewData.mime }))
  }, [previewData])
  React.useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    },
    [previewUrl],
  )

  /** Baixa PDF/XML de uma nota EMITIDA (Saídas) via `nfse:notes:documents`. */
  const baixarNotaEmitida = async (noteId: string, formato: 'xml' | 'pdf') => {
    try {
      const docs = (await nfseApi().notes.documents(noteId)) as Array<{
        kind: string
        relativePath: string
      }>
      const doc = docs.find((d) => d.kind === formato)
      if (!doc) {
        toast.info(`${formato.toUpperCase()} ainda não arquivado para esta nota.`)
        return
      }
      await baixarRelativo(doc.relativePath, formato.toUpperCase())
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  const removerTomada = async (id: string) => {
    try {
      await removerColeta.mutateAsync(id)
      toast.success('Nota tomada removida do índice (arquivos canônicos preservados).')
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  if (!clientId) {
    const empty = (
      <EmptyState
        icon={<Building2 className="h-6 w-6" />}
        title="Empresa não informada"
        description="Volte para a lista de empresas emissoras."
        action={
          <Link href="/nfse">
            <Button>Voltar</Button>
          </Link>
        }
      />
    )
    if (emitter) {
      return (
        <EmitterPageFrame clientId="" active="overview">
          {empty}
        </EmitterPageFrame>
      )
    }
    return <AppShell>{empty}</AppShell>
  }

  if (clientLoading || dashLoading) {
    const skeleton = (
      <>
        <PageHeader title="Painel da empresa" icon={<Receipt className="h-5 w-5" />} />
        <ScreenSkeleton variant="table" />
      </>
    )
    if (emitter) {
      return (
        <EmitterPageFrame clientId={clientId} active={tab} isLoading>
          {skeleton}
        </EmitterPageFrame>
      )
    }
    return <AppShell>{skeleton}</AppShell>
  }

  const content = (
    <>
      {!emitter ? (
        <PageHeader
          eyebrow="Módulo NFS-e · Empresa emissora"
          title={client?.name ?? 'Painel da empresa'}
          description={
            client
              ? `${formatDocumentMasked(client.document)} · emissão nacional habilitada`
              : 'Painel de emissão, notas e coletas.'
          }
          icon={<Receipt className="h-5 w-5" />}
          actions={
            <>
              <Link href="/nfse">
                <Button variant="secondary">
                  <ArrowLeft className="h-4 w-4" />
                  Empresas
                </Button>
              </Link>
              <Link href={`/nfse/emitir?clientId=${encodeURIComponent(clientId)}${emitterQuery}`}>
                <Button>
                  <Plus className="h-4 w-4" />
                  Nova emissão
                </Button>
              </Link>
            </>
          }
        />
      ) : null}

      {error ? (
        <Alert variant="danger">Não foi possível carregar o painel: {errorMessage(error)}</Alert>
      ) : null}

      {!emitter || tab === 'overview' ? (
        <>
          <div className="mb-5 flex flex-wrap items-center gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3">
            <label className="flex items-center gap-2 text-xs text-[var(--pv-muted)]">
              NSU inicial (só 1ª coleta)
              <Input
                aria-label="NSU inicial (só 1ª coleta) (ADN)"
                value={nsuBusca}
                onChange={(e) => setNsuBusca(e.target.value.replace(/\D/g, '').slice(0, 18))}
                inputMode="numeric"
                className="h-9 w-28"
              />
            </label>
            {ultimaColetaNsu ? (
              <span className="text-xs text-[var(--pv-muted)]" role="status">
                Cursor ADN: última coleta do NSU {ultimaColetaNsu.nsuInicial} até o{' '}
                {ultimaColetaNsu.nsuFinal}
                {ultimaColetaNsu.hasMore
                  ? ' — há mais no ADN, busque novamente para continuar.'
                  : ' — a próxima coleta retoma daí.'}
              </span>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void buscarNaSefin()}
              disabled={buscando || buscarTomadas.isPending}
            >
              <RefreshCw className="h-4 w-4" />
              {buscando || buscarTomadas.isPending ? 'Buscando no ADN…' : 'Buscar tomadas no ADN'}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void importarColeta()}>
              <Import className="h-4 w-4" />
              Importar nota tomada (Entradas)
            </Button>
            <Link href={`/nfse/exportar?clientId=${encodeURIComponent(clientId)}${emitterQuery}`}>
              <Button variant="secondary" size="sm">
                <Download className="h-4 w-4" />
                Exportar lote
              </Button>
            </Link>
            <Button variant="ghost" size="sm" onClick={() => selectTab('tomadores')}>
              <Users className="h-4 w-4" />
              Tomadores
            </Button>
            <Badge variant="success" className="ml-auto">
              {client?.nfseEmissionEnabled ? 'Emissor nacional ativo' : 'Habilitação pendente'}
            </Badge>
          </div>

          <div className="pv-stagger mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Saídas emitidas no mês" value={resumo?.emitidasMes ?? 0} />
            <StatCard
              label="Total emitido no mês"
              value={new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
                resumo?.totalMes ?? 0,
              )}
            />
            <StatCard label="Pendentes" value={resumo?.pendentes ?? 0} />
            <StatCard label="Falhas" value={resumo?.falhas ?? 0} />
            <StatCard
              label="Central de notas"
              value={todasColetas.length || resumo?.coletas || 0}
              hint={`${coletasEntrada} entrada(s) · ${coletasSaida} saída(s)${
                coletasIndefinidas ? ` · ${coletasIndefinidas} indefinida(s)` : ''
              }`}
            />
          </div>
        </>
      ) : null}

      {!emitter ? (
        <div
          role="tablist"
          aria-label="Seções do painel"
          className="mb-4 flex flex-wrap gap-1.5 border-b border-[var(--pv-border)] pb-2"
        >
          {TABS.map((item) => (
            <button
              key={item.id}
              role="tab"
              type="button"
              aria-selected={tab === item.id}
              onClick={() => selectTab(item.id)}
              className={
                tab === item.id
                  ? 'pv-pressable rounded-full bg-[var(--pv-accent-solid)] px-4 py-2 text-xs font-semibold text-[var(--pv-on-accent)]'
                  : 'pv-pressable rounded-full px-4 py-2 text-xs font-semibold text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)]'
              }
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      {tab === 'overview' ? (
        <div key={`overview-${clientId}`} className="pv-anim-slide-up grid gap-4 lg:grid-cols-2">
          <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5">
            <h3 className="text-sm font-semibold">Emitir agora</h3>
            <p className="mt-1 text-xs text-[var(--pv-muted)]">
              {resumo?.pendentes
                ? `${resumo.pendentes} nota(s) aguardando processamento.`
                : 'Nenhuma pendência. Emita a próxima NFS-e com os tributos calculados.'}
            </p>
            <Link href={`/nfse/emitir?clientId=${encodeURIComponent(clientId)}${emitterQuery}`}>
              <Button className="mt-4">
                <Plus className="h-4 w-4" />
                Nova emissão
              </Button>
            </Link>
          </div>
          <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5">
            <h3 className="text-sm font-semibold">IBS / CBS em destaque</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--pv-muted)]">
              A base do IBS/CBS exclui o ISS (LC 214/2025, art. 12 §2º, V). O painel de emissão
              mostra base, CST/cClassTrib e valores estimados antes de enviar.
            </p>
            <div className="mt-3 flex gap-2">
              <Badge variant="outline">CST {'000 · 200 · 410'}</Badge>
              <Badge variant="outline">Base sem ISS</Badge>
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'notas' ? (
        notaRows.length === 0 ? (
          <EmptyState
            icon={<Receipt className="h-6 w-6" />}
            title="Nenhuma saída emitida"
            description="As notas autorizadas (Saídas) aparecem aqui com PDF e XML arquivados em DEPARTAMENTOS/FISCAL/NFS-e/Saidas."
            action={
              <Link href={`/nfse/emitir?clientId=${encodeURIComponent(clientId)}${emitterQuery}`}>
                <Button>Nova emissão</Button>
              </Link>
            }
          />
        ) : (
          <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)]">
            <p className="border-b border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
              Saídas · prestadas pelo emissor · PDF + XML no acervo
            </p>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--pv-border)] text-left text-xs text-[var(--pv-muted)]">
                  <th className="px-4 py-3 font-medium">DPS</th>
                  <th className="px-4 py-3 font-medium">Chave</th>
                  <th className="px-4 py-3 font-medium">Competência</th>
                  <th className="px-4 py-3 font-medium">Situação</th>
                  <th className="px-4 py-3 text-right font-medium">Ações</th>
                </tr>
              </thead>
              <tbody>
                {notaRows.map((note) => (
                  <tr
                    key={note.id}
                    className="pv-row-hover border-b border-[var(--pv-border)]/60 last:border-0"
                  >
                    <td className="px-4 py-3 font-mono text-xs">{note.dpsId}</td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {note.chaveAcesso ? `${note.chaveAcesso.slice(0, 8)}…` : '—'}
                    </td>
                    <td className="px-4 py-3">{note.competencia ?? '—'}</td>
                    <td className="px-4 py-3">
                      <NfseStateBadge state={note.situacao ?? 'rascunho'} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void baixarNotaEmitida(note.id, 'xml')}
                          title="Baixar XML fiscal (Saídas)"
                        >
                          XML
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void baixarNotaEmitida(note.id, 'pdf')}
                          title="Baixar DANFSe (Saídas)"
                        >
                          PDF
                        </Button>
                        <Link
                          href={`/nfse/nota-detalhe?clientId=${encodeURIComponent(clientId)}&id=${encodeURIComponent(note.id)}${emitterQuery}&subview=nota-detalhe`}
                        >
                          <Button variant="ghost" size="sm">
                            Detalhes
                          </Button>
                        </Link>
                        <Link
                          href={`/nfse/reemitir?id=${encodeURIComponent(note.id)}&clientId=${encodeURIComponent(clientId)}${emitterQuery}`}
                        >
                          <Button variant="ghost" size="sm">
                            <RefreshCw className="h-4 w-4" />
                            Reemitir
                          </Button>
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      {tab === 'coletas' ? (
        coletaRows.length === 0 ? (
          <EmptyState
            icon={<FileText className="h-6 w-6" />}
            title={
              todasColetas.length === 0
                ? 'Nenhuma nota na central'
                : coletaFiltro === 'entrada'
                  ? 'Nenhuma nota de entrada neste filtro'
                  : 'Nenhuma nota de saída neste filtro'
            }
            description="Busque documentos fiscais no ADN Contribuintes por NSU (API oficial) ou importe XML/PDF. Cada nota é classificada como entrada ou saída e o par PDF+XML é arquivado em DEPARTAMENTOS/FISCAL/NFS-e/{Entradas|Saidas}."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button onClick={() => void buscarNaSefin()}>
                  <RefreshCw className="h-4 w-4" />
                  Buscar no ADN
                </Button>
                <Button variant="secondary" onClick={() => void importarColeta()}>
                  <Import className="h-4 w-4" />
                  Importar arquivo
                </Button>
              </div>
            }
          />
        ) : (
          <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)]">
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-4 py-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
                Central de notas · documentos fiscais coletados (ADN/importação) · PDF + XML no
                acervo
              </p>
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    ['todas', `Todas (${todasColetas.length})`],
                    ['entrada', `Entradas (${coletasEntrada})`],
                    ['saida', `Saídas (${coletasSaida})`],
                  ] as const
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={coletaFiltro === value ? 'default' : 'secondary'}
                    onClick={() => setColetaFiltro(value)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-xs text-[var(--pv-muted)]">
                  NSU inicial (só 1ª coleta)
                  <Input
                    aria-label="NSU inicial (só 1ª coleta) (ADN)"
                    value={nsuBusca}
                    onChange={(e) => setNsuBusca(e.target.value.replace(/\D/g, '').slice(0, 18))}
                    inputMode="numeric"
                    className="h-9 w-28"
                  />
                </label>
                <Button variant="secondary" size="sm" onClick={() => void buscarNaSefin()}>
                  <RefreshCw className="h-4 w-4" />
                  Buscar no ADN
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void importarColeta()}>
                  <Import className="h-4 w-4" />
                  Importar
                </Button>
              </div>
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--pv-border)] text-left text-xs text-[var(--pv-muted)]">
                  <th className="px-4 py-3 font-medium">Número</th>
                  <th className="px-4 py-3 font-medium">Emitente</th>
                  <th className="px-4 py-3 font-medium">Competência</th>
                  <th className="px-4 py-3 font-medium">Direção</th>
                  <th className="px-4 py-3 font-medium">Situação</th>
                  <th className="px-4 py-3 font-medium">Origem</th>
                  <th className="px-4 py-3 font-medium">Chave</th>
                  <th className="px-4 py-3 text-right font-medium">Visualizar / PDF / XML</th>
                </tr>
              </thead>
              <tbody>
                {coletaRows.map((coleta) => (
                  <tr key={coleta.id} className="border-b border-[var(--pv-border)]/60">
                    <td className="px-4 py-3 font-mono text-xs">{coleta.numero ?? '—'}</td>
                    <td className="px-4 py-3">{coleta.emitenteNome ?? '—'}</td>
                    <td className="px-4 py-3">{coleta.competencia ?? '—'}</td>
                    <td className="px-4 py-3">
                      <Badge
                        variant={
                          coleta.direcao === 'saida'
                            ? 'warning'
                            : !coleta.direcao || coleta.direcao === 'indefinida'
                              ? 'secondary'
                              : 'success'
                        }
                        title="Classificação pela participação da empresa no documento fiscal"
                      >
                        {coleta.direcao === 'saida'
                          ? 'Saída (emitida)'
                          : !coleta.direcao || coleta.direcao === 'indefinida'
                            ? 'Indefinida'
                            : 'Entrada (tomada)'}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <NfseStateBadge state={coleta.situacao} />
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="outline">
                        {coleta.origem === 'api' ? 'SEFIN (API)' : 'Importado'}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {coleta.chaveAcesso.slice(0, 10)}…
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!coleta.pdfRelativePath && !coleta.xmlRelativePath}
                          onClick={() =>
                            void visualizarColeta(coleta, coleta.pdfRelativePath ? 'pdf' : 'xml')
                          }
                          title="Visualizar DANFSe/XML dentro do sistema"
                        >
                          Visualizar
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!coleta.xmlRelativePath}
                          onClick={() => void baixarRelativo(coleta.xmlRelativePath, 'XML')}
                          title={
                            coleta.xmlRelativePath
                              ? `Baixar XML: ${coleta.xmlRelativePath}`
                              : 'XML ainda não arquivado'
                          }
                        >
                          XML
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!coleta.pdfRelativePath}
                          onClick={() => void baixarRelativo(coleta.pdfRelativePath, 'PDF')}
                          title={
                            coleta.pdfRelativePath
                              ? `Baixar PDF ${coleta.pdfOrigem === 'oficial' ? '(padrão nacional ADN)' : '(auxiliar local)'}: ${coleta.pdfRelativePath}`
                              : 'PDF ainda não arquivado'
                          }
                        >
                          PDF
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void removerTomada(coleta.id)}
                          title="Remover do índice (arquivos canônicos preservados)"
                        >
                          Remover
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      {tab === 'perfis' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">Perfis de serviço desta empresa</h3>
              <p className="text-xs text-[var(--pv-muted)]">
                Dados obrigatórios e tributações usados na emissão. Edite ou remova cada perfil.
              </p>
            </div>
            <Button onClick={openNewProfile} disabled={!clientId}>
              <Plus className="h-4 w-4" />
              Novo perfil
            </Button>
          </div>
          {profileRows.length === 0 ? (
            <EmptyState
              icon={<FileText className="h-6 w-6" />}
              title="Nenhum perfil cadastrado"
              description="Crie um perfil com cTribNac, cTribMun, NBS, cIndOp, CST/cClassTrib e alíquota."
              action={<Button onClick={openNewProfile}>Novo perfil</Button>}
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {profileRows.map((profile) => (
                <div
                  key={profile.id}
                  className="flex flex-col rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 transition-colors hover:border-[var(--pv-accent-soft-border)]"
                >
                  <button
                    type="button"
                    onClick={() => void openEditProfile(profile)}
                    className="min-w-0 text-left"
                    title="Editar perfil"
                  >
                    <span className="block truncate text-sm font-semibold hover:text-[var(--pv-accent)]">
                      {profile.name}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[11px] text-[var(--pv-muted)]">
                      {profile.slug}
                    </span>
                  </button>
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-[var(--pv-border-subtle)] pt-3">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void openEditProfile(profile)}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Editar
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void openVersions(profile)}>
                      <History className="h-3.5 w-3.5" aria-hidden="true" />
                      Versões
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-[var(--pv-danger)]"
                      onClick={() => setDeletingProfile(profile)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Excluir
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {tab === 'tomadores' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold">Tomadores desta empresa</h3>
              <p className="text-xs text-[var(--pv-muted)]">
                Clientes do prestador que recebem as NFS-e emitidas.
              </p>
            </div>
            <Button onClick={() => setTomadorDialogOpen(true)} disabled={!clientId}>
              <Plus className="h-4 w-4" />
              Novo tomador
            </Button>
          </div>
          {tomadorRows.length === 0 ? (
            <EmptyState
              icon={<Users className="h-6 w-6" />}
              title="Nenhum tomador cadastrado"
              description="Cadastre o cliente do prestador para emitir a NFS-e."
              action={<Button onClick={() => setTomadorDialogOpen(true)}>Novo tomador</Button>}
            />
          ) : (
            <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)]">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--pv-border)] text-left text-xs text-[var(--pv-muted)]">
                    <th className="px-4 py-3 font-medium">Nome</th>
                    <th className="px-4 py-3 font-medium">Documento</th>
                    <th className="px-4 py-3 font-medium">E-mail</th>
                  </tr>
                </thead>
                <tbody>
                  {tomadorRows.map((tomador) => (
                    <tr key={tomador.id} className="border-b border-[var(--pv-border)]/60">
                      <td className="px-4 py-3">{tomador.name}</td>
                      <td className="px-4 py-3 font-mono text-xs">
                        {formatDocumentMasked(tomador.document)}
                      </td>
                      <td className="px-4 py-3">{tomador.email ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {tab === 'relatorios' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5">
            <h3 className="text-sm font-semibold">Exportação em lote</h3>
            <p className="mt-1 text-xs text-[var(--pv-muted)]">
              Gere ZIP por competência com PDF, XML e manifest.
            </p>
            <Link href={`/nfse/exportar?clientId=${encodeURIComponent(clientId)}${emitterQuery}`}>
              <Button variant="secondary" className="mt-4">
                <Download className="h-4 w-4" />
                Exportar
              </Button>
            </Link>
          </div>
          <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5">
            <h3 className="text-sm font-semibold">Fila e status</h3>
            <p className="mt-1 text-xs text-[var(--pv-muted)]">
              Acompanhe jobs, tentativas e consultas de status em tempo real.
            </p>
            <Link href={`/nfse/fila?clientId=${encodeURIComponent(clientId)}${emitterQuery}`}>
              <Button variant="secondary" className="mt-4">
                Abrir fila
              </Button>
            </Link>
          </div>
        </div>
      ) : null}

      {tab === 'configuracoes' ? (
        <NfseTaxSettingsPanel clientId={clientId} clientName={client?.name} />
      ) : null}

      <div className="mt-6 flex items-center gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--pv-accent-solid)] text-xs font-bold text-[var(--pv-on-accent)]">
          {initials(client?.name ?? 'NF')}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{client?.name}</div>
          <div className="truncate text-xs text-[var(--pv-muted)]">
            {client ? formatDocumentMasked(client.document) : ''} · Saídas em
            DEPARTAMENTOS/FISCAL/NFS-e/Saidas · Entradas em DEPARTAMENTOS/FISCAL/NFS-e/Entradas
            (central de notas)
          </div>
        </div>
        <NfseStateBadge state="emitida" label="Acervo canônico" />
      </div>

      <TomadorFormDialog
        open={tomadorDialogOpen}
        onOpenChange={setTomadorDialogOpen}
        clientId={clientId}
      />
      <ProfileFormDialog
        open={profileDialogOpen}
        onOpenChange={(open) => {
          setProfileDialogOpen(open)
          if (!open) {
            setEditingProfile(null)
            setEditingVersion(null)
          }
        }}
        clientId={clientId}
        clientName={client?.name}
        profile={editingProfile}
        version={editingVersion}
      />

      <Dialog
        open={Boolean(versionsProfile)}
        onOpenChange={(open) => {
          if (!open) setVersionsProfile(null)
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History className="h-4 w-4" aria-hidden="true" />
              Versões de {versionsProfile?.name ?? 'perfil'}
            </DialogTitle>
            <DialogDescription>
              Histórico de parametrizações. A versão vigente para a competência é usada na emissão.
            </DialogDescription>
          </DialogHeader>
          {versionsLoading ? (
            <p className="text-sm text-[var(--pv-muted)]">Carregando versões…</p>
          ) : versions.length === 0 ? (
            <p className="text-sm text-[var(--pv-muted)]">Nenhuma versão registrada.</p>
          ) : (
            <ul className="pv-scroll max-h-[50vh] space-y-2 overflow-y-auto">
              {versions.map((version) => {
                const payload = (version.payloadJson ?? {}) as Record<string, unknown>
                const retencoes = (payload.retencoes ?? {}) as Record<string, unknown>
                const linhas: Array<[string, unknown]> = [
                  ['cTribNac', payload.cTribNac],
                  ['NBS', payload.nbs],
                  ['CST', payload.cst],
                  ['cClassTrib', payload.cClassTrib],
                  ['ISS (%)', payload.aliquotaIss],
                  ['PIS (%)', retencoes.pisAliq],
                  ['COFINS (%)', retencoes.cofinsAliq],
                ]
                return (
                  <li
                    key={version.id ?? String(version.version)}
                    className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">Versão {version.version ?? '—'}</span>
                      <Badge variant="outline">
                        {String(version.validFrom ?? '').slice(0, 7) || '—'}
                        {version.validTo ? ` → ${String(version.validTo).slice(0, 7)}` : ' → atual'}
                      </Badge>
                    </div>
                    <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                      {linhas.map(([label, value]) => (
                        <div key={label} className="flex min-w-0 justify-between gap-2">
                          <dt className="shrink-0 text-[var(--pv-muted)]">{label}</dt>
                          <dd className="truncate font-mono">{value ? String(value) : '—'}</dd>
                        </div>
                      ))}
                    </dl>
                  </li>
                )
              })}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deletingProfile)}
        onOpenChange={(open) => {
          if (!open) setDeletingProfile(null)
        }}
        title="Excluir perfil de serviço?"
        description={
          <>
            O perfil <strong>{deletingProfile?.name}</strong> e todo o seu histórico de versões
            serão removidos. Esta ação não pode ser desfeita.
          </>
        }
        confirmLabel="Excluir perfil"
        busy={deleting}
        onConfirm={() => void removeProfile()}
      />

      <Dialog
        open={previewColeta !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewColeta(null)
            setPreviewData(null)
          }
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-4xl">
          <DialogHeader>
            <DialogTitle className="truncate">
              {previewColeta?.numero ?? 'Nota'} ·{' '}
              {previewColeta?.direcao === 'saida'
                ? 'Saída (emitida)'
                : previewColeta?.direcao === 'entrada'
                  ? 'Entrada (tomada)'
                  : 'Indefinida'}
            </DialogTitle>
            <DialogDescription>
              Visualização interna — o arquivo permanece no acervo canônico.
              {previewData?.truncated ? ' Prévia limitada aos primeiros 10 MB.' : ''}
              {previewColeta?.pdfOrigem === 'oficial' && previewData?.mime.includes('pdf')
                ? ' DANFSe padrão nacional (ADN).'
                : ''}
            </DialogDescription>
          </DialogHeader>
          {previewData && previewUrl ? (
            previewData.mime.startsWith('text/') || /\.xml$/i.test(previewData.name) ? (
              <pre className="max-h-[60vh] overflow-auto rounded-lg border bg-[var(--pv-surface-2)] p-3 text-xs">
                {atob(previewData.bytesBase64).slice(0, 20000)}
              </pre>
            ) : (
              <iframe
                title="Prévia do documento fiscal"
                src={previewUrl}
                className="h-[60vh] w-full rounded-lg border"
              />
            )
          ) : (
            <p className="text-sm text-[var(--pv-muted)]">Carregando…</p>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setPreviewColeta(null)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )

  if (emitter) {
    return (
      <EmitterPageFrame clientId={clientId} active={tab}>
        {content}
      </EmitterPageFrame>
    )
  }

  return <AppShell>{content}</AppShell>
}
