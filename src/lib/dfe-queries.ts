import * as React from 'react'
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import type {
  DfeOrquestradorModoEmpresaInput,
  DfeOrquestradorPausaInput,
  DfeOrquestradorRetomadaInput,
  DfeQuarantineRetomarInput,
  DfeRequerHumanoRetomarInput,
  DfeabrirPortalCaptchaSvrsInput,
} from '@shared/contracts'
import * as dfeApi from './dfe-api'
import { aurumBitPortal } from './api'
import { createThrottledTask } from './throttle'
import { dfeQueryKeyDeveAtualizarEmSegundoPlano } from './dfe-background-invalidation'

export const dfeQueryKeys = {
  all: ['dfe'] as const,
  documents: (companyId: string, modelo?: string, scopeKey?: string) =>
    ['dfe', 'documents', companyId || 'all', modelo ?? 'all', scopeKey ?? 'default'] as const,
  document: (id: string) => ['dfe', 'document', id] as const,
  documentXml: (id: string) => ['dfe', 'documentXml', id] as const,
  documentPdf: (id: string) => ['dfe', 'documentPdf', id] as const,
  documentEvents: (id: string) => ['dfe', 'documentEvents', id] as const,
  nsu: (companyId: string, cnpj: string) => ['dfe', 'nsu', companyId, cnpj] as const,
  workerStatus: ['dfe', 'workerStatus'] as const,
}

export function useDfeDocuments(
  companyId: string | null | undefined,
  modelo?: string,
  enabled = true,
  allCompanyIds?: string[],
) {
  const normalizedCompany = companyId && companyId !== 'all' ? companyId : 'all'
  const scopeKey =
    normalizedCompany === 'all' && Array.isArray(allCompanyIds)
      ? allCompanyIds.slice().sort().join(',')
      : 'single'

  return useQuery({
    queryKey: dfeQueryKeys.documents(normalizedCompany, modelo, scopeKey),
    queryFn: () => dfeApi.dfeDocumentsList(normalizedCompany, modelo, allCompanyIds),
    enabled,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  })
}

export function useDfeDocumentsPage(
  filter: dfeApi.DfeDocumentsPageInput,
  page: number,
  pageSize: number,
  enabled = true,
) {
  const filterKey = JSON.stringify(filter)
  return useQuery({
    queryKey: [
      'dfe',
      'documents',
      'page',
      filter.companyId || 'all',
      page,
      pageSize,
      filterKey,
    ] as const,
    queryFn: () => dfeApi.dfeDocumentsListPage({ ...filter, page, pageSize }),
    enabled,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  })
}

/**
 * Progresso real da coleta das chaves visíveis. Só polla enquanto `enabled`
 * (há linha em coleta na página): parado, custo zero; ativo, 4 s.
 */
export function useDfeColetaProgresso(
  companyId: string | null | undefined,
  chaves: string[],
  enabled = true,
) {
  const assinatura = React.useMemo(() => [...chaves].sort().join(','), [chaves])
  return useQuery({
    queryKey: ['dfe', 'coletaProgresso', companyId || 'all', assinatura] as const,
    queryFn: () => dfeApi.dfeDocumentsColetaProgresso(companyId, chaves),
    enabled: enabled && chaves.length > 0,
    refetchInterval: enabled && chaves.length > 0 ? 4_000 : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
    gcTime: 60_000,
    // Mudou a página/chaves: mantém o progresso anterior visível em vez de
    // apagar a coluna inteira por um instante.
    placeholderData: keepPreviousData,
  })
}

/**
 * Nota candidata do momento (em execução ou próxima da fila). Polla a cada 4 s
 * só enquanto `enabled`: é a legenda do progresso, não um histórico.
 */
export function useDfeColetaCandidato(companyId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ['dfe', 'coletaCandidato', companyId || 'all'] as const,
    queryFn: () => dfeApi.dfeDocumentsColetaCandidato(companyId),
    enabled,
    refetchInterval: enabled ? 4_000 : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
    gcTime: 60_000,
    placeholderData: keepPreviousData,
  })
}

