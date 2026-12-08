import * as React from 'react'
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import * as dfeApi from './dfe-api'

export const dfeQueryKeys = {
  all: ['dfe'] as const,
  documents: (companyId: string, modelo?: string, scopeKey?: string) =>
    ['dfe', 'documents', companyId || 'all', modelo ?? 'all', scopeKey ?? 'default'] as const,
  document: (id: string) => ['dfe', 'document', id] as const,
  documentXml: (id: string) => ['dfe', 'documentXml', id] as const,
  documentPdf: (id: string) => ['dfe', 'documentPdf', id] as const,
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
  })
}

export function useDfeDocumentPdf(id: string | null, enabled = true) {
  return useQuery({
    queryKey: dfeQueryKeys.documentPdf(id ?? ''),
    queryFn: () => dfeApi.dfeDocumentPdf(id as string),
    enabled: enabled && Boolean(id),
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

/**
 * Inscreve a Central de Notas Fiscais nos eventos `onDfeChanged` e `onDfeProgress`
 * para atualizar a tabela em tempo real conforme os documentos são salvos no disco.
 */
export function useDfeRealtimeBridge(onProgress?: (ev: dfeApi.DfeProgressEvent) => void) {
  const qc = useQueryClient()
  const progressCallbackRef = React.useRef(onProgress)
  const invalidateTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  React.useEffect(() => {
    progressCallbackRef.current = onProgress
  }, [onProgress])

  React.useEffect(() => {
    // Em backfills com milhares de documentos, os eventos chegam em rajada:
    // coalesce as invalidações em ~750ms em vez de refazer a lista por nota.
    const scheduleInvalidate = (queryKey: Array<string>) => {
      if (invalidateTimerRef.current) clearTimeout(invalidateTimerRef.current)
      invalidateTimerRef.current = setTimeout(() => {
        invalidateTimerRef.current = null
        void qc.invalidateQueries({ queryKey })
      }, 750)
    }
    const unsubscribe = dfeApi.subscribeDfeEvents({
      onChanged: () => {
        scheduleInvalidate(['dfe'])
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
        if (normalized.stage === 'saving' || normalized.stage === 'completed') {
          scheduleInvalidate(['dfe', 'documents'])
        }
      },
    })
    return () => {
      if (invalidateTimerRef.current) clearTimeout(invalidateTimerRef.current)
      invalidateTimerRef.current = null
      unsubscribe()
    }
  }, [qc])
}
