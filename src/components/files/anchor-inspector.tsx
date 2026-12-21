'use client'

import * as React from 'react'
import { documentAnchorSchema } from '@shared/contracts'
import { ANCHOR_CONFIDENCES, ANCHOR_STRATEGIES, DOCUMENT_ANCHOR_TYPES } from '@shared/constants'
import { FILES_UI_STRINGS } from '@/lib/files-api'
import { isWideRegion } from '@/lib/files/anchor-geometry'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Trash2, WandSparkles } from 'lucide-react'
import type { AnchorHit, AnchorSuggestion, DocumentAnchor } from '@shared/types'

const TYPE_LABELS: Record<DocumentAnchor['type'], string> = {
  competence: 'Competência',
  documentType: 'Tipo de documento',
  clientName: 'Razão social do cliente',
  protocol: 'Protocolo',
  partner: 'Parceiro',
  value: 'Valor',
  revenue: 'Faturamento',
  free: 'Livre',
}
const STRATEGY_LABELS: Record<DocumentAnchor['strategy'], string> = {
  'region-text': 'Região ampla — ler todo o texto dentro',
  'label-right': 'Rótulo pequeno — valor à direita',
  'label-below': 'Rótulo pequeno — valor abaixo',
  nearest: 'Valor mais próximo do centro',
  regex: 'Expressão regular (regex)',
}

export interface AnchorInspectorProps {
  anchor: DocumentAnchor | null
  hit?: AnchorHit
  suggestions: AnchorSuggestion[]
  snapEnabled: boolean
  onSnapChange: (enabled: boolean) => void
  onChange: (anchor: DocumentAnchor) => void
  onRemove: () => void
  onAddSuggestion: (suggestion: AnchorSuggestion) => void
  onApplyTo: (scope: 'page' | 'all' | 'range', from?: number, to?: number) => void
  currentPage: number
  pageCount: number
}

