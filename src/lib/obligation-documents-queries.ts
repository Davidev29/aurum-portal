'use client'

import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  documentsApi,
  mandatesApi,
  type AutoProtocolSetInput,
  type DocumentsApi,
  type DocumentsInput,
  type MandatePairInput,
  type MandateUpsertInput,
  type ProtocolBatchInput,
  type ProtocolInput,
} from '@/lib/files-api'

/** Chave por cliente/obrigação/competência — nunca agregado global (D20). */
export const documentsKeys = {
  all: ['obligationDocuments'] as const,
  panel: (input: DocumentsInput) =>
    ['obligationDocuments', input.clientId, input.obligationId, input.competence] as const,
}

export const mandateKeys = {
  all: ['mandates'] as const,
  pair: (input: MandatePairInput) =>
    ['mandates', 'pair', input.clientId, input.obligationId] as const,
  auto: (input: MandatePairInput) =>
    ['mandates', 'auto', input.clientId, input.obligationId] as const,
}

export const reconcileKeys = {
  status: ['obligationReconcile', 'status'] as const,
}

const SHORT_STALE = 5_000

export function useObligationDocuments(input: DocumentsInput | null, enabled = true) {
  return useQuery({
    queryKey: documentsKeys.panel(
      input ?? {
        clientId: '',
        obligationId: '',
        competence: '0000-00',
      },
    ),
    queryFn: () => documentsApi().documents(input as DocumentsInput),
    enabled: enabled && Boolean(input),
    staleTime: SHORT_STALE,
  })
}

/** Contagens por célula cliente×competência sem N chamadas manuais. */
export function useDocumentsForMonth(inputs: DocumentsInput[], enabled: boolean) {
  return useQueries({
    queries: inputs.map((input) => ({
      queryKey: documentsKeys.panel(input),
      queryFn: () => documentsApi().documents(input),
      enabled,
      staleTime: SHORT_STALE,
    })),
  })
}

export function useMandate(input: MandatePairInput, enabled = true) {
  return useQuery({
    queryKey: mandateKeys.pair(input),
    queryFn: () => mandatesApi().get(input),
    enabled,
    staleTime: SHORT_STALE,
  })
}

export function useAutoProtocol(input: MandatePairInput, enabled = true) {
  return useQuery({
    queryKey: mandateKeys.auto(input),
    queryFn: () => mandatesApi().getAutoProtocol(input),
    enabled,
    staleTime: SHORT_STALE,
  })
}

export function useInvalidateMandates() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: mandateKeys.all })
}

function useMandateMutations() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: mandateKeys.all })
    void queryClient.invalidateQueries({ queryKey: documentsKeys.all })
    void queryClient.invalidateQueries({ queryKey: ['obligations'] })
  }
}

export function useSaveMandate() {
  const invalidate = useMandateMutations()
  return useMutation({
    mutationFn: (input: MandateUpsertInput) => mandatesApi().upsert(input),
    onSuccess: invalidate,
  })
}

export function useDeactivateMandate() {
  const invalidate = useMandateMutations()
  return useMutation({
    mutationFn: (input: MandatePairInput) => mandatesApi().deactivate(input),
    onSuccess: invalidate,
  })
}

export function useSetAutoProtocol() {
  const invalidate = useMandateMutations()
  return useMutation({
    mutationFn: (input: AutoProtocolSetInput) => mandatesApi().setAutoProtocol(input),
    onSuccess: invalidate,
  })
}

export function useInvalidateDocuments() {
  const queryClient = useQueryClient()
  return {
    all: () => queryClient.invalidateQueries({ queryKey: documentsKeys.all }),
    panel: (input: DocumentsInput) =>
      queryClient.invalidateQueries({ queryKey: documentsKeys.panel(input) }),
    month: () => queryClient.invalidateQueries({ queryKey: ['obligations'] }),
  }
}

export function useProtocol() {
  const invalidate = useInvalidateDocuments()
  return useMutation({
    mutationFn: (input: ProtocolInput) => documentsApi().protocol(input),
    onSuccess: () => {
      void invalidate.all()
      void invalidate.month()
    },
  })
}

export function useProtocolBatch() {
  const invalidate = useInvalidateDocuments()
  return useMutation({
    mutationFn: (input: ProtocolBatchInput) => documentsApi().protocolBatch(input),
    onSuccess: () => {
      void invalidate.all()
      void invalidate.month()
    },
  })
}

/** Último relatório da reconciliação automática (sem executar). */
export function useDeliveryReconcileStatus(enabled = true) {
  return useQuery({
    queryKey: reconcileKeys.status,
    queryFn: () => documentsApi().reconcileStatus(),
    enabled,
    staleTime: SHORT_STALE,
  })
}

/** Executa a reconciliação (diagnóstico + auto-remediação) e atualiza o painel. */
export function useReconcileDeliveries() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input?: Parameters<DocumentsApi['reconcile']>[0]) =>
      documentsApi().reconcile(input),
    onSuccess: (report) => {
      queryClient.setQueryData(reconcileKeys.status, report)
      void queryClient.invalidateQueries({ queryKey: documentsKeys.all })
      void queryClient.invalidateQueries({ queryKey: ['obligations'] })
    },
  })
}
