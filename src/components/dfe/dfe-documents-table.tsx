'use client'

import * as React from 'react'
import {
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  Filter,
  Loader2,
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
import {
  useDfeColetaCandidato,
  useDfeColetaProgresso,
  useDfeDocumentsPage,
  useDfePartyOptions,
} from '@/lib/dfe-queries'
import { useDfeSyncStore } from '@/lib/dfe-sync-store'
import {
  dfeDocumentPdf,
  dfeDocumentXml,
  dfeDocumentsListIds,
  resolveDfeDirecao,
  type DfeDocumentItem,
  type DfeDocumentsPageInput,
} from '@/lib/dfe-api'
import { DfeCombobox, partyOptionId, type DfeComboboxOption } from './dfe-combobox'
import { DfeConferenciaColetaDialog } from './dfe-conferencia-coleta-dialog'
import { DfeColetaCandidatoLegenda, DfeColetaStatus, statusEmColeta } from './dfe-coleta-status'
import { DfeFilterSelect } from './dfe-filter-select'
import { DfeRowContextMenu, type DfeRowContextMenuState } from './dfe-row-context-menu'
import {
  DfePdfPreviewDialog,
  formatCurrencyBrl,
  modeloLabel,
  type DfeResolvedRow,
} from './dfe-pdf-preview-dialog'
import { formatCnpjFull } from '@/lib/dfe-format'
import { useFlipRows } from '@/lib/use-flip-rows'
import {
  useTransicoesDaColeta,
  type LinhaObservada,
  type TipoTransicao,
} from '@/lib/dfe-transicoes'
import { useIndicadorEstavel } from '@/hooks/use-indicador-estavel'
import {
  compareNumber,
  compareText,
  nextSortDirection,
  parseCurrencyValue,
  sortRows,
} from '@/lib/fiscal-table-sort'
import type { SortDirection, SortableColumn } from '@/lib/fiscal-table-sort'

export type DfeDocRow = DfeDocumentItem

/** Coluna ordenável com o rótulo do cabeçalho correspondente. */
interface SortableColumnWithLabel extends SortableColumn<DfeResolvedRow> {
  label: string
}

/** Cor da transição na faixa viva: baixada comemora, estacionada alerta. */
const TOM_TRANSICAO: Record<TipoTransicao, string> = {
  baixada: 'text-[var(--pv-success)]',
  avancou: 'text-[var(--pv-accent)]',
  estacionou: 'text-[var(--pv-warning)]',
  retomou: 'text-[var(--pv-accent)]',
}

/** Classes de cabeçalho por id da coluna ordenável (alinhamento original). */
const sortableHeaderClassById: Record<string, string> = {
  empresa: 'px-2',
  emitente: 'px-2',
  destinatario: 'px-2',
  valor: 'px-2 text-right',
  cfop: 'px-2 text-center',
  chave: 'px-2',
}

/** Colunas ordenáveis da tabela de listagem (comparadores sobre DfeResolvedRow). */
const sortColumns: SortableColumnWithLabel[] = [
  {
    id: 'empresa',
    label: 'EMPRESA CONSULTADA',
    compare: (a, b) => compareText(a.resolvedEmpresaNome, b.resolvedEmpresaNome),
  },
  {
    id: 'emitente',
    label: 'EMITENTE',
    compare: (a, b) => compareText(a.resolvedEmitenteNome, b.resolvedEmitenteNome),
  },
  {
    id: 'destinatario',
    label: 'DESTINATÁRIO',
    compare: (a, b) => compareText(a.resolvedDestinatarioNome, b.resolvedDestinatarioNome),
  },
  {
    id: 'valor',
    label: 'VALOR',
    compare: (a, b) =>
      compareNumber(parseCurrencyValue(a.valorTotal), parseCurrencyValue(b.valorTotal)),
  },
  {
    id: 'cfop',
    label: 'CFOP',
    compare: (a, b) => compareText(a.resolvedCfop, b.resolvedCfop),
  },
  {
    id: 'chave',
    label: 'CHAVE DE ACESSO',
    compare: (a, b) => compareText(a.chaveAcesso, b.chaveAcesso),
  },
]

export interface DfeDocumentsTableProps {
  /** 'all' ou '' lista documentos de todas as empresas cadastradas. */
  companyId?: string | null
  /** 'all' | '55' | '57' | '58' | undefined */
  modelo?: string
  /** Mantido para retrocompatibilidade com AbaNFe/CTe/MDFe */
  columns?: Array<'data' | 'emitente' | 'chave' | 'valor' | 'status' | 'manifestacao' | 'acoes'>
  enabled?: boolean
  /** Oculta a barra de filtros quando embutido em modo compacto */
  hideFiltersBar?: boolean
  /** Callback opcional para informar a contagem total de documentos carregados */
  onTotalCountChange?: (count: number) => void
  /** Callback opcional para acionar sincronização manual SEFAZ quando a lista estiver vazia */
  onRequestManualSync?: () => void
  /** Total do acervo (todos os modelos) — melhora a mensagem de lista vazia */
  acervoTotalCount?: number
}

const fiscalDateFmt =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
    : null

/**
 * Hoje no fuso fiscal (America/Sao_Paulo), não no fuso do navegador.
 * O backend compara `emission_ymd` (dia fiscal do `dhEmi`); usar a data local
 * do renderer fazia o preset "Hoje" pedir o dia errado em máquinas fora de SP.
 */
export function getIsoDateOffset(daysOffset: number): string {
  const formatted = fiscalDateFmt?.format(new Date())
  const today = formatted && /^\d{4}-\d{2}-\d{2}$/.test(formatted) ? formatted : ''
  if (today) {
    // Meio-dia UTC evita virar o dia ao somar/subtrair dias em qualquer fuso.
    const shifted = new Date(`${today}T12:00:00Z`)
    shifted.setUTCDate(shifted.getUTCDate() + daysOffset)
    return shifted.toISOString().slice(0, 10)
  }
  const d = new Date()
  d.setDate(d.getDate() + daysOffset)
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function DfeDocumentsTable({
  companyId = 'all',
  modelo,
  enabled = true,
  hideFiltersBar = false,
  onTotalCountChange,
  onRequestManualSync,
  acervoTotalCount,
}: DfeDocumentsTableProps) {
  // Universo COMPLETO de clientes cadastrados (inclui sócios/PF) — é contra
  // ele que entrada/saída e as buscas de contraparte são resolvidas.
  const { data: clients } = useClients({ includePartners: true })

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

  const defaultDateFrom = React.useMemo(() => getIsoDateOffset(-90), [])
  const defaultDateTo = React.useMemo(() => getIsoDateOffset(0), [])
  const defaultMonthRange = React.useMemo(() => {
    const today = getIsoDateOffset(0)
    const [y, m] = today.split('-')
    const lastDay = new Date(Number(y), Number(m), 0).getDate()
    return {
      from: `${y}-${m}-01`,
      to: `${y}-${m}-${String(lastDay).padStart(2, '0')}`,
    }
  }, [])

  // Estados dos filtros digitáveis
  const [destinatarioFilter, setDestinatarioFilter] = React.useState('')
  const [emissorFilter, setEmissorFilter] = React.useState('')
  const [directionFilter, setDirectionFilter] = React.useState<'all' | 'ENTRADA' | 'SAIDA'>('all')
  const [extraSearchFilter, setExtraSearchFilter] = React.useState('')
  const [numeroNotaFilter, setNumeroNotaFilter] = React.useState('')
  const [produtoFilter, setProdutoFilter] = React.useState('')
  const [cfopFilter, setCfopFilter] = React.useState('')
  const [cstIcmsFilter, setCstIcmsFilter] = React.useState('')
  const [cstPisCofinsFilter, setCstPisCofinsFilter] = React.useState('')
  const [cstIbsFilter, setCstIbsFilter] = React.useState('')
  const [cClassTribFilter, setCClassTribFilter] = React.useState('')
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = React.useState(false)
  const [destPartySearch, setDestPartySearch] = React.useState('')
  const [emissPartySearch, setEmissPartySearch] = React.useState('')
  const [selectedSnapshots, setSelectedSnapshots] = React.useState<Map<string, DfeResolvedRow>>(
    () => new Map(),
  )
  const [dateFrom, setDateFrom] = React.useState<string>(defaultMonthRange.from)
  const [dateTo, setDateTo] = React.useState<string>(defaultMonthRange.to)
  const [datePreset, setDatePreset] = React.useState<
    'month' | 'today' | '30d' | '90d' | 'all' | 'custom'
  >('month')

  // Estado de seleção em lote e paginação
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set())
  const [page, setPage] = React.useState(1)
  const [pageSize, setPageSize] = React.useState(15)
  const [copiedId, setCopiedId] = React.useState<string | null>(null)
  const [downloadingXmlId, setDownloadingXmlId] = React.useState<string | null>(null)
  const [downloadingPdfId, setDownloadingPdfId] = React.useState<string | null>(null)
  const [batchDownloading, setBatchDownloading] = React.useState(false)
  const [previewDoc, setPreviewDoc] = React.useState<DfeResolvedRow | null>(null)
  const [conferenciaOpen, setConferenciaOpen] = React.useState(false)
  const [contextMenu, setContextMenu] = React.useState<DfeRowContextMenuState | null>(null)

  // Estado da ordenação da tabela de listagem: clique no cabeçalho alterna
  // asc -> desc -> asc (ciclo) sobre as linhas visíveis (a página atual).
  const [sortState, setSortState] = React.useState<{
    columnId: string | null
    direction: SortDirection | null
  }>({ columnId: null, direction: null })

  // Chave de ordenação que dispara a animação FLIP (muda ao trocar coluna/direção).
  const sortKey = sortState.columnId ? `${sortState.columnId}:${sortState.direction}` : null
  useFlipRows(sortKey)

  // Paginação server-side: filtros, ordenação e totais vivem no backend;
  // a tela recebe somente a página atual (lazy loading por página).
  const pageFilter = React.useMemo<DfeDocumentsPageInput>(
    () => ({
      companyId: companyId && companyId !== 'all' ? companyId : null,
      modelo: modelo ?? null,
      direcao: directionFilter === 'all' ? null : directionFilter,
      emitenteParty: emissorFilter || null,
      destinatarioParty: destinatarioFilter || null,
      search: extraSearchFilter.trim() || null,
      numeroNota: numeroNotaFilter.trim() || null,
      produto: produtoFilter.trim() || null,
      cfop: cfopFilter.trim() || null,
      cstIcms: cstIcmsFilter.trim() || null,
      cstPisCofins: cstPisCofinsFilter.trim() || null,
      cstIbs: cstIbsFilter.trim() || null,
      cClassTrib: cClassTribFilter.trim() || null,
      fromDate: datePreset !== 'all' ? dateFrom || null : null,
      toDate: datePreset !== 'all' ? dateTo || null : null,
    }),
    [
      companyId,
      modelo,
      directionFilter,
      emissorFilter,
      destinatarioFilter,
      extraSearchFilter,
      numeroNotaFilter,
      produtoFilter,
      cfopFilter,
      cstIcmsFilter,
      cstPisCofinsFilter,
      cstIbsFilter,
      cClassTribFilter,
      datePreset,
      dateFrom,
      dateTo,
    ],
  )

  const { data, isLoading, isFetching, isError, error, refetch } = useDfeDocumentsPage(
    pageFilter,
    page,
    pageSize,
    enabled,
  )

  // `useDfeDocumentsPage` resolve para o envelope paginado do backend
  // ({ items, total, baseTotal, ... }), nunca para um array: ler `data`
  // como lista fazia a tabela renderizar sempre vazia mesmo com documentos
  // no acervo (as contagens vinham de `data.baseTotal` e apareciam certas).
  const rawRows = React.useMemo<DfeDocumentItem[]>(() => data?.items ?? [], [data])

  React.useEffect(() => {
    onTotalCountChange?.(data?.baseTotal ?? 0)
  }, [data?.baseTotal, onTotalCountChange])

  // Enriquecimento semântico de Tomador, Destinatário, Emissor e CFOP.
  // Direção pela regra do negócio contra TODOS os clientes cadastrados:
  // cliente destinatário → ENTRADA, cliente emitente → SAIDA, ambos → AMBAS.
  // A direção do backend (que conhece matriz/filiais) tem precedência; a
  // resolução local é o fallback para preloads antigos.
  const registeredCnpjs = React.useMemo(() => [...clientsByCnpj.keys()], [clientsByCnpj])

  const resolvedRows = React.useMemo<DfeResolvedRow[]>(() => {
    return rawRows.map((doc) => {
      const ownerClient = clientsById.get(doc.companyId)
      const ownerCnpj = (ownerClient?.document ?? doc.companyCnpj ?? '').replace(/\D+/g, '')
      const ownerName = ownerClient?.name ?? doc.companyName ?? 'Empresa Cadastrada'

      const local = resolveDfeDirecao(
        {
          chaveAcesso: doc.chaveAcesso,
          emitenteCnpj: doc.emitenteCnpj,
          destinatarioCnpj: doc.destinatarioCnpj,
          tomadorCnpj: doc.tomadorCnpj,
          companyCnpj: ownerCnpj,
          // Proveniência real da coleta: sem ela, nota emitida pelo CNPJ
          // consultado (cadastro PF/CPF) era exibida como ENTRADA.
          consultaCnpj: doc.consultaCnpj,
        },
        registeredCnpjs,
        [ownerCnpj, doc.consultaCnpj],
      )
      const backendDirection =
        doc.direcao === 'ENTRADA' ||
        doc.direcao === 'SAIDA' ||
        doc.direcao === 'AMBAS' ||
        doc.direcao === 'INDETERMINADA'
          ? doc.direcao
          : null
      const resolvedDirection = backendDirection ?? local.direcao

      const resolvedEmitenteCnpj = local.emitenteCnpj
      const emitMatchClient = resolvedEmitenteCnpj
        ? clientsByCnpj.get(resolvedEmitenteCnpj)
        : undefined
      const resolvedEmitenteNome =
        doc.emitenteNome ||
        emitMatchClient?.name ||
        (resolvedEmitenteCnpj && resolvedEmitenteCnpj === ownerCnpj ? ownerName : '—')

      const cleanDestCnpj = (doc.destinatarioCnpj ?? '').replace(/\D+/g, '')
      const destMatchClient = cleanDestCnpj ? clientsByCnpj.get(cleanDestCnpj) : undefined
      const resolvedDestinatarioCnpj =
        cleanDestCnpj || (local.entradaInferida ? local.entradaCnpj : '')
      const resolvedDestinatarioNome =
        doc.destinatarioNome ||
        destMatchClient?.name ||
        (local.entradaInferida && ownerName ? ownerName : '—')

      const cleanTomadorCnpj = (doc.tomadorCnpj ?? '').replace(/\D+/g, '')
      const tomadorMatchClient = cleanTomadorCnpj ? clientsByCnpj.get(cleanTomadorCnpj) : undefined

      const resolvedTomadorCnpj = cleanTomadorCnpj || resolvedDestinatarioCnpj
      const resolvedTomadorNome =
        doc.tomadorNome || tomadorMatchClient?.name || resolvedDestinatarioNome
      const resolvedTomadorRole: 'Tomador' | 'Adquirente' | 'Destinatário' =
        doc.modelo === '57' ? 'Tomador' : 'Adquirente'

      // Sem CFOP no documento, exibimos '—' (nunca inventar 5102/1102/5353).
      const resolvedCfop = doc.cfop && doc.cfop.trim() ? doc.cfop.trim() : '—'

      return {
        ...doc,
        resolvedEmpresaCnpj: ownerCnpj,
        resolvedEmpresaNome: ownerName,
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
  }, [rawRows, clientsById, clientsByCnpj, registeredCnpjs])

  // Opções dos comboboxes: clientes cadastrados (locais) mescladas às
  // contrapartes documentais buscadas no servidor conforme a digitação.
  // Lazy: sem digitação nem seleção, só os clientes locais alimentam o
  // combobox — buscar as contrapartes do acervo inteiro (GROUP BY sobre
  // todos os documentos) a cada abertura da Central era custo de boot da
  // tela sem benefício visível.
  const { data: destDocOptions } = useDfePartyOptions(
    'destinatario',
    destPartySearch,
    destinatarioFilter || null,
    enabled && (destPartySearch.trim() !== '' || Boolean(destinatarioFilter)),
  )
  const { data: emissDocOptions } = useDfePartyOptions(
    'emitente',
    emissPartySearch,
    emissorFilter || null,
    enabled && (emissPartySearch.trim() !== '' || Boolean(emissorFilter)),
  )

  const clientPartyOptions = React.useMemo((): DfeComboboxOption[] => {
    const map = new Map<string, DfeComboboxOption>()
    for (const c of clients ?? []) {
      const id = partyOptionId(c.document, c.name)
      if (id && !map.has(id)) map.set(id, { id, name: c.name, document: c.document })
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
  }, [clients])

  const mergePartyOptions = React.useCallback(
    (docOptions: DfeComboboxOption[] | undefined): DfeComboboxOption[] => {
      const map = new Map(clientPartyOptions.map((o) => [o.id, o]))
      for (const o of docOptions ?? []) {
        if (!map.has(o.id)) map.set(o.id, o)
      }
      return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
    },
    [clientPartyOptions],
  )

  const destinatarioOptions = React.useMemo(
    () => mergePartyOptions(destDocOptions),
    [mergePartyOptions, destDocOptions],
  )
  const emissorOptions = React.useMemo(
    () => mergePartyOptions(emissDocOptions),
    [mergePartyOptions, emissDocOptions],
  )

  // Filtros e ordenação já vêm resolvidos do servidor (página atual).
  const filteredRows = resolvedRows

  const directionCounts = {
    entrada: data?.entradaCount ?? 0,
    saida: data?.saidaCount ?? 0,
  }

  // Resetar para página 1 sempre que qualquer filtro mudar
  React.useEffect(() => {
    setPage(1)
  }, [
    destinatarioFilter,
    emissorFilter,
    directionFilter,
    extraSearchFilter,
    numeroNotaFilter,
    produtoFilter,
    cfopFilter,
    cstIcmsFilter,
    cstPisCofinsFilter,
    cstIbsFilter,
    cClassTribFilter,
    dateFrom,
    dateTo,
    datePreset,
    companyId,
    modelo,
  ])

  const total = data?.total ?? 0
  const totalPages = data?.totalPages ?? 1

  // Se a página pedida passar do fim (ex.: sync removeu itens), volta para a última válida.
  React.useEffect(() => {
    if (data && page > totalPages) setPage(totalPages)
  }, [data, page, totalPages])

  const safePage = Math.min(page, totalPages)
  const startIndex = (safePage - 1) * pageSize
  const paginatedRows = resolvedRows

  // Ordenação client-side sobre as linhas que estão sendo exibidas (a página atual).
  const sortColumnId = sortState.columnId
  const sortColumn = sortColumnId ? (sortColumns.find((c) => c.id === sortColumnId) ?? null) : null
  const visibleRows = sortRows(paginatedRows, sortColumn, sortState.direction)

  // Progresso real só das linhas que ainda podem receber XML nesta página.
  // Parado (nenhuma em coleta) não há polling; ativo, atualiza a cada 4 s.
  const chavesEmColeta = React.useMemo(
    () => paginatedRows.filter((r) => statusEmColeta(r.status)).map((r) => r.chaveAcesso),
    [paginatedRows],
  )
  const { data: progressoColeta } = useDfeColetaProgresso(
    companyId,
    chavesEmColeta,
    enabled && chavesEmColeta.length > 0,
  )
  // Legenda do momento: qual nota a fila está tratando agora e a posição dela.
  const { data: candidatoColeta } = useDfeColetaCandidato(
    companyId,
    enabled && chavesEmColeta.length > 0,
  )
  const progressoPorChave = React.useMemo(() => {
    const mapa = new Map<string, NonNullable<typeof progressoColeta>[number]>()
    for (const p of progressoColeta ?? []) mapa.set(p.chaveAcesso, p)
    return mapa
  }, [progressoColeta])

  // Empresas com sincronização de ENTRADA em andamento neste momento (reativo).
  const syncItems = useDfeSyncStore((s) => s.items)
  const empresasConsultando = React.useMemo(() => {
    const set = new Set<string>()
    for (const it of syncItems) {
      if (it.state === 'consulting' || it.state === 'saving') set.add(it.companyId)
    }
    return set
  }, [syncItems])

  // O selo "Atualizando" não pisca: rajadas de refetch só o mostram se durarem,
  // e ele fica visível por um tempo mínimo. A tabela em si nunca desmonta
  // (keepPreviousData), então a atualização de fundo é invisível por padrão.
  const mostrarAtualizando = useIndicadorEstavel(isFetching)

  // Transições visíveis por nota: a linha que sai de "na fila" para "baixando"
  // ou para "XML recebido" ganha destaque temporário e entra na faixa viva.
  const linhasObservadas = React.useMemo<LinhaObservada[]>(
    () =>
      paginatedRows.map((row) => ({
        id: row.id,
        chaveAcesso: row.chaveAcesso,
        status: row.status,
        fase: progressoPorChave.get(row.chaveAcesso)?.fase ?? null,
        identificacao: [modeloLabel(row.modelo), row.numero].filter(Boolean).join(' '),
      })),
    [paginatedRows, progressoPorChave],
  )
  const {
    porLinha: transicoesPorLinha,
    ultima: ultimaTransicao,
    baixadasNaSessao,
  } = useTransicoesDaColeta(linhasObservadas)

  // Quando uma coleta termina (sucesso, sem acesso ou erro), atualiza a tabela
  // UMA vez para refletir o status persistido. Chaves que voltarem a coletar
  // saem do conjunto e podem disparar de novo.
  const atualizadasRef = React.useRef(new Set<string>())
  React.useEffect(() => {
    if (!progressoColeta) return
    let precisaAtualizar = false
    for (const p of progressoColeta) {
      const terminou = p.fase === 'concluido' || p.fase === 'sem-acesso' || p.fase === 'erro'
      if (!terminou) {
        atualizadasRef.current.delete(p.chaveAcesso)
        continue
      }
      if (!atualizadasRef.current.has(p.chaveAcesso)) {
        atualizadasRef.current.add(p.chaveAcesso)
        precisaAtualizar = true
      }
    }
    if (precisaAtualizar) void refetch()
  }, [progressoColeta, refetch])

  const totalFilteredValue = (data?.totalValueCents ?? 0) / 100

  const allOnPageSelected =
    paginatedRows.length > 0 && paginatedRows.every((r) => selectedIds.has(r.id))
  const someOnPageSelected = paginatedRows.some((r) => selectedIds.has(r.id)) && !allOnPageSelected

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
    setSelectedSnapshots((prev) => {
      const next = new Map(prev)
      for (const r of paginatedRows) {
        if (allOnPageSelected) next.delete(r.id)
        else next.set(r.id, r)
      }
      return next
    })
  }

  const handleSelectAllFiltered = async () => {
    try {
      const ids = await dfeDocumentsListIds(pageFilter)
      setSelectedIds(new Set(ids))
    } catch {
      setSelectedIds(new Set(filteredRows.map((r) => r.id)))
    }
  }

  const handleToggleRow = (id: string) => {
    const row = paginatedRows.find((r) => r.id === id)
    const wasSelected = selectedIds.has(id)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setSelectedSnapshots((prev) => {
      const next = new Map(prev)
      if (wasSelected) next.delete(id)
      else if (row) next.set(id, row)
      return next
    })
  }

  const handleResetFilters = () => {
    setDestinatarioFilter('')
    setEmissorFilter('')
    setDirectionFilter('all')
    setExtraSearchFilter('')
    setNumeroNotaFilter('')
    setProdutoFilter('')
    setCfopFilter('')
    setCstIcmsFilter('')
    setCstPisCofinsFilter('')
    setCstIbsFilter('')
    setCClassTribFilter('')
    setDateFrom(defaultMonthRange.from)
    setDateTo(defaultMonthRange.to)
    setDatePreset('month')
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
    setDatePreset('90d')
    setPage(1)
  }

  const handleSetToday = () => {
    const today = getIsoDateOffset(0)
    setDateFrom(today)
    setDateTo(today)
    setDatePreset('today')
    setPage(1)
  }

  const handleSetThisMonth = () => {
    setDateFrom(defaultMonthRange.from)
    setDateTo(defaultMonthRange.to)
    setDatePreset('month')
    setPage(1)
  }

  const handleSetCustomPeriod = () => {
    setDatePreset('custom')
    setPage(1)
  }

  const isInteractiveTarget = (target: EventTarget | null): boolean =>
    target instanceof HTMLElement &&
    Boolean(target.closest('button, a, input, select, textarea, [role="menu"]'))

  // Clique ESQUERDO na linha: seleciona/desseleciona (checkbox segue valendo).
  const handleRowClick = (event: React.MouseEvent, row: DfeResolvedRow) => {
    if (isInteractiveTarget(event.target)) return
    handleToggleRow(row.id)
  }

  // Clique DIREITO na linha: menu de ações (visualizar/baixar PDF/XML/copiar).
  const handleRowContextMenu = (event: React.MouseEvent, row: DfeResolvedRow) => {
    if (isInteractiveTarget(event.target)) return
    event.preventDefault()
    setSelectedIds((prev) => {
      if (prev.has(row.id)) return prev
      const next = new Set(prev)
      next.add(row.id)
      return next
    })
    setContextMenu({ x: event.clientX, y: event.clientY, row })
  }

  const handleRowDoubleClick = (event: React.MouseEvent, row: DfeResolvedRow) => {
    if (isInteractiveTarget(event.target)) return
    setPreviewDoc(row)
  }

  // Clique no cabeçalho de coluna ordenável: coluna nova -> asc;
  // mesma coluna: asc -> desc -> asc (ciclo via nextSortDirection).
  const handleSortClick = (columnId: string) => {
    setSortState((prev) => {
      if (prev.columnId !== columnId) {
        return { columnId, direction: 'asc' }
      }
      return { columnId, direction: nextSortDirection(prev.direction) }
    })
  }

  const handleDownloadSinglePdf = async (row: DfeResolvedRow) => {
    setDownloadingPdfId(row.id)
    const toastId = `dfe-pdf-${row.id}`
    try {
      const res = await dfeDocumentPdf(row.id)
      if (!res.pdfBase64) {
        toast.warning('DANFE completo ainda indisponível', {
          id: toastId,
          description:
            row.status === 'RESUMO' || row.status === 'AGUARDANDO_CIENCIA'
              ? 'Este documento está em resumo SEFAZ. Use a visualização rápida enquanto o XML completo é coletado.'
              : 'O gerador de DANFE não retornou o PDF. Tente novamente em instantes.',
        })
        return
      }
      const binary = window.atob(res.pdfBase64.replace(/^data:application\/pdf;base64,/, ''))
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const blob = new Blob([bytes], { type: 'application/pdf' })
      const url = URL.createObjectURL(blob)
      const a = window.document.createElement('a')
      const fname = res.filename || `DANFE-${row.chaveAcesso}.pdf`
      a.href = url
      a.download = fname
      window.document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      toast.success('DANFE (PDF) exportado', {
        id: toastId,
        description: `Arquivo ${fname} gerado e salvo com sucesso.`,
      })
    } catch (err) {
      toast.error('Falha ao exportar o PDF (DANFE)', {
        id: toastId,
        description: (err as Error)?.message ?? 'Não foi possível gerar o PDF deste documento.',
      })
    } finally {
      setDownloadingPdfId(null)
    }
  }

  const handleCopyChave = async (id: string, chave: string) => {
    try {
      await navigator.clipboard.writeText(chave)
      setCopiedId(id)
      toast.success('Chave de acesso copiada', {
        id: 'dfe-copy-chave',
        description: `44 dígitos copiados para a área de transferência (final ${chave.slice(-6)}).`,
        duration: 3200,
      })
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr))
      }, 2000)
    } catch {
      toast.error('Não foi possível copiar a chave', {
        id: 'dfe-copy-chave',
        description: 'Verifique a permissão de acesso à área de transferência.',
      })
    }
  }

  const handleDownloadSingleXml = async (row: DfeResolvedRow) => {
    setDownloadingXmlId(row.id)
    const toastId = `dfe-xml-${row.id}`
    try {
      const res = await dfeDocumentXml(row.id)
      const blob = new Blob([res.xml], { type: 'application/xml;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = window.document.createElement('a')
      const fname = res.filename || `DFe-${row.chaveAcesso}.xml`
      a.href = url
      a.download = fname
      window.document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      if (row.status === 'RESUMO' || row.status === 'AGUARDANDO_CIENCIA') {
        toast.warning('Resumo fiscal XML exportado', {
          id: toastId,
          description:
            'O XML completo ainda aguarda liberação da SEFAZ pós-ciência. Foi salvo o resumo distribuído.',
        })
      } else {
        toast.success('XML fiscal exportado', {
          id: toastId,
          description: `Arquivo ${fname} salvo com integridade SHA-256 verificada.`,
        })
      }
    } catch (err) {
      toast.error('Falha ao exportar o XML fiscal', {
        id: toastId,
        description: (err as Error)?.message ?? 'Não foi possível obter o XML do documento.',
      })
    } finally {
      setDownloadingXmlId(null)
    }
  }

  const handleDownloadSelectedXmls = async () => {
    if (selectedIds.size === 0) return
    setBatchDownloading(true)
    const toastId = 'dfe-batch-xml'
    toast.loading('Exportando lote de XMLs…', {
      id: toastId,
      description: `Preparando ${selectedIds.size} documento(s) fiscal(is) selecionado(s).`,
    })
    try {
      // Seleção pode abranger páginas não carregadas: baixa por id diretamente.
      for (const id of selectedIds) {
        const res = await dfeDocumentXml(id)
        const snapshot = selectedSnapshots.get(id)
        const blob = new Blob([res.xml], { type: 'application/xml;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = window.document.createElement('a')
        a.href = url
        a.download = res.filename || `DFe-${snapshot?.chaveAcesso ?? id}.xml`
        window.document.body.appendChild(a)
        a.click()
        a.remove()
        URL.revokeObjectURL(url)
      }
      toast.success('Lote de XMLs exportado com sucesso', {
        id: toastId,
        description: `${selectedIds.size} arquivo(s) XML salvo(s) na pasta de downloads.`,
      })
    } catch (err) {
      toast.error('Falha ao exportar o lote de XMLs', {
        id: toastId,
        description: (err as Error)?.message ?? 'Tente exportar novamente.',
      })
    } finally {
      setBatchDownloading(false)
    }
  }

  const hasActiveCustomFilter =
    Boolean(destinatarioFilter) ||
    Boolean(emissorFilter) ||
    Boolean(extraSearchFilter.trim()) ||
    Boolean(numeroNotaFilter.trim()) ||
    Boolean(produtoFilter.trim()) ||
    Boolean(cfopFilter.trim()) ||
    Boolean(cstIcmsFilter.trim()) ||
    Boolean(cstPisCofinsFilter.trim()) ||
    Boolean(cstIbsFilter.trim()) ||
    Boolean(cClassTribFilter.trim()) ||
    directionFilter !== 'all' ||
    datePreset !== 'month'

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
                Filtros
              </h2>
              <Badge variant={datePreset === 'month' ? 'default' : 'secondary'}>
                {datePreset === 'month'
                  ? 'Visão padrão: Mês atual'
                  : datePreset === 'today'
                    ? 'Período: Hoje'
                    : datePreset === 'all'
                      ? 'Período: Todo o acervo'
                      : 'Período personalizado'}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={datePreset === 'month' ? 'soft' : 'ghost'}
                onClick={handleSetThisMonth}
                className="h-8 px-2.5 text-xs"
              >
                <Calendar className="h-3.5 w-3.5" />
                Este mês
              </Button>
              <Button
                size="sm"
                variant={datePreset === 'today' ? 'soft' : 'ghost'}
                onClick={handleSetToday}
                className="h-8 px-2.5 text-xs"
              >
                <Calendar className="h-3.5 w-3.5" />
                Hoje
              </Button>
              <Button
                size="sm"
                variant={datePreset === '90d' ? 'soft' : 'ghost'}
                onClick={handleSetLast30Days}
                className="h-8 px-2.5 text-xs"
              >
                Últimos 90 dias
              </Button>
              <Button
                size="sm"
                variant={datePreset === 'all' ? 'soft' : 'ghost'}
                onClick={handleSetAllPeriod}
                className="h-8 px-2.5 text-xs"
              >
                Todo o período
              </Button>
              <Button
                size="sm"
                variant={datePreset === 'custom' ? 'soft' : 'ghost'}
                onClick={handleSetCustomPeriod}
                className="h-8 px-2.5 text-xs"
              >
                <Calendar className="h-3.5 w-3.5" />
                Personalizado
              </Button>
              <Button
                size="sm"
                variant={advancedFiltersOpen ? 'soft' : 'ghost'}
                onClick={() => setAdvancedFiltersOpen((v) => !v)}
                className="h-8 px-2.5 text-xs"
                aria-label="Mais filtros avançados"
              >
                <Filter className="h-3.5 w-3.5" />
                Filtros avançados
                <span className="sr-only">Mais filtros</span>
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
            {/* Filtro 1: Destinatário (Notas de Entrada) — combobox com TODOS os clientes */}
            <div className="lg:col-span-4">
              <span
                id="filter-destinatario-label"
                className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
              >
                Destinatário (Notas de Entrada)
              </span>
              <DfeCombobox
                ariaLabel="Filtrar por destinatário"
                options={destinatarioOptions}
                value={destinatarioFilter}
                onChange={setDestinatarioFilter}
                allLabel="Todos os destinatários"
                searchPlaceholder="Buscar cliente ou CNPJ/CPF…"
                hint={`${destinatarioOptions.length} clientes/contrapartes`}
                onSearchQueryChange={setDestPartySearch}
              />
            </div>

            {/* Filtro 2: Emissor (Notas de Saída) — combobox com TODOS os clientes */}
            <div className="lg:col-span-4">
              <span
                id="filter-emissor-label"
                className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
              >
                Emissor (Notas de Saída)
              </span>
              <DfeCombobox
                ariaLabel="Filtrar por emissor"
                options={emissorOptions}
                value={emissorFilter}
                onChange={setEmissorFilter}
                allLabel="Todos os emissores"
                searchPlaceholder="Buscar cliente ou CNPJ/CPF…"
                hint={`${emissorOptions.length} clientes/contrapartes`}
                onSearchQueryChange={setEmissPartySearch}
              />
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

          {advancedFiltersOpen && (
            <div className="pv-anim-fade-up mt-3 space-y-4 border-t border-[var(--pv-border)] pt-3">
              <section className="space-y-2">
                <h3 className="text-[10px] font-bold uppercase tracking-wider text-[var(--pv-muted)]">
                  Busca
                </h3>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <label
                      htmlFor="filter-numero-nota"
                      className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
                    >
                      Número da nota
                    </label>
                    <Input
                      id="filter-numero-nota"
                      value={numeroNotaFilter}
                      onChange={(e) => setNumeroNotaFilter(e.target.value)}
                      placeholder="Buscar pelo número da nota..."
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="filter-produto"
                      className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
                    >
                      Produto
                    </label>
                    <Input
                      id="filter-produto"
                      value={produtoFilter}
                      onChange={(e) => setProdutoFilter(e.target.value)}
                      placeholder="Buscar por produto cadastrado nas notas..."
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="text-[10px] font-bold uppercase tracking-wider text-[var(--pv-muted)]">
                  Fiscal
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <div>
                    <label
                      htmlFor="filter-cfop"
                      className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
                    >
                      CFOP
                    </label>
                    <Input
                      id="filter-cfop"
                      value={cfopFilter}
                      onChange={(e) => setCfopFilter(e.target.value)}
                      placeholder="Ex: 5102"
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="filter-cst-icms"
                      className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
                    >
                      CST ICMS
                    </label>
                    <Input
                      id="filter-cst-icms"
                      value={cstIcmsFilter}
                      onChange={(e) => setCstIcmsFilter(e.target.value)}
                      placeholder="Ex: 00, 10, 60..."
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="filter-cst-pis-cofins"
                      className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
                    >
                      CST PIS/COFINS
                    </label>
                    <Input
                      id="filter-cst-pis-cofins"
                      value={cstPisCofinsFilter}
                      onChange={(e) => setCstPisCofinsFilter(e.target.value)}
                      placeholder="Ex: 01, 06..."
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="filter-cst-ibs"
                      className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
                    >
                      CST IBS
                    </label>
                    <Input
                      id="filter-cst-ibs"
                      value={cstIbsFilter}
                      onChange={(e) => setCstIbsFilter(e.target.value)}
                      placeholder="Ex: 000, 200..."
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="filter-cclass-trib"
                      className="mb-1.5 block text-xs font-semibold text-[var(--pv-text)]"
                    >
                      cClassTrib
                    </label>
                    <Input
                      id="filter-cclass-trib"
                      value={cClassTribFilter}
                      onChange={(e) => setCClassTribFilter(e.target.value)}
                      placeholder="Ex: 000001"
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* Linha complementar: busca rápida por CFOP, Chave 44 dígitos ou Tomador */}
          <div className="mt-3 flex min-w-0 flex-col justify-between gap-2.5 border-t border-[var(--pv-border)] pt-3 xl:flex-row xl:items-center">
            <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs font-semibold text-[var(--pv-text)]">Direção:</span>
                <DfeFilterSelect
                  ariaLabel="Filtrar por direção (entrada ou saída)"
                  menuLabel="Cliente como destinatário = entrada · emitente = saída"
                  value={directionFilter}
                  onChange={(v) => setDirectionFilter(v as 'all' | 'ENTRADA' | 'SAIDA')}
                  options={[
                    { value: 'all', label: 'Todas', hint: String(data?.baseTotal ?? 0) },
                    { value: 'ENTRADA', label: 'Entrada', hint: String(directionCounts.entrada) },
                    { value: 'SAIDA', label: 'Saída', hint: String(directionCounts.saida) },
                  ]}
                  className="min-w-36"
                />
              </div>
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--pv-faint)]" />
                <Input
                  id="filter-extra-search"
                  aria-label="Filtrar também por CFOP, Chave de 44 dígitos ou Tomador"
                  value={extraSearchFilter}
                  onChange={(e) => setExtraSearchFilter(e.target.value)}
                  placeholder="Filtrar também por CFOP (ex: 5102), Chave de 44 dígitos ou Tomador…"
                  className="h-8 w-full pl-8 text-xs"
                />
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-3 text-xs text-[var(--pv-muted)]">
              <span
                role="status"
                aria-live="polite"
                className="inline-flex min-w-[86px] items-center gap-1.5"
              >
                {mostrarAtualizando ? (
                  <>
                    <Loader2
                      aria-hidden
                      className="h-3 w-3 animate-spin motion-reduce:animate-none"
                    />
                    Atualizando
                  </>
                ) : null}
              </span>
              <span>
                Localizados:{' '}
                <strong className="font-semibold text-[var(--pv-text)]">{total}</strong> de{' '}
                {data?.baseTotal ?? 0} doc(s)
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
            {selectedIds.size < total && (
              <button
                type="button"
                onClick={() => void handleSelectAllFiltered()}
                className="font-semibold text-[var(--pv-accent)] underline underline-offset-2 hover:opacity-80"
              >
                Selecionar todas as {total} notas filtradas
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
              onClick={() => {
                setSelectedIds(new Set())
                setSelectedSnapshots(new Map())
              }}
              className="h-8 text-xs"
            >
              Limpar seleção
            </Button>
          </div>
        </div>
      )}

      {/* FAIXA VIVA: mostra o que muda de verdade na coleta, não só que algo recarregou */}
      {(chavesEmColeta.length > 0 || ultimaTransicao) && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] px-4 py-2 text-xs"
        >
          {chavesEmColeta.length > 0 ? (
            <Loader2
              aria-hidden
              className="h-3.5 w-3.5 animate-spin text-[var(--pv-accent)] motion-reduce:animate-none"
            />
          ) : (
            <CheckCircle2 aria-hidden className="h-3.5 w-3.5 text-[var(--pv-success)]" />
          )}
          <span className="font-semibold text-[var(--pv-text)]">
            {chavesEmColeta.length > 0
              ? `${chavesEmColeta.length} documento(s) em coleta nesta página`
              : 'Coleta desta página concluída'}
          </span>
          {ultimaTransicao && (
            <span
              className={`inline-flex items-center gap-1 font-medium ${TOM_TRANSICAO[ultimaTransicao.tipo]}`}
            >
              <span className="text-[var(--pv-muted)]">{ultimaTransicao.identificacao}</span>
              <span aria-hidden>·</span>
              {ultimaTransicao.de} → {ultimaTransicao.para}
            </span>
          )}
          {baixadasNaSessao > 0 && (
            <span className="inline-flex items-center gap-1 text-[var(--pv-muted)]">
              <Check aria-hidden className="h-3 w-3 text-[var(--pv-success)]" />
              {baixadasNaSessao} baixada(s) nesta sessão
            </span>
          )}
          {chavesEmColeta.length > 0 && (
            <span className="text-[var(--pv-muted)]">
              O status e a lista se atualizam sozinhos.
            </span>
          )}
          <DfeColetaCandidatoLegenda candidato={candidatoColeta} />
          {chavesEmColeta.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              className="ml-auto h-7 px-2.5 text-xs"
              onClick={() => {
                setPreviewDoc(null)
                setConferenciaOpen(true)
              }}
            >
              Acompanhar
            </Button>
          )}
        </div>
      )}

      {/* TABELA PAGINÁVEL — table-fixed: preenche a largura sem scroll horizontal;
          textos longos truncam com reticências (título completo no hover). */}
      <div className="overflow-hidden rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-sm">
        <Table scroll={false} className="w-full table-fixed">
          <colgroup>
            <col style={{ width: '3.5%' }} />
            <col style={{ width: '15%' }} />
            <col style={{ width: '19%' }} />
            <col style={{ width: '19%' }} />
            <col style={{ width: '11%' }} />
            <col style={{ width: '6%' }} />
            <col style={{ width: '17%' }} />
            <col style={{ width: '9.5%' }} />
          </colgroup>
          <TableHeader className="bg-[var(--pv-panel-2)]">
            <TableRow>
              <TableHead className="px-2 text-center">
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
              {sortColumns.map((column) => {
                const isActive = sortState.columnId === column.id
                const ariaSort = isActive
                  ? sortState.direction === 'desc'
                    ? 'descending'
                    : 'ascending'
                  : undefined
                return (
                  <TableHead
                    key={column.id}
                    className={`${sortableHeaderClassById[column.id] ?? 'px-2'} cursor-pointer select-none focus-visible:ring-2 focus-visible:ring-brand-500`}
                    onClick={() => handleSortClick(column.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        handleSortClick(column.id)
                      }
                    }}
                    tabIndex={0}
                    aria-sort={ariaSort}
                  >
                    {column.label}
                    {isActive &&
                      (sortState.direction === 'desc' ? (
                        <ChevronDown className="ml-1 h-3.5 w-3.5" aria-hidden />
                      ) : (
                        <ChevronUp className="ml-1 h-3.5 w-3.5" aria-hidden />
                      ))}
                  </TableHead>
                )
              })}
              <TableHead className="px-2 text-right">AÇÕES</TableHead>
            </TableRow>
          </TableHeader>

          <TableBody>
            {visibleRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-12 text-center">
                  <div className="mx-auto flex max-w-md flex-col items-center justify-center gap-2">
                    <p className="text-sm font-semibold text-[var(--pv-text)]">
                      {(data?.baseTotal ?? 0) === 0
                        ? acervoTotalCount && acervoTotalCount > 0
                          ? `Nenhum documento deste modelo no acervo — há ${acervoTotalCount} documento(s) de outros modelos/empresas`
                          : 'Nenhum documento fiscal localizado nos últimos 90 dias'
                        : `Nenhum documento corresponde aos filtros (${data?.baseTotal ?? 0} neste modelo, 0 visíveis)`}
                    </p>
                    <p className="text-xs text-[var(--pv-muted)]">
                      {(data?.baseTotal ?? 0) === 0
                        ? acervoTotalCount && acervoTotalCount > 0
                          ? 'A coleta roda para todos os modelos e empresas. Clique em "Consultar todos os e-CNPJ (SEFAZ)" para coletar documentos deste modelo, ou limpe os filtros e exiba todo o período.'
                          : 'Clique em "Consultar todos os e-CNPJ (SEFAZ)" no topo da página para buscar e salvar automaticamente os XMLs de todas as empresas com certificado digital.'
                        : 'Este modelo tem documentos, mas nenhum no período/filtros atuais. Limpe os filtros digitados ou selecione "Todo o período" para visualizar notas anteriores.'}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                      {hasActiveCustomFilter && (
                        <Button size="sm" variant="secondary" onClick={handleResetFilters}>
                          <RotateCcw className="h-3.5 w-3.5" />
                          Restaurar últimos 90 dias
                        </Button>
                      )}
                      {(data?.baseTotal ?? 0) > 0 &&
                        (datePreset === '90d' ||
                          datePreset === '30d' ||
                          datePreset === 'today') && (
                          <Button size="sm" variant="secondary" onClick={handleSetAllPeriod}>
                            Exibir todo o período ({data?.baseTotal ?? 0})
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
              visibleRows.map((row) => {
                const isSelected = selectedIds.has(row.id)
                const emissaoDate = row.dataEmissao
                  ? new Date(row.dataEmissao).toLocaleDateString('pt-BR')
                  : '—'

                const directionBadge =
                  row.resolvedDirection === 'SAIDA'
                    ? { variant: 'teal' as const, label: 'Saída' }
                    : row.resolvedDirection === 'ENTRADA'
                      ? { variant: 'info' as const, label: 'Entrada' }
                      : row.resolvedDirection === 'AMBAS'
                        ? { variant: 'secondary' as const, label: 'Entrada/Saída' }
                        : { variant: 'outline' as const, label: 'Indefinida' }
                const transicao = transicoesPorLinha.get(row.id)

                return (
                  <TableRow
                    key={row.id}
                    data-doc-id={row.id}
                    data-flip-id={row.id}
                    data-transicao={transicao?.tipo ?? undefined}
                    onClick={(event) => handleRowClick(event, row)}
                    onContextMenu={(event) => handleRowContextMenu(event, row)}
                    onDoubleClick={(event) => handleRowDoubleClick(event, row)}
                    className={[
                      isSelected
                        ? 'cursor-pointer bg-[color-mix(in_srgb,var(--pv-accent-soft)_45%,transparent)]'
                        : 'cursor-pointer',
                      transicao ? 'pv-row-transicao' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    {/* 1. Checkbox de seleção */}
                    <TableCell className="px-2 text-center">
                      <input
                        type="checkbox"
                        aria-label={`Selecionar documento ${row.chaveAcesso}`}
                        checked={isSelected}
                        onChange={() => handleToggleRow(row.id)}
                        className="h-4 w-4 cursor-pointer rounded border-[var(--pv-border-strong)] accent-[var(--pv-accent-solid)]"
                      />
                    </TableCell>

                    {/* 1b. EMPRESA CONSULTADA (classificação pelo cliente/CNPJ da coleta) */}
                    <TableCell className="min-w-0 px-2">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span
                          className="block truncate text-xs font-semibold text-[var(--pv-text)]"
                          title={row.resolvedEmpresaNome}
                        >
                          {row.resolvedEmpresaNome}
                        </span>
                        <span className="block truncate font-mono text-[11px] text-[var(--pv-muted)]">
                          {formatCnpjFull(row.resolvedEmpresaCnpj)}
                        </span>
                      </div>
                    </TableCell>

                    {/* 2. CNPJ EMITENTE - Razão social (quem emitiu a nota) */}
                    <TableCell className="min-w-0 px-2">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-mono text-xs font-bold text-[var(--pv-text)]">
                            {formatCnpjFull(row.resolvedEmitenteCnpj)}
                          </span>
                          <Badge
                            variant={directionBadge.variant}
                            className="shrink-0 px-1.5 py-0 text-[10px]"
                          >
                            {directionBadge.label}
                          </Badge>
                        </div>
                        <span
                          className="block truncate text-xs font-medium text-[var(--pv-muted)]"
                          title={row.resolvedEmitenteNome}
                        >
                          {row.resolvedEmitenteNome}
                        </span>
                      </div>
                    </TableCell>

                    {/* 3. CNPJ DESTINATÁRIO - Razão social (para quem a nota foi emitida) */}
                    <TableCell className="min-w-0 px-2">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="block truncate font-mono text-xs font-bold text-[var(--pv-text)]">
                          {formatCnpjFull(row.resolvedDestinatarioCnpj)}
                        </span>
                        <span
                          className="block truncate text-xs font-medium text-[var(--pv-text)]"
                          title={row.resolvedDestinatarioNome}
                        >
                          {row.resolvedDestinatarioNome}
                        </span>
                        {row.resolvedTomadorCnpj &&
                          row.resolvedTomadorCnpj !== row.resolvedDestinatarioCnpj && (
                            <span
                              className="block truncate text-[11px] text-[var(--pv-faint)]"
                              title={`Tomador: ${formatCnpjFull(row.resolvedTomadorCnpj)} - ${row.resolvedTomadorNome}`}
                            >
                              Tomador: {formatCnpjFull(row.resolvedTomadorCnpj)} ·{' '}
                              {row.resolvedTomadorNome}
                            </span>
                          )}
                      </div>
                    </TableCell>

                    {/* 4. VALOR */}
                    <TableCell className="min-w-0 px-2 text-right">
                      <span className="block truncate font-mono text-xs font-bold tabular-nums text-[var(--pv-text)]">
                        {formatCurrencyBrl(row.valorTotal)}
                      </span>
                      <div className="truncate text-[11px] text-[var(--pv-faint)]">
                        {emissaoDate}
                      </div>
                    </TableCell>

                    {/* 5. CFOP */}
                    <TableCell className="px-2 text-center">
                      <Badge
                        variant={row.resolvedCfop === '—' ? 'outline' : 'secondary'}
                        className="font-mono text-xs"
                      >
                        {row.resolvedCfop}
                      </Badge>
                    </TableCell>

                    {/* 6. CHAVE DE ACESSO (truncada com reticências; completa no título/cópia) */}
                    <TableCell className="min-w-0 px-2">
                      <div className="flex min-w-0 flex-col gap-1">
                        <div className="flex min-w-0 items-center gap-1">
                          <code
                            className="min-w-0 flex-1 truncate font-mono text-[11px] font-semibold tracking-tight text-[var(--pv-text)]"
                            title={row.chaveAcesso}
                          >
                            {row.chaveAcesso}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopyChave(row.id, row.chaveAcesso)}
                            title="Copiar chave de acesso (44 dígitos)"
                            aria-label={`Copiar chave de acesso ${row.chaveAcesso}`}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)] hover:text-[var(--pv-text)]"
                          >
                            {copiedId === row.id ? (
                              <Check className="h-3.5 w-3.5 text-[var(--pv-success)]" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--pv-faint)]">
                          <span className="truncate">{modeloLabel(row.modelo)}</span>
                          <span aria-hidden>·</span>
                          <span className="truncate">NSU {row.nsu ?? '—'}</span>
                          <span aria-hidden>·</span>
                          <DfeColetaStatus
                            status={row.status}
                            progresso={progressoPorChave.get(row.chaveAcesso)}
                            arquivado={Boolean(row.xmlPath) && !statusEmColeta(row.status)}
                            consultandoEmpresa={empresasConsultando.has(row.companyId)}
                          />
                        </div>
                      </div>
                    </TableCell>

                    {/* 7. AÇÕES: visualizar · baixar PDF · baixar XML (menu completo no botão direito) */}
                    <TableCell className="min-w-0 px-2">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          onClick={() => setPreviewDoc(row)}
                          title="Visualizar documento (PDF/DANFE)"
                          aria-label={`Visualizar documento ${row.chaveAcesso}`}
                        >
                          <Eye className="h-4 w-4 text-[var(--pv-accent)]" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          disabled={downloadingPdfId === row.id}
                          onClick={() => handleDownloadSinglePdf(row)}
                          title="Baixar PDF (DANFE)"
                          aria-label={`Baixar PDF da nota ${row.chaveAcesso}`}
                        >
                          <FileText className="h-4 w-4 text-[var(--pv-accent)]" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          disabled={downloadingXmlId === row.id}
                          onClick={() => handleDownloadSingleXml(row)}
                          title="Baixar arquivo XML da nota fiscal"
                          aria-label={`Baixar XML da nota ${row.chaveAcesso}`}
                        >
                          <FileCode2 className="h-4 w-4 text-[var(--pv-accent)]" />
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
                {total === 0 ? 0 : startIndex + 1}
              </strong>{' '}
              a{' '}
              <strong className="font-semibold text-[var(--pv-text)]">
                {Math.min(startIndex + pageSize, total)}
              </strong>{' '}
              de <strong className="font-semibold text-[var(--pv-text)]">{total}</strong>{' '}
              documento(s)
            </span>

            <div className="flex items-center gap-1.5">
              <span className="text-[var(--pv-muted)]">Itens por página:</span>
              <DfeFilterSelect
                ariaLabel="Itens por página"
                menuLabel="Itens por página"
                value={String(pageSize)}
                onChange={(v) => {
                  setPageSize(Number(v))
                  setPage(1)
                }}
                options={[10, 15, 25, 50, 100].map((n) => ({
                  value: String(n),
                  label: String(n),
                }))}
                align="end"
                className="h-8 min-w-16"
              />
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

      {/* MENU DE AÇÕES DA LINHA (BOTÃO DIREITO) */}
      <DfeRowContextMenu
        state={contextMenu}
        onClose={() => setContextMenu(null)}
        onView={(row) => setPreviewDoc(row)}
        onDownloadPdf={(row) => void handleDownloadSinglePdf(row)}
        onDownloadXml={(row) => void handleDownloadSingleXml(row)}
        onCopyChave={(row) => void handleCopyChave(row.id, row.chaveAcesso)}
        busyPdfId={downloadingPdfId}
        busyXmlId={downloadingXmlId}
      />

      {/* CENTRAL DE CONFERÊNCIA DA COLETA (modal, ao vivo) */}
      <DfeConferenciaColetaDialog
        open={conferenciaOpen}
        onOpenChange={setConferenciaOpen}
        companyId={companyId}
        linhas={paginatedRows.map((r) => ({
          chaveAcesso: r.chaveAcesso,
          modelo: r.modelo ?? null,
          empresa: r.resolvedEmpresaNome,
          direcao: r.resolvedDirection ?? null,
          status: r.status,
          arquivado: Boolean(r.xmlPath) && !statusEmColeta(r.status),
        }))}
      />
    </div>
  )
}
