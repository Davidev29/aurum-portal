'use client'

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { nfseApi } from './nfse-api'

// Volatilidades: estável (catálogo/status) não pisca; painel acompanha o
// global (30s); fila é volátil mas mantém dados anteriores.
const STABLE_STALE = 5 * 60_000
const PANEL_STALE = 30_000
const QUEUE_STALE = 10_000
const GC_LONG = 10 * 60_000

export const nfseQueryKeys = {
  all: ['nfse'] as const,
  status: ['nfse', 'status'] as const,
  catalogos: (params?: unknown) => ['nfse', 'catalogos', params ?? {}] as const,
  fila: ['nfse', 'fila'] as const,
  filaStatus: (id: string) => ['nfse', 'fila', 'status', id] as const,
  tomadores: (clientId: string) => ['nfse', 'tomadores', clientId] as const,
  profiles: (clientId: string) => ['nfse', 'profiles', clientId] as const,
  profileVersions: (profileId: string) => ['nfse', 'profileVersions', profileId] as const,
  notes: (clientId: string) => ['nfse', 'notes', clientId] as const,
  dashboard: (clientId: string) => ['nfse', 'dashboard', clientId] as const,
  coletas: (clientId: string) => ['nfse', 'coletas', clientId] as const,
  taxSettings: (clientId: string) => ['nfse', 'taxSettings', clientId] as const,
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

export function useNfseCatalogos(params?: unknown) {
  return useQuery({
    queryKey: nfseQueryKeys.catalogos(params),
    queryFn: () => nfseApi().catalogos(),
    staleTime: STABLE_STALE,
    gcTime: 30 * 60_000,
    placeholderData: keepPreviousData,
  })
}

export function useNfseFila() {
  return useQuery({
    queryKey: nfseQueryKeys.fila,
    queryFn: () => nfseApi().fila.list(),
    staleTime: QUEUE_STALE,
    gcTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  })
}

export function useNfseFilaStatus(id: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.filaStatus(id ?? ''),
    queryFn: () => nfseApi().fila.status(id as string),
    enabled: Boolean(id),
  })
}

