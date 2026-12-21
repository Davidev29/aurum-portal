'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { aurumBitPortal } from './api'

export const revenueKeys = {
  all: ['revenue'] as const,
  summary: (clientId: string, from: string, to: string) =>
    ['revenue', 'summary', clientId, from, to] as const,
  protocoled: (clientId: string) => ['revenue', 'protocoled', clientId] as const,
}

/** Histórico consolidado do cliente no período (AAAA-MM inclusivo). */
export function useRevenueSummary(
  input: { clientId: string; from: string; to: string } | null,
  enabled = true,
) {
  return useQuery({
    queryKey: revenueKeys.summary(input?.clientId ?? '', input?.from ?? '', input?.to ?? ''),
    queryFn: () => aurumBitPortal().revenue.summary(input!),
    enabled: enabled && input !== null,
    staleTime: 30_000,
  })
}

/** Documentos já protocolados que podem conter bloco de faturamento. */
export function useRevenueProtocoledCandidates(clientId: string, enabled = true) {
  return useQuery({
    queryKey: revenueKeys.protocoled(clientId),
    queryFn: () => aurumBitPortal().revenue.protocoledCandidates({ clientId }),
    enabled: enabled && Boolean(clientId),
    staleTime: 30_000,
  })
}

/** Reextrai os protocolados e aplica no histórico; invalida o resumo ao final. */
export function useCollectProtocoledRevenue() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (clientId: string) => aurumBitPortal().revenue.collectProtocoled({ clientId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: revenueKeys.all })
    },
  })
}
