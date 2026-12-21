'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FileText, Loader2 } from 'lucide-react'
import type { Client } from '@shared/types'
import { formatCentsToBRL } from '@shared/currency'
import { resolveRevenuePeriod, type RevenuePeriodPreset } from '@shared/revenue-collection'
import { errorMessage } from '@/lib/api'
import { useSettings } from '@/lib/queries'
import {
  useCollectProtocoledRevenue,
  useRevenueProtocoledCandidates,
  useRevenueSummary,
} from '@/lib/revenue-queries'
// pdf-lib só carrega ao gerar (code-split sob demanda).
type GenerateRevenueDeclarationFn =
  (typeof import('@/lib/pdf/revenue-declaration'))['generateRevenueDeclaration']
const generateRevenueDeclaration: GenerateRevenueDeclarationFn = async (...args) =>
  (await import('@/lib/pdf/revenue-declaration')).generateRevenueDeclaration(...args)
import { saveReportPdf } from '@/lib/pdf/save-report'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

/**
 * Declaração de faturamento do cliente a partir do histórico de receitas.
 * Período padrão: últimos 12 meses; o operador pode escolher outro (até 60).
 */
export function ClientRevenueDeclarationDialog({
  client,
  open,
  onOpenChange,
}: {
  client: Client
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { data: settings } = useSettings()
  const [preset, setPreset] = React.useState<RevenuePeriodPreset>('last12')
  const [from, setFrom] = React.useState('')
  const [to, setTo] = React.useState('')
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (open) return
    setPreset('last12')
    setFrom('')
    setTo('')
    setBusy(false)
  }, [open])

  const period = React.useMemo(() => resolveRevenuePeriod({ preset, from, to }), [preset, from, to])
  const { data, isLoading } = useRevenueSummary(
    open && period.ok
      ? { clientId: client.id, from: period.period.from, to: period.period.to }
      : null,
    open,
  )

  const byCompetence = new Map((data?.months ?? []).map((month) => [month.competence, month]))
  const rows = period.ok
    ? period.months.map((competence) => ({
        competence,
        month: byCompetence.get(competence) ?? null,
      }))
    : []
  const hasValues = (data?.months.length ?? 0) > 0
  const candidates = useRevenueProtocoledCandidates(client.id, open && !isLoading && !hasValues)
  const collect = useCollectProtocoledRevenue()

  const collectFromDocuments = async () => {
    try {
      const result = await collect.mutateAsync(client.id)
      if (result.collected > 0) {
        toast.success(`${result.collected} documento(s) importado(s).`, {
          description: `${result.months} competência(s) atualizada(s) no histórico.`,
        })
      } else {
        toast.info('Nenhum faturamento novo encontrado nos documentos protocolados.', {
          description: `${result.examined} documento(s) analisado(s).`,
        })
      }
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const generate = async () => {
    if (!settings || !period.ok || !hasValues) return
    setBusy(true)
    try {
      const result = await generateRevenueDeclaration({
        client,
        periodMonths: period.months,
        periodLabel: period.label,
        months: data?.months ?? [],
        settings: { office: settings.office, letterhead: settings.letterhead },
        generatedAt: new Date(),
      })
      const slug = client.name.replace(/[^\p{L}\p{N}]+/gu, '-')
      const saved = await saveReportPdf({
        filename: `declaracao-faturamento-${slug}-${period.period.from}-${period.period.to}.pdf`,
        bytes: result.bytes,
        trackingCode: result.trackingCode,
        title: 'Declaracao de Faturamento',
      })
      if (saved.path) {
        toast.success('Declaração de faturamento gerada.', {
          description: `Código ${result.trackingCode} • rastreável em “Arquivos gerados”`,
        })
        onOpenChange(false)
      }
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] max-w-3xl flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-[var(--pv-accent)]" aria-hidden="true" />
            Declaração de faturamento
          </DialogTitle>
          <DialogDescription>
            {client.name} · gerada a partir das receitas coletadas das declarações.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
            Período
            <Select
              value={preset}
              onChange={(event) => setPreset(event.target.value as RevenuePeriodPreset)}
              aria-label="Período da declaração"
              className="min-w-44"
            >
              <option value="last12">Últimos 12 meses</option>
              <option value="custom">Período personalizado</option>
            </Select>
          </label>
          {preset === 'custom' ? (
            <>
              <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
                De
                <Input
                  type="month"
                  value={from}
                  onChange={(event) => setFrom(event.target.value)}
                  aria-label="Mês inicial"
                />
              </label>
              <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
                Até
                <Input
                  type="month"
                  value={to}
                  onChange={(event) => setTo(event.target.value)}
                  aria-label="Mês final"
                />
              </label>
            </>
          ) : null}
        </div>

        {!period.ok ? (
          <p role="alert" className="text-xs font-semibold text-[var(--pv-danger)]">
            {period.error}
          </p>
        ) : null}

        {!hasValues && !isLoading ? (
          <div className="rounded-xl border border-dashed border-[var(--pv-border-strong)] p-3 text-xs">
            {candidates.isLoading ? (
              <p className="text-[var(--pv-muted)]">Procurando documentos protocolados…</p>
            ) : (candidates.data?.candidates.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <p className="font-semibold">
                  {candidates.data?.candidates.length} documento(s) já protocolado(s) podem conter
                  faturamento:
                </p>
                <ul className="space-y-0.5 text-[var(--pv-muted)]">
                  {candidates.data?.candidates.slice(0, 5).map((candidate) => (
                    <li key={candidate.fileId} className="truncate">
                      • {candidate.fileName}
                      {candidate.competence
                        ? ` · ${candidate.competence.slice(5)}/${candidate.competence.slice(0, 4)}`
                        : ''}{' '}
                      · {candidate.templateName}
                    </li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void collectFromDocuments()}
                  disabled={collect.isPending}
                >
                  {collect.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Trazer dos documentos protocolados
                </Button>
              </div>
            ) : (
              <p className="text-[var(--pv-muted)]">
                Nenhum documento protocolado com coleta de faturamento atrelado a este cliente. No
                Robô, marque o bloco de faturamento no molde e protocole uma declaração.
              </p>
            )}
          </div>
        ) : null}

        <div className="pv-scroll min-h-0 flex-1 overflow-auto rounded-xl border border-[var(--pv-border)]">
          {isLoading ? (
            <p className="flex items-center gap-2 p-4 text-sm text-[var(--pv-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Carregando faturamento…
            </p>
          ) : !hasValues ? (
            <p className="p-4 text-sm text-[var(--pv-muted)]">
              Nenhuma receita registrada para este cliente no período. Colete declarações pelo Robô
              ou pela Conferência antes de gerar a declaração.
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-[var(--pv-panel-2)] text-left text-[11px] uppercase tracking-wide text-[var(--pv-muted)]">
                <tr>
                  <th className="px-3 py-2 font-bold">Competência</th>
                  <th className="px-3 py-2 font-bold">Origem</th>
                  <th className="px-3 py-2 text-right font-bold">Faturamento</th>
                  <th className="px-3 py-2 text-right font-bold">Diferença</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--pv-border)]">
                {rows.map(({ competence, month }) => (
                  <tr key={competence}>
                    <td className="px-3 py-1.5 font-mono text-xs">
                      {competence.slice(5)}/{competence.slice(0, 4)}
                    </td>
                    <td className="px-3 py-1.5 text-xs text-[var(--pv-muted)]">
                      {month?.sourceLabel ?? month?.source ?? 'Sem declaração'}
                      {month?.retificadora ? ' · retificadora' : ''}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {month ? formatCentsToBRL(month.valueCentavos) : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-xs text-[var(--pv-muted)]">
                      {month && month.deltaCentavos !== 0
                        ? formatCentsToBRL(month.deltaCentavos)
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-[var(--pv-panel-2)]">
                <tr>
                  <td colSpan={2} className="px-3 py-2 text-xs font-bold uppercase">
                    Total do período
                  </td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums">
                    {formatCentsToBRL(data?.totalCentavos ?? 0)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          )}
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancelar
          </Button>
          <Button onClick={() => void generate()} disabled={busy || !hasValues || !period.ok}>
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <FileText className="h-4 w-4" aria-hidden="true" />
            )}
            {busy ? 'Gerando…' : 'Gerar declaração'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
