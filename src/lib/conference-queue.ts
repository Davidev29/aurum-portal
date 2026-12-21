import type { DocumentPanelItem, ManualDocumentData } from '@shared/types'
import {
  evidenceCountLabel,
  isRecognitionEvidence,
  type RecognitionEvidence,
} from '@shared/recognition-evidence'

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

/** O que falta depois que um layout foi reconhecido. */
export type ConferenceQueueGap = 'client' | 'obligation' | 'competence'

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
  /** CNPJ lido do documento mesmo sem cliente correspondente. */
  extractedCnpj?: string
  /** Quantos clientes ativos usam o CNPJ lido (0 nenhum, >1 ambíguo). */
  clientMatchCount?: number
  /** Preenchido pelo reconhecimento: cliente, obrigação ou competência em falta. */
  gap?: ConferenceQueueGap
  clientNameVerified?: boolean
  obligationId: string
  obligationLabel?: string
  competence: string
  errorCode?: string
  progress?: string
  fileHash?: string
  jobId?: string
  protocolEligible?: boolean
  /** @deprecated número fabricado; use `evidence`. */
  protocolConfidence?: number
  /** Certificado de provas do reconhecimento (nível ordinal + denominador variável). */
  evidence?: RecognitionEvidence | null
  backendDuplicate?: boolean
  archivedItem?: DocumentPanelItem
  /** Documento já arquivado aguardando o clique em Protocolar (decisão de duplicidade). */
  pendingProtocolFileId?: string
  /** Decisão escolhida no conflito de duplicidade, aplicada só ao protocolar. */
  duplicateDecision?: 'replace' | 'complement'
  /** Documento existente alvo da substituição. */
  duplicateTargetFileId?: string
  manualClassification?: boolean
  manualData?: ManualDocumentData
  /** Sugestão lexical de moldes (F4) — informativa, nunca preenche templateId. */
  templateSuggestions?: Array<{ templateId: string; score: number; matched: string[] }>
  /** Sugestão lexical de clientes (F4) — informativa, nunca preenche clientId. */
  clientSuggestions?: Array<{ id: string; name: string; score: number; matched: string[] }>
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

const GAPS = new Set<ConferenceQueueGap>(['client', 'obligation', 'competence'])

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
      const pendingProtocolFileId =
        typeof raw.pendingProtocolFileId === 'string' ? raw.pendingProtocolFileId : undefined
      const resumableStatus: ConferenceQueueStatus =
        archivedItem || pendingProtocolFileId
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
          ...(typeof raw.extractedCnpj === 'string' ? { extractedCnpj: raw.extractedCnpj } : {}),
          ...(typeof raw.clientMatchCount === 'number' &&
          Number.isInteger(raw.clientMatchCount) &&
          raw.clientMatchCount >= 0
            ? { clientMatchCount: raw.clientMatchCount }
            : {}),
          ...(typeof raw.gap === 'string' && GAPS.has(raw.gap as ConferenceQueueGap)
            ? { gap: raw.gap as ConferenceQueueGap }
            : {}),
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
          ...(isRecognitionEvidence(raw.evidence) ? { evidence: raw.evidence } : {}),
          ...(manualClassification ? { manualClassification: true } : {}),
          ...(manualClassification && manualData ? { manualData } : {}),
          ...(archivedItem ? { archivedItem } : {}),
          ...(typeof raw.pendingProtocolFileId === 'string'
            ? { pendingProtocolFileId: raw.pendingProtocolFileId }
            : {}),
          ...(raw.duplicateDecision === 'replace' || raw.duplicateDecision === 'complement'
            ? { duplicateDecision: raw.duplicateDecision }
            : {}),
          ...(typeof raw.duplicateTargetFileId === 'string'
            ? { duplicateTargetFileId: raw.duplicateTargetFileId }
            : {}),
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
  const evidenceOk =
    !item.evidence || item.evidence.status === 'verificado' || item.evidence.status === 'auto'
  return Boolean(
    item.templateId &&
    item.clientId &&
    item.obligationId &&
    item.competence &&
    item.clientNameVerified !== false &&
    evidenceOk,
  )
}