export function AnchorInspector({
  anchor,
  hit,
  suggestions,
  snapEnabled,
  onSnapChange,
  onChange,
  onRemove,
  onAddSuggestion,
  onApplyTo,
  currentPage,
  pageCount,
}: AnchorInspectorProps) {
  const [rangeFrom, setRangeFrom] = React.useState(currentPage)
  const [rangeTo, setRangeTo] = React.useState(currentPage)

  if (!anchor) {
    return (
      <aside className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 text-sm text-[var(--pv-muted)]">
        <h3 className="mb-2 text-[15px] font-bold text-[var(--pv-text)]">Inspetor da âncora</h3>
        <p>{FILES_UI_STRINGS.dragToMark}</p>
        <p className="mt-2 text-xs">
          Selecione uma âncora para ajustar tipo, estratégia e formato esperado.
        </p>
        <div className="mt-4 space-y-2">
          {suggestions.map((suggestion, index) => (
            <Button
              key={`${suggestion.fieldName}-${index}`}
              type="button"
              variant="outline"
              size="sm"
              className="w-full justify-start"
              onClick={() => onAddSuggestion(suggestion)}
            >
              <WandSparkles className="h-4 w-4" aria-hidden="true" />
              {suggestion.textPreview
                ? `${suggestion.textPreview.slice(0, 40)}…`
                : `Sugestão ${index + 1}`}
            </Button>
          ))}
        </div>
      </aside>
    )
  }

  const parsed = documentAnchorSchema.safeParse(anchor)
  const firstIssue = parsed.success ? null : parsed.error.issues[0]?.message
  const wide = isWideRegion(anchor.bbox)
  const tone =
    hit && hit.confidence >= 90
      ? 'success'
      : hit && hit.confidence >= 70
        ? 'warning'
        : hit
          ? 'danger'
          : 'secondary'

  const patch = (value: Partial<DocumentAnchor>) => onChange({ ...anchor, ...value })

  return (
    <aside className="space-y-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[15px] font-bold">Inspetor da âncora</h3>
        <Badge variant={tone} aria-live="polite">
          {hit ? `Prévia: ${hit.confidence}%` : 'Sem prévia'}
        </Badge>
      </div>

      <label className="block space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
        Nome do campo
        <Input
          value={anchor.fieldName}
          maxLength={80}
          onChange={(event) => patch({ fieldName: event.target.value })}
          aria-label="Nome do campo"
        />
      </label>

      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
          Tipo
          <Select
            value={anchor.type}
            onChange={(event) => patch({ type: event.target.value as DocumentAnchor['type'] })}
            aria-label="Tipo da âncora"
          >
            {DOCUMENT_ANCHOR_TYPES.map((type) => (
              <option key={type} value={type}>
                {TYPE_LABELS[type]}
              </option>
            ))}
          </Select>
        </label>
        <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
          Confiança
          <Select
            value={anchor.confidence}
            onChange={(event) =>
              patch({ confidence: event.target.value as DocumentAnchor['confidence'] })
            }
            aria-label="Confiança da âncora"
          >
            {ANCHOR_CONFIDENCES.map((value) => (
              <option key={value} value={value}>
                {value === 'high' ? 'Alta' : value === 'medium' ? 'Média' : 'Baixa'}
              </option>
            ))}
          </Select>
        </label>
      </div>

      <label className="block space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
        Estratégia de extração
        <Select
          value={anchor.strategy}
          onChange={(event) =>
            patch({ strategy: event.target.value as DocumentAnchor['strategy'] })
          }
          aria-label="Estratégia de extração"
        >
          {ANCHOR_STRATEGIES.map((strategy) => (
            <option key={strategy} value={strategy}>
              {STRATEGY_LABELS[strategy]}
            </option>
          ))}
        </Select>
      </label>
      {wide ? (
        <p className="rounded-lg border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] px-3 py-2 text-xs text-[var(--pv-accent)]">
          {FILES_UI_STRINGS.wideRegion}
        </p>
      ) : null}

      {anchor.strategy === 'regex' ? (
        <label className="block space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
          Pattern (regex)
          <Input
            value={anchor.pattern ?? ''}
            maxLength={200}
            onChange={(event) => patch({ pattern: event.target.value || undefined })}
            aria-label="Pattern da regex"
          />
        </label>
      ) : null}

      <label className="block space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
        Texto âncora (opcional)
        <Input
          value={anchor.anchorText ?? ''}
          maxLength={200}
          placeholder="Deixe vazio para âncora por região"
          onChange={(event) => patch({ anchorText: event.target.value || undefined })}
          aria-label="Texto âncora"
        />
      </label>

      <label className="block space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
        Formato esperado
        <Input
          value={anchor.expectedFormat ?? ''}
          maxLength={60}
          placeholder="Ex.: MM.AAAA"
          onChange={(event) => patch({ expectedFormat: event.target.value || undefined })}
          aria-label="Formato esperado"
        />
      </label>

      <label className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-[var(--pv-border)] px-3 text-xs font-semibold text-[var(--pv-muted)]">
        Multilinha
        <Switch
          checked={anchor.multiline}
          onCheckedChange={(checked) => patch({ multiline: checked })}
          aria-label="Leitura multilinha"
        />
      </label>
      <label className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-[var(--pv-border)] px-3 text-xs font-semibold text-[var(--pv-muted)]">
        Ajustar ao texto detectado (snap)
        <Switch
          checked={snapEnabled}
          onCheckedChange={onSnapChange}
          aria-label="Ajustar ao texto detectado"
        />
      </label>

      <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/50 p-3">
        <p className="text-xs font-bold text-[var(--pv-muted)]">Prévia ao vivo</p>
        <p className="mt-1 break-words text-sm font-semibold" aria-live="polite">
          {hit ? hit.value : FILES_UI_STRINGS.noText}
        </p>
      </div>
      {firstIssue ? (
        <p role="alert" className="text-xs font-semibold text-[var(--pv-danger)]">
          {firstIssue}
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onApplyTo('page')}
          disabled={currentPage > pageCount}
        >
          Aplicar à página
        </Button>
        <Button variant="secondary" size="sm" onClick={() => onApplyTo('all')}>
          Todas as páginas
        </Button>
      </div>
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1 space-y-1 text-[11px] font-semibold text-[var(--pv-muted)]">
          Da página
          <Input
            type="number"
            min={1}
            max={pageCount}
            value={rangeFrom}
            onChange={(event) => setRangeFrom(Number(event.target.value))}
            aria-label="Página inicial"
          />
        </label>
        <label className="min-w-0 flex-1 space-y-1 text-[11px] font-semibold text-[var(--pv-muted)]">
          Até
          <Input
            type="number"
            min={1}
            max={pageCount}
            value={rangeTo}
            onChange={(event) => setRangeTo(Number(event.target.value))}
            aria-label="Página final"
          />
        </label>
        <Button
          variant="soft"
          size="sm"
          onClick={() => onApplyTo('range', rangeFrom, rangeTo)}
          className="shrink-0"
        >
          Aplicar
        </Button>
      </div>

      <Button variant="destructive" size="sm" className="w-full" onClick={onRemove}>
        <Trash2 className="h-4 w-4" aria-hidden="true" />
        Remover âncora
      </Button>

      {suggestions.length > 0 ? (
        <div className="space-y-1.5 border-t border-[var(--pv-border)] pt-3">
          <p className="text-xs font-bold text-[var(--pv-muted)]">Sugestões detectadas</p>
          {suggestions.slice(0, 6).map((suggestion, index) => (
            <Button
              key={`${suggestion.fieldName}-${index}`}
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start text-wrap"
              onClick={() => onAddSuggestion(suggestion)}
            >
              <WandSparkles className="h-4 w-4" aria-hidden="true" />
              {TYPE_LABELS[suggestion.type]}: {suggestion.textPreview?.slice(0, 32) ?? 'região'}
            </Button>
          ))}
        </div>
      ) : null}
    </aside>
  )
}
