'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  filesApi,
  jobsApi,
  templatesApi,
  type ClientFoldersInput,
  type ExplorerListResult,
  type FilesAttachInput,
  type FilesEnsureFoldersInput,
  type FilesListInput,
  type FilesMoveInput,
  type FilesRenameInput,
  type JobsCommitInput,
  type JobsSubmitInput,
  type JobsUploadInput,
  type SuggestInput,
  type TemplatesCreateInput,
  type TemplatesDeleteInput,
  type TemplatesListInput,
  type TemplatesReplicateInput,
  type TemplatesUpdateInput,
} from '@/lib/files-api'
type Id = { id: string }

/** Chaves estáveis — o EventBridge invalida `['files']` e `['templates']`. */
export const filesKeys = {
  all: ['files'] as const,
  list: (input?: FilesListInput) => ['files', 'list', input ?? {}] as const,
  templates: (input?: TemplatesListInput) => ['files', 'templates', input ?? {}] as const,
  template: (id: string) => ['files', 'template', id] as const,
  clientFolders: (input?: ClientFoldersInput) => ['files', 'clientFolders', input ?? {}] as const,
  foldersTree: ['files', 'foldersTree'] as const,
  explorer: (input: {
    dir: string
    query?: string
    kind?: string
    sortBy?: string
    sortOrder?: string
  }) => ['files', 'explorer', input] as const,
  preview: (id: string) => ['files', 'templatePreview', id] as const,
  job: (id: string) => ['files', 'job', id] as const,
}

const SHORT_STALE = 5_000

export function useFilesList(input?: FilesListInput, enabled = true) {
  return useQuery({
    queryKey: filesKeys.list(input),
    queryFn: () => filesApi().list(input),
    enabled,
    staleTime: SHORT_STALE,
  })
}

export function useTemplatesList(input?: TemplatesListInput, enabled = true) {
  return useQuery({
    queryKey: filesKeys.templates(input),
    queryFn: () => templatesApi().list(input),
    enabled,
    staleTime: SHORT_STALE,
  })
}

/** Árvore de pastas do cliente — a leitura já cria o que estiver faltando. */
export function useClientFolders(input: ClientFoldersInput | null, enabled = true) {
  return useQuery({
    queryKey: filesKeys.clientFolders(input ?? undefined),
    queryFn: () => filesApi().clientFolders(input as ClientFoldersInput),
    enabled: enabled && Boolean(input?.clientId),
    staleTime: SHORT_STALE,
  })
}

/** Árvore de pastas de todos os clientes — reflexo da semeadura na tela. */
export function useFoldersTree(enabled = true) {
  return useQuery({
    queryKey: filesKeys.foldersTree,
    queryFn: () => filesApi().foldersTree(),
    enabled,
    staleTime: SHORT_STALE,
  })
}

export interface ExplorerListParams {
  dir: string
  query?: string
  kind?: 'all' | 'dir' | 'file'
  sortBy?: 'name' | 'size' | 'modified' | 'kind'
  sortOrder?: 'asc' | 'desc'
}

export function useExplorerList(params: ExplorerListParams, enabled = true) {
  const { dir, query, kind, sortBy, sortOrder } = params
  return useQuery({
    queryKey: filesKeys.explorer({ dir, query, kind, sortBy, sortOrder }),
    queryFn: (): Promise<ExplorerListResult> =>
      filesApi().explorer!.list({ dir, query, kind, sortBy, sortOrder }),
    enabled,
    staleTime: SHORT_STALE,
  })
}

export function useTemplatePreview(id: string | null, enabled = true) {
  return useQuery({
    queryKey: filesKeys.preview(id ?? ''),
    queryFn: () => templatesApi().preview({ id: id as string }),
    enabled: enabled && Boolean(id),
    staleTime: SHORT_STALE,
  })
}

export function useJobStatus(jobId: string | null, enabled = true) {
  return useQuery({
    queryKey: filesKeys.job(jobId ?? ''),
    queryFn: () => jobsApi().status(jobId as string),
    enabled: enabled && Boolean(jobId),
    staleTime: SHORT_STALE,
    refetchInterval: (query) =>
      query.state.data && ['queued', 'running'].includes(query.state.data.status) ? 3_000 : false,
  })
}

export function useInvalidateFiles() {
  const queryClient = useQueryClient()
  return {
    all: () => queryClient.invalidateQueries({ queryKey: filesKeys.all }),
    list: () => queryClient.invalidateQueries({ queryKey: ['files', 'list'] }),
    templates: () => queryClient.invalidateQueries({ queryKey: ['files', 'templates'] }),
    clientFolders: () => queryClient.invalidateQueries({ queryKey: ['files', 'clientFolders'] }),
    foldersTree: () => queryClient.invalidateQueries({ queryKey: filesKeys.foldersTree }),
    explorer: () => queryClient.invalidateQueries({ queryKey: ['files', 'explorer'] }),
  }
}

export function useEnsureClientFolders() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: async (input: FilesEnsureFoldersInput) => {
      const ensure = filesApi().ensureClientFolders
      if (!ensure) throw new Error('Sincronização de pastas indisponível nesta versão.')
      return ensure(input)
    },
    onSuccess: () => {
      invalidate.all()
      invalidate.clientFolders()
      invalidate.foldersTree()
    },
  })
}

export function useFileAttach() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: FilesAttachInput) => filesApi().attach(input),
    onSuccess: () => invalidate.all(),
  })
}

export function useFileUpload() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: JobsUploadInput) => jobsApi().upload(input),
    onSuccess: () => invalidate.list(),
  })
}

export function useFileMove() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: FilesMoveInput) => filesApi().move(input),
    onSuccess: () => invalidate.all(),
  })
}

export function useFileRename() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: FilesRenameInput) => filesApi().rename(input),
    onSuccess: () => invalidate.all(),
  })
}

export function useFileDelete() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: Id) => filesApi().delete(input),
    onSuccess: () => invalidate.all(),
  })
}

export function useFileRestore() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: Id) => filesApi().restore(input),
    onSuccess: () => invalidate.all(),
  })
}

export function useJobSubmit() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: JobsSubmitInput) => jobsApi().submit(input),
    onSuccess: () => invalidate.list(),
  })
}

export function useJobCommit() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: JobsCommitInput) => jobsApi().commit(input),
    onSuccess: () => invalidate.all(),
  })
}

export function useTemplateCreate() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: TemplatesCreateInput) => templatesApi().create(input),
    onSuccess: () => invalidate.templates(),
  })
}

export function useTemplateUpdate() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: TemplatesUpdateInput) => templatesApi().update(input),
    onSuccess: () => invalidate.templates(),
  })
}

export function useTemplateDelete() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: TemplatesDeleteInput) => templatesApi().delete(input),
    onSuccess: () => invalidate.templates(),
  })
}

export function useTemplateReplicate() {
  const invalidate = useInvalidateFiles()
  return useMutation({
    mutationFn: (input: TemplatesReplicateInput) => templatesApi().replicate(input),
    onSuccess: () => invalidate.templates(),
  })
}

export function useTemplateSuggestions(input: SuggestInput | null) {
  return useQuery({
    queryKey: ['files', 'suggestions', input ?? {}],
    queryFn: () => templatesApi().suggestAnchors(input as SuggestInput),
    enabled: Boolean(input?.stagingPath),
    staleTime: SHORT_STALE,
  })
}
