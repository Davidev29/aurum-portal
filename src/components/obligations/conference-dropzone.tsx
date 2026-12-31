'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  Eye,
  FileCheck2,
  FileUp,
  Loader2,
  Pencil,
  RefreshCw,
  ScanSearch,
  Trash2,
} from 'lucide-react'
import { aurumBitPortal, errorCode as apiErrorCode, errorMessage } from '@/lib/api'
import {
  documentsApi,
  friendlyFileError,
  jobsApi,
  parseCompetenceBr,
  recognitionApi,
  templatesApi,
} from '@/lib/files-api'
import { useInvalidateFiles, useTemplatesList } from '@/lib/files-queries'
import { useClients, useSettings } from '@/lib/queries'
import { useObligations, useObligationsInvalidate } from '@/lib/obligations-queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FILES_MAX_BYTES } from '@shared/constants'
import { deliveryCompetenceOf } from '@shared/obligation-delivery'
import type { AnchorHit, DocumentPanelItem, DocumentTemplate } from '@shared/types'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { roleOfAnchor } from '@/lib/robot-wizard'
import {
  describeRecognition,
  recognizeDocument,
  type RecognitionOutcome,
} from '@/lib/document-recognition'
import { suggestClients } from '@shared/lexical'
import {
  canProtocolQueueItem,
  CONFERENCE_QUEUE_STORAGE_KEY,
  conferenceEvidenceLabel,
  conferenceQueueBadge,
  conferenceQueueDuplicateReason,
  formatConferenceCnpj,
  groupConferenceQueue,
  isRecognizedQueueItem,
  restoreConferenceQueue,
  type ConferenceQueueItem,
} from '@/lib/conference-queue'
import { DocumentReviewDialog } from './document-review-dialog'
import { ProtocolViewerDialog } from './protocol-viewer-dialog'

/**
 * Limites de estabilidade: 1 arquivo por vez na fila, poucos moldes por
 * auto-detect, checagem de tamanho antes de ler, respiro da thread no
 * base64 e cancelamento por token (remover/trocar invalida o trabalho).
 */
const FILES_PER_BATCH = 10

const GENERIC_QUEUE_ERROR = 'Não foi possível concluir a operação.'

/** Mostra a causa real quando o amigável é genérico — sem isso o verde vira “falha muda”. */
function describeQueueError(error: unknown): string {
  const friendly = friendlyFileError(error)
  const original = errorMessage(error)
  const code = apiErrorCode(error)
  if (friendly !== GENERIC_QUEUE_ERROR) return code ? `${friendly} [${code}]` : friendly
  if (code && original && original !== GENERIC_QUEUE_ERROR) return `${original} [${code}]`
  return original || friendly
}

/** Vínculo ausente/inativo/período: o Main responde NOT_FOUND/VALIDATION com “Vínculo…”.
 *  Nunca pode bloquear o protocolo — abre o modal de início do vínculo. */
function isMissingLinkError(error: unknown): boolean {
  const message = errorMessage(error)
  if (/vínculo/i.test(message)) return true
  if (/fora do período do vínculo/i.test(message)) return true
  const code = apiErrorCode(error)
  return (
    (code === 'NOT_FOUND' && /v[ií]nculo|link/i.test(message)) ||
    (code === 'VALIDATION' && /período do vínculo/i.test(message))
  )
}

/** Mensagem de vínculo que deve oferecer "Vincular" inline sem novo protocolo falho. */
function isLinkStartNeededMessage(message?: string): boolean {
  if (!message) return false
  return /vínculo/i.test(message) || /sem vínculo/i.test(message)
}

/** Conflito/duplicidade no protocolo: abre pergunta Substituir ou Complementar. */
function isDuplicateConflictError(error: unknown): boolean {
  const code = apiErrorCode(error)
  const message = errorMessage(error)
  return (
    code === 'PROTOCOL_CONFLICT' ||
    code === 'CONFLICT' ||
    /já foi protocolado|já existe protocolo|duplicidade/i.test(message)
  )
}

/** Encurta o nome do arquivo na listagem mantendo extensão e tooltip completo. */
function shortConferenceFileName(fileName: string, maxBase = 20): string {
  const trimmed = fileName.trim()
  if (trimmed.length <= maxBase + 5) return trimmed
  const dot = trimmed.lastIndexOf('.')
  const ext = dot > 0 && trimmed.length - dot <= 6 ? trimmed.slice(dot) : ''
  const base = ext ? trimmed.slice(0, dot) : trimmed
  if (base.length <= maxBase) return trimmed
  return `${base.slice(0, maxBase).trimEnd()}…${ext}`
}

/** Timeout para IPC não travar a fila em "sending" para sempre. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} excedeu o tempo limite (${ms / 1000}s).`)),
      ms,
    )
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/** Arquivo fora de DEPARTAMENTOS ainda não está visível em Arquivos — worker retoma. */
function isCanonicalUiPath(relativePath?: string | null): boolean {
  if (!relativePath) return false
  return `\\${relativePath.replace(/\//g, '\\')}\\`.toUpperCase().includes('\\DEPARTAMENTOS\\')
}

/** Após protocolar, garante arquivamento canônico; mostra o resultado real. */
function ensureCanonicalArchived(file?: { relativePath?: string | null } | null): void {
  if (file && !isCanonicalUiPath(file.relativePath)) {
    try {
      toast.info('Protocolado — arquivando na pasta do cliente…')
      void aurumBitPortal()
        .files?.canonicalSweep?.()
        ?.then((result) => {
          const sweep = result as unknown as {
            moved?: number
            failed?: Array<{ fileId: string; errorCode: string }>
            checked?: number
          }
          if ((sweep?.moved ?? 0) > 0) {
            toast.success('Arquivo movido para a pasta do cliente em Arquivos.')
          } else if ((sweep?.failed?.length ?? 0) > 0) {
            toast.error(
              `Arquivado, mas a pasta falhou (${sweep.failed?.[0]?.errorCode ?? 'MOVE_FAILED'}) — o robô tenta de novo em 30s.`,
            )
          } else {
            toast.info('Arquivamento em segundo plano — confira em Arquivos em instantes.')
          }
        })
        .catch(() => {
          toast.info('Arquivamento em segundo plano — o robô retoma sozinho.')
        })
    } catch {
      // Worker retoma sozinho no boot/intervalo mesmo sem o disparo manual.
    }
  }
}

function hitForRole(
  template: DocumentTemplate,
  hits: AnchorHit[],
  role: 'identity' | 'cnpj' | 'clientName' | 'competence' | 'value' | 'barcode',
) {
  const anchor = template.anchors.find((item) => roleOfAnchor(item) === role)
  return anchor ? hits.find((hit) => hit.fieldName === anchor.fieldName) : undefined
}

function buildClassificationChecklist(
  item: ConferenceQueueItem,
  templates: DocumentTemplate[],
  hits: AnchorHit[],
): Array<{ label: string; value: string; state: 'ok' | 'attention' | 'manual' }> {
  const manual = Boolean(item.manualClassification && item.manualData)
  const template = templates.find((candidate) => candidate.id === item.templateId)
  const isPaymentGuide = Boolean(
    item.manualData?.barcode ||
    template?.anchors.some((anchor) => {
      const role = roleOfAnchor(anchor)
      return role === 'barcode'
    }) ||
    looksLikePaymentGuide(item.obligationLabel ?? ''),
  )
  const entries: Array<{ label: string; value: string; state: 'ok' | 'attention' | 'manual' }> = [
    {
      label: 'Cliente',
      value:
        item.clientName ||
        (item.extractedCnpj
          ? `CNPJ ${formatConferenceCnpj(item.extractedCnpj)}`
          : 'Não identificado'),
      state: manual ? 'manual' : item.clientId ? 'ok' : 'attention',
    },
    {
      label: 'CNPJ',
      value: item.clientDocument
        ? formatConferenceCnpj(item.clientDocument)
        : item.extractedCnpj
          ? formatConferenceCnpj(item.extractedCnpj)
          : 'Não lido',
      state: manual ? 'manual' : item.clientId ? 'ok' : 'attention',
    },
    {
      label: 'Obrigação',
      value: item.obligationLabel || 'Não identificada',
      state: manual ? 'manual' : item.obligationId ? 'ok' : 'attention',
    },
    {
      label: 'Competência',
      value: item.competence
        ? `${item.competence.slice(5)}.${item.competence.slice(0, 4)} (entrega ${deliveryCompetenceOf(item.competence).slice(5)}.${deliveryCompetenceOf(item.competence).slice(0, 4)})`
        : 'Não reconhecida',
      state: manual ? 'manual' : item.competence ? 'ok' : 'attention',
    },
  ]

  if (isPaymentGuide) {
    const extractedValue = template ? hitForRole(template, hits, 'value')?.value.trim() : ''
    const extractedBarcode = template ? hitForRole(template, hits, 'barcode')?.value.trim() : ''
    entries.push({
      label: 'Valor',
      value: item.manualData?.value || extractedValue || 'Não reconhecido',
      state: item.manualData ? 'manual' : extractedValue ? 'ok' : 'attention',
    })
    entries.push({
      label: 'Código de barras',
      value: item.manualData?.barcode || extractedBarcode || 'Não reconhecido',
      state: item.manualData?.barcode ? 'manual' : extractedBarcode ? 'ok' : 'attention',
    })
  }
  return entries
}

function looksLikePaymentGuide(value: string): boolean {
  const normalized = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
  return /\b(GUIA|DAS|DARF|GNRE|GPS|GARE|DAE|GRU|BOLETO|PAGAMENTO|ARRECADACAO)\b/.test(normalized)
}

function protocolAttentionMessage(reason?: string | null): string {
  switch (reason) {
    case 'missing-competence':
      return 'Competência não reconhecida; informe-a na conferência.'
    case 'ambiguous-competence':
      return 'Mais de uma competência foi encontrada; confirme a correta.'
    case 'invalid-month':
      return 'Competência inválida; corrija-a antes do protocolo.'
    case 'low-confidence':
      return 'Leitura abaixo do necessário para protocolo automático.'
    case 'protocol-missing':
      return 'Protocolo oficial não lido; será pedido na conferência final.'
    case 'protocol-exists':
    case 'duplicate':
      return 'Este documento idêntico já foi protocolado para esta obrigação e competência.'
    case 'template-mismatch':
      return 'O layout lido diverge do molde.'
    case 'no-template':
      return 'Nenhum molde confirmou este documento.'
    default:
      return 'Reconhecido — direto indisponível (mandato ou auto-protocolo); clique em Protocolar para conferência final.'
  }
}

