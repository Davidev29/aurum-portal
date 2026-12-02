'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  ArrowLeft,
  Building2,
  Download,
  FileText,
  Import,
  Plus,
  RefreshCw,
  Receipt,
  Users,
} from 'lucide-react'
import { useClient } from '@/lib/queries'
import {
  useNfseColetas,
  useNfseColetasImport,
  useNfseDashboard,
  useNfseNotes,
  useNfseProfiles,
  useNfseTomadores,
} from '@/lib/nfse-queries'
import { errorMessage } from '@/lib/api'
import { useSearchParam } from '@/lib/hooks'
import { formatDocumentMasked, initials } from '@/lib/utils'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert } from '@/components/ui/alert'
import { ScreenSkeleton, StatCard } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import { NfseStateBadge } from '@/components/nfse/nfse-state-badge'
import { TomadorFormDialog } from '@/components/nfse/tomador-form-dialog'
import { ProfileFormDialog } from '@/components/nfse/profile-form-dialog'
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
  createdAt: string
}

interface ProfileRow {
  id: string
  name: string
  slug: string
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
  { id: 'notas', label: 'Últimas notas' },
  { id: 'coletas', label: 'Coletas (tomador)' },
  { id: 'perfis', label: 'Perfis de serviço' },
  { id: 'tomadores', label: 'Tomadores' },
  { id: 'relatorios', label: 'Relatórios' },
  { id: 'configuracoes', label: 'Alíquotas e regime' },
] as const

type TabId = (typeof TABS)[number]['id']

