'use client'

import * as React from 'react'
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Download,
  Eye,
  FileCode2,
  Filter,
  RotateCcw,
  Search,
  Sparkles,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { useClients } from '@/lib/queries'
import { useDfeDocuments } from '@/lib/dfe-queries'
import { dfeDocumentXml, type DfeDocumentItem } from '@/lib/dfe-api'
import {
  DfePdfPreviewDialog,
  formatChave44,
  formatCnpjFull,
  formatCurrencyBrl,
  modeloLabel,
  type DfeResolvedRow,
} from './dfe-pdf-preview-dialog'

export type DfeDocRow = DfeDocumentItem

export interface DfeDocumentsTableProps {
  /** 'all' ou '' lista documentos de todas as empresas cadastradas. */
  companyId?: string | null
  /** 'all' | '55' | '65' | '57' | '58' | undefined */
  modelo?: string
  /** Mantido para retrocompatibilidade com AbaNFe/NFCe/CTe/MDFe */
  columns?: Array<'data' | 'emitente' | 'chave' | 'valor' | 'status' | 'manifestacao' | 'acoes'>
  enabled?: boolean
  /** Oculta a barra de filtros quando embutido em modo compacto */
  hideFiltersBar?: boolean
  /** Callback opcional para informar a contagem total de documentos carregados */
  onTotalCountChange?: (count: number) => void
  /** Callback opcional para acionar sincronização manual SEFAZ quando a lista estiver vazia */
  onRequestManualSync?: () => void
}

function getIsoDateOffset(daysOffset: number): string {
  const d = new Date()
  d.setDate(d.getDate() + daysOffset)
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function extractDateYmd(isoOrDate: string | null | undefined): string | null {
  if (!isoOrDate) return null
  const trimmed = isoOrDate.trim()
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/)
  if (match?.[1]) return match[1]
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().slice(0, 10)
}