/** Rótulo curto do certificado ("Verificado · 5/5 provas"); null = sem evidência (legado). */
export function conferenceEvidenceLabel(item: ConferenceQueueItem): string | null {
  if (!item.evidence) return null
  const prefix =
    item.evidence.status === 'auto'
      ? 'Auto'
      : item.evidence.status === 'verificado'
        ? 'Verificado'
        : 'Revisar'
  return `${prefix} · ${evidenceCountLabel(item.evidence)}`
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

/** '' quando nada foi lido; nunca finge um CNPJ que o documento não tem. */
export function formatConferenceCnpj(value: string): string {
  const digits = value.replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length !== 14) return `CNPJ incompleto: ${value}`
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`
}

/**
 * O que falta depois do layout: cliente, obrigação ou competência.
 * `null` = nada falta (ou nem layout foi reconhecido).
 */
export function conferenceQueueGap(item: ConferenceQueueItem): ConferenceQueueGap | null {
  if (item.manualClassification && item.manualData) {
    if (!item.clientId) return 'client'
    if (!item.obligationId) return 'obligation'
    if (!item.competence) return 'competence'
    return null
  }
  if (!item.templateId) return null
  if (!item.clientId) return 'client'
  if (!item.obligationId) return 'obligation'
  if (!item.competence) return 'competence'
  return null
}

export interface ConferenceQueueBadge {
  label: string
  tone: 'danger' | 'warning' | 'success' | 'secondary'
}

/**
 * Fonte única do selo da linha: "Não parametrizado" fala de MOLDE, nunca de
 * cliente/obrigação/competência. Layout reconhecido sem cliente = "Cliente não
 * identificado".
 */
export function conferenceQueueBadge(item: ConferenceQueueItem): ConferenceQueueBadge {
  if (conferenceQueueDuplicateReason(item)) return { label: 'Duplicidade', tone: 'danger' }
  if (item.manualClassification && item.manualData) return { label: 'Manual', tone: 'secondary' }
  if (item.status === 'ready') {
    return item.evidence?.status === 'auto'
      ? { label: 'Auto', tone: 'success' }
      : { label: 'Reconhecido', tone: 'success' }
  }
  if (item.status === 'protocol-review') {
    return { label: 'Aguardando protocolo', tone: 'success' }
  }
  if (item.status === 'failed') return { label: 'Falhou no processamento', tone: 'danger' }
  if (!item.templateId) return { label: 'Não parametrizado', tone: 'danger' }
  switch (conferenceQueueGap(item)) {
    case 'client':
      return (item.clientMatchCount ?? 0) > 1
        ? { label: 'Cliente ambíguo', tone: 'warning' }
        : { label: 'Cliente não identificado', tone: 'warning' }
    case 'obligation':
      return { label: 'Obrigação não identificada', tone: 'warning' }
    case 'competence':
      return { label: 'Competência não identificada', tone: 'warning' }
    default:
      return { label: 'Requer conferência', tone: 'warning' }
  }
}

export function groupConferenceQueue(
  items: ConferenceQueueItem[],
  clients: Array<{ id: string; name: string; document: string }> = [],
): ConferenceQueueGroup[] {
  const groups = new Map<string, ConferenceQueueGroup>()
  for (const item of items) {
    const client = clients.find((candidate) => candidate.id === item.clientId)
    const clientName = item.clientName ?? client?.name ?? 'Cliente não identificado'
    const clientDocument = item.clientDocument ?? item.extractedCnpj ?? client?.document ?? ''
    // Desconhecidos com CNPJ lido agrupam pelo CNPJ; sem CNPJ, cada um é único.
    const key =
      item.clientId ||
      (item.extractedCnpj ? `unknown-cnpj:${item.extractedCnpj}` : `unknown:${item.id}`)
    const existing = groups.get(key)
    if (existing) existing.items.push(item)
    else groups.set(key, { key, clientName, clientDocument, items: [item] })
  }
  return [...groups.values()].sort((a, b) => a.clientName.localeCompare(b.clientName, 'pt-BR'))
}
