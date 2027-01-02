'use client'

import * as React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileCheck2,
  HardDriveDownload,
  KeyRound,
  Loader2,
  Radio,
  ShieldAlert,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { DfeCnpjSyncTrackerItem } from '@/lib/dfe-sync-store'
import { formatCnpjFull } from '@/lib/dfe-format'

export type { DfeCnpjSyncState, DfeCnpjSyncTrackerItem } from '@/lib/dfe-sync-store'

export interface DfeSyncProgressPanelProps {
  visible: boolean
  isRunning: boolean
  items: DfeCnpjSyncTrackerItem[]
  totalCompanies: number
  processedCompanies: number
  totalLocated: number
  totalSaved: number
  currentMessage?: string | null
  onDismiss: () => void
  /**
   * Versão embutida (popup do Bot): sem margem externa, padding menor e grade
   * de CNPJs mais baixa. Mantém todo o conteúdo do painel da página.
   */
  dense?: boolean
}

function getStateUi(item: DfeCnpjSyncTrackerItem) {
  switch (item.state) {
    case 'consulting':
      return {
        cardClass:
          'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] shadow-[var(--pv-shadow-sm)] ring-1 ring-[var(--pv-accent-soft-border)]',
        icon: (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--pv-accent)]" aria-hidden />
        ),
        badgeVariant: 'default' as const,
        badgeText: 'Consultando SEFAZ',
        detailText: item.statusDetail || 'Autenticando mTLS e verificando lotes NSU…',
      }
    case 'saving':
      return {
        cardClass:
          'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] shadow-[var(--pv-shadow-sm)] ring-1 ring-[var(--pv-accent-soft-border)]',
        icon: (
          <HardDriveDownload
            className="h-4 w-4 shrink-0 animate-pulse text-[var(--pv-accent)]"
            aria-hidden
          />
        ),
        badgeVariant: 'info' as const,
        badgeText: 'Gravando XMLs',
        detailText:
          item.statusDetail ||
          `${item.qtdDocumentos} documento(s) localizado(s) · validando SHA-256…`,
      }
    case 'completed':
      return {
        cardClass: 'border-[var(--pv-success-border)] bg-[var(--pv-success-soft)]/50',
        icon: (
          <CheckCircle2
            className="pv-anim-check-pop h-4 w-4 shrink-0 text-[var(--pv-success)]"
            aria-hidden
          />
        ),
        badgeVariant: 'success' as const,
        badgeText:
          item.qtdDocumentos > 0 ? `${item.qtdDocumentos} nova(s) nota(s)` : 'Acervo em dia',
        detailText:
          item.qtdDocumentos > 0
            ? `${item.qtdDocumentos} XML(s) salvo(s) no disco${item.qtdEventos > 0 ? ` · ${item.qtdEventos} evento(s)` : ''}`
            : `Sincronizado com a SEFAZ (cStat ${item.cStat || '137'} · sem novas notas)`,
      }
    case 'throttled':
      return {
        cardClass: 'border-[var(--pv-warning-border)] bg-[var(--pv-warning-soft)]/55',
        icon: <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--pv-warning)]" aria-hidden />,
        badgeVariant: 'warning' as const,
        badgeText: 'Cooldown anti-656',
        detailText:
          item.statusDetail ||
          'Intervalo obrigatório da SEFAZ (1h entre consultas sem lotes pendentes).',
      }
    case 'no_certificate':
      return {
        cardClass: 'border-[var(--pv-border)] bg-[var(--pv-panel-2)]/70',
        icon: <KeyRound className="h-4 w-4 shrink-0 text-[var(--pv-faint)]" aria-hidden />,
        badgeVariant: 'outline' as const,
        badgeText: 'Sem e-CNPJ ativo',
        detailText:
          item.statusDetail || 'Vincule um certificado A1 (e-CNPJ) no cofre para consultar.',
      }
    case 'error':
      return {
        cardClass: 'border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)]/60',
        icon: <AlertCircle className="h-4 w-4 shrink-0 text-[var(--pv-danger)]" aria-hidden />,
        badgeVariant: 'danger' as const,
        badgeText: 'Falha na consulta',
        detailText: item.statusDetail || 'Erro ao comunicar com o WebService da SEFAZ.',
      }
    case 'waiting':
    default:
      return {
        cardClass: 'border-[var(--pv-border-subtle)] bg-[var(--pv-panel-2)]/40 opacity-85',
        icon: <Clock className="h-4 w-4 shrink-0 text-[var(--pv-faint)]" aria-hidden />,
        badgeVariant: 'secondary' as const,
        badgeText: 'Na fila',
        detailText: 'Aguardando vez no lote mTLS…',
      }
  }
}

