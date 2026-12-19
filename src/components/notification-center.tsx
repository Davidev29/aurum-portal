'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { toast } from 'sonner'
import { Bell, BellOff, CalendarClock, CheckCheck, Trash2 } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useNotifications, useObligationsInvalidate } from '@/lib/obligations-queries'
import { cn, formatDateTime } from '@/lib/utils'
import { formatDateBr } from '@shared/holidays'
import { ExpoGlassOverlay } from '@/components/ui/expo-glass-overlay'

/**
 * Central de avisos do aplicativo: obrigações cujo vencimento se aproxima
 * (definido pela antecedência de cada obrigação) aparecem aqui, gerados pelo
 * agendador diário do processo principal.
 */
export function NotificationCenter() {
  const { data, isLoading } = useNotifications()
  const invalidate = useObligationsInvalidate()
  // 'closing' mantém o painel montado durante a saída (pv-fade-out, 120ms);
  // o timer abaixo desmonta ao fim da animação — o cleanup do efeito limpa o
  // timer no unmount e também se o painel for reaberto antes do fim.
  const [panelState, setPanelState] = React.useState<'closed' | 'open' | 'closing'>('closed')
  const isOpen = panelState === 'open'
  const isClosing = panelState === 'closing'
  const [busy, setBusy] = React.useState(false)
  const [mounted, setMounted] = React.useState(false)
  React.useEffect(() => setMounted(true), [])
  const rootRef = React.useRef<HTMLDivElement>(null)
  const panelRef = React.useRef<HTMLDivElement>(null)
  const triggerRef = React.useRef<HTMLButtonElement>(null)

  const notifications = data?.notifications ?? []
  const unreadCount = data?.unreadCount ?? 0

  const requestClose = React.useCallback(() => {
    setPanelState((current) => (current === 'open' ? 'closing' : current))
  }, [])

  React.useEffect(() => {
    if (panelState !== 'closing') return
    const timer = window.setTimeout(() => setPanelState('closed'), 120)
    return () => window.clearTimeout(timer)
  }, [panelState])

  React.useEffect(() => {
    if (!isOpen) return
    // Captura o gatilho no momento da abertura: o cleanup do React pode rodar
    // após a ref ser destacada, e ler `triggerRef.current` lá é instável.
    const trigger = triggerRef.current
    // Move o foco para dentro do painel ao abrir.
    const first = panelRef.current?.querySelector<HTMLElement>(
      'button, a[href], input, [tabindex]:not([tabindex="-1"])',
    )
    first?.focus()
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target)) return
      if (panelRef.current?.contains(target)) return
      requestClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        requestClose()
        trigger?.focus()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      // Devolve o foco ao gatilho ao fechar.
      trigger?.focus()
    }
  }, [isOpen, requestClose])

  const markAllRead = async () => {
    setBusy(true)
    try {
      await aurumBitPortal().obligations.markAllNotificationsRead()
      invalidate.notifications()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const clearRead = async () => {
    setBusy(true)
    try {
      await aurumBitPortal().obligations.clearReadNotifications()
      invalidate.notifications()
      toast.success('Avisos lidos foram removidos.')
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const markRead = async (id: string) => {
    try {
      await aurumBitPortal().obligations.markNotificationRead(id)
      invalidate.notifications()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setPanelState((current) => (current === 'open' ? 'closing' : 'open'))}
        aria-label={
          unreadCount > 0
            ? `Central de avisos — ${unreadCount} aviso(s) não lido(s)`
            : 'Central de avisos'
        }
        aria-expanded={isOpen}
        aria-controls="pv-notification-panel"
        className="pv-icon-btn relative flex h-10 w-10 items-center justify-center rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel-2)] text-[var(--pv-muted)] transition-colors hover:text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-brand-600/30"
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unreadCount > 0 ? (
          <span
            key={unreadCount}
            className="pv-anim-check-pop absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--pv-danger-solid)] px-1 text-[9px] font-bold leading-none text-white ring-2 ring-[var(--pv-panel)]"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        ) : null}
      </button>

      {mounted &&
        createPortal(
          <>
            {/* expo-glass-effect (nível superior): vidro translúcido sobre o fundo. */}
            <ExpoGlassOverlay />
            {panelState !== 'closed' ? (
              <div
                ref={panelRef}
                id="pv-notification-panel"
                role="dialog"
                aria-label="Central de avisos"
                aria-modal="false"
                className={cn(
                  'fixed right-4 top-[72px] z-[var(--pv-z-notification)] mt-2 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-[var(--pv-radius-panel)] border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow-float)] ring-1 ring-[var(--pv-border-strong)]',
                  isClosing ? 'pv-notif-panel--closing' : 'pv-notif-panel',
                )}
              >
                <div className="flex items-center justify-between gap-2 border-b border-[var(--pv-border)] px-4 py-3">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-bold tracking-tight">Central de avisos</h2>
                    {unreadCount > 0 ? (
                      <span className="rounded-full bg-[var(--pv-warning-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--pv-warning)]">
                        {unreadCount} não lido(s)
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void markAllRead()}
                      disabled={busy || unreadCount === 0}
                      title="Marcar todas como lidas"
                      aria-label="Marcar todas como lidas"
                      className="pv-icon-btn flex h-8 w-8 items-center justify-center rounded-lg text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)] hover:text-[var(--pv-text)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <CheckCheck className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void clearRead()}
                      disabled={busy}
                      title="Remover avisos lidos"
                      aria-label="Remover avisos lidos"
                      className="pv-icon-btn flex h-8 w-8 items-center justify-center rounded-lg text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)] hover:text-[var(--pv-text)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="max-h-[420px] overflow-y-auto overscroll-contain pv-scroll">
                  {isLoading ? (
                    <p className="px-4 py-6 text-center text-xs text-[var(--pv-muted)]">
                      Carregando…
                    </p>
                  ) : notifications.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                      <BellOff className="h-6 w-6 text-[var(--pv-faint)]" aria-hidden="true" />
                      <p className="text-sm font-medium text-[var(--pv-muted)]">
                        Nenhum aviso pendente.
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-[var(--pv-border)]">
                      {notifications.map((notification, index) => (
                        <li
                          key={notification.id}
                          className="pv-notif-item"
                          style={{ animationDelay: `${index * 35}ms` }}
                        >
                          <button
                            type="button"
                            onClick={() => void markRead(notification.id)}
                            title={notification.read ? 'Aviso já lido' : 'Marcar como lido'}
                            className={cn(
                              'flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--pv-panel-2)]',
                              !notification.read && 'bg-[var(--pv-accent-soft)]/40',
                            )}
                          >
                            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--pv-warning-soft)] text-[var(--pv-warning)]">
                              <CalendarClock className="h-4 w-4" aria-hidden="true" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center justify-between gap-2">
                                <span className="truncate text-xs font-bold text-[var(--pv-text)]">
                                  {notification.title}
                                </span>
                                {!notification.read ? (
                                  <span
                                    className="h-2 w-2 shrink-0 rounded-full bg-[var(--pv-accent)]"
                                    aria-hidden="true"
                                  />
                                ) : null}
                              </span>
                              <span className="mt-0.5 block text-[11px] leading-snug text-[var(--pv-muted)]">
                                {notification.message}
                              </span>
                              <span className="mt-1 block text-[10px] font-medium text-[var(--pv-faint)]">
                                {notification.dueDate
                                  ? `Vencimento: ${formatDateBr(notification.dueDate)} · `
                                  : ''}
                                Aviso de {formatDateTime(notification.createdAt)}
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="border-t border-[var(--pv-border)] px-4 py-2.5">
                  <Link
                    href="/obrigacoes"
                    onClick={() => requestClose()}
                    className="text-xs font-semibold text-[var(--pv-accent)] hover:underline"
                  >
                    Ver módulo de Obrigações →
                  </Link>
                </div>
              </div>
            ) : null}
          </>,
          document.body,
        )}
    </div>
  )
}
