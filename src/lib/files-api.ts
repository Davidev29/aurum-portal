import { aurumBitPortal } from '@/lib/api'
import type { AurumBitPortalApi } from '@shared/contracts'
import { FILES_UI_STRINGS } from './files/anchor-geometry'

/** superfície opcional do preload (A3 ainda vai implementá-la). */
export type FilesApi = NonNullable<AurumBitPortalApi['files']>
export type TemplatesApi = NonNullable<AurumBitPortalApi['templates']>
export type JobsApi = NonNullable<AurumBitPortalApi['jobs']>
export type DocumentsApi = {
  documents: NonNullable<AurumBitPortalApi['obligations']['documents']>
  protocol: NonNullable<AurumBitPortalApi['obligations']['protocol']>
  protocolBatch: NonNullable<AurumBitPortalApi['obligations']['protocolBatch']>
  reconcile: NonNullable<AurumBitPortalApi['obligations']['reconcile']>
  reconcileStatus: NonNullable<AurumBitPortalApi['obligations']['reconcileStatus']>
}
export type MandatesApi = NonNullable<AurumBitPortalApi['mandates']>
export type RecognitionApi = NonNullable<AurumBitPortalApi['recognition']>

/** Forma estrutural do plano de purga (A3 publicará o canal em `IPC.files`). */
export interface PurgePlanView {
  generatedAt: string
  retentionDays: number
  metadataRetentionDays: number
  documents: Array<{ fileId: string; ageDays: number; reason: string }>
  metadata: Array<{ fileId: string; ageDays: number; reason: string }>
  keep: Array<{ fileId: string; ageDays: number; reason: string }>
}

type FilesWithPurge = FilesApi & {
  purgePreview?: () => Promise<PurgePlanView>
  purge?: () => Promise<unknown>
}

export type ObligationDocumentsInput = Parameters<DocumentsApi['documents']>[0]

// Contratos de UI puros: reexportados para os componentes, sem duplicação.
export {
  ATTENTION_ACTIONS,
  ATTENTION_LABELS,
  FILES_UI_STRINGS,
  attentionAction,
  formatCompetenceBr,
  friendlyFileError,
  parseCompetenceBr,
  MANDATE_UI_STRINGS,
  autoProtocolLabel,
  mandateStateLabel,
  mandateUiState,
  validateConsentAt,
  validateMandateId,
} from './files/anchor-geometry'
export type { AttentionAction, AttentionActionKey, MandateUiState } from './files/anchor-geometry'

function requireApi<T>(value: T | undefined, label: string): T {
  if (!value) throw new Error(`${FILES_UI_STRINGS.moduleUnavailable} (${label})`)
  return value
}

/** Acesso à API de arquivos — sempre via optional chaining (A3 implanta o preload). */
export function filesApi(): FilesApi {
  return requireApi(aurumBitPortal().files, 'files')
}
export function templatesApi(): TemplatesApi {
  return requireApi(aurumBitPortal().templates, 'templates')
}
export function jobsApi(): JobsApi {
  return requireApi(aurumBitPortal().jobs, 'jobs')
}
export function documentsApi(): DocumentsApi {
  const obligations = aurumBitPortal().obligations
  return {
    documents: requireApi(obligations?.documents, 'obligations.documents'),
    protocol: requireApi(obligations?.protocol, 'obligations.protocol'),
    protocolBatch: requireApi(obligations?.protocolBatch, 'obligations.protocolBatch'),
    reconcile: requireApi(obligations?.reconcile, 'obligations.reconcile'),
    reconcileStatus: requireApi(obligations?.reconcileStatus, 'obligations.reconcileStatus'),
  }
}
export function mandatesApi(): MandatesApi {
  return requireApi(aurumBitPortal().mandates, 'mandates')
}
export function recognitionApi(): RecognitionApi {
  return requireApi(aurumBitPortal().recognition, 'recognition')
}

/**
 * Purga: A3 ainda está publicando `files.purgePreview`/`files.purge` no preload.
 * Optional chaining evita quebrar a build enquanto os canais não chegam.
 */
export function purgePreview(): Promise<PurgePlanView> {
  const files = aurumBitPortal().files as FilesWithPurge | undefined
  if (!files?.purgePreview) {
    throw new Error('Prévia da purga indisponível nesta versão do aplicativo.')
  }
  return files.purgePreview()
}

export async function executePurge(): Promise<void> {
  const files = aurumBitPortal().files as FilesWithPurge | undefined
  if (!files?.purge) {
    throw new Error('Execução da purga indisponível nesta versão do aplicativo.')
  }
  await files.purge()
}

export function filesModuleAvailable(): boolean {
  if (typeof window === 'undefined' || !window.aurumBitPortal) return false
  return Boolean(window.aurumBitPortal.files && window.aurumBitPortal.templates)
}

/** Tipos de entrada reutilizados pelos hooks (sem redefinir os schemas de A1). */
export type DocumentsInput = Parameters<DocumentsApi['documents']>[0]
export type ProtocolInput = Parameters<DocumentsApi['protocol']>[0]
export type ProtocolBatchInput = Parameters<DocumentsApi['protocolBatch']>[0]
export type FilesListInput = Parameters<FilesApi['list']>[0]
export type FilesMoveInput = Parameters<FilesApi['move']>[0]
export type FilesRenameInput = Parameters<FilesApi['rename']>[0]
export type JobsSubmitInput = Parameters<JobsApi['submit']>[0]
export type JobsCommitInput = Parameters<JobsApi['commit']>[0]
export type JobsUploadInput = Parameters<JobsApi['upload']>[0]
export type TemplatesCreateInput = Parameters<TemplatesApi['create']>[0]
export type TemplatesUpdateInput = Parameters<TemplatesApi['update']>[0]
export type TemplatesReplicateInput = Parameters<TemplatesApi['replicate']>[0]
export type TemplatesDeleteInput = Parameters<TemplatesApi['delete']>[0]
export type TemplatesListInput = Parameters<TemplatesApi['list']>[0]
export type TemplatesPreviewInput = Parameters<TemplatesApi['preview']>[0]
export type PreviewInput = Parameters<TemplatesApi['extractPreview']>[0]
export type SuggestInput = Parameters<TemplatesApi['suggestAnchors']>[0]
export type MandatePairInput = Parameters<MandatesApi['get']>[0]
export type MandateUpsertInput = Parameters<MandatesApi['upsert']>[0]
export type AutoProtocolSetInput = Parameters<MandatesApi['setAutoProtocol']>[0]
export type ClientFoldersInput = Parameters<FilesApi['clientFolders']>[0]
export type FilesAttachInput = Parameters<FilesApi['attach']>[0]
export type FilesEnsureFoldersInput =
  NonNullable<FilesApi['ensureClientFolders']> extends (input: infer TInput) => unknown
    ? TInput
    : never
export type FoldersTree = Awaited<ReturnType<FilesApi['foldersTree']>>
export type RootPreviewResult = Awaited<ReturnType<FilesApi['rootPreview']>>
export type ExplorerApi = NonNullable<FilesApi['explorer']>
export type ExplorerListResult = Awaited<ReturnType<ExplorerApi['list']>>
export type ExplorerEntryView = ExplorerListResult['entries'][number]
