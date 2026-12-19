'use client'

import * as React from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { NfseStateBadge } from '@/components/nfse/nfse-state-badge'
import { ColetasFilters } from './coletas-filters'
import {
  DIRECAO_LABEL,
  direcaoDaColeta,
  type ColetaContagens,
  type ColetaFiltro,
  type ColetaRow,
} from '@/lib/coletas-types'
import {
  compareText,
  nextSortDirection,
  sortRows,
  type SortDirection,
  type SortableColumn,
} from '@/lib/fiscal-table-sort'
import { useFlipRows } from '@/lib/use-flip-rows'

/**
 * Coluna ordenável: `SortableColumn` + rótulo do cabeçalho.
 */
type SortableColumnWithLabel<C> = SortableColumn<C> & { label: string }

/**
 * Tabela apresentacional da coleta NFS-e.
 *
 * Não busca dados: recebe linhas e callbacks. Cabeçalhos ordenáveis
 * (ciclo asc → desc) e animação FLIP da reordenação das linhas.
 */
export function ColetasTable({
  rows,
  title,
  filter,
  onFilterChange,
  counts,
  toolbar,
  onPreview,
  onDownloadXml,
  onDownloadPdf,
  onRemove,
  showCompany,
}: {
  rows: ColetaRow[]
  title: string
  filter: ColetaFiltro
  onFilterChange: (filtro: ColetaFiltro) => void
  counts: ColetaContagens
  toolbar?: React.ReactNode
  onPreview: (coleta: ColetaRow, formato: 'pdf' | 'xml') => void
  onDownloadXml: (coleta: ColetaRow) => void
  onDownloadPdf: (coleta: ColetaRow) => void
  onRemove?: (coleta: ColetaRow) => void
  /** Exibe a coluna Empresa (listagem global da Central). */
  showCompany?: boolean
}) {
  const [sortState, setSortState] = React.useState<{
    columnId: string | null
    direction: SortDirection | null
  }>({ columnId: null, direction: null })

  const allSortColumns: SortableColumnWithLabel<ColetaRow>[] = [
    {
      id: 'numero',
      label: 'Número',
      compare: (a, b) => compareText(a.numero, b.numero),
    },
    {
      id: 'empresa',
      label: 'Empresa',
      compare: (a, b) => compareText(a.clientName ?? a.clientId, b.clientName ?? b.clientId),
    },
    {
      id: 'emitente',
      label: 'Emitente',
      compare: (a, b) => compareText(a.emitenteNome, b.emitenteNome),
    },
    {
      id: 'competencia',
      label: 'Competência',
      compare: (a, b) => compareText(a.competencia, b.competencia),
    },
    {
      id: 'direcao',
      label: 'Direção',
      compare: (a, b) =>
        compareText(DIRECAO_LABEL[direcaoDaColeta(a)], DIRECAO_LABEL[direcaoDaColeta(b)]),
    },
    {
      id: 'situacao',
      label: 'Situação',
      compare: (a, b) => compareText(a.situacao, b.situacao),
    },
    {
      id: 'origem',
      label: 'Origem',
      compare: (a, b) => compareText(a.origem, b.origem),
    },
    {
      id: 'chave',
      label: 'Chave',
      compare: (a, b) => compareText(a.chaveAcesso, b.chaveAcesso),
    },
  ]
  const sortColumns: SortableColumnWithLabel<ColetaRow>[] = allSortColumns.filter(
    (col) => col.id !== 'empresa' || showCompany,
  )

  const handleSortClick = (columnId: string) => {
    setSortState((prev) => {
      const direction = nextSortDirection(prev.columnId === columnId ? prev.direction : null)
      return { columnId, direction }
    })
  }

  const sortKey = sortState.columnId ? `${sortState.columnId}:${sortState.direction}` : null
  useFlipRows(sortKey)

  const sortColumn = sortColumns.find((col) => col.id === sortState.columnId) ?? null
  const visibleRows = sortRows(rows, sortColumn, sortState.direction)

  return (
    <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-4 py-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
          {title}
        </p>
        <ColetasFilters value={filter} onChange={onFilterChange} counts={counts} />
        {toolbar ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">{toolbar}</div>
        ) : null}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-[var(--pv-border)] text-left text-xs text-[var(--pv-muted)]">
            {sortColumns.map((col) => {
              const active = sortState.columnId === col.id
              const isDescending = sortState.direction === 'desc'
              const Icon = active ? (isDescending ? ChevronDown : ChevronUp) : null
              return (
                <th
                  key={col.id}
                  className="cursor-pointer px-4 py-3 font-medium focus-visible:ring-2 focus-visible:ring-brand-500"
                  onClick={() => handleSortClick(col.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      handleSortClick(col.id)
                    }
                  }}
                  tabIndex={0}
                  aria-sort={active ? (isDescending ? 'descending' : 'ascending') : 'none'}
                >
                  {col.label}
                  {Icon ? <Icon size={14} aria-hidden="true" /> : null}
                </th>
              )
            })}
            <th className="px-4 py-3 text-right font-medium">Visualizar / PDF / XML</th>
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((coleta) => {
            const direcao = direcaoDaColeta(coleta)
            return (
              <tr
                key={coleta.id}
                data-flip-id={coleta.id}
                className="border-b border-[var(--pv-border)]/60"
              >
                <td className="px-4 py-3 font-mono text-xs">{coleta.numero ?? '—'}</td>
                {showCompany ? (
                  <td className="px-4 py-3">{coleta.clientName ?? coleta.clientId ?? '—'}</td>
                ) : null}
                <td className="px-4 py-3">{coleta.emitenteNome ?? '—'}</td>
                <td className="px-4 py-3">{coleta.competencia ?? '—'}</td>
                <td className="px-4 py-3">
                  <Badge
                    variant={
                      direcao === 'saida'
                        ? 'warning'
                        : direcao === 'indefinida'
                          ? 'secondary'
                          : 'success'
                    }
                    title="Classificação pela participação da empresa no documento fiscal"
                  >
                    {DIRECAO_LABEL[direcao]}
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
                <td className="px-4 py-3 font-mono text-xs">{coleta.chaveAcesso.slice(0, 10)}…</td>
                <td className="px-4 py-3 text-right">
                  <div className="inline-flex items-center justify-end gap-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!coleta.pdfRelativePath && !coleta.xmlRelativePath}
                      onClick={() => onPreview(coleta, coleta.pdfRelativePath ? 'pdf' : 'xml')}
                      title="Visualizar DANFSe/XML dentro do sistema"
                    >
                      Visualizar
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!coleta.xmlRelativePath}
                      onClick={() => onDownloadXml(coleta)}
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
                      onClick={() => onDownloadPdf(coleta)}
                      title={
                        coleta.pdfRelativePath
                          ? `Baixar PDF ${coleta.pdfOrigem === 'oficial' ? '(padrão nacional ADN)' : '(auxiliar local)'}: ${coleta.pdfRelativePath}`
                          : 'PDF ainda não arquivado'
                      }
                    >
                      PDF
                    </Button>
                    {onRemove ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onRemove(coleta)}
                        title="Remover do índice (arquivos canônicos preservados)"
                      >
                        Remover
                      </Button>
                    ) : null}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