export function useNfseTomadores(clientId: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.tomadores(clientId ?? ''),
    queryFn: () => nfseApi().tomadores.list(clientId as string),
    enabled: Boolean(clientId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

export function useNfseProfiles(clientId: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.profiles(clientId ?? ''),
    queryFn: () => nfseApi().profiles.list(clientId as string),
    enabled: Boolean(clientId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

export function useNfseProfileVersions(profileId: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.profileVersions(profileId ?? ''),
    queryFn: () => nfseApi().profiles.versions(profileId as string),
    enabled: Boolean(profileId),
  })
}

export function useNfseNotes(clientId: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.notes(clientId ?? ''),
    queryFn: () => nfseApi().notes.listByClient(clientId as string),
    enabled: Boolean(clientId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

export function useNfseDashboard(clientId: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.dashboard(clientId ?? ''),
    queryFn: () => nfseApi().dashboard(clientId as string),
    enabled: Boolean(clientId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

export function useNfseColetas(clientId: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.coletas(clientId ?? ''),
    queryFn: () => nfseApi().coletas.list(clientId as string),
    enabled: Boolean(clientId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

export function useNfseTaxSettings(clientId: string | null) {
  return useQuery({
    queryKey: nfseQueryKeys.taxSettings(clientId ?? ''),
    queryFn: () => nfseApi().taxSettings.get(clientId as string),
    enabled: Boolean(clientId),
    staleTime: STABLE_STALE,
    gcTime: GC_LONG,
    placeholderData: keepPreviousData,
  })
}

// Mutations
export function useNfseTomadorCreate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().tomadores.create(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseTomadorUpdate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().tomadores.update(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseTomadorDelete() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => nfseApi().tomadores.delete(id),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseProfileCreate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().profiles.create(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseProfileUpdate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().profiles.update(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseProfileDelete() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => nfseApi().profiles.delete(id),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseProfileVersionCreate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().profiles.createVersion(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseFilaRetry() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => nfseApi().fila.retry(id),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseFilaCancel() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => nfseApi().fila.cancel(id),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseEmitir() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().emitir(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfsePreview() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().preview(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseReemitir() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      noteId: string
      motivo: string
      xMotivo: string
      ambiente?: 'producao' | 'homologacao'
      certificateId?: string
    }) => nfseApi().reemitir(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseExportarLote() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().exportarLote(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseVerificarStatus() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      chave?: string
      chaveAcesso?: string
      ambiente?: 'producao' | 'homologacao'
      certificateId?: string
    }) => nfseApi().verificarStatus(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseClientsEnabled() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { clientId: string; enabled: boolean; reason?: string }) =>
      nfseApi().clientsEnabled(input.clientId, input.enabled, input.reason),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseTaxSettingsSave() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: unknown) => nfseApi().taxSettings.save(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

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

export function useNfseNoteDocuments(noteId: string | null) {
  return useQuery({
    queryKey: ['nfse', 'note-documents', noteId ?? ''],
    queryFn: () => nfseApi().notes.documents(noteId as string),
    enabled: Boolean(noteId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
  })
}

export function useNfseNote(noteId: string | null) {
  return useQuery({
    queryKey: ['nfse', 'note', noteId ?? ''],
    queryFn: () => nfseApi().notes.get(noteId as string),
    enabled: Boolean(noteId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
  })
}

export function useNfseNoteEvents(noteId: string | null) {
  return useQuery({
    queryKey: ['nfse', 'note-events', noteId ?? ''],
    queryFn: () => nfseApi().notes.events(noteId as string),
    enabled: Boolean(noteId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
  })
}

export function useNfseDiagnostico(clientId: string | null) {
  return useQuery({
    queryKey: ['nfse', 'diagnostico', clientId ?? ''],
    queryFn: () => nfseApi().diagnostico.get(clientId as string),
    enabled: Boolean(clientId),
    staleTime: 30_000,
    gcTime: GC_LONG,
  })
}

export function useNfseDiagnosticoTestConnection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      clientId: string
      ambiente?: 'producao' | 'homologacao'
      certificateId?: string
    }) => nfseApi().diagnostico.testConnection(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseHomologacao(
  input: { clientId?: string; scope?: 'global' | 'client' } | null,
) {
  const key = input?.clientId ?? input?.scope ?? 'global'
  return useQuery({
    queryKey: ['nfse', 'homologacao', key],
    queryFn: () => nfseApi().homologacao.get(input ?? { scope: 'global' }),
    enabled: Boolean(input),
    staleTime: 30_000,
    gcTime: GC_LONG,
  })
}

export function useNfseHomologacaoEvaluate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { clientId?: string; scope?: 'global' | 'client' }) =>
      nfseApi().homologacao.evaluate(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseHomologacaoSetEvidence() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      clientId?: string
      scope?: 'global' | 'client'
      itemKey: string
      status: string
      responsible?: string
      evidenceNote?: string
      evidenceRef?: string
      checkedAt?: string
      observation?: string
      reason?: string
      confirmation: string
    }) => nfseApi().homologacao.setEvidence(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseParamMunicipal(clientId: string | null) {
  return useQuery({
    queryKey: ['nfse', 'param-municipal', clientId ?? ''],
    queryFn: () => nfseApi().paramMunicipal.get(clientId as string),
    enabled: Boolean(clientId),
    staleTime: PANEL_STALE,
    gcTime: GC_LONG,
  })
}

export function useNfseParamMunicipalSaveSnapshot() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      clientId: string
      cMun: string
      uf?: string
      municipio?: string
      source?: string
      status?: string
      payloadJson?: Record<string, unknown>
      fetchedAt?: string
      validFrom?: string
      validTo?: string
      notes?: string
      reason?: string
      confirmation: string
    }) => nfseApi().paramMunicipal.saveSnapshot(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseParamMunicipalConsultar() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { clientId: string; cMun: string; uf?: string; municipio?: string }) =>
      nfseApi().paramMunicipal.consultar(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseCancelar() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      chaveAcesso: string
      motivo: string
      ambiente?: 'producao' | 'homologacao'
      certificateId?: string
    }) => nfseApi().cancelar(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseRegistrarEvento() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      chaveAcesso: string
      tipo: string
      payload?: Record<string, unknown>
      ambiente?: 'producao' | 'homologacao'
      certificateId?: string
    }) => nfseApi().registrarEvento(input),
    onSuccess: () => invalidateNfse(queryClient),
  })
}

export function useNfseInvalidate() {
  const queryClient = useQueryClient()
  return () => invalidateNfse(queryClient)
}

export function useInvalidateNfse() {
  return useNfseInvalidate()
}