export default function NfseEmpresaDashboardPage() {
  const clientId = useSearchParam('clientId') ?? ''
  const { data: client, isLoading: clientLoading } = useClient(clientId || null)
  const { data: dashboard, isLoading: dashLoading, error } = useNfseDashboard(clientId || null)
  const { data: notes } = useNfseNotes(clientId || null)
  const { data: coletas } = useNfseColetas(clientId || null)
  const { data: profiles } = useNfseProfiles(clientId || null)
  const { data: tomadores } = useNfseTomadores(clientId || null)
  const importar = useNfseColetasImport()
  const emitter = useSearchParam('emitter') === '1'
  const emitterQuery = emitter ? '&emitter=1' : ''
  const viewParam = useSearchParam('view')
  const [tab, setTab] = React.useState<TabId>('overview')
  React.useEffect(() => {
    if (viewParam === 'emitir' || viewParam === 'fila') return
    if (viewParam && TABS.some((item) => item.id === viewParam)) {
      setTab(viewParam as TabId)
    } else if (!viewParam) {
      setTab('overview')
    }
  }, [viewParam])
  const [tomadorDialogOpen, setTomadorDialogOpen] = React.useState(false)
  const [profileDialogOpen, setProfileDialogOpen] = React.useState(false)

  const data = dashboard as DashboardData | undefined
  const resumo = data?.resumo
  const notaRows = (notes ?? data?.notas ?? []) as NoteRow[]
  const coletaRows = (coletas ?? data?.coletas ?? []) as ColetaRow[]
  const profileRows = (profiles ?? []) as ProfileRow[]
  const tomadorRows = (tomadores ?? []) as TomadorRow[]

  const importarColeta = async () => {
    try {
      const result = await importar.mutateAsync(clientId)
      if ((result as { canceled?: boolean })?.canceled) return
      toast.success('Documento fiscal importado e arquivado.')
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
        <EmitterPageFrame clientId={clientId} active="overview" isLoading>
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

      <div className="mb-5 flex flex-wrap items-center gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3">
        <Button variant="secondary" size="sm" onClick={() => void importarColeta()}>
          <Import className="h-4 w-4" />
          Importar nota recebida
        </Button>
        <Link href={`/nfse/exportar?clientId=${encodeURIComponent(clientId)}${emitterQuery}`}>
          <Button variant="secondary" size="sm">
            <Download className="h-4 w-4" />
            Exportar lote
          </Button>
        </Link>
        <Button variant="ghost" size="sm" onClick={() => setTab('tomadores')}>
          <Users className="h-4 w-4" />
          Tomadores
        </Button>
        <Badge variant="success" className="ml-auto">
          {client?.nfseEmissionEnabled ? 'Emissor nacional ativo' : 'Habilitação pendente'}
        </Badge>
      </div>

      <div className="pv-stagger mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Notas emitidas no mês" value={resumo?.emitidasMes ?? 0} />
        <StatCard label="Pendentes" value={resumo?.pendentes ?? 0} />
        <StatCard label="Falhas" value={resumo?.falhas ?? 0} />
        <StatCard label="Coletas recebidas" value={resumo?.coletas ?? coletaRows.length} />
      </div>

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
            onClick={() => setTab(item.id)}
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
            title="Nenhuma nota emitida"
            description="As notas autorizadas aparecem aqui com PDF e XML arquivados."
            action={
              <Link href={`/nfse/emitir?clientId=${encodeURIComponent(clientId)}${emitterQuery}`}>
                <Button>Nova emissão</Button>
              </Link>
            }
          />
        ) : (
          <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)]">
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
                      <Link
                        href={`/nfse/reemitir?id=${encodeURIComponent(note.id)}&clientId=${encodeURIComponent(clientId)}${emitterQuery}`}
                      >
                        <Button variant="ghost" size="sm">
                          <RefreshCw className="h-4 w-4" />
                          Reemitir
                        </Button>
                      </Link>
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
            title="Nenhuma nota recebida"
            description="Importe XML/PDF de notas em que esta empresa é tomadora. O documento é arquivado no acervo fiscal."
            action={
              <Button onClick={() => void importarColeta()}>
                <Import className="h-4 w-4" />
                Importar nota
              </Button>
            }
          />
        ) : (
          <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--pv-border)] text-left text-xs text-[var(--pv-muted)]">
                  <th className="px-4 py-3 font-medium">Número</th>
                  <th className="px-4 py-3 font-medium">Emitente</th>
                  <th className="px-4 py-3 font-medium">Competência</th>
                  <th className="px-4 py-3 font-medium">Situação</th>
                  <th className="px-4 py-3 font-medium">Chave</th>
                </tr>
              </thead>
              <tbody>
                {coletaRows.map((coleta) => (
                  <tr key={coleta.id} className="border-b border-[var(--pv-border)]/60">
                    <td className="px-4 py-3 font-mono text-xs">{coleta.numero ?? '—'}</td>
                    <td className="px-4 py-3">{coleta.emitenteNome ?? '—'}</td>
                    <td className="px-4 py-3">{coleta.competencia ?? '—'}</td>
                    <td className="px-4 py-3">
                      <NfseStateBadge state={coleta.situacao} />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {coleta.chaveAcesso.slice(0, 10)}…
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
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold">Perfis de serviço desta empresa</h3>
              <p className="text-xs text-[var(--pv-muted)]">
                Dados obrigatórios e tributações usados na emissão.
              </p>
            </div>
            <Button onClick={() => setProfileDialogOpen(true)} disabled={!clientId}>
              <Plus className="h-4 w-4" />
              Novo perfil
            </Button>
          </div>
          {profileRows.length === 0 ? (
            <EmptyState
              icon={<FileText className="h-6 w-6" />}
              title="Nenhum perfil cadastrado"
              description="Crie um perfil com cTribNac, cTribMun, NBS, cIndOp, CST/cClassTrib e alíquota."
              action={<Button onClick={() => setProfileDialogOpen(true)}>Novo perfil</Button>}
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {profileRows.map((profile) => (
                <div
                  key={profile.id}
                  className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{profile.name}</span>
                    <Badge variant="outline">{profile.slug}</Badge>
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
            {client ? formatDocumentMasked(client.document) : ''} · documentos arquivados em
            DEPARTAMENTOS/FISCAL/NFS-e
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
        onOpenChange={setProfileDialogOpen}
        clientId={clientId}
        clientName={client?.name}
      />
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
