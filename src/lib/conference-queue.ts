import type { DocumentPanelItem, ManualDocumentData } from '@shared/types'

export const CONFERENCE_QUEUE_STORAGE_KEY = 'aurumbit.obligations.conference-queue.v1'

export type ConferenceQueueStatus =
  | 'queued'
  | 'uploading'
  | 'staged'
  | 'recognizing'
  | 'attention'
  | 'ready'
  | 'manual-ready'
  | 'sending'
  | 'protocol-review'
  | 'failed'

export interface ConferenceQueueItem {
  id: string
  fileName: string
  stagingPath: string
  status: ConferenceQueueStatus
  templateId: string
  templateName?: string
  confidence?: number
  clientId: string
  clientName?: string
  clientDocument?: string
  clientNameVerified?: boolean
  obligationId: string
  obligationLabel?: string
  competence: string
  errorCode?: string
  progress?: string
  fileHash?: string
  jobId?: string
  protocolEligible?: boolean
  protocolConfidence?: number
  backendDuplicate?: boolean
  archivedItem?: DocumentPanelItem
  manualClassification?: boolean
  manualData?: ManualDocumentData
}

export interface ConferenceQueueGroup {
  key: string
  clientName: string
  clientDocument: string
  items: ConferenceQueueItem[]
}

const STATUSES = new Set<ConferenceQueueStatus>([
  'queued',
  'uploading',
  'staged',
  'recognizing',
  'attention',
  'ready',
  'manual-ready',
  'sending',
  'protocol-review',
  'failed',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Restaura apenas itens com arquivo staging ou já arquivados para protocolo. */
export function restoreConferenceQueue(serialized: string | null): ConferenceQueueItem[] {
  if (!serialized) return []
  try {
    const parsed: unknown = JSON.parse(serialized)
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.items)) return []
    return parsed.items.flatMap((raw): ConferenceQueueItem[] => {
      if (!isRecord(raw)) return []
      const { id, fileName, stagingPath, status } = raw
      if (
        typeof id !== 'string' ||
        typeof fileName !== 'string' ||
        typeof stagingPath !== 'string' ||
        typeof status !== 'string' ||
        !STATUSES.has(status as ConferenceQueueStatus) ||
        (status === 'failed' && !stagingPath)
      ) {
        return []
      }
      const archivedItem = isRecord(raw.archivedItem)
        ? (raw.archivedItem as unknown as DocumentPanelItem)
        : undefined
      if (!stagingPath && !archivedItem) return []
      if (status === 'failed' && !stagingPath) return []
      const manualData =
        isRecord(raw.manualData) &&
        (typeof raw.manualData.value === 'string' || raw.manualData.value === null) &&
        (typeof raw.manualData.barcode === 'string' || raw.manualData.barcode === null)
          ? {
              value: raw.manualData.value as string | null,
              barcode: raw.manualData.barcode as string | null,
            }
          : undefined
      const manualClassification = raw.manualClassification === true && Boolean(manualData)
      const resumableStatus: ConferenceQueueStatus = archivedItem
        ? 'protocol-review'
        : manualClassification
          ? 'manual-ready'
          : 'staged'
      return [
        {
          id,
          fileName,
          stagingPath,
          status: resumableStatus,
          templateId: typeof raw.templateId === 'string' ? raw.templateId : '',
          ...(typeof raw.templateName === 'string' ? { templateName: raw.templateName } : {}),
          ...(typeof raw.confidence === 'number' ? { confidence: raw.confidence } : {}),
          clientId: typeof raw.clientId === 'string' ? raw.clientId : '',
          ...(typeof raw.clientName === 'string' ? { clientName: raw.clientName } : {}),
          ...(typeof raw.clientDocument === 'string' ? { clientDocument: raw.clientDocument } : {}),
          ...(typeof raw.clientNameVerified === 'boolean'
            ? { clientNameVerified: raw.clientNameVerified }
            : {}),
          obligationId: typeof raw.obligationId === 'string' ? raw.obligationId : '',
          ...(typeof raw.obligationLabel === 'string'
            ? { obligationLabel: raw.obligationLabel }
            : {}),
          competence: typeof raw.competence === 'string' ? raw.competence : '',
          ...(typeof raw.errorCode === 'string' ? { errorCode: raw.errorCode } : {}),
          ...(typeof raw.fileHash === 'string' ? { fileHash: raw.fileHash } : {}),
          ...(typeof raw.jobId === 'string' ? { jobId: raw.jobId } : {}),
          ...(typeof raw.protocolEligible === 'boolean'
            ? { protocolEligible: raw.protocolEligible }
            : {}),
          ...(typeof raw.protocolConfidence === 'number'
            ? { protocolConfidence: raw.protocolConfidence }
            : {}),
          ...(manualClassification ? { manualClassification: true } : {}),
          ...(manualClassification && manualData ? { manualData } : {}),
          ...(archivedItem ? { archivedItem } : {}),
        },
      ]
    })
  } catch {
    return []
  }
}

export function conferenceQueueDuplicateReason(item: ConferenceQueueItem): string | null {
  if (item.backendDuplicate) {
    return 'Este documento idêntico já foi protocolado nesta obrigação e competência.'
  }
  return null
}

/** Reconhecido = molde + cliente + obrigação + competência + razão social ok, sem duplicidade.
 *  Independe de mandato/auto-protocolo/protocolo oficial — esses definem apenas
 *  direto (1 clique) vs conferência final, nunca se pode protocolar. */
export function isRecognizedQueueItem(item: ConferenceQueueItem): boolean {
  const manual = Boolean(item.manualClassification && item.manualData)
  if (manual) {
    return Boolean(item.clientId && item.obligationId && item.competence)
  }
  return Boolean(
    item.templateId &&
    item.clientId &&
    item.obligationId &&
    item.competence &&
    item.clientNameVerified !== false,
  )
}

/** Somente itens reconhecidos/manuais e sem sinal de duplicidade entram em lote. */
export function canProtocolQueueItem(item: ConferenceQueueItem): boolean {
  const manual = Boolean(item.manualClassification && item.manualData)
  const readyStatus = item.status === 'ready' || item.status === 'manual-ready'
  return Boolean(
    readyStatus &&
    item.stagingPath &&
    item.clientId &&
    item.obligationId &&
    item.competence &&
    (manual || isRecognizedQueueItem(item)) &&
    !conferenceQueueDuplicateReason(item),
  )
}

export function formatConferenceCnpj(value: string): string {
  const digits = value.replace(/\D/g, '')
  if (digits.length !== 14) return value || 'CNPJ não identificado'
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`
}

export function groupConferenceQueue(
  items: ConferenceQueueItem[],
  clients: Array<{ id: string; name: string; document: string }> = [],
): ConferenceQueueGroup[] {
  const groups = new Map<string, ConferenceQueueGroup>()
  for (const item of items) {
    const client = clients.find((candidate) => candidate.id === item.clientId)
    const clientName = item.clientName ?? client?.name ?? 'Cliente não identificado'
    const clientDocument = item.clientDocument ?? client?.document ?? ''
    const key = item.clientId || `unknown:${item.id}`
    const existing = groups.get(key)
    if (existing) existing.items.push(item)
    else groups.set(key, { key, clientName, clientDocument, items: [item] })
  }
  return [...groups.values()].sort((a, b) => a.clientName.localeCompare(b.clientName, 'pt-BR'))
}
