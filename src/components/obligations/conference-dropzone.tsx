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
import { errorMessage } from '@/lib/api'
import {
  documentsApi,
  friendlyFileError,
  jobsApi,
  parseCompetenceBr,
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
import type { AnchorHit, DocumentPanelItem, DocumentTemplate, FileEntry } from '@shared/types'
import {
  extractUniqueCnpj,
  clientLegalNameMatches,
  onlyDigits,
  parseCompetenceWizard,
  roleOfAnchor,
  scoreTemplateIdentity,
} from '@/lib/robot-wizard'
import {
  canProtocolQueueItem,
  CONFERENCE_QUEUE_STORAGE_KEY,
  conferenceQueueDuplicateReason,
  formatConferenceCnpj,
  groupConferenceQueue,
  isRecognizedQueueItem,
  restoreConferenceQueue,
  type ConferenceQueueItem,
} from '@/lib/conference-queue'
import { DocumentReviewDialog } from './document-review-dialog'

/**
 * Limites de estabilidade: 1 arquivo por vez na fila, poucos moldes por
 * auto-detect, checagem de tamanho antes de ler, respiro da thread no
 * base64 e cancelamento por token (remover/trocar invalida o trabalho).
 */
const FILES_PER_BATCH = 10
const AUTO_DETECT_TEMPLATES = 12

function hitForRole(
  template: DocumentTemplate,
  hits: AnchorHit[],
  role: 'identity' | 'cnpj' | 'clientName' | 'competence' | 'value' | 'barcode',
) {
  const anchor = template.anchors.find((item) => roleOfAnchor(item) === role)
  return anchor ? hits.find((hit) => hit.fieldName === anchor.fieldName) : undefined
}

function toDocumentPanelItem(file: FileEntry, queueItem: ConferenceQueueItem): DocumentPanelItem {
  return {
    fileId: file.id,
    clientId: file.clientId,
    obligationId: file.obligationId ?? queueItem.obligationId,
    competence: file.competence ?? queueItem.competence,
    documentType: file.documentType,
    manualData: file.manualData ?? null,
    confidence: file.confidence ?? queueItem.confidence ?? 0,
    protocolo: file.protocolo,
    protocolStatus: file.protocolStatus,
    status: file.status,
    reviewStatus: file.reviewStatus,
    attentionReason: file.attentionReason,
    autoProtocolEligible: file.autoProtocolEligible,
    deliveryId: file.deliveryId,
    createdAt: file.createdAt,
  }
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
      value: item.clientName || 'Não identificado',
      state: manual ? 'manual' : item.clientId ? 'ok' : 'attention',
    },
    {
      label: 'CNPJ',
      value: item.clientDocument ? formatConferenceCnpj(item.clientDocument) : 'Não identificado',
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
        ? `${item.competence.slice(5)}.${item.competence.slice(0, 4)}`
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

function documentMatchScore(template: DocumentTemplate, hits: AnchorHit[]): number | null {
  if (
    template.anchors.filter((anchor) => roleOfAnchor(anchor) === 'cnpj').length !== 1 ||
    template.anchors.filter((anchor) => roleOfAnchor(anchor) === 'competence').length !== 1 ||
    template.anchors.filter((anchor) => roleOfAnchor(anchor) === 'clientName').length > 1
  ) {
    return null
  }
  // Todo identificador configurado deve ser lido: são cumulativos, não alternativas.
  const identityConfidence = scoreTemplateIdentity(template.anchors, hits)
  if (identityConfidence === null) return null
  return (
    identityConfidence * 0.75 +
    (hits.length ? hits.reduce((sum, hit) => sum + hit.confidence, 0) / hits.length : 0) * 0.25
  )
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
  const [reviewTarget, setReviewTarget] = React.useState<{
    queueId: string
    item: DocumentPanelItem
  } | null>(null)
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
  const batchAdvancingRef = React.useRef(false)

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
          patch(id, {
            status: 'failed',
            errorCode: friendlyFileError(error) || errorMessage(error),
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
      clientNameVerified: undefined,
      protocolEligible: undefined,
      protocolConfidence: undefined,
      obligationId: '',
      obligationLabel: undefined,
      competence: '',
      backendDuplicate: false,
      errorCode: undefined,
      progress: undefined,
      ...(!itemsRef.current.find((item) => item.id === id)?.archivedItem
        ? { jobId: undefined }
        : {}),
    })
    if (all.length === 0) {
      patch(id, {
        status: 'attention',
        errorCode: 'Nenhum molde está parametrizado no Robô.',
      })
      hitsByItemRef.current.delete(id)
      return
    }
    const matches: Array<{
      templateId: string
      templateName: string
      confidence: number
      hits: AnchorHit[]
      score: number
      obligationId?: string | null
    }> = []
    // Cada molde é um layout possível da guia. Avalia o lote todo para não
    // escolher o primeiro município quando há mais de um molde compatível.
    const candidates = all.slice(0, AUTO_DETECT_TEMPLATES)
    for (const [index, template] of candidates.entries()) {
      if (!isCurrent(id, run)) return
      patch(id, { progress: `molde ${index + 1}/${candidates.length}` })
      try {
        const result = await templatesApi().extractPreview({
          stagingPath,
          anchors: template.anchors,
        })
        if (!isCurrent(id, run)) return
        const identityScore = documentMatchScore(template, result.values)
        const cnpjCandidate = hitForRole(template, result.values, 'cnpj')
        const cnpjBonus = cnpjCandidate && extractUniqueCnpj(cnpjCandidate.value) ? 1000 : 0
        const score = identityScore === null ? null : identityScore + cnpjBonus
        if (score !== null) {
          matches.push({
            templateId: template.id,
            templateName: template.name,
            confidence: result.confidence,
            hits: result.values,
            score,
            obligationId: template.obligationId,
          })
        }
      } catch {
        // Molde incompatível: tenta o próximo.
      }
    }
    if (!isCurrent(id, run)) return
    matches.sort((a, b) => b.score - a.score)
    const best = matches[0] ?? null
    if (!best) {
      patch(id, {
        status: 'attention',
        progress: undefined,
        errorCode:
          all.length > candidates.length
            ? `Testei ${candidates.length} de ${all.length} moldes — nenhum confirmou todos os campos obrigatórios.`
            : 'Nenhum molde confirmou todos os campos obrigatórios.',
      })
      hitsByItemRef.current.delete(id)
      return
    }
    const alternate = matches[1]
    if (alternate && Math.abs(best.score - alternate.score) < 1) {
      patch(id, {
        status: 'attention',
        progress: undefined,
        templateName: 'Mais de um molde compatível',
        errorCode: `Os moldes “${best.templateName}” e “${alternate.templateName}” tiveram a mesma confiança. Acrescente um campo de identidade que diferencie os layouts.`,
      })
      hitsByItemRef.current.delete(id)
      return
    }
    const matchedTemplate = all.find((template) => template.id === best!.templateId)
    if (!matchedTemplate) return
    const cnpjHit = hitForRole(matchedTemplate, best.hits, 'cnpj')
    const cnpjDigits = cnpjHit ? extractUniqueCnpj(cnpjHit.value) : null
    const cnpjValid = cnpjDigits !== null
    const clientMatches = cnpjValid
      ? (clients ?? []).filter(
          (client) => client.status === 'active' && onlyDigits(client.document) === cnpjDigits,
        )
      : []
    const client = clientMatches.length === 1 ? clientMatches[0] : undefined
    const nameAnchor = matchedTemplate.anchors.some(
      (anchor) => roleOfAnchor(anchor) === 'clientName',
    )
    const clientNameHit = hitForRole(matchedTemplate, best.hits, 'clientName')
    const clientNameVerified = nameAnchor
      ? Boolean(client && clientNameHit && clientLegalNameMatches(clientNameHit.value, client.name))
      : undefined
    const obligationId = best.obligationId ?? ''
    const obligation = (obligations ?? []).find((item) => item.id === obligationId)
    const competenceHit = hitForRole(matchedTemplate, best.hits, 'competence')
    const competence = competenceHit ? parseCompetenceWizard(competenceHit.value) : null
    let attentionReason: string | undefined
    if (!cnpjValid) {
      attentionReason =
        'O molde foi reconhecido, mas o CNPJ não foi lido ou não passou na validação.'
    } else if (clientMatches.length === 0) {
      attentionReason = 'CNPJ validado, mas não existe cliente ativo com esse documento.'
    } else if (clientMatches.length > 1) {
      attentionReason =
        'Mais de um cliente ativo usa esse CNPJ. Corrija o cadastro antes de enviar.'
    } else if (!obligationId || !obligation) {
      attentionReason = 'O molde reconhecido não tem uma obrigação ativa vinculada.'
    } else if (nameAnchor && !clientNameHit?.value.trim()) {
      attentionReason = 'A razão social não foi lida; confira a região marcada no molde.'
    } else if (nameAnchor && !clientNameVerified) {
      attentionReason = 'A razão social lida não confere com o cadastro associado ao CNPJ.'
    }
    const currentItem = itemsRef.current.find((item) => item.id === id)
    if (!currentItem) return
    const candidate: ConferenceQueueItem = {
      ...currentItem,
      templateId: best.templateId,
      templateName: best.templateName,
      confidence: best.confidence,
      competence: competence ?? '',
      clientId: client?.id ?? '',
      clientName: client?.name,
      clientDocument: client?.document,
      clientNameVerified,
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
    hitsByItemRef.current.set(id, best.hits)
    // Verde = reconhecido (molde + cliente + obrigação + competência + razão social),
    // independente de mandato/auto-protocolo/protocolo oficial. Esses definem
    // apenas direto (1 clique) vs conferência final — nunca se pode protocolar.
    const recognizedForStatus = Boolean(
      !attentionReason &&
      !duplicateReason &&
      candidate.templateId &&
      candidate.clientId &&
      candidate.obligationId &&
      candidate.competence &&
      candidate.clientNameVerified !== false,
    )
    const finalProtocolConfidence =
      preparedProtocolConfidence ?? (recognizedForStatus ? 100 : undefined)
    updateItems((current) =>
      current.map((item) =>
        item.id === id
          ? {
              ...candidate,
              confidence: preparedConfidence ?? candidate.confidence,
              status: currentItem.archivedItem
                ? 'protocol-review'
                : recognizedForStatus
                  ? 'ready'
                  : 'attention',
              progress: undefined,
              jobId,
              protocolEligible,
              protocolConfidence: finalProtocolConfidence,
              backendDuplicate,
              errorCode:
                duplicateReason ??
                attentionReason ??
                (!recognizedForStatus
                  ? protocolAttentionMessage(backendAttentionReason)
                  : !protocolEligible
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
    if (item.archivedItem) {
      setReviewTarget({ queueId: item.id, item: item.archivedItem })
      return
    }
    if (!item.stagingPath) {
      toast.error('Reanexe o documento antes de protocolar; o arquivo não está disponível na fila.')
      if (fromBatch) batchQueueRef.current = []
      return
    }
    const manuallyClassified = Boolean(item.manualClassification && item.manualData)
    if (!item.clientId || !item.obligationId || (!manuallyClassified && !item.templateId)) {
      toast.error('Classifique o documento e vincule cliente e obrigação antes de protocolar.')
      if (fromBatch) batchQueueRef.current = []
      return
    }
    if (!item.competence) {
      toast.error(
        'Competência não reconhecida — abra a prévia e informe MM.AAAA antes de protocolar.',
      )
      if (fromBatch) batchQueueRef.current = []
      return
    }
    const duplicate = conferenceQueueDuplicateReason(item)
    if (duplicate) {
      toast.error(duplicate)
      if (fromBatch) batchQueueRef.current = []
      return
    }

    const run = bumpRun(item.id)
    patch(item.id, { status: 'sending', errorCode: undefined })
    enqueue(async () => {
      if (!isCurrent(item.id, run)) return
      try {
        let protocolEligible = item.protocolEligible === true
        if (item.competence) {
          const existing = await documentsApi().documents({
            clientId: item.clientId,
            obligationId: item.obligationId,
            competence: item.competence,
            ...(item.fileHash ? { sha256: item.fileHash } : {}),
          })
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
          const prepared = await jobsApi().submit({
            kind: 'extract',
            clientId: item.clientId,
            obligationId: item.obligationId,
            sourcePath: item.stagingPath,
            ...(item.templateId ? { templateId: item.templateId } : {}),
            preconfirm: true,
          })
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
            protocolConfidence: preview?.protocolConfidence ?? (protocolEligible ? 100 : undefined),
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
        const file = await jobsApi().commit({
          jobId,
          mode: !manuallyClassified && protocolEligible ? 'direct' : 'review',
          ...(item.competence ? { competence: item.competence } : {}),
          ...(manuallyClassified && item.manualData ? { manualData: item.manualData } : {}),
        })
        if (!isCurrent(item.id, run)) return
        if (!manuallyClassified && protocolEligible) {
          invalidateFiles.all()
          invalidateObligations.all()
          removeItem(item.id)
          toast.success(`${item.fileName} protocolado automaticamente.`)
          if (fromBatch && batchQueueRef.current.length > 0) {
            batchAdvancingRef.current = true
            void Promise.resolve().then(() => {
              batchAdvancingRef.current = false
              advanceBatch()
            })
          }
          return
        }
        const archivedItem = toDocumentPanelItem(file, item)
        patch(item.id, {
          status: 'protocol-review',
          jobId,
          archivedItem,
          errorCode: undefined,
        })
        invalidateFiles.all()
        invalidateObligations.all()
        setReviewTarget({ queueId: item.id, item: archivedItem })
      } catch (error) {
        if (!isCurrent(item.id, run)) return
        if (fromBatch) batchQueueRef.current = []
        patch(item.id, {
          status: 'failed',
          errorCode: friendlyFileError(error) || errorMessage(error),
        })
      }
    })
  }

  const removeItem = async (id: string, discardDocument = false): Promise<void> => {
    const item = itemsRef.current.find((entry) => entry.id === id)
    if (!item) return
    if (item.status === 'sending') {
      toast.info('Aguarde a conclusão do protocolo antes de excluir o documento.')
      return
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
        toast.error(friendlyFileError(error) || errorMessage(error))
        return
      }
    }
    runRef.current.delete(id) // invalida qualquer trabalho em curso
    hitsByItemRef.current.delete(id)
    updateItems((current) => current.filter((item) => item.id !== id))
    if (discardDocument) {
      toast.success('Documento excluído da conferência; sem envio para quarentena.')
    }
  }

  const finishProtocolReview = (decision: 'register' | 'keep'): void => {
    const currentTarget = reviewTarget
    setReviewTarget(null)
    if (!currentTarget) return
    if (decision === 'register') {
      void removeItem(currentTarget.queueId)
      toast.success('Documento protocolado e removido da fila temporária.')
    } else {
      patch(currentTarget.queueId, {
        status: 'protocol-review',
        errorCode: 'Documento arquivado; protocolo ainda não registrado.',
      })
    }
    if (batchQueueRef.current.length > 0) {
      batchAdvancingRef.current = true
      void Promise.resolve().then(() => {
        batchAdvancingRef.current = false
        advanceBatch()
      })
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
  const reviewQueueItem = reviewTarget
    ? items.find((item) => item.id === reviewTarget.queueId)
    : null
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
          O sistema identifica o molde, localiza o cliente pelo CNPJ e usa a obrigação vinculada ao
          molde. Use o lápis em qualquer linha para ajustar este documento manualmente, sem alterar
          o molde global.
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
      <p className="text-[10px] text-[var(--pv-faint)]">
        A fila fica salva neste dispositivo e pode ser retomada ao reabrir o sistema. Protocolar
        abre a conferência final nesta mesma tela.
      </p>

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
              title="Iniciar conferência sequencial dos documentos selecionados"
            >
              <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
              Protocolar selecionados{selectedCount ? ` (${selectedCount})` : ''}
            </Button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)]">
            <table className="w-full min-w-[880px] text-sm">
              <thead className="bg-[var(--pv-panel-2)] text-left text-[10px] uppercase tracking-wide text-[var(--pv-muted)]">
                <tr>
                  <th scope="col" className="w-10 px-2 py-2">
                    Seleção
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Documento
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Molde
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Cliente
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Obrigação
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Competência
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Leitura
                  </th>
                  <th scope="col" className="px-3 py-2">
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
                        <span className="ml-2 font-normal text-[var(--pv-muted)]">
                          — {formatConferenceCnpj(group.clientDocument)}
                        </span>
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
                      const recognized = !manuallyClassified && isRecognizedQueueItem(item)
                      const classified = configured || manuallyClassified
                      const busy = [
                        'queued',
                        'uploading',
                        'staged',
                        'recognizing',
                        'sending',
                      ].includes(item.status)
                      const directReady =
                        item.protocolEligible === true && item.protocolConfidence === 100
                      // Verde = reconhecido (molde + cliente + obrigação + competência).
                      // Mandato/auto-protocolo/protocolo oficial definem apenas direto
                      // vs conferência final — nunca bloqueiam o verde.
                      const dotTone =
                        duplicate || (!configured && !manuallyClassified)
                          ? 'bg-[var(--pv-danger)]'
                          : manuallyClassified
                            ? 'bg-[var(--pv-accent)]'
                            : recognized || item.status === 'ready'
                              ? 'bg-[var(--pv-success)]'
                              : configured
                                ? 'bg-[var(--pv-warning)]'
                                : 'bg-[var(--pv-danger)]'
                      const dotLabel = busy
                        ? item.manualClassification
                          ? 'Verificando duplicidade'
                          : 'Verificando parametrização'
                        : duplicate
                          ? 'Duplicidade detectada'
                          : manuallyClassified
                            ? 'Classificação manual'
                            : !configured
                              ? 'Documento não parametrizado'
                              : recognized || item.status === 'ready'
                                ? directReady
                                  ? 'Classificação validada — 100% apta para protocolo direto'
                                  : 'Documento reconhecido — pronto para protocolar via conferência final'
                                : 'Classificado; exige conferência'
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
                          <td className="max-w-64 px-3 py-2">
                            <span className="flex items-center gap-2">
                              {busy ? (
                                <Loader2
                                  className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--pv-accent)]"
                                  role="img"
                                  aria-label={dotLabel}
                                />
                              ) : duplicate ? (
                                <span
                                  role="img"
                                  aria-label={dotLabel}
                                  title={duplicate ?? dotLabel}
                                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--pv-danger)]"
                                />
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
                              <span className="truncate font-semibold" title={item.fileName}>
                                {item.fileName}
                              </span>
                            </span>
                            {item.progress ? (
                              <span className="ml-10 block text-[10px] text-[var(--pv-muted)]">
                                {item.progress}
                              </span>
                            ) : null}
                          </td>
                          <td className="max-w-48 px-3 py-2 text-xs">
                            <span className="block truncate" title={item.templateName}>
                              {item.templateName ?? '—'}
                            </span>
                            {item.templateName ? (
                              <span className="text-[10px] text-[var(--pv-muted)]">
                                vínculo global
                              </span>
                            ) : null}
                          </td>
                          <td className="max-w-48 px-3 py-2 text-xs">
                            <span className="block truncate" title={item.clientName}>
                              {item.clientName ?? '—'}
                            </span>
                          </td>
                          <td className="max-w-48 px-3 py-2 text-xs">
                            <span className="block truncate" title={item.obligationLabel}>
                              {item.obligationLabel ?? '—'}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-xs tabular-nums">
                            {item.competence || '—'}
                          </td>
                          <td className="px-3 py-2">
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
                              <div className="max-w-48">
                                <Badge variant="danger">Duplicidade</Badge>
                                <p className="mt-0.5 truncate text-[10px] text-[var(--pv-muted)]">
                                  {duplicate}
                                </p>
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
                                    className="mt-0.5 max-w-48 truncate text-[10px] text-[var(--pv-muted)]"
                                    title={item.manualData.barcode}
                                  >
                                    Código de barras: {item.manualData.barcode}
                                  </p>
                                ) : null}
                              </div>
                            ) : item.status === 'ready' ? (
                              directReady ? (
                                <Badge variant="success">100% · pronto para protocolar</Badge>
                              ) : (
                                <div className="max-w-48">
                                  <Badge variant="success">Reconhecido · protocolar</Badge>
                                  <p
                                    className="mt-0.5 truncate text-[10px] text-[var(--pv-muted)]"
                                    title={item.errorCode}
                                  >
                                    {item.errorCode ??
                                      'Clique em Protocolar para conferência final.'}
                                  </p>
                                </div>
                              )
                            ) : item.status === 'protocol-review' ? (
                              <Badge variant="success">Conferência de protocolo</Badge>
                            ) : item.status === 'attention' || item.status === 'failed' ? (
                              <div className="max-w-48">
                                <Badge variant={classified ? 'warning' : 'danger'}>
                                  {classified ? 'Requer conferência' : 'Não parametrizado'}
                                </Badge>
                                <p
                                  className="mt-0.5 truncate text-[10px] text-[var(--pv-muted)]"
                                  title={item.errorCode}
                                >
                                  {item.errorCode ?? 'Requer atenção'}
                                </p>
                              </div>
                            ) : (
                              <Badge variant="secondary">Na fila</Badge>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2">
                            <div className="flex items-center gap-1">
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
                              (!duplicate || Boolean(item.archivedItem)) ? (
                                <Button
                                  size="sm"
                                  disabled={item.status === 'sending'}
                                  onClick={() => protocolInConference(item)}
                                  aria-label={`${item.status === 'protocol-review' || item.archivedItem ? 'Continuar conferência' : 'Protocolar'} ${item.fileName}`}
                                  title={
                                    item.status === 'protocol-review' || item.archivedItem
                                      ? 'Continuar conferência'
                                      : 'Protocolar'
                                  }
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
                              {!busy && !item.archivedItem && item.stagingPath ? (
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
                                disabled={item.status === 'sending'}
                                onClick={() => void removeItem(item.id, true)}
                                aria-label={`Excluir ${item.fileName} da conferência`}
                                title={
                                  item.archivedItem
                                    ? 'Excluir o arquivo arquivado sem enviá-lo para quarentena'
                                    : 'Excluir o arquivo temporário e removê-lo da conferência'
                                }
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Excluir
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
              Escolha os dados corretos. O documento ficará marcado como classificação manual e
              continuará nesta fila até ser protocolado.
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
      <DocumentReviewDialog
        open={reviewTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setReviewTarget(null)
            if (!batchAdvancingRef.current) batchQueueRef.current = []
          }
        }}
        item={reviewTarget?.item ?? null}
        stagingPath={reviewQueueItem?.stagingPath}
        fileName={reviewQueueItem?.fileName}
        anchors={
          (templates ?? []).find((template) => template.id === reviewQueueItem?.templateId)?.anchors
        }
        hits={reviewTarget ? hitsByItemRef.current.get(reviewTarget.queueId) : undefined}
        clientName={
          reviewTarget
            ? (clients ?? []).find((client) => client.id === reviewTarget.item.clientId)?.name
            : undefined
        }
        onSaved={finishProtocolReview}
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