export function DfeSyncProgressPanel({
  visible,
  isRunning,
  items,
  totalCompanies,
  processedCompanies,
  totalLocated,
  totalSaved,
  currentMessage,
  onDismiss,
  dense = false,
}: DfeSyncProgressPanelProps) {
  if (!visible) return null

  const safeTotal = Math.max(1, totalCompanies || items.length || 1)
  const completedItemsCount = items.filter(
    (it) =>
      it.state === 'completed' ||
      it.state === 'throttled' ||
      it.state === 'no_certificate' ||
      it.state === 'error',
  ).length
  const effectiveDone = isRunning
    ? Math.max(completedItemsCount, Math.min(processedCompanies, safeTotal))
    : safeTotal
  const activeConsulting = items.some((it) => it.state === 'consulting' || it.state === 'saving')
  // % REAL quando há cursor NSU: média do progresso verdadeiro das empresas
  // (concluídas contam 100). Sem cursor amostrável, mantém a estimativa por
  // empresas processadas — nunca inventa precisão que não existe.
  const realPcts = items
    .map((it) =>
      it.state === 'completed' || it.state === 'throttled' || it.state === 'no_certificate'
        ? 100
        : it.nsuPct,
    )
    .filter((pct): pct is number => typeof pct === 'number')
  const progressPercent = !isRunning
    ? 100
    : realPcts.length > 0
      ? Math.min(99, Math.round(realPcts.reduce((sum, pct) => sum + pct, 0) / safeTotal))
      : Math.min(
          96,
          Math.max(
            8,
            Math.round(((effectiveDone + (activeConsulting ? 0.45 : 0)) / safeTotal) * 100),
          ),
        )
  const etaSeconds = items
    .filter((it) => (it.state === 'consulting' || it.state === 'saving') && it.etaSeconds)
    .reduce((max, it) => Math.max(max, it.etaSeconds ?? 0), 0)

  return (
    <section
      role="status"
      aria-live="polite"
      aria-label="Progresso em tempo real da consulta SEFAZ por CNPJ"
      className={
        dense
          ? 'w-full min-w-0 overflow-hidden rounded-lg border border-[var(--pv-accent-soft-border)] bg-[var(--pv-panel)] p-3'
          : 'pv-anim-slide-up mb-4 w-full min-w-0 overflow-hidden rounded-xl border border-[var(--pv-accent-soft-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow-md)]'
      }
    >
      {/* Cabeçalho do Pipeline */}
      <div className="flex min-w-0 flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
              isRunning
                ? 'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                : 'border-[var(--pv-success-border)] bg-[var(--pv-success-soft)] text-[var(--pv-success)]'
            }`}
          >
            {isRunning ? (
              <Radio className="h-4 w-4 animate-pulse" aria-hidden />
            ) : (
              <FileCheck2 className="pv-anim-check-pop h-4 w-4" aria-hidden />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-bold tracking-tight text-[var(--pv-text)]">
                {isRunning
                  ? 'Pipeline de Sincronização SEFAZ (mTLS e-CNPJ)'
                  : 'Sincronização SEFAZ concluída'}
              </h3>
              <Badge variant={isRunning ? 'default' : 'success'} className="pv-num text-[10px]">
                {effectiveDone}/{safeTotal} CNPJ(s)
              </Badge>
            </div>
            <p className="mt-0.5 truncate text-[11.5px] text-[var(--pv-muted)]">
              {currentMessage ||
                (isRunning
                  ? 'Consultando distribuição DF-e e gravando XMLs com verificação SHA-256…'
                  : 'Todos os CNPJs do escopo foram processados.')}
            </p>
          </div>
        </div>

        {/* Métricas ao vivo + botão de fechar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-2.5 py-1 text-[11px] font-medium text-[var(--pv-muted)]">
            <span>Localizadas:</span>
            <strong className="pv-num font-bold text-[var(--pv-text)]">{totalLocated}</strong>
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-2.5 py-1 text-[11px] font-medium text-[var(--pv-muted)]">
            <HardDriveDownload className="h-3.5 w-3.5 text-[var(--pv-accent)]" aria-hidden />
            <span>XMLs salvos:</span>
            <strong className="pv-num font-bold text-[var(--pv-success)]">{totalSaved}</strong>
          </div>
          {isRunning && etaSeconds > 0 ? (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-2.5 py-1 text-[11px] font-medium text-[var(--pv-muted)]">
              <Clock className="h-3.5 w-3.5 text-[var(--pv-accent)]" aria-hidden />
              <span>Previsão:</span>
              <strong className="pv-num font-bold text-[var(--pv-text)]">
                ~{Math.max(1, Math.ceil(etaSeconds / 60))} min
              </strong>
            </div>
          ) : null}
          {!isRunning && (
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={onDismiss}
              title="Recolher painel de sincronização"
              aria-label="Recolher painel de sincronização"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </Button>
          )}
        </div>
      </div>

      {/* Barra de progresso fluida */}
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPercent}
        aria-label="Progresso da consulta SEFAZ"
        className="pv-step-liquid mt-3 h-2 w-full overflow-hidden rounded-full bg-[var(--pv-panel-2)]"
      >
        <div
          className={`h-full rounded-full transition-[width] duration-300 ease-[var(--pv-ease-out-expo)] ${
            isRunning ? 'bg-[var(--pv-accent-solid)]' : 'bg-[var(--pv-success-solid)]'
          }`}
          style={{ width: `${progressPercent}%` }}
        />
        {isRunning ? <span className="pv-step-wave" aria-hidden /> : null}
      </div>

      {/* Grid de status real de cada CNPJ */}
      {items.length > 0 ? (
        <div
          className={`pv-scroll mt-3.5 grid grid-cols-1 gap-2 overflow-y-auto pr-0.5 ${
            dense ? 'max-h-44' : 'max-h-60 sm:grid-cols-2 lg:grid-cols-3'
          }`}
        >
          {items.map((item) => {
            const ui = getStateUi(item)
            return (
              <div
                key={item.companyId}
                data-cnpj-tracker={item.cnpj}
                data-cnpj-state={item.state}
                className={`flex min-w-0 flex-col justify-between gap-1.5 rounded-lg border p-2.5 transition-colors duration-200 ${ui.cardClass}`}
              >
                <div className="flex min-w-0 items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {ui.icon}
                    <div className="min-w-0">
                      <p
                        className="truncate text-xs font-semibold text-[var(--pv-text)]"
                        title={item.companyName}
                      >
                        {item.companyName}
                      </p>
                      <p className="truncate font-mono text-[10.5px] text-[var(--pv-muted)]">
                        {formatCnpjFull(item.cnpj)}
                      </p>
                    </div>
                  </div>
                  <Badge variant={ui.badgeVariant} className="shrink-0 px-1.5 py-0 text-[10px]">
                    {ui.badgeText}
                  </Badge>
                </div>

                <p
                  className="truncate text-[11px] leading-snug text-[var(--pv-muted)]"
                  title={ui.detailText}
                >
                  {ui.detailText}
                </p>
                {typeof item.nsuPct === 'number' &&
                (item.state === 'consulting' || item.state === 'saving') ? (
                  <p className="pv-num text-[11px] font-semibold text-[var(--pv-accent)]">
                    {item.nsuPct}% coletado
                    {item.etaSeconds
                      ? ` · termina em ~${Math.max(1, Math.ceil(item.etaSeconds / 60))} min`
                      : ''}
                  </p>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