export function useDfePartyOptions(
  pole: 'emitente' | 'destinatario',
  search: string | null | undefined,
  selectedId: string | null | undefined,
  enabled = true,
) {
  const [debouncedSearch, setDebouncedSearch] = React.useState(search ?? '')
  React.useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search ?? ''), 250)
    return () => clearTimeout(t)
  }, [search])
  return useQuery({
    queryKey: ['dfe', 'partyOptions', pole, debouncedSearch, selectedId ?? ''] as const,
    queryFn: () => dfeApi.dfePartyOptions(pole, debouncedSearch, selectedId ?? null, 50),
    enabled,
    staleTime: 30_000,
  })
}

export function useDfeCounts(companyId?: string | null, enabled = true) {
  const normalized = companyId && companyId !== 'all' ? companyId : 'all'
  return useQuery({
    queryKey: ['dfe', 'counts', normalized] as const,
    queryFn: () => dfeApi.dfeDocumentsCounts(normalized),
    enabled,
    // Sem polling: `useDfeRealtimeBridge` invalida ['dfe'] a cada
    // `dfeChanged` do backend (coalescido), e a montagem da tela refaz a
    // contagem quando ela está stale (15s). Polling de 30s somava uma
    // varredura extra permanente sobre o processo principal.
    staleTime: 15_000,
  })
}

export function useDfeDocument(id: string | null, enabled = true) {
  return useQuery({
    queryKey: dfeQueryKeys.document(id ?? ''),
    queryFn: () => dfeApi.dfeDocumentGet(id as string),
    enabled: enabled && Boolean(id),
  })
}

export function useDfeDocumentXml(id: string | null, enabled = true) {
  return useQuery({
    queryKey: dfeQueryKeys.documentXml(id ?? ''),
    queryFn: () => dfeApi.dfeDocumentXml(id as string),
    enabled: enabled && Boolean(id),
    // XML de uma nota é imutável: cache longo, sem refetch por foco/reconexão
    // e fora das invalidações do segundo plano (ver predicado do bridge).
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function useDfeDocumentPdf(id: string | null, enabled = true) {
  return useQuery({
    queryKey: dfeQueryKeys.documentPdf(id ?? ''),
    queryFn: () => dfeApi.dfeDocumentPdf(id as string),
    enabled: enabled && Boolean(id),
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function useDfeDocumentEvents(id: string | null, enabled = true) {
  return useQuery({
    queryKey: dfeQueryKeys.documentEvents(id ?? ''),
    queryFn: () => dfeApi.dfeDocumentEvents(id as string),
    enabled: enabled && Boolean(id),
    staleTime: 30_000,
    gcTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function useDfeDocumentImpostos(id: string | null, enabled = true) {
  return useQuery({
    queryKey: ['dfe', 'documentImpostos', id ?? ''] as const,
    queryFn: () => dfeApi.dfeDocumentImpostos(id as string),
    enabled: enabled && Boolean(id),
    staleTime: 60_000,
    gcTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function useDfeManifestar() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      documentId: string
      tipo: 'CIENCIA' | 'CONFIRMACAO' | 'DESCONHECIMENTO' | 'OPERACAO_NAO_REALIZADA'
    }) => dfeApi.dfeManifestar(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['dfe', 'documents'] })
      void qc.invalidateQueries({ queryKey: dfeQueryKeys.workerStatus })
    },
  })
}

export function useDfeSync() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      companyId: string
      cnpj: string
      ambiente?: 'producao' | 'homologacao'
      servico?: 'nfe' | 'cte' | 'mdfe'
    }) => dfeApi.dfeSync(input),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ['dfe', 'documents'] })
      void qc.invalidateQueries({ queryKey: ['dfe', 'nsu', vars.companyId] })
      void qc.invalidateQueries({ queryKey: dfeQueryKeys.workerStatus })
    },
  })
}

export function useDfeSyncAll() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input?: {
      ambiente?: 'producao' | 'homologacao'
      companies?: Array<{ id: string; name: string; document: string }>
      onProgress?: (ev: dfeApi.DfeProgressEvent) => void
    }) =>
      dfeApi.dfeSyncAll({
        ...input,
        onProgress: (ev) => {
          input?.onProgress?.(ev)
          if (ev.stage === 'saving' || ev.stage === 'completed') {
            void qc.invalidateQueries({ queryKey: ['dfe', 'documents'] })
          }
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['dfe'] })
    },
  })
}