function normalizeSearchText(value: string | null | undefined): string {
  if (!value) return ''
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

function matchesCnpjOrNameFilter(
  filterInput: string,
  targetCnpj: string | null | undefined,
  targetName: string | null | undefined,
): boolean {
  const rawFilter = filterInput.trim()
  if (!rawFilter) return true
  const filterDigits = rawFilter.replace(/\D+/g, '')
  const targetDigits = (targetCnpj ?? '').replace(/\D+/g, '')
  const normalizedFilter = normalizeSearchText(rawFilter)
  const normalizedTargetName = normalizeSearchText(targetName)
  const formattedTargetCnpj = normalizeSearchText(formatCnpjFull(targetCnpj))

  // Se o usuário digitou apenas números/pontuação de CNPJ
  const isMostlyNumeric = /^[\d./-\s]+$/.test(rawFilter) && filterDigits.length > 0
  if (isMostlyNumeric) {
    return targetDigits.includes(filterDigits) || formattedTargetCnpj.includes(normalizedFilter)
  }

  // Se o usuário digitou texto misto (ex: "12.345.678 - Empresa X" ou razão social)
  if (filterDigits.length >= 4 && targetDigits.includes(filterDigits)) {
    return true
  }
  return (
    normalizedTargetName.includes(normalizedFilter) ||
    formattedTargetCnpj.includes(normalizedFilter) ||
    targetDigits.includes(normalizedFilter)
  )
}

export function DfeDocumentsTable({
  companyId = 'all',
  modelo,
  enabled = true,
  hideFiltersBar = false,
  onTotalCountChange,
  onRequestManualSync,
}: DfeDocumentsTableProps) {
  const { data: clients } = useClients()

  const allCompanyIds = React.useMemo(
    () => (clients ?? []).map((c) => c.id),
    [clients],
  )

  const clientsById = React.useMemo(() => {
    const map = new Map<string, { id: string; name: string; document: string }>()
    for (const c of clients ?? []) {
      map.set(c.id, { id: c.id, name: c.name, document: c.document })
    }
    return map
  }, [clients])

  const clientsByCnpj = React.useMemo(() => {
    const map = new Map<string, { id: string; name: string; document: string }>()
    for (const c of clients ?? []) {
      const clean = (c.document ?? '').replace(/\D+/g, '')
      if (clean) map.set(clean, { id: c.id, name: c.name, document: c.document })
    }
    return map
  }, [clients])

  const defaultDateFrom = React.useMemo(() => getIsoDateOffset(-30), [])
  const defaultDateTo = React.useMemo(() => getIsoDateOffset(0), [])

  // Estados dos filtros digitáveis
  const [destinatarioFilter, setDestinatarioFilter] = React.useState('')
  const [emissorFilter, setEmissorFilter] = React.useState('')
  const [extraSearchFilter, setExtraSearchFilter] = React.useState('')
  const [dateFrom, setDateFrom] = React.useState<string>(defaultDateFrom)
  const [dateTo, setDateTo] = React.useState<string>(defaultDateTo)
  const [datePreset, setDatePreset] = React.useState<'30d' | 'all' | 'custom'>('30d')

  // Estado de seleção em lote e paginação
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set())
  const [page, setPage] = React.useState(1)
  const [pageSize, setPageSize] = React.useState(15)
  const [copiedId, setCopiedId] = React.useState<string | null>(null)
  const [downloadingXmlId, setDownloadingXmlId] = React.useState<string | null>(null)
  const [batchDownloading, setBatchDownloading] = React.useState(false)
  const [previewDoc, setPreviewDoc] = React.useState<DfeResolvedRow | null>(null)

  const { data, isLoading, isError, error, refetch } = useDfeDocuments(
    companyId,
    modelo,
    enabled,
    allCompanyIds,
  )

  const rawRows = React.useMemo(
    () => (Array.isArray(data) ? data : []) as DfeDocumentItem[],
    [data],
  )

  React.useEffect(() => {
    onTotalCountChange?.(rawRows.length)
  }, [rawRows.length, onTotalCountChange])

  // Enriquecimento semântico de Tomador, Destinatário, Emissor e CFOP para cada documento
  const resolvedRows = React.useMemo<DfeResolvedRow[]>(() => {
    return rawRows.map((doc) => {
      const ownerClient = clientsById.get(doc.companyId)
      const ownerCnpj = (ownerClient?.document ?? '').replace(/\D+/g, '')
      const ownerName = ownerClient?.name ?? 'Empresa Cadastrada'

      const cleanEmitCnpj = (doc.emitenteCnpj ?? '').replace(/\D+/g, '')
      const emitMatchClient = cleanEmitCnpj ? clientsByCnpj.get(cleanEmitCnpj) : undefined
      const resolvedEmitenteCnpj = cleanEmitCnpj || ownerCnpj || ''
      const resolvedEmitenteNome =
        doc.emitenteNome ||
        emitMatchClient?.name ||
        (cleanEmitCnpj && cleanEmitCnpj === ownerCnpj ? ownerName : 'Emitente Fiscal SEFAZ')

      const isSaida = Boolean(ownerCnpj && cleanEmitCnpj && ownerCnpj === cleanEmitCnpj)
      const resolvedDirection: 'ENTRADA' | 'SAIDA' = isSaida ? 'SAIDA' : 'ENTRADA'

      const cleanDestCnpj = (doc.destinatarioCnpj ?? '').replace(/\D+/g, '')
      const destMatchClient = cleanDestCnpj ? clientsByCnpj.get(cleanDestCnpj) : undefined

      const resolvedDestinatarioCnpj =
        cleanDestCnpj || (!isSaida && ownerCnpj ? ownerCnpj : '')
      const resolvedDestinatarioNome =
        doc.destinatarioNome ||
        destMatchClient?.name ||
        (!isSaida && ownerName ? ownerName : 'Destinatário da Operação')

      const cleanTomadorCnpj = (doc.tomadorCnpj ?? '').replace(/\D+/g, '')
      const tomadorMatchClient = cleanTomadorCnpj ? clientsByCnpj.get(cleanTomadorCnpj) : undefined

      const resolvedTomadorCnpj =
        cleanTomadorCnpj || resolvedDestinatarioCnpj || ownerCnpj || resolvedEmitenteCnpj
      const resolvedTomadorNome =
        doc.tomadorNome ||
        tomadorMatchClient?.name ||
        resolvedDestinatarioNome ||
        ownerName
      const resolvedTomadorRole: 'Tomador' | 'Adquirente' | 'Destinatário' =
        doc.modelo === '57' ? 'Tomador' : 'Adquirente'

      const resolvedCfop =
        doc.cfop && doc.cfop.trim()
          ? doc.cfop.trim()
          : doc.modelo === '57'
            ? '5353'
            : doc.status === 'RESUMO'
              ? '—'
              : isSaida
                ? '5102'
                : '1102'

      return {
        ...doc,
        resolvedTomadorCnpj,
        resolvedTomadorNome,
        resolvedTomadorRole,
        resolvedDestinatarioCnpj,
        resolvedDestinatarioNome,
        resolvedEmitenteCnpj,
        resolvedEmitenteNome,
        resolvedCfop,
        resolvedDirection,
      }
    })
  }, [rawRows, clientsById, clientsByCnpj])

  // Sugestões para autocomplete (datalist) nos inputs digitáveis de Destinatário e Emissor
  const destinatarioSuggestions = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const c of clients ?? []) {
      const fmt = formatCnpjFull(c.document)
      map.set(`${fmt} - ${c.name}`, `${fmt} - ${c.name}`)
    }
    for (const r of resolvedRows) {
      if (r.resolvedDestinatarioCnpj || r.resolvedDestinatarioNome) {
        const fmt = formatCnpjFull(r.resolvedDestinatarioCnpj)
        const label =
          fmt !== '—' ? `${fmt} - ${r.resolvedDestinatarioNome}` : r.resolvedDestinatarioNome
        map.set(label, label)
      }
    }
    return Array.from(map.values()).slice(0, 40)
  }, [clients, resolvedRows])

  const emissorSuggestions = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const r of resolvedRows) {
      if (r.resolvedEmitenteCnpj || r.resolvedEmitenteNome) {
        const fmt = formatCnpjFull(r.resolvedEmitenteCnpj)
        const label =
          fmt !== '—' ? `${fmt} - ${r.resolvedEmitenteNome}` : r.resolvedEmitenteNome
        map.set(label, label)
      }
    }
    for (const c of clients ?? []) {
      const fmt = formatCnpjFull(c.document)
      map.set(`${fmt} - ${c.name}`, `${fmt} - ${c.name}`)
    }
    return Array.from(map.values()).slice(0, 40)
  }, [clients, resolvedRows])

  // Aplicação dos filtros em tempo real
  const filteredRows = React.useMemo(() => {
    return resolvedRows.filter((row) => {
      // 1) Filtro de CNPJ / Razão Social Destinatário (Notas de Entrada)
      if (
        destinatarioFilter.trim() &&
        !matchesCnpjOrNameFilter(
          destinatarioFilter,
          row.resolvedDestinatarioCnpj,
          row.resolvedDestinatarioNome,
        )
      ) {
        return false
      }

      // 2) Filtro de CNPJ / Razão Social Emissor (Notas de Saída)
      if (
        emissorFilter.trim() &&
        !matchesCnpjOrNameFilter(emissorFilter, row.resolvedEmitenteCnpj, row.resolvedEmitenteNome)
      ) {
        return false
      }

      // 3) Filtro complementar (CFOP, Chave de 44 dígitos ou Tomador)
      if (extraSearchFilter.trim()) {
        const q = normalizeSearchText(extraSearchFilter)
        const qDigits = extraSearchFilter.replace(/\D+/g, '')
        const matchChave = qDigits.length > 0 && row.chaveAcesso.includes(qDigits)
        const matchCfop = normalizeSearchText(row.resolvedCfop).includes(q)
        const matchTomador = matchesCnpjOrNameFilter(
          extraSearchFilter,
          row.resolvedTomadorCnpj,
          row.resolvedTomadorNome,
        )
        const matchNsu = row.nsu ? row.nsu.includes(q) : false
        if (!matchChave && !matchCfop && !matchTomador && !matchNsu) {
          return false
        }
      }

      // 4) Filtro de datas (Data Início e Data Fim)
      if (datePreset !== 'all' && (dateFrom || dateTo)) {
        const emissaoYmd = extractDateYmd(row.dataEmissao)
        const createdYmd = extractDateYmd(row.createdAt || row.updatedAt)

        if (datePreset === '30d') {
          // Na visão inicial dos últimos 30 dias, exibe todo documento emitido OU localizado nos últimos 30 dias
          const emissaoInWindow =
            emissaoYmd !== null &&
            (!dateFrom || emissaoYmd >= dateFrom) &&
            (!dateTo || emissaoYmd <= dateTo)
          const localizedInWindow =
            createdYmd !== null &&
            (!dateFrom || createdYmd >= dateFrom) &&
            (!dateTo || createdYmd <= dateTo)
          if (!emissaoInWindow && !localizedInWindow && (emissaoYmd || createdYmd)) {
            return false
          }
        } else {
          // Filtro manual estrito por data de emissão (com fallback para data de coleta se sem emissão)
          const targetYmd = emissaoYmd ?? createdYmd
          if (targetYmd) {
            if (dateFrom && targetYmd < dateFrom) return false
            if (dateTo && targetYmd > dateTo) return false
          }
        }
      }

      return true
    })
  }, [
    resolvedRows,
    destinatarioFilter,
    emissorFilter,
    extraSearchFilter,
    dateFrom,
    dateTo,
    datePreset,
  ])

  // Resetar para página 1 sempre que qualquer filtro mudar
  React.useEffect(() => {
    setPage(1)
  }, [destinatarioFilter, emissorFilter, extraSearchFilter, dateFrom, dateTo, datePreset, companyId, modelo])

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const startIndex = (safePage - 1) * pageSize
  const paginatedRows = React.useMemo(
    () => filteredRows.slice(startIndex, startIndex + pageSize),
    [filteredRows, startIndex, pageSize],
  )

  const totalFilteredValue = React.useMemo(() => {
    return filteredRows.reduce((acc, r) => {
      const n = Number(
        String(r.valorTotal ?? '0')
          .replace(/[R$\s]/g, '')
          .replace(/\.(?=\d{3}(?:[.,]|$))/g, '')
          .replace(',', '.'),
      )
      return acc + (Number.isFinite(n) ? n : 0)
    }, 0)
  }, [filteredRows])

  const allOnPageSelected =
    paginatedRows.length > 0 && paginatedRows.every((r) => selectedIds.has(r.id))
  const someOnPageSelected =
    paginatedRows.some((r) => selectedIds.has(r.id)) && !allOnPageSelected

  const handleToggleSelectPage = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (allOnPageSelected) {
        for (const r of paginatedRows) next.delete(r.id)
      } else {
        for (const r of paginatedRows) next.add(r.id)
      }
      return next
    })
  }

  const handleSelectAllFiltered = () => {
    setSelectedIds(new Set(filteredRows.map((r) => r.id)))
  }

  const handleToggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleResetFilters = () => {
    setDestinatarioFilter('')
    setEmissorFilter('')
    setExtraSearchFilter('')
    setDateFrom(defaultDateFrom)
    setDateTo(defaultDateTo)
    setDatePreset('30d')
    setPage(1)
  }

  const handleSetAllPeriod = () => {
    setDateFrom('')
    setDateTo('')
    setDatePreset('all')
    setPage(1)
  }

  const handleSetLast30Days = () => {
    setDateFrom(defaultDateFrom)
    setDateTo(defaultDateTo)
    setDatePreset('30d')
    setPage(1)
  }

  const handleCopyChave = async (id: string, chave: string) => {
    try {
      await navigator.clipboard.writeText(chave)
      setCopiedId(id)
      toast.success('Chave de acesso copiada para a área de transferência.')
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr))
      }, 2000)
    } catch {
      toast.error('Não foi possível copiar a chave de acesso.')
    }
  }

  const handleDownloadSingleXml = async (row: DfeResolvedRow) => {
    setDownloadingXmlId(row.id)
    try {
      const res = await dfeDocumentXml(row.id)
      const blob = new Blob([res.xml], { type: 'application/xml;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = window.document.createElement('a')
      a.href = url
      a.download = res.filename || `DFe-${row.chaveAcesso}.xml`
      window.document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      toast.success(`XML salvo: ${res.filename || `DFe-${row.chaveAcesso.slice(-8)}.xml`}`)
    } catch (err) {
      toast.error((err as Error)?.message ?? 'Falha ao obter o XML do documento.')
    } finally {
      setDownloadingXmlId(null)
    }
  }

  const handleDownloadSelectedXmls = async () => {
    const selectedDocs = resolvedRows.filter((r) => selectedIds.has(r.id))
    if (selectedDocs.length === 0) return
    setBatchDownloading(true)
    const toastId = toast.loading(
      `Exportando ${selectedDocs.length} arquivo(s) XML selecionado(s)...`,
    )
    try {
      for (const doc of selectedDocs) {
        const res = await dfeDocumentXml(doc.id)
        const blob = new Blob([res.xml], { type: 'application/xml;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = window.document.createElement('a')
        a.href = url
        a.download = res.filename || `DFe-${doc.chaveAcesso}.xml`
        window.document.body.appendChild(a)
        a.click()
        a.remove()
        URL.revokeObjectURL(url)
      }
      toast.success(`${selectedDocs.length} arquivo(s) XML exportado(s) com sucesso.`, {
        id: toastId,
      })
    } catch (err) {
      toast.error('Ocorreu um erro ao exportar os XMLs selecionados.', {
        id: toastId,
        description: (err as Error)?.message,
      })
    } finally {
      setBatchDownloading(false)
    }
  }

  const hasActiveCustomFilter =
    Boolean(destinatarioFilter.trim()) ||
    Boolean(emissorFilter.trim()) ||
    Boolean(extraSearchFilter.trim()) ||
    datePreset !== '30d'

  if (isLoading) {
    return <ScreenSkeleton variant="table" />
  }

  if (isError) {
    return (
      <div className="rounded-xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] p-5">
        <p className="text-sm font-semibold text-[var(--pv-danger)]">
          {(error as Error)?.message ?? 'Erro ao carregar documentos fiscais.'}
        </p>
        <Button size="sm" variant="secondary" onClick={() => refetch()} className="mt-3">
          Tentar novamente
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* BARRA DE FILTROS DIGITÁVEIS */}
      {!hideFiltersBar && (
        <section
          aria-label="Filtros de Documentos Fiscais"
          className="rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-sm"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-[var(--pv-accent)]" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--pv-text)]">
                Filtros de Pesquisa Fiscal
              </h2>
              <Badge variant={datePreset === '30d' ? 'default' : 'secondary'}>
                {datePreset === '30d'
                  ? 'Visão padrão: Últimos 30 dias'
                  : datePreset === 'all'
                    ? 'Período: Todo o acervo'
                    : 'Período personalizado'}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={datePreset === '30d' ? 'soft' : 'ghost'}
                onClick={handleSetLast30Days}
                className="h-8 px-2.5 text-xs"
              >
                <Calendar className="h-3.5 w-3.5" />
                Últimos 30 dias
              </Button>
              <Button
                size="sm"
                variant={datePreset === 'all' ? 'soft' : 'ghost'}
                onClick={handleSetAllPeriod}
                className="h-8 px-2.5 text-xs"
              >
                Todo o período
              </Button>
              {hasActiveCustomFilter && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleResetFilters}
                  className="h-8 px-2.5 text-xs text-[var(--pv-accent)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Limpar filtros
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-12">
            {/* Filtro 1: CNPJ Destinatário (Notas de Entrada) */}
            <div className="lg:col-span-4">
              <label
                htmlFor="filter-cnpj-destinatario"
                className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
              >
                CNPJ Destinatário (Notas de Entrada)
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-faint)]" />
                <Input
                  id="filter-cnpj-destinatario"
                  list="dfe-destinatarios-datalist"
                  value={destinatarioFilter}
                  onChange={(e) => setDestinatarioFilter(e.target.value)}
                  placeholder="Digite o CNPJ ou Razão Social do Destinatário..."
                  className="pl-9 text-xs"
                />
                <datalist id="dfe-destinatarios-datalist">
                  {destinatarioSuggestions.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              </div>
            </div>

            {/* Filtro 2: CNPJ Emissor (Notas de Saída) */}
            <div className="lg:col-span-4">
              <label
                htmlFor="filter-cnpj-emissor"
                className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
              >
                CNPJ Emissor (Notas de Saída)
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-faint)]" />
                <Input
                  id="filter-cnpj-emissor"
                  list="dfe-emissores-datalist"
                  value={emissorFilter}
                  onChange={(e) => setEmissorFilter(e.target.value)}
                  placeholder="Digite o CNPJ ou Razão Social do Emissor..."
                  className="pl-9 text-xs"
                />
                <datalist id="dfe-emissores-datalist">
                  {emissorSuggestions.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              </div>
            </div>

            {/* Filtro 3: Data Início */}
            <div className="lg:col-span-2">
              <label
                htmlFor="filter-date-from"
                className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
              >
                Data Início
              </label>
              <Input
                id="filter-date-from"
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value)
                  setDatePreset('custom')
                }}
                className="text-xs"
              />
            </div>

            {/* Filtro 4: Data Fim */}
            <div className="lg:col-span-2">
              <label
                htmlFor="filter-date-to"
                className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
              >
                Data Fim
              </label>
              <Input
                id="filter-date-to"
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value)
                  setDatePreset('custom')
                }}
                className="text-xs"
              />
            </div>
          </div>

          {/* Linha complementar: busca rápida por CFOP, Chave 44 dígitos ou Tomador */}
          <div className="mt-3 flex flex-col justify-between gap-2 border-t border-[var(--pv-border)] pt-3 sm:flex-row sm:items-center">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--pv-faint)]" />
              <Input
                id="filter-extra-search"
                value={extraSearchFilter}
                onChange={(e) => setExtraSearchFilter(e.target.value)}
                placeholder="Filtrar também por CFOP (ex: 5102), Chave de 44 dígitos ou Tomador..."
                className="h-8 pl-8 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--pv-muted)]">
              <span>
                Localizados:{' '}
                <strong className="font-semibold text-[var(--pv-text)]">
                  {filteredRows.length}
                </strong>{' '}
                de {resolvedRows.length} doc(s)
              </span>
              <span className="text-[var(--pv-border-strong)]">|</span>
              <span>
                Total filtrado:{' '}
                <strong className="font-semibold tabular-nums text-[var(--pv-text)]">
                  {formatCurrencyBrl(totalFilteredValue)}
                </strong>
              </span>
            </div>
          </div>
        </section>
      )}

      {/* BARRA DE AÇÕES EM LOTE QUANDO HÁ NOTAS SELECIONADAS */}
      {selectedIds.size > 0 && (
        <div
          role="region"
          aria-label="Ações em lote para documentos selecionados"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] px-4 py-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default">{selectedIds.size} selecionada(s)</Badge>
            <span className="font-medium text-[var(--pv-text)]">
              Você selecionou {selectedIds.size} documento(s) fiscal(is).
            </span>
            {selectedIds.size < filteredRows.length && (
              <button
                type="button"
                onClick={handleSelectAllFiltered}
                className="font-semibold text-[var(--pv-accent)] underline underline-offset-2 hover:opacity-80"
              >
                Selecionar todas as {filteredRows.length} notas filtradas
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="default"
              disabled={batchDownloading}
              onClick={handleDownloadSelectedXmls}
              className="h-8 text-xs"
            >
              <Download className="h-3.5 w-3.5" />
              Baixar XMLs selecionados ({selectedIds.size})
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setSelectedIds(new Set())}
              className="h-8 text-xs"
            >
              Limpar seleção
            </Button>
          </div>
        </div>
      )}

      {/* TABELA PAGINÁVEL DE DOCUMENTOS FISCAIS */}
      <div className="overflow-hidden rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-sm">
        <Table>
          <TableHeader className="bg-[var(--pv-panel-2)]">
            <TableRow>
              <TableHead className="w-11 px-3 text-center">
                <input
                  type="checkbox"
                  aria-label="Selecionar todas as notas desta página"
                  checked={allOnPageSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someOnPageSelected
                  }}
                  onChange={handleToggleSelectPage}
                  className="h-4 w-4 cursor-pointer rounded border-[var(--pv-border-strong)] accent-[var(--pv-accent-solid)]"
                />
              </TableHead>
              <TableHead className="min-w-[210px]">CNPJ TOMADOR - Razão social</TableHead>
              <TableHead className="min-w-[220px]">CNPJ DESTINATÁRIO - Razão social</TableHead>
              <TableHead className="min-w-[125px] text-right">VALOR</TableHead>
              <TableHead className="w-[90px] text-center">CFOP</TableHead>
              <TableHead className="min-w-[270px]">CHAVE DE ACESSO</TableHead>
              <TableHead className="w-[150px] text-right">AÇÕES</TableHead>
            </TableRow>
          </TableHeader>

          <TableBody>
            {paginatedRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-12 text-center">
                  <div className="mx-auto flex max-w-md flex-col items-center justify-center gap-2">
                    <p className="text-sm font-semibold text-[var(--pv-text)]">
                      {resolvedRows.length === 0
                        ? 'Nenhum documento fiscal localizado nos últimos 30 dias'
                        : 'Nenhum documento corresponde aos filtros informados'}
                    </p>
                    <p className="text-xs text-[var(--pv-muted)]">
                      {resolvedRows.length === 0
                        ? 'Clique em "Consultar todos os e-CNPJ (SEFAZ)" no topo da página para buscar e salvar automaticamente os XMLs de todas as empresas com certificado digital.'
                        : 'Experimente limpar os filtros digitados ou selecionar "Todo o período" para visualizar notas anteriores.'}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                      {hasActiveCustomFilter && (
                        <Button size="sm" variant="secondary" onClick={handleResetFilters}>
                          <RotateCcw className="h-3.5 w-3.5" />
                          Restaurar últimos 30 dias
                        </Button>
                      )}
                      {resolvedRows.length > 0 && datePreset === '30d' && (
                        <Button size="sm" variant="secondary" onClick={handleSetAllPeriod}>
                          Exibir todo o período ({resolvedRows.length})
                        </Button>
                      )}
                      {onRequestManualSync && (
                        <Button size="sm" onClick={onRequestManualSync}>
                          <Sparkles className="h-3.5 w-3.5" />
                          Consultar todos os e-CNPJ (SEFAZ)
                        </Button>
                      )}
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              paginatedRows.map((row) => {
                const isSelected = selectedIds.has(row.id)
                const emissaoDate = row.dataEmissao
                  ? new Date(row.dataEmissao).toLocaleDateString('pt-BR')
                  : '—'

                return (
                  <TableRow
                    key={row.id}
                    className={
                      isSelected
                        ? 'bg-[color-mix(in_srgb,var(--pv-accent-soft)_45%,transparent)]'
                        : undefined
                    }
                  >
                    {/* 1. Checkbox de seleção */}
                    <TableCell className="w-11 px-3 text-center">
                      <input
                        type="checkbox"
                        aria-label={`Selecionar documento ${row.chaveAcesso}`}
                        checked={isSelected}
                        onChange={() => handleToggleRow(row.id)}
                        className="h-4 w-4 cursor-pointer rounded border-[var(--pv-border-strong)] accent-[var(--pv-accent-solid)]"
                      />
                    </TableCell>

                    {/* 2. CNPJ TOMADOR - Razão social */}
                    <TableCell>
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-[var(--pv-text)]">
                            {formatCnpjFull(row.resolvedTomadorCnpj)}
                          </span>
                          <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                            {row.resolvedTomadorRole}
                          </Badge>
                        </div>
                        <span
                          className="max-w-[230px] truncate text-xs font-medium text-[var(--pv-muted)]"
                          title={row.resolvedTomadorNome}
                        >
                          {row.resolvedTomadorNome}
                        </span>
                      </div>
                    </TableCell>

                    {/* 3. CNPJ DESTINATÁRIO - Razão social (+ Emissor claro na linha) */}
                    <TableCell>
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-[var(--pv-text)]">
                            {formatCnpjFull(row.resolvedDestinatarioCnpj)}
                          </span>
                          <Badge
                            variant={row.resolvedDirection === 'ENTRADA' ? 'info' : 'teal'}
                            className="px-1.5 py-0 text-[10px]"
                          >
                            {row.resolvedDirection === 'ENTRADA' ? 'Entrada' : 'Saída'}
                          </Badge>
                        </div>
                        <span
                          className="max-w-[240px] truncate text-xs font-medium text-[var(--pv-text)]"
                          title={row.resolvedDestinatarioNome}
                        >
                          {row.resolvedDestinatarioNome}
                        </span>
                        <span
                          className="max-w-[240px] truncate text-[11px] text-[var(--pv-faint)]"
                          title={`Emissor: ${formatCnpjFull(row.resolvedEmitenteCnpj)} - ${row.resolvedEmitenteNome}`}
                        >
                          Emissor: {formatCnpjFull(row.resolvedEmitenteCnpj)} ·{' '}
                          {row.resolvedEmitenteNome}
                        </span>
                      </div>
                    </TableCell>

                    {/* 4. VALOR */}
                    <TableCell className="text-right">
                      <span className="font-mono text-xs font-bold tabular-nums text-[var(--pv-text)]">
                        {formatCurrencyBrl(row.valorTotal)}
                      </span>
                      <div className="text-[11px] text-[var(--pv-faint)]">{emissaoDate}</div>
                    </TableCell>

                    {/* 5. CFOP */}
                    <TableCell className="text-center">
                      <Badge
                        variant={row.resolvedCfop === '—' ? 'outline' : 'secondary'}
                        className="font-mono text-xs"
                      >
                        {row.resolvedCfop}
                      </Badge>
                    </TableCell>

                    {/* 6. CHAVE DE ACESSO */}
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1.5">
                          <code
                            className="font-mono text-[11px] font-semibold tracking-tight text-[var(--pv-text)]"
                            title={row.chaveAcesso}
                          >
                            {row.chaveAcesso}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopyChave(row.id, row.chaveAcesso)}
                            title="Copiar chave de acesso (44 dígitos)"
                            aria-label={`Copiar chave de acesso ${row.chaveAcesso}`}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)] hover:text-[var(--pv-text)]"
                          >
                            {copiedId === row.id ? (
                              <Check className="h-3.5 w-3.5 text-[var(--pv-success)]" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--pv-faint)]">
                          <span>{modeloLabel(row.modelo)}</span>
                          <span>·</span>
                          <span>NSU {row.nsu ?? '—'}</span>
                          <span>·</span>
                          <span className="font-medium text-[var(--pv-muted)]">{row.status}</span>
                        </div>
                      </div>
                    </TableCell>

                    {/* 7. AÇÕES: Olhinho (Visualizar PDF no sistema) + Botão XML */}
                    <TableCell className="text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          onClick={() => setPreviewDoc(row)}
                          title="Visualizar PDF (DANFE) no sistema"
                          aria-label={`Visualizar PDF da nota ${row.chaveAcesso}`}
                        >
                          <Eye className="h-4 w-4 text-[var(--pv-accent)]" />
                        </Button>

                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={downloadingXmlId === row.id}
                          onClick={() => handleDownloadSingleXml(row)}
                          title="Baixar arquivo XML da nota fiscal"
                          aria-label={`Baixar XML da nota ${row.chaveAcesso}`}
                          className="h-9 px-2.5 text-xs font-semibold"
                        >
                          <FileCode2 className="h-3.5 w-3.5 text-[var(--pv-accent)]" />
                          XML
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>

        {/* RODAPÉ DE PAGINAÇÃO COMPLETO (EVITA SCROLL EXCESSIVO) */}
        <div className="flex flex-col items-center justify-between gap-3 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-4 py-3 text-xs sm:flex-row">
          <div className="flex flex-wrap items-center gap-3 text-[var(--pv-muted)]">
            <span>
              Mostrando{' '}
              <strong className="font-semibold text-[var(--pv-text)]">
                {filteredRows.length === 0 ? 0 : startIndex + 1}
              </strong>{' '}
              a{' '}
              <strong className="font-semibold text-[var(--pv-text)]">
                {Math.min(startIndex + pageSize, filteredRows.length)}
              </strong>{' '}
              de{' '}
              <strong className="font-semibold text-[var(--pv-text)]">
                {filteredRows.length}
              </strong>{' '}
              documento(s)
            </span>

            <div className="flex items-center gap-1.5">
              <label htmlFor="dfe-page-size" className="text-[var(--pv-muted)]">
                Itens por página:
              </label>
              <select
                id="dfe-page-size"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value))
                  setPage(1)
                }}
                className="h-7 rounded-md border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] px-2 text-xs font-semibold text-[var(--pv-text)]"
              >
                <option value={10}>10</option>
                <option value={15}>15</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="icon-xs"
              variant="secondary"
              disabled={safePage <= 1}
              onClick={() => setPage(1)}
              title="Primeira página"
              aria-label="Primeira página"
            >
              <ChevronsLeft className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon-xs"
              variant="secondary"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              title="Página anterior"
              aria-label="Página anterior"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>

            <span className="px-2.5 font-semibold text-[var(--pv-text)]">
              Página {safePage} de {totalPages}
            </span>

            <Button
              size="icon-xs"
              variant="secondary"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              title="Próxima página"
              aria-label="Próxima página"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon-xs"
              variant="secondary"
              disabled={safePage >= totalPages}
              onClick={() => setPage(totalPages)}
              title="Última página"
              aria-label="Última página"
            >
              <ChevronsRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {/* DIALOG DE PREVIEW DO PDF (DANFE) E XML NO SISTEMA */}
      <DfePdfPreviewDialog
        open={Boolean(previewDoc)}
        onOpenChange={(open) => {
          if (!open) setPreviewDoc(null)
        }}
        document={previewDoc}
      />
    </div>
  )
}
