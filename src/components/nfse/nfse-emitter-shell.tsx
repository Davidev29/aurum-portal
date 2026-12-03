'use client'

import Link from 'next/link'
import * as React from 'react'
import {
  ArrowLeft,
  FileDown,
  FilePlus2,
  Inbox,
  LayoutDashboard,
  ListChecks,
  Receipt,
  Settings2,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react'
import { APP_DISPLAY_NAME, APP_LOGO_URL } from '@shared/constants'
import { useClient } from '@/lib/queries'
import { formatDocumentMasked, initials } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/theme-toggle'
import { cn } from '@/lib/utils'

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
      { view: 'configuracoes', label: 'Alíquotas e regime', icon: Settings2 },
    ],
  },
]

function hrefFor(view: NfseEmitterView, clientId: string): string {
  const query = `clientId=${encodeURIComponent(clientId)}&emitter=1`
  if (view === 'emitir') return `/nfse/emitir?${query}`
  if (view === 'fila') return `/nfse/fila?${query}`
  return `/nfse/painel?${query}&view=${view}`
}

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
  const { data: client } = useClient(clientId || null)
  const current = NAV_GROUPS.flatMap((group) => group.items).find((item) => item.view === active)

  // Marca a janela como emissor: desliga View Transition global e encurta
  // a transição de conteúdo (ver globals.css). Remove ao desmontar.
  React.useEffect(() => {
    const root = document.documentElement
    const prev = root.getAttribute('data-emitter')
    root.setAttribute('data-emitter', '1')
    return () => {
      if (prev) root.setAttribute('data-emitter', prev)
      else root.removeAttribute('data-emitter')
    }
  }, [])

  return (
    <div className="nfse-emitter flex h-screen overflow-hidden bg-transparent">
      <a
        href="#emitter-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-[var(--pv-radius-control)] focus:border focus:border-[var(--pv-border)] focus:bg-[var(--pv-panel)] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-[var(--pv-text)] focus:shadow-lg"
      >
        Pular para o conteúdo
      </a>
      <aside className="pv-glass flex w-[76px] shrink-0 flex-col border-r border-[var(--pv-border)] transition-[width] duration-200 lg:w-[268px]">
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
            <div className="mt-2 flex items-center gap-1.5">
              <Badge variant="success" className="text-[9px]">
                Emissor Nacional
              </Badge>
              <Badge
                variant="outline"
                className="text-[9px]"
                title="Homologação (produção restrita) — sem valor fiscal até piloto SEFIN"
              >
                Homologação · SIMULADO
              </Badge>
            </div>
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
                  <Link
                    key={item.view}
                    href={hrefFor(item.view, clientId)}
                    prefetch
                    scroll={false}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={item.label}
                    title={item.label}
                    className={cn(
                      'pv-nav-link group flex items-center justify-center gap-0 overflow-hidden rounded-[var(--pv-radius-control)] px-2 py-2.5 text-[13px] font-medium focus-visible:ring-2 focus-visible:ring-[var(--pv-accent-solid)] lg:justify-start lg:gap-3 lg:px-3',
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
                    <span className="hidden min-w-0 flex-1 leading-snug lg:block">
                      {item.label}
                    </span>
                  </Link>
                )
              })}
            </div>
          ))}
        </nav>

        <div className="hidden border-t border-[var(--pv-border)] p-3 lg:block">
          <Button
            variant="secondary"
            className="w-full justify-start"
            onClick={() => window.close()}
          >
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
        className="flex min-w-0 flex-1 flex-col overflow-hidden"
      >
        <header className="pv-glass flex h-16 shrink-0 items-center justify-between gap-3 border-b border-[var(--pv-border)] px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 text-xs text-[var(--pv-muted)]">
            <Link
              href={`/nfse/painel?clientId=${encodeURIComponent(clientId)}&emitter=1&view=overview`}
              prefetch
              scroll={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--pv-border-subtle)] bg-[var(--pv-panel-2)]/60 px-2.5 py-1 font-semibold text-[var(--pv-text)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Emissor
            </Link>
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
        <div className="min-h-0 flex-1 overflow-y-auto pv-scroll">
          <div
            key={`${active}-${clientId}`}
            className="nfse-emitter-fade mx-auto w-full max-w-[1440px] p-4 sm:p-6"
          >
            {children}
          </div>
        </div>
      </main>
    </div>
  )
}