export function useDfeWorkerStatus(enabled = true) {
  return useQuery({
    queryKey: dfeQueryKeys.workerStatus,
    queryFn: () => dfeApi.dfeWorkerStatus(),
    enabled,
    // Sem polling de 30s: o status muda via invalidação de ['dfe'] nos
    // eventos de progresso/changed e na conclusão de syncs.
    staleTime: 15_000,
  })
}

export function useDfeWorkerRunSweep() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => dfeApi.dfeWorkerRunSweep(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['dfe'] })
    },
  })
}

// ---------------------------------------------------------------------------
// Observabilidade da coleta (Frente C1): saúde por empresa × CNPJ × ambiente
// (NF-e) e quarentena aberta. Shapes espelham os handlers
// `dfe:collectionHealth:list` / `dfe:quarantine:list`.
// ---------------------------------------------------------------------------

export interface DfeCollectionHealthLog {
  id: string
  createdAt: string
  origem: string | null
  cStat: string | null
  ambiente: string | null
  cnpjConsulta: string | null
  service: string
  qtdEntradas: number
  qtdSaidas: number
  qtdQuarentena: number
  erro: string | null
}

export interface DfeCollectionHealthItem {
  companyId: string
  companyName: string | null
  cnpj: string
  ambiente: string
  ultNsu: string
  maxNsu: string
  pendente: boolean
  pendenteNsu: number
  lastSyncAt: string | null
  status: string
  lastError: string | null
  lastSyncLog: DfeCollectionHealthLog | null
}

export interface DfeCollectionHealthResult {
  generatedAt: string
  total: number
  pendenteCount: number
  items: DfeCollectionHealthItem[]
}

export interface DfeQuarantineReasonCount {
  reasonCode: string
  total: number
}

export interface DfeQuarantineCompanyCount {
  companyId: string
  companyName: string | null
  total: number
  byReasonCode: DfeQuarantineReasonCount[]
}

export interface DfeQuarantineItemView {
  id: string
  companyId: string
  companyName: string | null
  cnpjConsulta: string
  service: string
  ambiente: string
  nsu: string | null
  chaveAcesso: string | null
  reasonCode: string
  reasonMessage: string | null
  status: string
  attemptCount: number
  createdAt: string
}

export interface DfeQuarantineResult {
  generatedAt: string
  total: number
  limit: number
  offset: number
  hasMore: boolean
  byReasonCode: DfeQuarantineReasonCount[]
  byCompany: DfeQuarantineCompanyCount[]
  items: DfeQuarantineItemView[]
}

type DfeObservabilityPortal = {
  dfe?: {
    collectionHealth?: (input?: { companyId?: string | null }) => Promise<unknown>
    quarantine?: (input?: {
      companyId?: string | null
      limit?: number
      offset?: number
    }) => Promise<unknown>
  }
}

function getDfeObservabilityApi(): NonNullable<DfeObservabilityPortal['dfe']> {
  const portal = aurumBitPortal() as unknown as DfeObservabilityPortal
  const dfe = portal.dfe
  if (!dfe || typeof dfe.collectionHealth !== 'function' || typeof dfe.quarantine !== 'function') {
    throw new Error('Observabilidade DF-e indisponível no preload')
  }
  return dfe
}

async function fetchDfeCollectionHealth(
  companyId?: string | null,
): Promise<DfeCollectionHealthResult> {
  const normalized = companyId && companyId !== 'all' ? companyId : null
  const raw = (await getDfeObservabilityApi().collectionHealth?.({
    companyId: normalized,
  })) as DfeCollectionHealthResult
  return {
    generatedAt: raw.generatedAt,
    total: raw.total ?? 0,
    pendenteCount: raw.pendenteCount ?? 0,
    items: Array.isArray(raw.items) ? raw.items : [],
  }
}

async function fetchDfeQuarantine(
  companyId?: string | null,
  limit = 50,
): Promise<DfeQuarantineResult> {
  const normalized = companyId && companyId !== 'all' ? companyId : null
  const raw = (await getDfeObservabilityApi().quarantine?.({
    companyId: normalized,
    limit,
    offset: 0,
  })) as DfeQuarantineResult
  return {
    generatedAt: raw.generatedAt,
    total: raw.total ?? 0,
    limit: raw.limit ?? 50,
    offset: raw.offset ?? 0,
    hasMore: Boolean(raw.hasMore),
    byReasonCode: Array.isArray(raw.byReasonCode) ? raw.byReasonCode : [],
    byCompany: Array.isArray(raw.byCompany) ? raw.byCompany : [],
    items: Array.isArray(raw.items) ? raw.items : [],
  }
}

