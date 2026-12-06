'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import {
  Activity,
  ArrowLeft,
  ClipboardCheck,
  FileDown,
  FilePlus2,
  Inbox,
  Landmark,
  LayoutDashboard,
  ListChecks,
  Receipt,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react'
import { APP_DISPLAY_NAME, APP_LOGO_URL } from '@shared/constants'
import { useClient } from '@/lib/queries'
import { useNfseStatus } from '@/lib/nfse-queries'
import { setSearchParams } from '@/lib/hooks'
import { formatDocumentMasked, initials, cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/theme-toggle'

export type NfseEmitterView =
  | 'overview'
  | 'emitir'
  | 'notas'
  | 'coletas'
  | 'tomadores'
  | 'perfis'
  | 'relatorios'
  | 'fila'
  | 'configuracoes'
  | 'diagnostico'
  | 'homologacao'
  | 'integracao'
  | 'param-municipal'

export type NfseEmitterSubview = 'exportar' | 'reemitir' | 'nota-detalhe' | null

export const ALL_EMITTER_VIEWS: ReadonlyArray<NfseEmitterView> = [
  'overview',
  'emitir',
  'notas',
  'coletas',
  'tomadores',
  'perfis',
  'relatorios',
  'fila',
  'configuracoes',
  'diagnostico',
  'homologacao',
  'integracao',
  'param-municipal',
]

export function isEmitterView(value: string | null | undefined): value is NfseEmitterView {
  return Boolean(value && (ALL_EMITTER_VIEWS as ReadonlyArray<string>).includes(value))
}

/**
 * Alterna a seção ativa do emissor de forma síncrona (sem reload de rota nem
 * remount do shell lateral).
 */
export function selectEmitterView(view: NfseEmitterView, clientId?: string): void {
  setSearchParams(
    {
      ...(clientId ? { clientId } : {}),
      emitter: '1',
      view,
      subview: null,
      id: null,
    },
    'replace',
  )
}

/**
 * Abre uma sub-tela interna do emissor (ex.: exportar lote ou reemitir nota)
 * preservando o shell isolado e o item ativo na barra lateral.
 */
export function selectEmitterSubview(
  subview: NfseEmitterSubview,
  extra?: Record<string, string | null | undefined>,
): void {
  setSearchParams(
    {
      emitter: '1',
      view: subview === 'exportar' ? 'relatorios' : subview === 'reemitir' ? 'notas' : undefined,
      subview,
      ...extra,
    },
    'replace',
  )
}

export const EmitterShellContext = React.createContext<boolean>(false)

interface EmitterNavItem {
  view: NfseEmitterView
  label: string
  icon: React.ComponentType<{ className?: string }>
}

const NAV_GROUPS: Array<{ section: string; items: EmitterNavItem[] }> = [
  {
    section: 'Emissor',
    items: [
      { view: 'overview', label: 'Visão geral', icon: LayoutDashboard },
      { view: 'emitir', label: 'Emitir NFS-e', icon: FilePlus2 },
      { view: 'notas', label: 'Saídas (emitidas)', icon: Receipt },
      { view: 'coletas', label: 'Entradas (tomadas)', icon: Inbox },
    ],
  },
  {
    section: 'Cadastros',
    items: [
      { view: 'tomadores', label: 'Tomadores', icon: Users },
      { view: 'perfis', label: 'Perfis de serviço', icon: SlidersHorizontal },
    ],
  },
  {
    section: 'Operação',
    items: [
      { view: 'relatorios', label: 'Relatórios', icon: FileDown },
      { view: 'fila', label: 'Fila e status', icon: ListChecks },
    ],
  },
  {
    section: 'Configurações',
    items: [
      { view: 'configuracoes', label: 'Configurações NFS-e', icon: Settings2 },
      { view: 'integracao', label: 'Integração e flags', icon: ShieldCheck },
      { view: 'homologacao', label: 'Homologação (PR)', icon: ClipboardCheck },
      { view: 'diagnostico', label: 'Diagnóstico', icon: Activity },
      { view: 'param-municipal', label: 'Param. Municipal', icon: Landmark },
    ],
  },
]

function hrefFor(view: NfseEmitterView, clientId: string): string {
  const query = `clientId=${encodeURIComponent(clientId)}&emitter=1`
  if (view === 'emitir') return `/nfse/emitir?${query}&view=emitir`
  if (view === 'fila') return `/nfse/fila?${query}&view=fila`
  if (view === 'diagnostico') return `/nfse/diagnostico?${query}&view=diagnostico`
  if (view === 'homologacao') return `/nfse/homologacao?${query}&view=homologacao`
  if (view === 'integracao') return `/nfse/integracao?${query}&view=integracao`
  if (view === 'param-municipal')
    return `/nfse/parametrizacao-municipal?${query}&view=param-municipal`
  return `/nfse/painel?${query}&view=${view}`
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect

/**
 * Shell exclusivo da janela do emissor: apenas menus e contexto da empresa
 * emissora, sem atalhos para Acessos/Clientes/Certificados/Sessões etc.
 */
export function NfseEmitterShell({
  clientId,
  active,
  children,
}: {
  clientId: string
  active: NfseEmitterView
  children: React.ReactNode
}) {
  const router = useRouter()
  const { data: client } = useClient(clientId || null)
  const { data: nfseStatusRaw } = useNfseStatus()
  const nfseStatus = nfseStatusRaw as
    { ambienteDefault?: string; simulado?: boolean; producaoBloqueada?: boolean } | undefined
  const isProducao = nfseStatus?.ambienteDefault === 'producao'
  const isSimulado = nfseStatus?.simulado ?? true
  const producaoBloqueada = nfseStatus?.producaoBloqueada === true
  const environmentBadge = isProducao
    ? producaoBloqueada
      ? {
          label: 'Produção · BLOQUEADA',
          variant: 'danger' as const,
          title: 'Produção sem transporte real (fail-closed) — a emissão é bloqueada.',
        }
      : {
          label: 'Produção · REAL',
          variant: 'success' as const,
          title: 'Transporte real habilitado em produção.',
        }
    : isSimulado
      ? {
          label: 'Homologação · SIMULADO',
          variant: 'outline' as const,
          title: 'Produção Restrita em modo simulado — sem valor fiscal até piloto SEFIN.',
        }
      : {
          label: 'Homologação · REAL',
          variant: 'success' as const,
          title: 'Produção Restrita com transporte real habilitado.',
        }
  const current = NAV_GROUPS.flatMap((group) => group.items).find((item) => item.view === active)
  const scrollContainerRef = React.useRef<HTMLDivElement>(null)

  // Marca a janela como emissor antes da pintura: desliga View Transition global
  // e bloqueia o AppShell principal via CSS (ver globals.css).
  useIsomorphicLayoutEffect(() => {
    const root = document.documentElement
    root.setAttribute('data-emitter', '1')
    return () => {
      const stillEmitter =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('emitter') === '1'
      if (!stillEmitter) {
        root.removeAttribute('data-emitter')
      }
    }
  }, [])

  // Ao trocar de seção no menu lateral, reposiciona o scroll do conteúdo no topo
  // sem desmontar o DOM.
  React.useLayoutEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0
    }
  }, [active])

  const handleNavClick = (event: React.MouseEvent<HTMLAnchorElement>, view: NfseEmitterView) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    selectEmitterView(view, clientId)
  }

  /**
   * Intercepta links internos `/nfse/*` dentro do conteúdo do emissor para que
   * botões como "Nova emissão", "Exportar lote", "Abrir fila" e "Reemitir"
   * troquem de tela instantaneamente sem recarregar a rota nem desmontar o shell.
   */
  const handleContentClickCapture = (event: React.MouseEvent<HTMLElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    const target = event.target as HTMLElement | null
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!anchor) return
    const rawHref = anchor.getAttribute('href')
    if (!rawHref || !rawHref.startsWith('/nfse')) return

    try {
      const parsed = new URL(rawHref, window.location.origin)
      const path = parsed.pathname.replace(/\/+$/, '')
      const targetClientId = parsed.searchParams.get('clientId') || clientId
      const targetView = parsed.searchParams.get('view')

      if (path === '/nfse/emitir') {
        event.preventDefault()
        event.stopPropagation()
        selectEmitterView('emitir', targetClientId)
        return
      }
      if (path === '/nfse/fila') {
        event.preventDefault()
        event.stopPropagation()
        selectEmitterView('fila', targetClientId)
        return
      }
      if (path === '/nfse/exportar') {
        event.preventDefault()
        event.stopPropagation()
        selectEmitterSubview('exportar', { clientId: targetClientId, id: null })
        return
      }
      if (path === '/nfse/reemitir') {
        event.preventDefault()
        event.stopPropagation()
        selectEmitterSubview('reemitir', {
          clientId: targetClientId,
          id: parsed.searchParams.get('id'),
        })
        return
      }
      if (path === '/nfse/tomadores') {
        event.preventDefault()
        event.stopPropagation()
        selectEmitterView('tomadores', targetClientId)
        return
      }
      if (path === '/nfse/perfis') {
        event.preventDefault()
        event.stopPropagation()
        selectEmitterView('perfis', targetClientId)
        return
      }
      if (path === '/nfse/painel') {
        event.preventDefault()
        event.stopPropagation()
        selectEmitterView(isEmitterView(targetView) ? targetView : 'overview', targetClientId)
      }
    } catch {
      /* URL externa ou inválida: segue comportamento padrão */
    }
  }

  const handleCloseWindow = () => {
    window.close()
    window.setTimeout(() => {
      if (!window.closed) {
        document.documentElement.removeAttribute('data-emitter')
        router.push('/nfse')
      }
    }, 80)
  }

  return (
    <div
      data-emitter-shell="1"
      className="nfse-emitter flex h-screen overflow-hidden bg-transparent"
    >
      <a
        href="#emitter-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-[var(--pv-radius-control)] focus:border focus:border-[var(--pv-border)] focus:bg-[var(--pv-panel)] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-[var(--pv-text)] focus:shadow-lg"
      >
        Pular para o conteúdo
      </a>
      <aside className="pv-glass flex w-[76px] shrink-0 flex-col border-r border-[var(--pv-border)] lg:w-[268px]">
        <div className="flex h-[76px] shrink-0 items-center justify-center gap-3 border-b border-[var(--pv-border)] px-2 lg:justify-start lg:px-5">
          <img
            src={APP_LOGO_URL}
            alt={APP_DISPLAY_NAME}
            className="h-10 w-10 shrink-0 rounded-[var(--pv-radius)] object-cover ring-1 ring-[var(--pv-border-strong)]"
            draggable={false}
          />
          <div className="hidden min-w-0 lg:block">
            <div className="truncate text-[13px] font-semibold tracking-[-0.01em]">
              Emissor NFS-e
            </div>
            <div className="truncate text-[11px] font-medium text-[var(--pv-faint)]">
              {client?.name ?? 'Empresa emissora'}
            </div>
          </div>
        </div>

        <div className="hidden px-4 py-3 lg:block">
          <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--pv-accent-solid)] text-[11px] font-bold text-[var(--pv-on-accent)]">
                {initials(client?.name ?? 'NF')}
              </span>
              <div className="min-w-0">
                <div className="truncate text-[12px] font-semibold" title={client?.name}>
                  {client?.name ?? 'Carregando…'}
                </div>
                <div className="truncate font-mono text-[10px] text-[var(--pv-muted)]">
                  {client ? formatDocumentMasked(client.document) : '—'}
                </div>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge variant="success" className="whitespace-nowrap text-[9px]">
                Emissor Nacional
              </Badge>
              <Badge
                variant={environmentBadge.variant}
                className="whitespace-nowrap text-[9px]"
                title={environmentBadge.title}
              >
                {environmentBadge.label}
              </Badge>
            </div>
            {(isSimulado || producaoBloqueada) && clientId ? (
              <a
                href={hrefFor('integracao', clientId)}
                onClick={(event) => handleNavClick(event, 'integracao')}
                className="mt-2 inline-flex items-center gap-1.5 rounded-[var(--pv-radius-xs)] px-1 py-0.5 text-[10px] font-semibold text-[var(--pv-accent)] hover:underline focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-solid)]"
              >
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                Configurar transporte real
              </a>
            ) : null}
          </div>
        </div>

        <nav
          className="flex-1 space-y-5 overflow-y-auto px-3 py-3 pv-scroll"
          aria-label="Navegação do emissor"
        >
          {NAV_GROUPS.map((group) => (
            <div key={group.section} className="space-y-1">
              <div className="hidden px-3 pb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--pv-faint)] lg:block">
                {group.section}
              </div>
              {group.items.map((item) => {
                const Icon = item.icon
                const isActive = item.view === active
                return (
                  <a
                    key={item.view}
                    href={hrefFor(item.view, clientId)}
                    onClick={(event) => handleNavClick(event, item.view)}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={item.label}
                    title={item.label}
                    className={cn(
                      'pv-nav-link group flex select-none items-center justify-center gap-0 overflow-hidden rounded-[var(--pv-radius-control)] px-2 py-2.5 text-[13px] font-medium focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-solid)] lg:justify-start lg:gap-3 lg:px-3',
                      isActive ? 'is-active' : 'hover:bg-[var(--pv-panel-2)]',
                    )}
                  >
                    <span
                      className={cn(
                        'pv-nav-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--pv-radius-xs)] border',
                        isActive
                          ? 'border-[var(--pv-accent-soft-border)] text-[var(--pv-accent)]'
                          : 'border-[var(--pv-border)] bg-[var(--pv-panel-2)] text-[var(--pv-muted)] group-hover:bg-[var(--pv-panel-3)] group-hover:text-[var(--pv-text)]',
                      )}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="hidden min-w-0 flex-1 truncate leading-snug lg:block">
                      {item.label}
                    </span>
                  </a>
                )
              })}
            </div>
          ))}
        </nav>

        <div className="hidden border-t border-[var(--pv-border)] p-3 lg:block">
          <Button variant="secondary" className="w-full justify-start" onClick={handleCloseWindow}>
            <X className="h-4 w-4" />
            Fechar janela do emissor
          </Button>
          <p className="mt-2 px-1 text-[10px] leading-relaxed text-[var(--pv-faint)]">
            Esta janela opera apenas a empresa emissora. O restante do AurumBit continua na janela
            principal.
          </p>
        </div>
      </aside>

      <main
        id="emitter-content"
        tabIndex={-1}
        onClickCapture={handleContentClickCapture}
        className="flex min-w-0 flex-1 flex-col overflow-hidden"
      >
        <header className="pv-glass flex h-16 shrink-0 items-center justify-between gap-3 border-b border-[var(--pv-border)] px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 text-xs text-[var(--pv-muted)]">
            <a
              href={hrefFor('overview', clientId)}
              onClick={(event) => handleNavClick(event, 'overview')}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--pv-border-subtle)] bg-[var(--pv-panel-2)]/60 px-2.5 py-1 font-semibold text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Emissor
            </a>
            <span className="truncate font-semibold text-[var(--pv-text)]">
              {current?.label ?? 'Painel'}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant="outline" className="hidden md:inline-flex">
              {client?.name ?? 'Empresa'}
            </Badge>
            <ThemeToggle />
          </div>
        </header>
        <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto pv-scroll">
          <div className="mx-auto w-full max-w-[1440px] p-4 sm:p-6">{children}</div>
        </div>
      </main>
    </div>
  )
}
