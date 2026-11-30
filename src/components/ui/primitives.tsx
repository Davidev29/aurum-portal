import * as React from 'react'
import { cn } from '@/lib/utils'

/** Avatar com iniciais — cor determinística por nome. */
export function Avatar({
  name,
  size = 'md',
  className,
}: {
  name: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
  const sizes = {
    sm: 'h-9 w-9 text-[11px]',
    md: 'h-11 w-11 text-xs',
    lg: 'h-16 w-16 text-lg',
  }
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-[var(--pv-accent-solid)] font-bold text-[var(--pv-on-accent)] shadow-sm ring-2 ring-[var(--pv-border)]',
        sizes[size],
        className,
      )}
      aria-hidden="true"
    >
      {initials || '•'}
    </div>
  )
}

/** Cartão de métrica reutilizável. */
export function StatCard({
  label,
  value,
  icon,
  tone = 'brand',
  hint,
  className,
}: {
  label: string
  value: React.ReactNode
  icon?: React.ReactNode
  tone?: 'brand' | 'success' | 'warning' | 'danger' | 'teal'
  hint?: string
  className?: string
}) {
  const tones: Record<string, string> = {
    brand:
      'bg-[var(--pv-accent-soft)] text-[var(--pv-accent)] border border-[var(--pv-accent-soft-border)]',
    success:
      'bg-[var(--pv-success-soft)] text-[var(--pv-success)] border border-[var(--pv-success-border)]',
    warning:
      'bg-[var(--pv-warning-soft)] text-[var(--pv-warning)] border border-[var(--pv-warning-border)]',
    danger:
      'bg-[var(--pv-danger-soft)] text-[var(--pv-danger)] border border-[var(--pv-danger-border)]',
    teal: 'bg-[color-mix(in_srgb,var(--pv-accent-2)_12%,transparent)] text-[var(--pv-accent-2)] border border-[color-mix(in_srgb,var(--pv-accent-2)_30%,transparent)]',
  }
  const valueTones: Record<string, string> = {
    brand: '',
    success: 'text-[var(--pv-text)]',
    warning: 'text-[var(--pv-text)]',
    danger: 'text-[var(--pv-danger)]',
    teal: '',
  }
  return (
    <div
      className={cn(
        'pv-lift flex items-center gap-3.5 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]',
        className,
      )}
    >
      {icon ? (
        <div
          className={cn(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl',
            tones[tone],
          )}
        >
          {icon}
        </div>
      ) : null}
      <div className="min-w-0">
        <div className="text-[11px] font-medium uppercase break-words leading-snug tracking-[0.05em] text-[var(--pv-faint)]">
          {label}
        </div>
        <div
          className={cn(
            'pv-num mt-0.5 text-[20px] font-semibold leading-none tracking-tight',
            valueTones[tone],
          )}
        >
          {value}
        </div>
        {hint ? (
          <div className="mt-1 break-words text-[11px] text-[var(--pv-faint)] [overflow-wrap:anywhere]">
            {hint}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** Barra de busca + filtros em superfície elevada. */
export function Toolbar({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'mb-5 flex flex-wrap items-center gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 shadow-[var(--pv-shadow)]',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Título de seção com ação opcional à direita. */
export function SectionTitle({
  title,
  hint,
  action,
  className,
}: {
  title: string
  hint?: string
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('mb-3 flex flex-wrap items-center justify-between gap-2', className)}>
      <div>
        <h3 className="pv-eyebrow">{title}</h3>
        {hint ? <p className="mt-1 text-xs text-[var(--pv-faint)]">{hint}</p> : null}
      </div>
      {action}
    </div>
  )
}

/** Skeleton de grade. */
export function SkeletonGrid({ count = 6, className }: { count?: number; className?: string }) {
  return (
    <div className={cn('grid gap-4 sm:grid-cols-2 xl:grid-cols-3', className)} aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="pv-skeleton h-52 rounded-[var(--pv-radius)] border border-[var(--pv-border)]"
        />
      ))}
    </div>
  )
}

/** Skeleton de tabela. */
export function SkeletonTable() {
  return (
    <div
      className="pv-skeleton h-64 rounded-[var(--pv-radius)] border border-[var(--pv-border)]"
      aria-hidden="true"
    />
  )
}

/** Barra de texto genérica — sempre decorativa (o contêiner anuncia o estado). */
function SkeletonBar({ className }: { className?: string }) {
  return <div className={cn('pv-skeleton h-3 rounded-full', className)} />
}

/** Cartão de superfície com schema de linhas — base dos skeletons de grade. */
function SkeletonPanel({
  className,
  children,
}: {
  className?: string
  children?: React.ReactNode
}) {
  return (
    <div
      className={cn(
        'rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-5',
        className,
      )}
    >
      {children}
    </div>
  )
}

export type ScreenSkeletonVariant =
  'access' | 'table' | 'cards' | 'matrix' | 'signature' | 'settings' | 'detail' | 'list'

/**
 * Skeleton de tela completa: abre no mesmo frame da troca de rota e reserva a
 * altura do conteúdo real para não causar layout shift. O cabeçalho da tela
 * (PageHeader) é renderizado fora deste componente e permanece real.
 *
 * Uso: `{isLoading ? <ScreenSkeleton variant="table" /> : <conteúdo real>}`
 */
export function ScreenSkeleton({
  variant = 'table',
  className,
}: {
  variant?: ScreenSkeletonVariant
  className?: string
}) {
  const bodies: Record<ScreenSkeletonVariant, React.ReactNode> = {
    access: (
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="min-h-[208px] rounded-[var(--pv-radius)] bg-[var(--pv-access-fill)] p-5"
          >
            <div className="flex items-start gap-3">
              <div className="pv-skeleton h-[72px] w-[72px] shrink-0 rounded-[18px]" />
              <div className="min-w-0 flex-1 space-y-3 pt-1">
                <SkeletonBar className="h-4 w-4/5" />
                <SkeletonBar className="w-1/2" />
              </div>
            </div>
            <div className="mt-7 flex gap-2">
              <SkeletonBar className="h-6 w-24 rounded-full" />
              <SkeletonBar className="h-6 w-16 rounded-full" />
            </div>
            <div className="mt-6 border-t border-[var(--pv-access-divider)] pt-4">
              <SkeletonBar className="h-10 w-32 rounded-full" />
            </div>
          </div>
        ))}
      </div>
    ),
    table: (
      <SkeletonPanel className="min-h-[340px] space-y-4">
        <div className="flex items-center justify-between gap-4">
          <SkeletonBar className="h-4 w-40" />
          <SkeletonBar className="h-8 w-28 rounded-[var(--pv-radius-control)]" />
        </div>
        <div className="h-px bg-[var(--pv-border-subtle)]" />
        {Array.from({ length: 8 }).map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-4 border-b border-[var(--pv-border-subtle)] pb-3 last:border-0"
          >
            <SkeletonBar className="h-4 w-[22%]" />
            <SkeletonBar className="h-3 flex-1" />
            <SkeletonBar className="h-3 w-[16%]" />
            <SkeletonBar className="h-7 w-8 rounded-[var(--pv-radius-control)]" />
          </div>
        ))}
      </SkeletonPanel>
    ),
    cards: (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <SkeletonPanel key={i} className="min-h-[256px] space-y-4">
            <div className="flex items-center gap-3">
              <div className="pv-skeleton h-11 w-11 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1 space-y-2">
                <SkeletonBar className="h-4 w-4/5" />
                <SkeletonBar className="w-1/2" />
              </div>
            </div>
            <SkeletonBar className="h-6 w-24 rounded-full" />
            <div className="space-y-2 border-t border-[var(--pv-border-subtle)] pt-4">
              <SkeletonBar className="w-full" />
              <SkeletonBar className="w-3/4" />
            </div>
          </SkeletonPanel>
        ))}
      </div>
    ),
    matrix: (
      <SkeletonPanel className="min-h-[420px] space-y-4 overflow-hidden">
        <SkeletonBar className="h-4 w-48" />
        <div className="grid grid-cols-[140px_repeat(4,minmax(80px,1fr))] gap-2">
          {Array.from({ length: 25 }).map((_, i) => (
            <SkeletonBar
              key={i}
              className={cn(
                'h-8',
                i % 5 === 0
                  ? 'w-24 rounded-[var(--pv-radius-control)]'
                  : 'rounded-[var(--pv-radius-xs)]',
              )}
            />
          ))}
        </div>
        <SkeletonBar className="h-4 w-32" />
        {Array.from({ length: 5 }).map((_, i) => (
          <SkeletonBar key={i} className="h-11 w-full rounded-[var(--pv-radius-control)]" />
        ))}
      </SkeletonPanel>
    ),
    signature: (
      <div className="grid min-h-[420px] gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
        <SkeletonPanel className="space-y-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3">
              <div className="pv-skeleton h-8 w-8 shrink-0 rounded-full" />
              <SkeletonBar className="h-3 flex-1" />
            </div>
          ))}
        </SkeletonPanel>
        <SkeletonPanel className="space-y-4">
          <SkeletonBar className="h-4 w-1/2" />
          <div className="pv-skeleton min-h-[260px] w-full rounded-[var(--pv-radius-control)]" />
          <div className="flex gap-2">
            <SkeletonBar className="h-10 w-32 rounded-[var(--pv-radius-control)]" />
            <SkeletonBar className="h-10 w-24 rounded-[var(--pv-radius-control)]" />
          </div>
        </SkeletonPanel>
      </div>
    ),
    settings: (
      <div className="mx-auto max-w-[980px] space-y-4">
        <SkeletonPanel className="h-24 space-y-3">
          <SkeletonBar className="h-4 w-1/3" />
          <SkeletonBar className="w-2/3" />
        </SkeletonPanel>
        <SkeletonPanel className="min-h-[280px] space-y-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-4">
              <SkeletonBar className="h-3 w-32 shrink-0" />
              <SkeletonBar className="h-10 flex-1 rounded-[var(--pv-radius-control)]" />
            </div>
          ))}
        </SkeletonPanel>
        <SkeletonPanel className="h-40 space-y-3">
          <SkeletonBar className="h-4 w-1/4" />
          <SkeletonBar className="h-9 w-1/2 rounded-[var(--pv-radius-control)]" />
          <SkeletonBar className="w-3/4" />
        </SkeletonPanel>
      </div>
    ),
    list: (
      <SkeletonPanel className="min-h-[200px] space-y-2.5">
        {Array.from({ length: 6 }).map((_, i) => (
          <SkeletonBar key={i} className="h-9 w-full rounded-[var(--pv-radius-control)]" />
        ))}
      </SkeletonPanel>
    ),
    detail: (
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <SkeletonPanel className="min-h-[360px] space-y-4">
          <SkeletonBar className="h-5 w-1/3" />
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <SkeletonBar className="w-1/2" />
                <SkeletonBar className="h-9 w-full rounded-[var(--pv-radius-control)]" />
              </div>
            ))}
          </div>
        </SkeletonPanel>
        <SkeletonPanel className="min-h-[360px] space-y-3">
          <SkeletonBar className="h-4 w-2/3" />
          {Array.from({ length: 5 }).map((_, i) => (
            <SkeletonBar key={i} className="h-11 w-full rounded-[var(--pv-radius-control)]" />
          ))}
        </SkeletonPanel>
      </div>
    ),
  }

  return (
    <div role="status" aria-busy="true" className={cn('pv-anim-fade-up w-full', className)}>
      <span className="sr-only">Carregando dados…</span>
      <div aria-hidden="true" className="pointer-events-none w-full">
        {bodies[variant]}
      </div>
    </div>
  )
}