export function useDfeCollectionHealth(companyId?: string | null, enabled = true) {
  const normalized = companyId && companyId !== 'all' ? companyId : 'all'
  return useQuery({
    queryKey: ['dfe', 'collectionHealth', normalized] as const,
    queryFn: () => fetchDfeCollectionHealth(normalized),
    enabled,
    // Igual aos contadores: sem polling — o bridge invalida ['dfe'] a cada
    // `dfeChanged` (coalescido) e a montagem refaz após o staleTime.
    staleTime: 15_000,
  })
}

export function useDfeQuarantine(companyId?: string | null, enabled = true, limit = 50) {
  const normalized = companyId && companyId !== 'all' ? companyId : 'all'
  return useQuery({
    queryKey: ['dfe', 'quarantine', normalized, limit] as const,
    queryFn: () => fetchDfeQuarantine(normalized, limit),
    enabled,
    staleTime: 15_000,
  })
}

/**
 * Fotografia da coleta de SAÍDA (SIGA → fila por chave → SVRS) para o painel.
 * Só polla enquanto o painel está aberto: é diagnóstico ao vivo, não um
 * relógio permanente no processo principal.
 */
export function useDfeSaidaStatus(enabled = true) {
  return useQuery({
    queryKey: ['dfe', 'saidaStatus'] as const,
    queryFn: () => dfeApi.dfeSaidaStatus(),
    enabled,
    staleTime: 10_000,
    refetchInterval: enabled ? 15_000 : false,
  })
}

/**
 * Snapshot do painel de autonomia. Como o status da saída, só polla enquanto o
 * painel está aberto: é diagnóstico ao vivo, não um relógio permanente.
 */
export function useDfeOrquestradorAutonomia(enabled = true) {
  return useQuery({
    queryKey: ['dfe', 'orquestradorAutonomia'] as const,
    queryFn: () => dfeApi.dfeOrquestradorAutonomia(),
    enabled,
    staleTime: 10_000,
    refetchInterval: enabled ? 15_000 : false,
  })
}

/**
 * Mandato/kill switch do orquestrador: pausas global/por empresa e modo por
 * empresa. Só polla com o painel aberto; toda escrita invalida a árvore DF-e.
 */
export function useDfeOrquestradorControles(enabled = true) {
  return useQuery({
    queryKey: ['dfe', 'orquestradorControles'] as const,
    queryFn: () => dfeApi.dfeOrquestradorControles(),
    enabled,
    staleTime: 10_000,
    refetchInterval: enabled ? 15_000 : false,
  })
}

function useInvalidaDfeAoConcluir<TInput, TResult>(fn: (input: TInput) => Promise<TResult>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['dfe'] })
    },
  })
}

export function useDfeOrquestradorPausar() {
  return useInvalidaDfeAoConcluir((input: DfeOrquestradorPausaInput) =>
    dfeApi.dfeOrquestradorPausar(input),
  )
}

export function useDfeOrquestradorRetomar() {
  return useInvalidaDfeAoConcluir((input: DfeOrquestradorRetomadaInput) =>
    dfeApi.dfeOrquestradorRetomar(input),
  )
}

export function useDfeOrquestradorDefinirModoEmpresa() {
  return useInvalidaDfeAoConcluir((input: DfeOrquestradorModoEmpresaInput) =>
    dfeApi.dfeOrquestradorDefinirModoEmpresa(input),
  )
}

/** Captcha/requer-humano agrupado por empresa+motivo. */
export function useDfeRequerHumano(enabled = true) {
  return useQuery({
    queryKey: ['dfe', 'requerHumano'] as const,
    queryFn: () => dfeApi.dfeRequerHumano(),
    enabled,
    staleTime: 10_000,
    refetchInterval: enabled ? 30_000 : false,
  })
}

