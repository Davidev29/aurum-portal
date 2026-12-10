'use client'

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as dfeApi from './dfe-api'
import type { DfeChaveJobView } from './dfe-api'

/**
 * Hooks da recuperação de notas (por chave) e da cobertura histórica de
 * emitidas (por período). Todo estado vive no processo principal; aqui só se
 * lê e se dispara.
 */
export const dfeRecoveryKeys = {
  chaves: (companyId: string) => ['dfe', 'chaves', companyId] as const,
  counts: (companyId: string) => ['dfe', 'chaves-counts', companyId] as const,
  coverage: (companyId: string) => ['dfe', 'saida-coverage', companyId] as const,
}

const STALE = 5_000

export function useDfeChaves(
  companyId?: string | null,
  enabled = true,
  refetchIntervalMs: number | false = false,
) {
  return useQuery({
    queryKey: dfeRecoveryKeys.chaves(companyId || 'all'),
    queryFn: () => dfeApi.dfeChavesList({ companyId: companyId || null, limit: 500 }),
    enabled,
    staleTime: STALE,
    placeholderData: keepPreviousData,
    // Ao vivo somente enquanto há item na fila ou em consulta: a fila é
    // dirigida pelo main e a tela acompanha os loadings por chave.
    refetchInterval: (query) => {
      if (!refetchIntervalMs) return false
      const jobs = query.state.data as DfeChaveJobView[] | undefined
      const ativos = jobs?.some((j) => j.status === 'pendente' || j.status === 'consultando')
      return ativos ? refetchIntervalMs : false
    },
  })
}

export function useDfeChaveCounts(
  companyId?: string | null,
  enabled = true,
  refetchIntervalMs: number | false = false,
) {
  return useQuery({
    queryKey: dfeRecoveryKeys.counts(companyId || 'all'),
    queryFn: () => dfeApi.dfeChavesCounts(companyId || null),
    enabled,
    staleTime: STALE,
    refetchInterval: (query) => {
      if (!refetchIntervalMs) return false
      const counts = query.state.data as { pendentes: number; processando: number } | undefined
      return counts && (counts.pendentes > 0 || counts.processando > 0) ? refetchIntervalMs : false
    },
  })
}

export function useDfeSaidaCoverage(
  companyId?: string | null,
  enabled = true,
  refetchIntervalMs: number | false = false,
) {
  return useQuery({
    queryKey: dfeRecoveryKeys.coverage(companyId || 'all'),
    queryFn: () => dfeApi.dfeSaidasCoverage(companyId || null),
    enabled,
    staleTime: STALE,
    // Sem keepPreviousData: a fila é por empresa e mostrar a anterior por um
    // instante atribuiria status de uma empresa à outra.
    refetchInterval: (query) => {
      if (!refetchIntervalMs) return false
      const rows = query.state.data as dfeApi.DfeSaidaCoverageView[] | undefined
      const ativos = rows?.some(
        (r) => r.status === 'pendente' || r.status === 'solicitado' || r.status === 'erro',
      )
      return ativos ? refetchIntervalMs : false
    },
  })
}

function useInvalidateRecovery() {
  const qc = useQueryClient()
  return () => {
    void qc.invalidateQueries({ queryKey: ['dfe'] })
  }
}

export function useDfeChavesEnqueue() {
  const invalidate = useInvalidateRecovery()
  return useMutation({
    mutationFn: (input: { companyId: string; text: string; origem?: string }) =>
      dfeApi.dfeChavesEnqueue(input),
    onSuccess: invalidate,
  })
}

export function useDfeChavesRunNow() {
  const invalidate = useInvalidateRecovery()
  return useMutation({
    mutationFn: (input?: { maxPerRun?: number }) => dfeApi.dfeChavesRunNow(input),
    onSuccess: invalidate,
  })
}

export function useDfeChaveRetry() {
  const invalidate = useInvalidateRecovery()
  return useMutation({
    mutationFn: (id: string) => dfeApi.dfeChavesRetry(id),
    onSuccess: invalidate,
  })
}

export function useDfeChaveCancel() {
  const invalidate = useInvalidateRecovery()
  return useMutation({
    mutationFn: (id: string) => dfeApi.dfeChavesCancel(id),
    onSuccess: invalidate,
  })
}

export function useDfeSaidasRunNow() {
  const invalidate = useInvalidateRecovery()
  return useMutation({
    mutationFn: (input?: { maxPortalPerTick?: number; maxChaves?: number }) =>
      dfeApi.dfeSaidasRunNow(input),
    onSuccess: invalidate,
  })
}

export function useDfeRecuperarPeriodo() {
  const invalidate = useInvalidateRecovery()
  return useMutation({
    mutationFn: (input: { companyId: string; from: string; to: string }) =>
      dfeApi.dfeSaidasRecuperarPeriodo(input),
    onSuccess: invalidate,
  })
}

/** Reabre competências de saída travadas (erro esgotado/intervenção). */
export function useDfeSaidaRetryCoverage() {
  const invalidate = useInvalidateRecovery()
  return useMutation({
    mutationFn: (input: { companyId: string; competencia?: string }) =>
      dfeApi.dfeSaidasRetryCoverage(input),
    onSuccess: invalidate,
  })
}
