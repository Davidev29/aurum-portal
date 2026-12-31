'use client'

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { nfseApi } from './nfse-api'

// Volatilidades: estável (status) não pisca; coletas acompanham o global (30s).
const STABLE_STALE = 5 * 60_000
const PANEL_STALE = 30_000
const GC_LONG = 10 * 60_000

export const nfseQueryKeys = {
  all: ['nfse'] as const,
  status: ['nfse', 'status'] as const,
  coletas: (clientId: string) => ['nfse', 'coletas', clientId] as const,
  counts: ['nfse', 'coletas-counts'] as const,
}

function invalidateNfse(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ['nfse'] })
}

export function useNfseStatus() {
  return useQuery({
    queryKey: nfseQueryKeys.status,
    queryFn: () => nfseApi().status(),
    staleTime: STABLE_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

export function useNfseColetas(clientId: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.coletas(clientId ?? 'todas'),
    queryFn: () => nfseApi().coletas.list(clientId ?? undefined),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

export function useNfseColetasHealth() {
  return useQuery({
    queryKey: ['nfse', 'coletas-health'] as const,
    queryFn: () => nfseApi().coletas.health(),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
    refetchInterval: 60_000,
  })
}

/** Contadores da aba NFS-e (Todas/Entradas/Saídas/Indefinidas). */
export function useNfseColetasCounts(clientId?: string | null, enabled = true) {
  return useQuery({
    queryKey: [...nfseQueryKeys.counts, clientId || 'all'] as const,
    queryFn: () => nfseApi().coletas.counts(clientId || null),
    enabled,
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

// Mutations
export function useNfseColetasImport() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (clientId: string) => nfseApi().coletas.import(clientId),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseColetasBuscar() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      clientId: string
      competencia?: string
      periodoInicio?: string
      periodoFim?: string
      limite?: number
      /** NSU inicial do ADN Contribuintes. */
      nsu?: number
      certificateId?: string
      ambiente?: 'homologacao' | 'producao'
    }) => nfseApi().coletas.buscar(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseColetasRemove() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => nfseApi().coletas.remove(id),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

/** Recupera XML/PDF ausentes das notas já coletadas (não mexe no cursor). */
export function useNfseColetasRecuperarArquivos() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      clientId: string
      nsu?: number
      limite?: number
      certificateId?: string
      ambiente?: 'homologacao' | 'producao'
    }) => nfseApi().coletas.recuperarArquivos(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}