/** Retomada explícita de um grupo requer-humano (nunca automática). */
export function useDfeRetomarRequerHumano() {
  return useInvalidaDfeAoConcluir((input: DfeRequerHumanoRetomarInput) =>
    dfeApi.dfeRetomarRequerHumano(input),
  )
}

/** Abre a sessão visível do Portal SVRS para resolver o captcha no app. */
export function useDfeabrirPortalCaptchaSvrs() {
  return useInvalidaDfeAoConcluir((input: DfeabrirPortalCaptchaSvrsInput) =>
    dfeApi.dfeabrirPortalCaptchaSvrs(input),
  )
}

/** Retomada explícita de um item em quarentena. */
export function useDfeQuarantineRetomar() {
  return useInvalidaDfeAoConcluir((input: DfeQuarantineRetomarInput) =>
    dfeApi.dfeQuarantineRetomar(input),
  )
}

/** Reabre competências `sem-dados`; invalida a árvore DF-e ao terminar. */
export function useDfeSaidaReabrir() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input?: { companyId?: string; periodoIni?: string; periodoFim?: string }) =>
      dfeApi.dfeSaidaReabrir(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['dfe'] })
    },
  })
}

// Predicado do bridge (módulo puro, sem React/IPC): ver dfe-background-invalidation.ts.
export { dfeQueryKeyDeveAtualizarEmSegundoPlano } from './dfe-background-invalidation'

/**
 * Inscreve a Central de Notas Fiscais nos eventos `onDfeChanged` e `onDfeProgress`
 * para atualizar a tabela em tempo real conforme os documentos são salvos no disco.
 */
export function useDfeRealtimeBridge(onProgress?: (ev: dfeApi.DfeProgressEvent) => void) {
  const qc = useQueryClient()
  const progressCallbackRef = React.useRef(onProgress)

  React.useEffect(() => {
    progressCallbackRef.current = onProgress
  }, [onProgress])

  React.useEffect(() => {
    // Em backfills com milhares de documentos, os eventos chegam em rajada:
    // uma invalidação THROTTLED (nunca debounce) roda a cada ~750ms durante a
    // rajada. Com debounce, cada evento resetava o timer e a lista/contadores
    // só atualizavam quando a coleta pausava — a UI parecia congelada.
    const invalidate = createThrottledTask(() => {
      void qc.invalidateQueries({
        predicate: (query) => dfeQueryKeyDeveAtualizarEmSegundoPlano(query.queryKey),
      })
    }, 750)
    const unsubscribe = dfeApi.subscribeDfeEvents({
      onChanged: () => {
        invalidate.schedule()
      },
      onProgress: (ev) => {
        const normalized: dfeApi.DfeProgressEvent = {
          ...ev,
          stage: ev.stage ?? ev.phase,
          companyId: ev.companyId ?? ev.currentCompanyId,
          companyName: ev.companyName ?? ev.currentCompanyName,
          cnpj: ev.cnpj ?? ev.currentCnpj,
          currentCompanyIndex: ev.currentCompanyIndex ?? ev.processedCompanies,
        }
        progressCallbackRef.current?.(normalized)
        // `saving` move contadores e listas; invalida a árvore DF-e inteira
        // (abas, tabela, saúde) no mesmo throttle.
        if (normalized.stage === 'saving' || normalized.stage === 'completed') {
          invalidate.schedule()
        }
      },
    })
    return () => {
      invalidate.cancel()
      unsubscribe()
    }
  }, [qc])
}

/** Opções do relatório fiscal (contagens por modelo/direção no período). */
export function useDfeRelatorioOpcoes(
  input: dfeApi.DfeRelatorioFiltroInput | null,
  enabled = true,
) {
  const inputKey = input ? JSON.stringify(input) : 'none'
  return useQuery({
    queryKey: ['dfe', 'relatorios', 'opcoes', inputKey] as const,
    queryFn: () => dfeApi.dfeRelatorioOpcoes(input as dfeApi.DfeRelatorioFiltroInput),
    enabled: enabled && Boolean(input?.companyId),
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  })
}

/** Gera o PDF do relatório no main e devolve o arquivo pronto. */
export function useGerarRelatorioDfe() {
  return useMutation({
    mutationFn: (input: dfeApi.DfeRelatorioFiltroInput) => dfeApi.dfeRelatorioGerar(input),
  })
}