/** Base64 sem congelar a thread: cede a cada ~1 MB. */
async function fileToBase64Yielding(file: File): Promise<{ bytesBase64: string; sha256: string }> {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  const digest = await window.crypto.subtle.digest('SHA-256', buffer)
  const parts: string[] = []
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunk)))
    if (i % (0x8000 * 32) === 0) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return {
    bytesBase64: window.btoa(parts.join('')),
    sha256: Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join(''),
  }
}

/**
 * Área de conferência: upload livre (sem cliente prévio). O reconhecimento
 * usa os moldes GLOBAIS do Robô — um molde serve para qualquer cliente.
 * O molde fornece a obrigação; o CNPJ identifica o cliente. A fila é mantida
 * localmente e a conferência de protocolo acontece nesta própria tela.
 */
export function ConferenceDropzone() {
  const [items, setItems] = React.useState<ConferenceQueueItem[]>([])
  const [queueLoaded, setQueueLoaded] = React.useState(false)
  const [dragOver, setDragOver] = React.useState(false)
  const [previewTarget, setPreviewTarget] = React.useState<ConferenceQueueItem | null>(null)
  const [manualTargetId, setManualTargetId] = React.useState<string | null>(null)
  const [manualClientId, setManualClientId] = React.useState('')
  const [manualObligationId, setManualObligationId] = React.useState('')
  const [manualCompetence, setManualCompetence] = React.useState('')
  const [manualValue, setManualValue] = React.useState('')
  const [manualIsPaymentGuide, setManualIsPaymentGuide] = React.useState(false)
  const [manualBarcode, setManualBarcode] = React.useState('')
  const [manualSaving, setManualSaving] = React.useState(false)
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set())
  const [linkTargetId, setLinkTargetId] = React.useState<string | null>(null)
  const [linkStart, setLinkStart] = React.useState('')
  const [linkSaving, setLinkSaving] = React.useState(false)
  const [duplicateTargetId, setDuplicateTargetId] = React.useState<string | null>(null)
  const [duplicateSaving, setDuplicateSaving] = React.useState(false)
  /** Protocolos existentes na competência (alvos de substituição individual). */
  const [protocoledExisting, setProtocoledExisting] = React.useState<{
    loading: boolean
    error?: string
    items: DocumentPanelItem[]
  }>({ loading: false, items: [] })
  const [previewExisting, setPreviewExisting] = React.useState<DocumentPanelItem | null>(null)
  const [replaceTarget, setReplaceTarget] = React.useState<DocumentPanelItem | null>(null)
  const linkFromBatchRef = React.useRef(false)
  /** Evita loop modal→retry→modal quando a causa raiz não é vínculo. */
  const linkRetryRef = React.useRef(new Map<string, number>())
  const inputRef = React.useRef<HTMLInputElement>(null)
  const itemsRef = React.useRef<ConferenceQueueItem[]>([])
  const restoredIdsRef = React.useRef(new Set<string>())
  const hitsByItemRef = React.useRef(new Map<string, AnchorHit[]>())
  const { data: templates } = useTemplatesList(undefined)
  const { data: clients } = useClients()
  const { data: obligations } = useObligations()
  const { data: settings } = useSettings()
  const invalidateFiles = useInvalidateFiles()
  const invalidateObligations = useObligationsInvalidate()

  /** Fila serial: 1 trabalho pesado por vez — nunca N extrações em paralelo. */
  const chainRef = React.useRef(Promise.resolve())
  /** Token por item: remover/trocar o molde invalida o trabalho em curso. */
  const runRef = React.useRef(new Map<string, number>())
  const batchQueueRef = React.useRef<string[]>([])

  const maxBytes = settings?.filesMaxBytes ?? FILES_MAX_BYTES

  const updateItems = React.useCallback(
    (update: (current: ConferenceQueueItem[]) => ConferenceQueueItem[]) => {
      setItems((current) => {
        const next = update(current)
        itemsRef.current = next
        return next
      })
    },
    [],
  )

  React.useEffect(() => {
    let restored: ConferenceQueueItem[] = []
    try {
      restored = restoreConferenceQueue(window.localStorage.getItem(CONFERENCE_QUEUE_STORAGE_KEY))
    } catch {
      toast.error('Não foi possível acessar a fila temporária salva neste dispositivo.')
    }
    itemsRef.current = restored
    restoredIdsRef.current = new Set(restored.map((item) => item.id))
    for (const item of restored) runRef.current.set(item.id, 0)
    setItems(restored)
    setQueueLoaded(true)
  }, [])

  React.useEffect(() => {
    if (!queueLoaded) return
    try {
      window.localStorage.setItem(
        CONFERENCE_QUEUE_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          items: items.filter((item) => item.stagingPath || item.archivedItem),
        }),
      )
    } catch {
      toast.error('Não foi possível salvar a fila localmente. Verifique o espaço disponível.')
    }
  }, [items, queueLoaded])

  React.useEffect(() => {
    setSelectedIds((current) => {
      const next = new Set(
        [...current].filter((id) => {
          const item = items.find((candidate) => candidate.id === id)
          return item ? canProtocolQueueItem(item) : false
        }),
      )
      return next.size === current.size ? current : next
    })
  }, [items])

  const enqueue = React.useCallback((task: () => Promise<void>): void => {
    chainRef.current = chainRef.current.then(task, task)
  }, [])

  const patch = (id: string, next: Partial<ConferenceQueueItem>): void => {
    updateItems((current) => current.map((item) => (item.id === id ? { ...item, ...next } : item)))
  }
  const patchRef = React.useRef(patch)
  patchRef.current = patch

  /** true se o trabalho ainda é o atual do item (não foi invalidado). */
  const isCurrent = React.useCallback(
    (id: string, run: number): boolean => runRef.current.get(id) === run,
    [],
  )

  const bumpRun = (id: string): number => {
    const next = (runRef.current.get(id) ?? 0) + 1
    runRef.current.set(id, next)
    return next
  }

  const stageFiles = (files: File[]): void => {
    if (files.length === 0) return
    if (!queueLoaded) {
      toast.info('Aguarde a restauração da fila antes de anexar documentos.')
      return
    }
    if (!templates || !clients || !obligations) {
      toast.info('Aguarde o carregamento de moldes e cadastros antes de anexar.')
      return
    }
    if ((templates ?? []).length === 0) {
      toast.warning('Nenhum molde cadastrado no Robô — parametrize uma guia antes de conferir.')
    }
    const batch = files.slice(0, FILES_PER_BATCH)
    if (files.length > FILES_PER_BATCH) {
      toast.info(
        `Lote limitado a ${FILES_PER_BATCH} arquivos por vez — o restante fica para a próxima leva.`,
      )
    }
    for (const file of batch) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      runRef.current.set(id, 0)
      updateItems((current) => [
        ...current,
        {
          id,
          fileName: file.name,
          stagingPath: '',
          status: 'queued',
          templateId: '',
          clientId: '',
          obligationId: '',
          competence: '',
        },
      ])
      enqueue(async () => {
        if (runRef.current.get(id) === undefined) return // removido antes de começar
        patch(id, { status: 'uploading' })
        try {
          if (file.size === 0) throw new Error('Arquivo vazio.')
          if (file.size > maxBytes) {
            throw new Error(
              `Arquivo de ${(file.size / 1048576).toFixed(1)} MB excede o limite de ${(maxBytes / 1048576).toFixed(0)} MB.`,
            )
          }
          const uploadedFile = await fileToBase64Yielding(file)
          if (runRef.current.get(id) === undefined) return
          const uploaded = await jobsApi().upload({
            fileName: file.name,
            bytesBase64: uploadedFile.bytesBase64,
          })
          if (runRef.current.get(id) === undefined) return
          patch(id, {
            stagingPath: uploaded.stagingPath,
            fileHash: uploadedFile.sha256,
            status: 'staged',
          })
          await runAutoDetect(id, uploaded.stagingPath, runRef.current.get(id) ?? 0)
        } catch (error) {
          if (runRef.current.get(id) === undefined) return
          const detail = describeQueueError(error)
          console.error('[conferencia] anexar falhou', { detail, code: apiErrorCode(error) })
          patch(id, {
            status: 'failed',
            errorCode: detail,
          })
        }
      })
    }
  }

  const runAutoDetect = async (id: string, stagingPath: string, run: number): Promise<void> => {
    const all = templates ?? []
    if (!isCurrent(id, run)) return
    patch(id, {
      status: 'recognizing',
      templateId: '',
      templateName: undefined,
      confidence: undefined,
      clientId: '',
      clientName: undefined,
      clientDocument: undefined,
      extractedCnpj: undefined,
      clientMatchCount: undefined,
      gap: undefined,
      clientNameVerified: undefined,
      protocolEligible: undefined,
      protocolConfidence: undefined,
      evidence: undefined,
      manualClassification: undefined,
      manualData: undefined,
      pendingProtocolFileId: undefined,
      duplicateDecision: undefined,
      duplicateTargetFileId: undefined,
      obligationId: '',
      obligationLabel: undefined,
      competence: '',
      backendDuplicate: false,
      errorCode: undefined,
      progress: undefined,
      templateSuggestions: undefined,
      clientSuggestions: undefined,
      ...(!itemsRef.current.find((item) => item.id === id)?.archivedItem
        ? { jobId: undefined }
        : {}),
    })
    // Orquestração: sonda todos os layouts de uma vez, pontua e decide.
    // Vários moldes podem apontar para a MESMA obrigação (prefeituras com
    // layouts diferentes) sem virar ambiguidade.
    let outcome: RecognitionOutcome
    try {
      outcome = await recognizeDocument({
        stagingPath,
        templates: all,
        clients: (clients ?? []).map((client) => ({
          id: client.id,
          name: client.name,
          document: client.document,
          status: client.status,
        })),
        obligations: (obligations ?? []).map((obligation) => ({
          id: obligation.id,
          sigla: obligation.sigla,
          name: obligation.name,
          active: obligation.active,
        })),
        extract: (input) => templatesApi().extractPreview(input),
        onProgress: (progress) =>
          patch(id, {
            progress:
              progress.phase === 'probe'
                ? `lendo documento ${progress.current}/${progress.total}`
                : 'avaliando moldes',
          }),
        isCancelled: () => !isCurrent(id, run),
      })
    } catch (error) {
      if (!isCurrent(id, run)) return
      patch(id, {
        status: 'attention',
        progress: undefined,
        errorCode: describeQueueError(error),
      })
      hitsByItemRef.current.delete(id)
      return
    }
    if (!isCurrent(id, run) || outcome.kind === 'cancelled') return

    // Motor lexical (conselho): nunca altera o outcome nem preenche templateId/clientId.
    let lexicalEnabled = false
    let templateSuggestions:
      Array<{ templateId: string; score: number; matched: string[] }> | undefined
    try {
      const ranked = await recognitionApi().rankTemplates({ stagingPath })
      lexicalEnabled = ranked.enabled
      templateSuggestions = ranked.enabled ? ranked.templates : undefined
    } catch {
      lexicalEnabled = false
    }

    if (outcome.kind !== 'layout-matched') {
      patch(id, {
        status: 'attention',
        progress: undefined,
        errorCode: describeRecognition(outcome) ?? undefined,
        templateSuggestions,
      })
      hitsByItemRef.current.delete(id)
      return
    }
    const best = outcome.best
    const attentionReason = describeRecognition(outcome) ?? undefined
    const client = outcome.client.kind === 'found' ? outcome.client.client : undefined
    const obligationId = outcome.obligationId ?? ''
    const obligation = (obligations ?? []).find((item) => item.id === obligationId)
    const currentItem = itemsRef.current.find((item) => item.id === id)
    if (!currentItem) return
    const candidate: ConferenceQueueItem = {
      ...currentItem,
      templateId: best.template.id,
      templateName: best.template.name,
      confidence: best.averageConfidence,
      competence: outcome.competence ?? '',
      clientId: client?.id ?? '',
      clientName: client?.name,
      clientDocument: client?.document,
      extractedCnpj: best.extractedCnpj ?? undefined,
      clientMatchCount:
        outcome.client.kind === 'ambiguous'
          ? outcome.client.clients.length
          : outcome.client.kind === 'found'
            ? 1
            : 0,
      gap: outcome.gap ?? undefined,
      clientNameVerified: outcome.clientNameVerified,
      evidence: outcome.evidence,
      obligationId,
      obligationLabel: obligation ? `${obligation.sigla} · ${obligation.name}` : undefined,
    }
    candidate.backendDuplicate = false
    let duplicateReason = conferenceQueueDuplicateReason(candidate)
    let jobId = currentItem.jobId
    let backendDuplicate = false
    let protocolEligible = false
    let backendAttentionReason: string | null = null
    let preparedConfidence: number | undefined
    let preparedProtocolConfidence: number | undefined
    let preparedEvidence: ConferenceQueueItem['evidence']

    if (
      !duplicateReason &&
      !currentItem.archivedItem &&
      candidate.clientId &&
      candidate.obligationId &&
      candidate.competence
    ) {
      try {
        const existing = await documentsApi().documents({
          clientId: candidate.clientId,
          obligationId: candidate.obligationId,
          competence: candidate.competence,
          ...(candidate.fileHash ? { sha256: candidate.fileHash } : {}),
        })
        if (!isCurrent(id, run)) return
        backendDuplicate = existing.duplicateExists ?? false
        if (backendDuplicate) {
          duplicateReason = 'Este documento idêntico já foi protocolado para esta competência.'
        }
      } catch {
        // A consulta existente é complementar; segue com os dados reconhecidos.
      }
    }

    // O job de preparação fica persistido no SQLite enquanto o documento
    // aguarda o clique em Protocolar; o renderer restaura a mesma prévia após
    // reiniciar e reaproveita o idempotency key do Main.
    if (
      !duplicateReason &&
      !currentItem.archivedItem &&
      candidate.clientId &&
      candidate.obligationId
    ) {
      try {
        const prepared = await jobsApi().submit({
          kind: 'extract',
          clientId: candidate.clientId,
          obligationId: candidate.obligationId,
          sourcePath: stagingPath,
          templateId: candidate.templateId,
          preconfirm: true,
        })
        if (!isCurrent(id, run)) return
        const preview = 'preview' in prepared ? prepared.preview : prepared
        jobId = 'jobId' in prepared ? prepared.jobId : prepared.preview ? prepared.id : undefined
        preparedConfidence = preview?.confidence
        preparedProtocolConfidence = preview?.protocolConfidence
        preparedEvidence = preview?.evidence ?? null
        protocolEligible = Boolean(preview?.autoProtocolEligible)
        backendAttentionReason = preview?.attentionReason ?? null
        backendDuplicate = Boolean(
          preview && ['duplicate', 'protocol-exists'].includes(preview.attentionReason ?? ''),
        )
        if (backendDuplicate) {
          duplicateReason =
            'Este documento idêntico já foi protocolado para esta obrigação e competência.'
        }
      } catch {
        // A prévia local continua disponível; o botão tenta preparar novamente.
      }
    }
    let clientSuggestions:
      Array<{ id: string; name: string; score: number; matched: string[] }> | undefined
    if (lexicalEnabled && outcome.client.kind !== 'found') {
      const query = best.clientNameValue ?? best.extractedCnpj ?? ''
      clientSuggestions = suggestClients(
        query,
        (clients ?? []).map((client) => ({
          id: client.id,
          name: client.name,
          document: client.document,
          status: client.status,
        })),
      )
    }

    hitsByItemRef.current.set(id, best.hits)
    // Verde = reconhecido (molde + cliente + obrigação + competência + razão social),
    // independente de mandato/auto-protocolo/protocolo oficial. Esses definem
    // apenas direto (1 clique) vs conferência final — nunca se pode protocolar.
    const evidence = preparedEvidence ?? outcome.evidence ?? candidate.evidence ?? null
    const evidenceOk = !evidence || evidence.status === 'verificado' || evidence.status === 'auto'
    const recognizedForStatus = Boolean(
      !attentionReason &&
      !duplicateReason &&
      evidenceOk &&
      candidate.templateId &&
      candidate.clientId &&
      candidate.obligationId &&
      candidate.competence &&
      candidate.clientNameVerified !== false,
    )
    updateItems((current) =>
      current.map((item) =>
        item.id === id
          ? {
              ...candidate,
              clientSuggestions,
              confidence: preparedConfidence ?? candidate.confidence,
              evidence,
              status: currentItem.archivedItem
                ? 'protocol-review'
                : recognizedForStatus
                  ? 'ready'
                  : 'attention',
              progress: undefined,
              jobId,
              protocolEligible,
              // Nunca fabricar 100: o selo "direto" depende de protocolEligible
              // + evidence.status === 'auto' (calculado no Main).
              protocolConfidence: preparedProtocolConfidence,
              backendDuplicate,
              // Verde não mostra erro: reconhecido protocola direto, sem tela.
              // Só amarelo/vermelho (não reconhecido) exibe motivo.
              errorCode:
                duplicateReason ??
                attentionReason ??
                (!recognizedForStatus
                  ? protocolAttentionMessage(backendAttentionReason)
                  : undefined),
            }
          : item,
      ),
    )
  }

  const autoDetect = (id: string, stagingPath: string): void => {
    const run = bumpRun(id)
    enqueue(() => runAutoDetect(id, stagingPath, run))
  }
  const runAutoDetectRef = React.useRef(runAutoDetect)
  runAutoDetectRef.current = runAutoDetect

  const openManualClassification = (item: ConferenceQueueItem): void => {
    if (!item.stagingPath) {
      toast.error('Reanexe o documento: o arquivo ainda não foi salvo na fila temporária.')
      return
    }
    const obligation = (obligations ?? []).find((candidate) => candidate.id === item.obligationId)
    const template = (templates ?? []).find((candidate) => candidate.id === item.templateId)
    const hits = hitsByItemRef.current.get(item.id) ?? []
    const valueFromDocument = template ? (hitForRole(template, hits, 'value')?.value ?? '') : ''
    const barcodeFromDocument = template ? (hitForRole(template, hits, 'barcode')?.value ?? '') : ''
    setManualTargetId(item.id)
    setManualClientId(item.clientId)
    setManualObligationId(item.obligationId)
    setManualCompetence(
      item.competence ? `${item.competence.slice(5)}.${item.competence.slice(0, 4)}` : '',
    )
    setManualValue(item.manualData?.value ?? valueFromDocument)
    setManualBarcode(item.manualData?.barcode ?? barcodeFromDocument)
    setManualIsPaymentGuide(
      Boolean(item.manualData?.barcode || barcodeFromDocument) ||
        looksLikePaymentGuide(`${obligation?.sigla ?? ''} ${obligation?.name ?? ''}`),
    )
  }

  const saveManualClassification = async (): Promise<void> => {
    const item = itemsRef.current.find((candidate) => candidate.id === manualTargetId)
    if (!item) return
    const client = (clients ?? []).find(
      (candidate) => candidate.id === manualClientId && candidate.status === 'active',
    )
    const obligation = (obligations ?? []).find(
      (candidate) => candidate.id === manualObligationId && candidate.active,
    )
    const competence = parseCompetenceBr(manualCompetence)
    if (!client) {
      toast.error('Selecione um cliente ativo.')
      return
    }
    if (!obligation) {
      toast.error('Selecione uma obrigação ativa.')
      return
    }
    if (!competence) {
      toast.error('Informe uma competência válida no formato MM.AAAA.')
      return
    }
    if (manualIsPaymentGuide && !manualBarcode.trim()) {
      toast.error('Informe o código de barras da guia de pagamento.')
      return
    }

    setManualSaving(true)
    let backendDuplicate = false
    try {
      const existing = await documentsApi().documents({
        clientId: client.id,
        obligationId: obligation.id,
        competence,
        ...(item.fileHash ? { sha256: item.fileHash } : {}),
      })
      backendDuplicate = existing.duplicateExists ?? false
    } catch {
      // O botão Protocolar repetirá a verificação de duplicidade no Main.
    } finally {
      const manualData = {
        value: manualValue.trim() || null,
        barcode: manualIsPaymentGuide ? manualBarcode.trim() || null : null,
      }
      const updated: ConferenceQueueItem = {
        ...item,
        status: 'manual-ready',
        templateId: '',
        templateName: undefined,
        confidence: undefined,
        protocolEligible: false,
        protocolConfidence: undefined,
        clientId: client.id,
        clientName: client.name,
        clientDocument: client.document,
        clientMatchCount: 1,
        gap: undefined,
        clientNameVerified: undefined,
        obligationId: obligation.id,
        obligationLabel: `${obligation.sigla} · ${obligation.name}`,
        competence,
        jobId: undefined,
        backendDuplicate,
        manualClassification: true,
        manualData,
        errorCode: undefined,
        archivedItem: undefined,
      }
      updateItems((current) => current.map((entry) => (entry.id === item.id ? updated : entry)))
      setManualSaving(false)
      setManualTargetId(null)
      toast.success(
        backendDuplicate
          ? 'Classificação manual salva; atenção, já existe documento para essa competência.'
          : 'Classificação manual salva na fila de conferência.',
      )
    }
  }

  const protocolInConference = (item: ConferenceQueueItem, fromBatch = false): void => {
    if (!fromBatch) batchQueueRef.current = []
    const finishBatchItem = (): void => {
      if (fromBatch && batchQueueRef.current.length > 0) {
        void Promise.resolve().then(() => advanceBatch())
      }
    }
    const failBatchItem = (message: string): void => {
      toast.error(message)
      if (fromBatch) batchQueueRef.current = []
    }
    // Fila antiga já arquivada (ou decisão de duplicidade já tomada): só falta
    // registrar o protocolo — o usuário é quem clica em Protocolar.
    const archivedFileId = item.archivedItem?.fileId ?? item.pendingProtocolFileId
    if (archivedFileId) {
      const archivedCompetence = item.competence || item.archivedItem?.competence || ''
      const run = bumpRun(item.id)
      patch(item.id, { status: 'sending', errorCode: undefined })
      enqueue(async () => {
        if (!isCurrent(item.id, run)) return
        try {
          const protocolResult = await withTimeout(
            documentsApi().protocol({
              fileId: archivedFileId,
              decision: item.duplicateDecision ?? 'register',
              ...(archivedCompetence ? { competence: archivedCompetence } : {}),
              ...(item.duplicateTargetFileId ? { targetFileId: item.duplicateTargetFileId } : {}),
            }),
            60000,
            'Registro do protocolo',
          )
          if (!isCurrent(item.id, run)) return
          invalidateFiles.all()
          invalidateObligations.all()
          const archivedDeliveryId = (protocolResult as unknown as { deliveryId?: string | null })
            ?.deliveryId
          removeItem(item.id)
          if (!archivedDeliveryId) {
            toast.warning(
              `${item.fileName} arquivado, mas sem baixa registrada — confira a competência e o vínculo na Matriz.`,
            )
          } else if (item.duplicateDecision === 'replace') {
            toast.success(`${item.fileName}: protocolo substituído e baixa registrada.`)
          } else if (item.duplicateDecision === 'complement') {
            toast.success(`${item.fileName}: protocolo complementar registrado.`)
          } else {
            toast.success(`${item.fileName} protocolado automaticamente.`)
          }
          ensureCanonicalArchived(
            (protocolResult as unknown as { file?: { relativePath?: string } })?.file,
          )
          finishBatchItem()
        } catch (error) {
          if (!isCurrent(item.id, run)) return
          if (isMissingLinkError(error)) {
            openLinkModal(item, fromBatch, describeQueueError(error))
            return
          }
          if (isDuplicateConflictError(error)) {
            patch(item.id, { status: 'attention', backendDuplicate: true })
            setDuplicateTargetId(item.id)
            return
          }
          if (fromBatch) batchQueueRef.current = []
          const detail = describeQueueError(error)
          console.error('[conferencia] protocolo arquivado falhou', {
            fileName: item.fileName,
            detail,
            code: apiErrorCode(error),
          })
          if (!fromBatch) toast.error(detail)
          patch(item.id, {
            status: 'attention',
            errorCode: detail,
          })
        }
      })
      return
    }
    if (!item.stagingPath) {
      failBatchItem(
        'Reanexe o documento antes de protocolar; o arquivo não está disponível na fila.',
      )
      return
    }
    const manuallyClassified = Boolean(item.manualClassification && item.manualData)
    if (!item.clientId || !item.obligationId || (!manuallyClassified && !item.templateId)) {
      failBatchItem('Classifique o documento e vincule cliente e obrigação antes de protocolar.')
      return
    }
    if (!item.competence) {
      failBatchItem(
        'Competência não reconhecida — abra a prévia e informe MM.AAAA antes de protocolar.',
      )
      return
    }
    const duplicate = conferenceQueueDuplicateReason(item)
    if (duplicate) {
      failBatchItem(duplicate)
      return
    }

    const run = bumpRun(item.id)
    patch(item.id, { status: 'sending', errorCode: undefined })
    enqueue(async () => {
      if (!isCurrent(item.id, run)) return
      try {
        let protocolEligible = item.protocolEligible === true
        if (item.competence) {
          const existing = await withTimeout(
            documentsApi().documents({
              clientId: item.clientId,
              obligationId: item.obligationId,
              competence: item.competence,
              ...(item.fileHash ? { sha256: item.fileHash } : {}),
            }),
            30000,
            'Verificação de duplicidade',
          )
          if (!isCurrent(item.id, run)) return
          if (existing.duplicateExists) {
            patch(item.id, {
              status: 'attention',
              backendDuplicate: true,
              errorCode:
                'Duplicidade: este arquivo idêntico já foi protocolado para esta competência.',
            })
            if (fromBatch) batchQueueRef.current = []
            return
          }
        }
        let jobId = item.jobId
        // Revalida a elegibilidade no Main a cada protocolo: mandato/auto-protocolo
        // podem ter mudado desde o reconhecimento, e o idempotency key agora
        // inclui mandato/auto/template para não devolver prévia obsoleta.
        try {
          const prepared = await withTimeout(
            jobsApi().submit({
              kind: 'extract',
              clientId: item.clientId,
              obligationId: item.obligationId,
              sourcePath: item.stagingPath,
              ...(item.templateId ? { templateId: item.templateId } : {}),
              preconfirm: true,
            }),
            120000,
            'Preparação do documento',
          )
          const preview = 'preview' in prepared ? prepared.preview : prepared
          const freshJobId =
            'jobId' in prepared ? prepared.jobId : prepared.preview ? prepared.id : undefined
          if (!freshJobId) throw new Error('Não foi possível preparar o documento para protocolo.')
          jobId = freshJobId
          protocolEligible = Boolean(preview?.autoProtocolEligible)
          // Mantém a fila coerente para o próximo lote e para o verde.
          patch(item.id, {
            jobId: freshJobId,
            protocolEligible,
            protocolConfidence: preview?.protocolConfidence,
            ...(preview?.evidence ? { evidence: preview.evidence } : {}),
          })
          if (preview && ['duplicate', 'protocol-exists'].includes(preview.attentionReason ?? '')) {
            patch(item.id, {
              status: 'attention',
              backendDuplicate: true,
              errorCode:
                'Duplicidade: este arquivo idêntico já foi protocolado para esta competência.',
            })
            if (fromBatch) batchQueueRef.current = []
            return
          }
        } catch (error) {
          // Sem prévia fresca, segue com o job da fila; o commit revalida no Main.
          if (!jobId) {
            throw error instanceof Error
              ? error
              : new Error('Não foi possível preparar o documento para protocolo.')
          }
        }
        if (!jobId) throw new Error('Não foi possível preparar o documento para protocolo.')
        if (!isCurrent(item.id, run)) return
        const file = await withTimeout(
          jobsApi().commit({
            jobId,
            mode: !manuallyClassified && protocolEligible ? 'direct' : 'review',
            ...(item.competence ? { competence: item.competence } : {}),
            ...(manuallyClassified && item.manualData ? { manualData: item.manualData } : {}),
          }),
          120000,
          'Arquivamento do documento',
        )
        if (!isCurrent(item.id, run)) return
        if (!manuallyClassified && protocolEligible) {
          const committed = file as unknown as {
            id?: string
            protocolStatus?: string
            relativePath?: string
          }
          // O commit direct só registra quando há mandato+auto-protocolo no Main.
          // Se voltou sem registro, cai para o fluxo review+register em vez de
          // sumir da fila sem baixa e sem pasta.
          const registered =
            committed?.protocolStatus === 'registered' ||
            committed?.protocolStatus === 'complemented'
          if (registered) {
            invalidateFiles.all()
            invalidateObligations.all()
            removeItem(item.id)
            toast.success(`${item.fileName} protocolado automaticamente.`)
            ensureCanonicalArchived(committed)
            finishBatchItem()
            return
          }
          // Fallback: arquivou mas não registrou — segue para register explícito abaixo.
          protocolEligible = false
        }
        // Verde vai direto: arquivou via review, registra em seguida sem abrir tela.
        // Em lote com 1000 arquivos, nenhum dialog pode travar a sequência.
        let protocolResult: unknown = null
        try {
          protocolResult = await withTimeout(
            documentsApi().protocol({
              fileId: file.id,
              decision: 'register',
              ...(item.competence ? { competence: item.competence } : {}),
            }),
            60000,
            'Registro do protocolo',
          )
        } catch (protocolError) {
          if (!isCurrent(item.id, run)) return
          if (isMissingLinkError(protocolError)) {
            openLinkModal(item, fromBatch, describeQueueError(protocolError))
            return
          }
          if (isDuplicateConflictError(protocolError)) {
            patch(item.id, { status: 'attention', backendDuplicate: true })
            setDuplicateTargetId(item.id)
            return
          }
          if (fromBatch) batchQueueRef.current = []
          const detail = describeQueueError(protocolError)
          console.error('[conferencia] register apos review falhou', {
            fileName: item.fileName,
            detail,
            code: apiErrorCode(protocolError),
          })
          if (!fromBatch) toast.error(detail)
          // Mantém verde para retry em lote — vermelho só para duplicidade.
          const stillGreen = isRecognizedQueueItem(item) && !conferenceQueueDuplicateReason(item)
          patch(item.id, {
            status: stillGreen ? 'ready' : 'attention',
            errorCode: detail,
          })
          return
        }
        if (!isCurrent(item.id, run)) return
        invalidateFiles.all()
        invalidateObligations.all()
        const registeredFile = (
          protocolResult as unknown as {
            file?: { relativePath?: string; protocolStatus?: string }
            deliveryId?: string | null
          }
        )?.file
        const deliveryId = (protocolResult as unknown as { deliveryId?: string | null })?.deliveryId
        removeItem(item.id)
        if (!deliveryId) {
          toast.warning(
            `${item.fileName} arquivado, mas sem baixa registrada — confira a competência e o vínculo na Matriz.`,
          )
        } else {
          toast.success(`${item.fileName} protocolado automaticamente.`)
        }
        ensureCanonicalArchived(registeredFile)
        finishBatchItem()
      } catch (error) {
        if (!isCurrent(item.id, run)) return
        if (isMissingLinkError(error)) {
          openLinkModal(item, fromBatch, describeQueueError(error))
          return
        }
        if (isDuplicateConflictError(error)) {
          patch(item.id, { status: 'attention', backendDuplicate: true })
          setDuplicateTargetId(item.id)
          return
        }
        if (fromBatch) batchQueueRef.current = []
        const detail = describeQueueError(error)
        console.error('[conferencia] protocolo falhou', {
          fileName: item.fileName,
          detail,
          code: apiErrorCode(error),
        })
        if (!fromBatch) toast.error(detail)
        const stillGreen = isRecognizedQueueItem(item) && !conferenceQueueDuplicateReason(item)
        patch(item.id, {
          status: stillGreen ? 'ready' : 'failed',
          errorCode: detail,
        })
      }
    })
  }

  const openLinkModal = (item: ConferenceQueueItem, fromBatch: boolean, detail?: string): void => {
    // Pausa sem limpar o lote: após vincular, o mesmo item retoma e a fila segue.
    // Guarda anti-loop: 2ª falha seguida do mesmo item vira atenção, sem reabrir modal.
    const attempts = (linkRetryRef.current.get(item.id) ?? 0) + 1
    linkRetryRef.current.set(item.id, attempts)
    if (attempts > 2) {
      linkRetryRef.current.delete(item.id)
      patch(item.id, {
        status: 'attention',
        errorCode:
          detail && /vínculo|período/i.test(detail)
            ? detail
            : 'Vínculo ainda pendente após 2 tentativas — ajuste na Matriz e tente protocolar de novo.',
      })
      if (fromBatch) advanceBatch()
      else toast.error('Não foi possível vincular automaticamente. Ajuste na Matriz.')
      return
    }
    linkFromBatchRef.current = fromBatch
    // Mantém verde/selecionável para retomar o protocolo (lote pausa e retoma).
    // Preserva o motivo real (não encontrado vs fora do período) em vez de genérico.
    patch(item.id, {
      status: isRecognizedQueueItem(item) ? 'ready' : 'attention',
      errorCode:
        detail && /vínculo|período/i.test(detail)
          ? detail
          : 'Sem vínculo — informe o início para vincular e protocolar.',
    })
    setLinkStart(item.competence ? `${deliveryCompetenceOf(item.competence)}-01` : '')
    setLinkTargetId(item.id)
    if (!fromBatch) toast.info('Cliente sem vínculo com esta obrigação — informe o início abaixo.')
  }

  const closeLinkModal = (resumeBatch: boolean): void => {
    setLinkTargetId(null)
    if (resumeBatch && batchQueueRef.current.length > 0) {
      const fromBatch = linkFromBatchRef.current
      linkFromBatchRef.current = false
      if (fromBatch) advanceBatch()
    } else {
      linkFromBatchRef.current = false
      if (!resumeBatch) batchQueueRef.current = []
    }
  }

  const saveLinkAndRetry = async (): Promise<void> => {
    const target = itemsRef.current.find((entry) => entry.id === linkTargetId)
    if (!target) {
      setLinkTargetId(null)
      return
    }
    if (!target.clientId || !target.obligationId) {
      toast.error('Classifique cliente e obrigação antes de vincular.')
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(linkStart) || Number.isNaN(Date.parse(linkStart))) {
      toast.error('Informe o início do vínculo no formato AAAA-MM-DD.')
      return
    }
    const today = new Date().toISOString().slice(0, 10)
    if (linkStart > today) {
      toast.error('O início do vínculo não pode ser uma data futura.')
      return
    }
    const deliveryMonth = target.competence ? deliveryCompetenceOf(target.competence) : null
    if (deliveryMonth && linkStart.slice(0, 7) > deliveryMonth) {
      toast.error(
        `Início ${linkStart} posterior ao mês de entrega ${deliveryMonth} — use ${deliveryMonth}-01 ou anterior.`,
      )
      return
    }
    setLinkSaving(true)
    try {
      const api = aurumBitPortal().obligations
      // 1 chamada atômica com dataInicio (contrato estendido); reativação limpa dataFim no Main.
      const created = await api.setLink({
        clientId: target.clientId,
        obligationId: target.obligationId,
        active: true,
        dataInicio: linkStart,
      })
      const linkId = (created as unknown as { link?: { id?: string } })?.link?.id
      if (linkId) {
        // Garante vigência exata mesmo em Main antigo ou reativação com dataFim podre.
        // Falha aqui é bloqueante: nunca protocola com data divergente.
        await api.updateLink({ id: linkId, dataInicio: linkStart, dataFim: null, active: true })
      }
      // Verificação pós-vínculo antes do retry: garante que o mês enxerga o par.
      // Evita retry cego que voltaria a "ready" sem sair da fila.
      try {
        const monthLinks = await api.listMonth({ month: deliveryMonth ?? target.competence })
        const match = monthLinks.find(
          (entry) =>
            (entry as unknown as { clientId?: string; obligationId?: string })?.clientId ===
              target.clientId &&
            (entry as unknown as { clientId?: string; obligationId?: string })?.obligationId ===
              target.obligationId,
        )
        if (!match) {
          invalidateObligations.all()
          const dueHint = `Use uma data de início anterior ao vencimento de ${deliveryMonth ?? target.competence} (sugestão: ${deliveryMonth ?? target.competence}-01).`
          try {
            const links = await api.listLinksByClient(target.clientId)
            const link = links.find((l) => l.obligationId === target.obligationId)
            if (link) {
              toast.error(
                `Vínculo salvo com início ${link.dataInicio}${link.dataFim ? ` e fim ${link.dataFim}` : ''}, mas a entrega ${deliveryMonth ?? target.competence} ainda não está coberta. ${dueHint}`,
              )
            } else {
              toast.error(
                `Vínculo salvo com início ${linkStart}, mas a entrega ${deliveryMonth ?? target.competence} ainda não está coberta. ${dueHint}`,
              )
            }
          } catch {
            toast.error(
              `Vínculo salvo com início ${linkStart}, mas a entrega ${deliveryMonth ?? target.competence} ainda não está coberta. ${dueHint}`,
            )
          }
          return
        }
      } catch {
        // Verificação é melhor-esforço; o protocolo vai validar no Main de qualquer forma.
      }
      invalidateObligations.all()
      linkRetryRef.current.delete(target.id)
      // Força prévia fresca no retry: descarta job antigo (pode estar done do 1º commit)
      // para não reutilizar arquivo arquivado antes do vínculo.
      patch(target.id, {
        jobId: undefined,
        backendDuplicate: false,
        errorCode: undefined,
        status: 'ready',
      })
      toast.success('Vínculo criado — retomando protocolo.')
      const fromBatch = linkFromBatchRef.current
      const fresh =
        itemsRef.current.find((entry) => entry.id === target.id) ??
        ({
          ...target,
          jobId: undefined,
          backendDuplicate: false,
          errorCode: undefined,
        } as typeof target)
      setLinkTargetId(null)
      linkFromBatchRef.current = false
      protocolInConference(fresh, fromBatch)
    } catch (error) {
      // Sem warn-e-segue: erro de data/vínculo aparece no modal, sem retry cego.
      toast.error(describeQueueError(error))
    } finally {
      setLinkSaving(false)
    }
  }

  const resolveDuplicateInConference = async (
    decision: 'replace' | 'complement',
    targetFileId?: string,
  ): Promise<void> => {
    const target = itemsRef.current.find((entry) => entry.id === duplicateTargetId)
    if (!target) {
      setDuplicateTargetId(null)
      return
    }
    const manuallyClassified = Boolean(target.manualClassification && target.manualData)
    if (!target.clientId || !target.obligationId || !target.competence) {
      toast.error('Classifique cliente, obrigação e competência antes de continuar.')
      return
    }
    setDuplicateSaving(true)
    const run = bumpRun(target.id)
    patch(target.id, { status: 'sending', errorCode: undefined })
    try {
      let fileId = target.archivedItem?.fileId
      if (!fileId) {
        if (!target.stagingPath) {
          throw new Error('Reanexe o documento antes de continuar; o arquivo não está disponível.')
        }
        let jobId = target.jobId
        try {
          const prepared = await withTimeout(
            jobsApi().submit({
              kind: 'extract',
              clientId: target.clientId,
              obligationId: target.obligationId,
              sourcePath: target.stagingPath,
              ...(target.templateId ? { templateId: target.templateId } : {}),
              preconfirm: true,
            }),
            120000,
            'Preparação do documento',
          )
          const freshJobId =
            'jobId' in prepared ? prepared.jobId : prepared.preview ? prepared.id : undefined
          if (freshJobId) jobId = freshJobId
        } catch (prepareError) {
          if (!jobId) throw prepareError
        }
        if (!jobId) throw new Error('Não foi possível preparar o documento.')
        const committed = await withTimeout(
          jobsApi().commit({
            jobId,
            mode: 'review',
            competence: target.competence,
            ...(manuallyClassified && target.manualData ? { manualData: target.manualData } : {}),
          }),
          120000,
          'Arquivamento do documento',
        )
        fileId = committed.id
      }
      if (!isCurrent(target.id, run)) return
      // A escolha NÃO protocola: arquiva (review), marca o item em verde e
      // deixa o envio para o clique explícito em Protocolar.
      setDuplicateTargetId(null)
      setReplaceTarget(null)
      invalidateFiles.all()
      invalidateObligations.all()
      patch(target.id, {
        pendingProtocolFileId: fileId,
        duplicateDecision: decision,
        ...(targetFileId ? { duplicateTargetFileId: targetFileId } : {}),
        status: 'protocol-review',
        backendDuplicate: false,
        errorCode: undefined,
      })
      toast.success(
        decision === 'replace'
          ? 'Substituição registrada. Clique em Protocolar para enviar.'
          : 'Complemento registrado. Clique em Protocolar para enviar.',
      )
    } catch (error) {
      if (!isCurrent(target.id, run)) return
      if (isMissingLinkError(error)) {
        setDuplicateTargetId(null)
        openLinkModal(target, false, describeQueueError(error))
        return
      }
      const detail = describeQueueError(error)
      toast.error(detail)
      patch(target.id, {
        status: 'attention',
        backendDuplicate: true,
        errorCode: detail,
      })
    } finally {
      setDuplicateSaving(false)
    }
  }

  const removeItem = async (id: string, discardDocument = false): Promise<void> => {
    const item = itemsRef.current.find((entry) => entry.id === id)
    if (!item) {
      linkRetryRef.current.delete(id)
      return
    }
    const wasSending = item.status === 'sending'
    if (wasSending) {
      // Destrava "Preparando protocolo..." preso: invalida o trabalho em curso,
      // tira da cadeia serial e devolve a fila ao operador.
      bumpRun(id)
      runRef.current.delete(id)
      linkRetryRef.current.delete(id)
      batchQueueRef.current = batchQueueRef.current.filter((entry) => entry !== id)
      if (batchQueueRef.current.length > 0) {
        const next = batchQueueRef.current
        batchQueueRef.current = []
        void Promise.resolve().then(() => {
          for (const nextId of next) {
            const candidate = itemsRef.current.find((entry) => entry.id === nextId)
            if (candidate && canProtocolQueueItem(candidate)) {
              protocolInConference(candidate, true)
              return
            }
          }
        })
      }
    }
    if (discardDocument && (item.stagingPath || item.archivedItem)) {
      try {
        await jobsApi().discard({
          ...(item.stagingPath ? { stagingPath: item.stagingPath } : {}),
          ...(item.jobId ? { jobId: item.jobId } : {}),
          ...(item.archivedItem ? { fileId: item.archivedItem.fileId } : {}),
        })
        invalidateFiles.all()
        invalidateObligations.all()
      } catch (error) {
        toast.error(describeQueueError(error))
        return
      }
    }
    runRef.current.delete(id) // invalida qualquer trabalho em curso
    hitsByItemRef.current.delete(id)
    linkRetryRef.current.delete(id)
    updateItems((current) => current.filter((item) => item.id !== id))
    if (discardDocument) {
      toast.success('Documento excluído da conferência; sem envio para quarentena.')
    }
  }

  const advanceBatch = (): void => {
    while (batchQueueRef.current.length > 0) {
      const nextId = batchQueueRef.current.shift()
      const next = itemsRef.current.find((item) => item.id === nextId)
      if (next && canProtocolQueueItem(next)) {
        protocolInConference(next, true)
        return
      }
    }
    batchQueueRef.current = []
  }

  const toggleSelectAllEligible = (checked: boolean): void => {
    const eligible = items.filter(canProtocolQueueItem)
    setSelectedIds(checked ? new Set(eligible.map((item) => item.id)) : new Set())
  }

  const protocolSelected = (): void => {
    const selected = items.filter((item) => selectedIds.has(item.id))
    if (selected.length === 0) return
    if (selected.some((item) => !canProtocolQueueItem(item))) {
      toast.error('A seleção mudou: remova os documentos vermelhos antes de protocolar em lote.')
      setSelectedIds(new Set(selected.filter(canProtocolQueueItem).map((item) => item.id)))
      return
    }
    batchQueueRef.current = selected.slice(1).map((item) => item.id)
    setSelectedIds(new Set())
    protocolInConference(selected[0]!, true)
  }

  // `patchRef` e `runAutoDetectRef` sempre apontam para as funções do render atual;
  // o Set garante uma única retomada por item restaurado.
  React.useEffect(() => {
    if (!queueLoaded || !templates || !clients || !obligations) return
    for (const item of items) {
      if (!restoredIdsRef.current.has(item.id)) continue
      if (item.archivedItem) {
        restoredIdsRef.current.delete(item.id)
        continue
      }
      if (item.manualClassification) {
        if (restoredIdsRef.current.delete(item.id)) {
          const run = bumpRun(item.id)
          patchRef.current(item.id, {
            status: 'recognizing',
            backendDuplicate: false,
            errorCode: undefined,
          })
          enqueue(async () => {
            let backendDuplicate = false
            if (item.clientId && item.obligationId && item.competence && item.fileHash) {
              try {
                const existing = await documentsApi().documents({
                  clientId: item.clientId,
                  obligationId: item.obligationId,
                  competence: item.competence,
                  sha256: item.fileHash,
                })
                backendDuplicate = existing.duplicateExists ?? false
              } catch {
                // O protocolo repetirá a verificação no Main.
              }
            }
            if (!isCurrent(item.id, run)) return
            patchRef.current(item.id, {
              status: 'manual-ready',
              backendDuplicate,
              errorCode: backendDuplicate
                ? 'Este documento idêntico já foi protocolado para esta competência.'
                : undefined,
            })
          })
        }
        continue
      }
      if (!item.stagingPath) continue
      if (restoredIdsRef.current.delete(item.id)) {
        const run = bumpRun(item.id)
        enqueue(() => runAutoDetectRef.current(item.id, item.stagingPath, run))
      }
    }
  }, [clients, enqueue, isCurrent, items, obligations, queueLoaded, templates])

  const onDrop = (event: React.DragEvent): void => {
    event.preventDefault()
    setDragOver(false)
    stageFiles([...(event.dataTransfer.files ?? [])])
  }

  const onPaste = (event: React.ClipboardEvent): void => {
    const files = [...(event.clipboardData.files ?? [])]
    if (files.length > 0) {
      event.preventDefault()
      stageFiles(files)
    }
  }

  const manualTarget = items.find((item) => item.id === manualTargetId) ?? null
  const linkTarget = items.find((item) => item.id === linkTargetId) ?? null
  const duplicateTarget = items.find((item) => item.id === duplicateTargetId) ?? null

  // Ao abrir a duplicidade, lista TODOS os protocolos existentes da competência
  // para o operador escolher qual substituir (cada um tem seu protocolo).
  React.useEffect(() => {
    const target = duplicateTargetId
      ? itemsRef.current.find((entry) => entry.id === duplicateTargetId)
      : null
    if (!target || !target.clientId || !target.obligationId || !target.competence) {
      setProtocoledExisting({ loading: false, items: [] })
      return
    }
    let cancelled = false
    setProtocoledExisting({ loading: true, items: [] })
    void documentsApi()
      .documents({
        clientId: target.clientId,
        obligationId: target.obligationId,
        competence: target.competence,
        ...(target.fileHash ? { sha256: target.fileHash } : {}),
      })
      .then((result) => {
        if (!cancelled) {
          setProtocoledExisting({ loading: false, items: result.protocoled ?? [] })
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setProtocoledExisting({
            loading: false,
            error: describeQueueError(error),
            items: [],
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [duplicateTargetId])
  const activeClients = (clients ?? []).filter((client) => client.status === 'active')
  const eligibleItems = items.filter(canProtocolQueueItem)
  const selectedCount = items.filter((item) => selectedIds.has(item.id)).length
  const allEligibleSelected =
    eligibleItems.length > 0 && eligibleItems.every((item) => selectedIds.has(item.id))
  const queueGroups = groupConferenceQueue(items, clients ?? [])

  return (
    <section aria-label="Área de conferência" className="space-y-3" onPaste={onPaste}>
      <div
        role="button"
        tabIndex={0}
        aria-disabled={!queueLoaded}
        aria-label="Anexar documentações para conferência — reconhecimento automático pelo molde global"
        onClick={() => queueLoaded && inputRef.current?.click()}
        onKeyDown={(event) => {
          if (queueLoaded && event.key === 'Enter') inputRef.current?.click()
        }}
        onDragOver={(event) => {
          event.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
          dragOver
            ? 'border-[var(--pv-accent)] bg-[var(--pv-accent-soft)]/40'
            : 'border-[var(--pv-border-strong)] hover:border-[var(--pv-accent)] hover:bg-[var(--pv-accent-soft)]/30'
        }`}
      >
        <ScanSearch className="mx-auto h-6 w-6 text-[var(--pv-accent)]" aria-hidden="true" />
        <p className="mt-2 text-sm font-bold">
          Arraste guias/documentos aqui ou clique para anexar
        </p>
        <p className="text-[11px] text-[var(--pv-muted)]">
          Reconhecimento automático pelo molde global.
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.txt,.png,.jpg,.jpeg"
          className="hidden"
          disabled={!queueLoaded}
          aria-hidden="true"
          onChange={(event) => {
            stageFiles([...(event.target.files ?? [])])
            event.target.value = ''
          }}
        />
      </div>

      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed p-4 text-xs text-[var(--pv-muted)]">
          Nenhum documento na fila.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
            <label className="flex min-h-9 items-center gap-2 text-xs font-semibold">
              <input
                type="checkbox"
                checked={allEligibleSelected}
                disabled={eligibleItems.length === 0}
                onChange={(event) => toggleSelectAllEligible(event.target.checked)}
                className="h-4 w-4 accent-[var(--pv-accent-solid)]"
                aria-label="Selecionar todos os documentos aptos"
              />
              Selecionar todos os aptos
              <span className="text-[var(--pv-muted)]">
                ({eligibleItems.length}; vermelhos bloqueados)
              </span>
            </label>
            <Button
              size="sm"
              disabled={selectedCount === 0}
              onClick={protocolSelected}
              title="Protocolar direto todos os verdes selecionados, sem abrir tela"
            >
              <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
              Protocolar selecionados{selectedCount ? ` (${selectedCount})` : ''}
            </Button>
          </div>
          <div className="overflow-hidden rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)]">
            <table className="w-full table-fixed text-sm">
              <thead className="bg-[var(--pv-panel-2)] text-left text-[10px] uppercase tracking-wide text-[var(--pv-muted)]">
                <tr>
                  <th scope="col" className="w-9 px-2 py-2">
                    Seleção
                  </th>
                  <th scope="col" className="w-44 px-2 py-2">
                    Documento
                  </th>
                  <th scope="col" className="hidden w-28 px-2 py-2 lg:table-cell">
                    Molde
                  </th>
                  <th scope="col" className="hidden w-32 px-2 py-2 xl:table-cell">
                    Cliente
                  </th>
                  <th scope="col" className="w-36 px-2 py-2">
                    Obrigação
                  </th>
                  <th scope="col" className="w-20 px-2 py-2">
                    Compet.
                  </th>
                  <th scope="col" className="w-44 px-2 py-2">
                    Leitura
                  </th>
                  <th scope="col" className="w-36 px-2 py-2 text-right">
                    Ação
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--pv-border)]">
                {queueGroups.map((group) => (
                  <React.Fragment key={group.key}>
                    <tr className="bg-[var(--pv-panel-2)]/70">
                      <th
                        scope="rowgroup"
                        colSpan={8}
                        className="px-3 py-2 text-left text-xs font-bold"
                      >
                        {group.clientName}
                        {group.clientDocument ? (
                          <span className="ml-2 font-normal text-[var(--pv-muted)]">
                            — {formatConferenceCnpj(group.clientDocument)}
                          </span>
                        ) : null}
                        <Badge variant="secondary" className="ml-2">
                          {group.items.length} documento{group.items.length === 1 ? '' : 's'}
                        </Badge>
                      </th>
                    </tr>
                    {group.items.map((item) => {
                      const duplicate = conferenceQueueDuplicateReason(item)
                      const manuallyClassified = Boolean(
                        item.manualClassification && item.manualData,
                      )
                      const selectable = canProtocolQueueItem(item)
                      const configured = Boolean(
                        item.templateId &&
                        item.clientId &&
                        item.obligationId &&
                        item.competence &&
                        item.clientNameVerified !== false,
                      )
                      const badge = conferenceQueueBadge(item)
                      const busy = [
                        'queued',
                        'uploading',
                        'staged',
                        'recognizing',
                        'sending',
                      ].includes(item.status)
                      const directReady = item.protocolEligible === true
                      // Verde = reconhecido (molde + cliente + obrigação + competência).
                      // Verde sempre protocola direto, sem abrir tela — mesmo em lote de 1000.
                      const dotTone =
                        duplicate || badge.tone === 'danger'
                          ? 'bg-[var(--pv-danger)]'
                          : manuallyClassified
                            ? 'bg-[var(--pv-accent)]'
                            : badge.tone === 'success'
                              ? 'bg-[var(--pv-success)]'
                              : badge.tone === 'warning'
                                ? 'bg-[var(--pv-warning)]'
                                : 'bg-[var(--pv-muted)]'
                      const dotLabel = busy
                        ? item.manualClassification
                          ? 'Verificando duplicidade'
                          : 'Verificando parametrização'
                        : badge.label
                      return (
                        <tr key={item.id} className="align-middle">
                          <td className="px-2 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(item.id)}
                              disabled={!selectable || busy}
                              onChange={(event) =>
                                setSelectedIds((current) => {
                                  const next = new Set(current)
                                  if (event.target.checked) next.add(item.id)
                                  else next.delete(item.id)
                                  return next
                                })
                              }
                              className="h-4 w-4 accent-[var(--pv-accent-solid)]"
                              aria-label={`Selecionar ${item.fileName} para protocolo em lote`}
                            />
                          </td>
                          <td className="w-44 min-w-0 px-2 py-2">
                            <span className="flex min-w-0 items-center gap-1.5">
                              {busy ? (
                                <Loader2
                                  className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--pv-accent)]"
                                  role="img"
                                  aria-label={dotLabel}
                                />
                              ) : duplicate ? (
                                <button
                                  type="button"
                                  onClick={() => setDuplicateTargetId(item.id)}
                                  aria-label="Duplicidade detectada — clique para escolher substituir ou complementar"
                                  title="Duplicidade detectada — clique para substituir ou complementar"
                                  className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full ring-2 ring-[var(--pv-danger)]/35 transition-transform hover:scale-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pv-danger)]"
                                >
                                  <span className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--pv-danger)]" />
                                </button>
                              ) : manuallyClassified ? (
                                <span
                                  role="img"
                                  aria-label="Classificação manual"
                                  title="Classificação manual — preenchida pelo operador"
                                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]"
                                >
                                  <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                                </span>
                              ) : (
                                <span
                                  role="img"
                                  aria-label={dotLabel}
                                  title={dotLabel}
                                  className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${dotTone}`}
                                />
                              )}
                              <FileUp
                                className="h-4 w-4 shrink-0 text-[var(--pv-accent)]"
                                aria-hidden="true"
                              />
                              {manuallyClassified && duplicate ? (
                                <span
                                  title="Classificação manual"
                                  aria-label="Classificação manual"
                                  className="text-[var(--pv-accent)]"
                                >
                                  <Pencil className="h-3 w-3" aria-hidden="true" />
                                </span>
                              ) : null}
                              <span
                                className="truncate text-xs font-semibold"
                                title={item.fileName}
                              >
                                {shortConferenceFileName(item.fileName)}
                              </span>
                            </span>
                            {item.progress ? (
                              <span className="ml-10 block text-[10px] text-[var(--pv-muted)]">
                                {item.progress}
                              </span>
                            ) : null}
                          </td>
                          <td className="hidden w-28 px-2 py-2 text-xs lg:table-cell">
                            <span className="block truncate" title={item.templateName}>
                              {item.templateName ?? '—'}
                            </span>
                            {item.templateName ? (
                              <span className="text-[10px] text-[var(--pv-muted)]">
                                vínculo global
                              </span>
                            ) : null}
                          </td>
                          <td className="hidden w-32 px-2 py-2 text-xs xl:table-cell">
                            <span
                              className="block truncate"
                              title={
                                item.clientName ??
                                (item.extractedCnpj
                                  ? `CNPJ ${formatConferenceCnpj(item.extractedCnpj)}`
                                  : undefined)
                              }
                            >
                              {item.clientName ??
                                (item.extractedCnpj
                                  ? formatConferenceCnpj(item.extractedCnpj)
                                  : '—')}
                            </span>
                          </td>
                          <td className="w-36 min-w-0 px-2 py-2 text-xs">
                            <span className="block truncate" title={item.obligationLabel}>
                              {item.obligationLabel ?? '—'}
                            </span>
                          </td>
                          <td className="w-20 whitespace-nowrap px-2 py-2 text-xs tabular-nums">
                            {item.competence || '—'}
                          </td>
                          <td className="w-44 min-w-0 px-2 py-2">
                            {busy ? (
                              <span className="flex items-center gap-1 text-[11px] text-[var(--pv-muted)]">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                {item.status === 'recognizing'
                                  ? item.manualClassification
                                    ? 'Verificando duplicidade…'
                                    : 'Identificando…'
                                  : item.status === 'sending'
                                    ? 'Preparando protocolo…'
                                    : item.status === 'uploading'
                                      ? 'Anexando…'
                                      : item.status === 'staged'
                                        ? 'Aguardando leitura…'
                                        : 'Na fila'}
                              </span>
                            ) : duplicate ? (
                              <div className="min-w-0">
                                <button
                                  type="button"
                                  onClick={() => setDuplicateTargetId(item.id)}
                                  className="cursor-pointer text-left hover:opacity-85"
                                  title="Clique para escolher substituir ou complementar o protocolo"
                                >
                                  <Badge variant="danger">Duplicidade</Badge>
                                </button>
                                <p className="mt-0.5 break-words text-[10px] leading-tight text-[var(--pv-muted)]">
                                  {duplicate}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => setDuplicateTargetId(item.id)}
                                  className="mt-0.5 cursor-pointer text-[11px] font-semibold text-[var(--pv-accent)] underline underline-offset-2 hover:opacity-80"
                                >
                                  Substituir ou complementar…
                                </button>
                              </div>
                            ) : manuallyClassified ? (
                              <div>
                                <Badge variant="secondary">
                                  <Pencil className="mr-1 h-3 w-3" aria-hidden="true" />
                                  Manual
                                </Badge>
                                {item.manualData?.value ? (
                                  <p className="mt-0.5 text-[10px] text-[var(--pv-muted)]">
                                    Valor: {item.manualData.value}
                                  </p>
                                ) : null}
                                {item.manualData?.barcode ? (
                                  <p
                                    className="mt-0.5 break-words text-[10px] leading-tight text-[var(--pv-muted)]"
                                    title={item.manualData.barcode}
                                  >
                                    Código de barras: {item.manualData.barcode}
                                  </p>
                                ) : null}
                              </div>
                            ) : item.status === 'ready' ? (
                              <div className="min-w-0">
                                <Badge variant="success">
                                  {directReady
                                    ? 'Direto · pronto para protocolar'
                                    : (conferenceEvidenceLabel(item) ?? 'Reconhecido · pronto')}
                                </Badge>
                                {item.errorCode ? (
                                  <p
                                    className="mt-0.5 break-words text-[10px] leading-tight text-[var(--pv-warning)]"
                                    title={item.errorCode}
                                  >
                                    {item.errorCode}
                                  </p>
                                ) : null}
                                {isLinkStartNeededMessage(item.errorCode) &&
                                item.clientId &&
                                item.obligationId ? (
                                  <button
                                    type="button"
                                    onClick={() => openLinkModal(item, false)}
                                    className="mt-0.5 text-[11px] font-semibold text-[var(--pv-accent)] underline underline-offset-2 hover:opacity-80"
                                  >
                                    Vincular…
                                  </button>
                                ) : null}
                              </div>
                            ) : item.status === 'protocol-review' ? (
                              <Badge variant="success">Aguardando protocolo</Badge>
                            ) : item.status === 'attention' || item.status === 'failed' ? (
                              <div className="min-w-0">
                                <Badge
                                  variant={
                                    badge.tone === 'danger'
                                      ? 'danger'
                                      : badge.tone === 'success'
                                        ? 'success'
                                        : badge.tone === 'secondary'
                                          ? 'secondary'
                                          : 'warning'
                                  }
                                >
                                  {isLinkStartNeededMessage(item.errorCode)
                                    ? 'Sem vínculo'
                                    : badge.label}
                                </Badge>
                                <p
                                  className="mt-0.5 break-words text-[10px] leading-tight text-[var(--pv-muted)]"
                                  title={item.errorCode}
                                >
                                  {item.errorCode ?? 'Requer atenção'}
                                </p>
                                {item.templateSuggestions && item.templateSuggestions.length > 0 ? (
                                  <p className="mt-0.5 break-words text-[10px] leading-tight text-[var(--pv-muted)]">
                                    Sugestão de molde:{' '}
                                    {item.templateSuggestions
                                      .map((s) => {
                                        const t = (templates ?? []).find(
                                          (x) => x.id === s.templateId,
                                        )
                                        return `${t?.name ?? s.templateId} (casou: ${s.matched.join(', ')})`
                                      })
                                      .join('; ')}
                                  </p>
                                ) : null}
                                {item.clientSuggestions && item.clientSuggestions.length > 0 ? (
                                  <p className="mt-0.5 break-words text-[10px] leading-tight text-[var(--pv-muted)]">
                                    Clientes prováveis:{' '}
                                    {item.clientSuggestions.map((c) => c.name).join(', ')}
                                  </p>
                                ) : null}
                                {isLinkStartNeededMessage(item.errorCode) &&
                                item.clientId &&
                                item.obligationId ? (
                                  <button
                                    type="button"
                                    onClick={() => openLinkModal(item, false)}
                                    className="mt-0.5 text-[11px] font-semibold text-[var(--pv-accent)] underline underline-offset-2 hover:opacity-80"
                                  >
                                    Vincular…
                                  </button>
                                ) : null}
                              </div>
                            ) : (
                              <Badge variant="secondary">Na fila</Badge>
                            )}
                          </td>
                          <td className="w-36 px-2 py-2">
                            <div className="flex items-center justify-end gap-1.5">
                              {item.stagingPath ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setPreviewTarget(item)}
                                  aria-label={`Visualizar ${item.fileName}`}
                                  title="Visualizar documento"
                                >
                                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                </Button>
                              ) : null}
                              {(item.status === 'ready' ||
                                item.status === 'manual-ready' ||
                                item.status === 'sending' ||
                                item.status === 'protocol-review' ||
                                Boolean(item.archivedItem) ||
                                (item.status === 'attention' && configured) ||
                                (item.status === 'failed' && configured && item.stagingPath)) &&
                              (!duplicate ||
                                Boolean(item.archivedItem) ||
                                Boolean(item.pendingProtocolFileId)) ? (
                                <Button
                                  size="sm"
                                  disabled={item.status === 'sending'}
                                  onClick={() => protocolInConference(item)}
                                  aria-label={`Protocolar ${item.fileName}`}
                                  title="Protocolar direto"
                                >
                                  {item.status === 'sending' ? (
                                    <Loader2
                                      className="h-3.5 w-3.5 animate-spin"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                </Button>
                              ) : null}
                              {!busy &&
                              !item.archivedItem &&
                              !item.pendingProtocolFileId &&
                              item.stagingPath ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => openManualClassification(item)}
                                  aria-label={`Classificar manualmente ${item.fileName}`}
                                  title="Editar classificação manual deste documento"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                              ) : null}
                              {(item.status === 'attention' || item.status === 'failed') &&
                              item.stagingPath ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => autoDetect(item.id, item.stagingPath)}
                                  aria-label={`Reprocessar ${item.fileName}`}
                                  title="Tentar reconhecimento novamente"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                </Button>
                              ) : null}
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => void removeItem(item.id, true)}
                                aria-label={
                                  item.status === 'sending'
                                    ? `Cancelar envio de ${item.fileName}`
                                    : `Excluir ${item.fileName} da conferência`
                                }
                                title={
                                  item.status === 'sending'
                                    ? 'Cancelar envio travado e remover da fila'
                                    : item.archivedItem
                                      ? 'Excluir o arquivo arquivado sem enviá-lo para quarentena'
                                      : 'Excluir o arquivo temporário e removê-lo da conferência'
                                }
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Dialog
        open={manualTargetId !== null}
        onOpenChange={(open) => {
          if (!open && !manualSaving) setManualTargetId(null)
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Classificar documento manualmente</DialogTitle>
            <DialogDescription>
              Ficará como classificação manual até ser protocolado.
              {manualTarget ? ` Arquivo: ${manualTarget.fileName}` : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)] sm:col-span-2">
              Cliente
              <Select
                value={manualClientId}
                onChange={(event) => setManualClientId(event.target.value)}
                aria-label="Cliente da classificação manual"
              >
                <option value="">Selecione o cliente…</option>
                {activeClients.map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name} — {formatConferenceCnpj(client.document)}
                  </option>
                ))}
              </Select>
            </label>
            <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)] sm:col-span-2">
              Obrigação
              <Select
                value={manualObligationId}
                onChange={(event) => {
                  const nextId = event.target.value
                  setManualObligationId(nextId)
                  const next = (obligations ?? []).find((candidate) => candidate.id === nextId)
                  setManualBarcode('')
                  setManualIsPaymentGuide(
                    looksLikePaymentGuide(`${next?.sigla ?? ''} ${next?.name ?? ''}`),
                  )
                }}
                aria-label="Obrigação da classificação manual"
              >
                <option value="">Selecione a obrigação…</option>
                {(obligations ?? [])
                  .filter((obligation) => obligation.active)
                  .map((obligation) => (
                    <option key={obligation.id} value={obligation.id}>
                      {obligation.sigla} · {obligation.name}
                    </option>
                  ))}
              </Select>
            </label>
            <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
              Competência (MM.AAAA)
              <Input
                value={manualCompetence}
                onChange={(event) => setManualCompetence(event.target.value)}
                placeholder="11.2026"
                aria-label="Competência manual"
                autoComplete="off"
              />
            </label>
            <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
              Valor (se aplicável)
              <Input
                value={manualValue}
                onChange={(event) => setManualValue(event.target.value)}
                maxLength={80}
                placeholder="0,00"
                inputMode="decimal"
                aria-label="Valor manual"
                autoComplete="off"
              />
            </label>
            <label className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--pv-border)] px-3 text-xs font-semibold sm:col-span-2">
              <input
                type="checkbox"
                checked={manualIsPaymentGuide}
                onChange={(event) => setManualIsPaymentGuide(event.target.checked)}
                className="h-4 w-4 accent-[var(--pv-accent-solid)]"
              />
              É uma guia de pagamento
            </label>
            {manualIsPaymentGuide ? (
              <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)] sm:col-span-2">
                Código de barras
                <Input
                  value={manualBarcode}
                  onChange={(event) => setManualBarcode(event.target.value)}
                  maxLength={200}
                  placeholder="Digite ou cole o código de barras"
                  aria-label="Código de barras da guia"
                  autoComplete="off"
                />
              </label>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              variant="secondary"
              onClick={() => setManualTargetId(null)}
              disabled={manualSaving}
            >
              Cancelar
            </Button>
            <Button onClick={() => void saveManualClassification()} disabled={manualSaving}>
              {manualSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Pencil className="h-4 w-4" aria-hidden="true" />
              )}
              {manualSaving ? 'Salvando…' : 'Salvar classificação'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={linkTargetId !== null}
        onOpenChange={(open) => {
          if (!open && !linkSaving) {
            // Cancelar/ESC mantém o item na fila e retoma o lote, sem descartar o restante.
            closeLinkModal(true)
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Sem vínculo para protocolar</DialogTitle>
            <DialogDescription>
              O vínculo será criado e o protocolo retomado.
              {linkTarget
                ? ` ${linkTarget.clientName ?? ''} · ${linkTarget.obligationLabel ?? ''} · ${linkTarget.competence || ''} · ${linkTarget.fileName ?? ''}`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <label className="space-y-1 text-xs font-semibold text-[var(--pv-muted)]">
            Início do vínculo (AAAA-MM-DD)
            <Input
              type="date"
              value={linkStart}
              max={new Date().toISOString().slice(0, 10)}
              onChange={(event) => setLinkStart(event.target.value)}
              aria-label="Início do vínculo"
              autoComplete="off"
            />
            <span className="block font-normal">
              Sugestão: dia 01 da competência
              {linkTarget?.competence ? ` (${linkTarget.competence}-01)` : ''}. Se o início ficar
              após a competência, o protocolo será recusado.
            </span>
          </label>
          <DialogFooter>
            <Button variant="secondary" onClick={() => closeLinkModal(true)} disabled={linkSaving}>
              Cancelar (mantém na fila)
            </Button>
            <Button onClick={() => void saveLinkAndRetry()} disabled={linkSaving || !linkStart}>
              {linkSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <FileCheck2 className="h-4 w-4" aria-hidden="true" />
              )}
              {linkSaving ? 'Vinculando…' : 'Vincular e protocolar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={duplicateTargetId !== null}
        onOpenChange={(open) => {
          if (!open && !duplicateSaving) {
            setDuplicateTargetId(null)
            setReplaceTarget(null)
            setPreviewExisting(null)
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span
                role="img"
                aria-label="Duplicidade detectada"
                className="inline-block h-3 w-3 rounded-full bg-[var(--pv-danger)]"
              />
              Já existe protocolo nesta competência
            </DialogTitle>
            <DialogDescription>
              {duplicateTarget
                ? `${duplicateTarget.clientName ?? ''} · ${duplicateTarget.obligationLabel ?? ''} · ${duplicateTarget.competence || ''}. `
                : ''}
              Só este documento é substituído; os demais da competência ficam.
            </DialogDescription>
          </DialogHeader>

          {protocoledExisting.loading ? (
            <p className="flex items-center gap-2 rounded-lg border border-[var(--pv-border)] p-4 text-sm text-[var(--pv-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Carregando documentos já protocolados…
            </p>
          ) : protocoledExisting.items.length > 0 ? (
            <ul className="divide-y divide-[var(--pv-border)] rounded-lg border border-[var(--pv-border)]">
              {protocoledExisting.items.map((doc) => (
                <li key={doc.fileId} className="flex items-center gap-3 p-3">
                  <FileCheck2
                    className="h-4 w-4 shrink-0 text-[var(--pv-success)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p
                      className="truncate text-sm font-semibold"
                      title={doc.documentType ?? undefined}
                    >
                      {doc.documentType || 'Documento protocolado'}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[var(--pv-muted)]">
                      Protocolo {doc.protocolo || 'não informado'} ·{' '}
                      {doc.protocolStatus === 'complemented' ? 'Complementar' : 'Principal'} ·{' '}
                      {new Date(doc.createdAt).toLocaleDateString('pt-BR')} · Rastreio{' '}
                      <span className="font-mono">{doc.traceCode ?? 'não registrado'}</span>
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setPreviewExisting(doc)}
                    aria-label={`Visualizar ${doc.documentType ?? 'documento protocolado'}`}
                    title="Visualizar documento"
                  >
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={duplicateSaving}
                    onClick={() => setReplaceTarget(doc)}
                    aria-label={`Substituir ${doc.documentType ?? 'documento protocolado'}`}
                    title="Substituir somente este documento"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Substituir
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-lg border border-dashed border-[var(--pv-border-strong)] p-3 text-xs text-[var(--pv-muted)]">
              {protocoledExisting.error ??
                'Nenhum documento protocolado ativo foi listado para esta competência. As opções abaixo continuam disponíveis.'}
            </p>
          )}

          <button
            type="button"
            disabled={duplicateSaving}
            onClick={() => void resolveDuplicateInConference('complement')}
            className="flex items-start gap-3 rounded-lg border border-[var(--pv-border)] p-3 text-left transition-colors hover:border-[var(--pv-accent)] hover:bg-[var(--pv-accent-soft)]/30 disabled:opacity-60"
          >
            <FileCheck2
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pv-accent)]"
              aria-hidden="true"
            />
            <span className="space-y-0.5">
              <span className="block text-sm font-bold">Complementar o que já foi enviado</span>
              <span className="block text-xs text-[var(--pv-muted)]">
                Mantém os protocolos e registra este como complementar.
              </span>
            </span>
          </button>

          <DialogFooter>
            <Button
              variant="secondary"
              disabled={duplicateSaving}
              onClick={() => setDuplicateTargetId(null)}
            >
              Cancelar (mantém na fila)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={replaceTarget !== null}
        onOpenChange={(open) => {
          if (!open && !duplicateSaving) setReplaceTarget(null)
        }}
        title="Substituir este documento?"
        description={
          replaceTarget ? (
            <span>
              O documento <strong>{replaceTarget.documentType || 'selecionado'}</strong>
              {replaceTarget.protocolo ? ` (protocolo ${replaceTarget.protocolo})` : ''} vira
              histórico; os demais documentos não são alterados.
            </span>
          ) : null
        }
        confirmLabel="Substituir documento"
        cancelLabel="Manter como está"
        variant="destructive"
        busy={duplicateSaving}
        onConfirm={() => {
          if (replaceTarget) void resolveDuplicateInConference('replace', replaceTarget.fileId)
        }}
      />
      <ProtocolViewerDialog
        open={previewExisting !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewExisting(null)
        }}
        item={previewExisting}
        clientName={duplicateTarget?.clientName}
        obligationLabel={duplicateTarget?.obligationLabel}
      />
      <DocumentReviewDialog
        open={previewTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewTarget(null)
        }}
        item={previewTarget?.archivedItem ?? null}
        stagingPath={previewTarget?.stagingPath}
        fileName={previewTarget?.fileName}
        anchors={
          (templates ?? []).find((template) => template.id === previewTarget?.templateId)?.anchors
        }
        hits={previewTarget ? hitsByItemRef.current.get(previewTarget.id) : undefined}
        clientName={previewTarget?.clientName}
        checklist={
          previewTarget
            ? buildClassificationChecklist(
                previewTarget,
                templates ?? [],
                hitsByItemRef.current.get(previewTarget.id) ?? [],
              )
            : []
        }
        viewOnly
      />
    </section>
  )
}
