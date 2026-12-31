import { AUTO_PROTOCOL_MIN_CONFIDENCE } from '../../../shared/constants'
import { hasOfficialProtocolAnchor } from '../../../shared/document-anchors'
import type { FileErrorCode, ProtocolDecisionInput } from '../../../shared/constants'
import type { AttentionReason, FileEntry, FileProtocolStatus } from '../../../shared/types'
import {
  findActiveProtocolForCompetence,
  findConflictingProtocol,
  findPreviouslyProtocolledIdentical,
  getDocumentFile,
  updateDocumentFile,
} from '../db/repositories/document-files'
import { getTemplate } from '../db/repositories/document-templates'
import type { AppDatabase } from '../db/database'
import { fileAppError } from '../errors'
import type { FileAuditEventInput } from '../files/audit'

/** Dados mínimos para decidir a baixa (D16) — nunca valores extraídos em claro na auditoria. */
export interface ProtocolGuardrailInput {
  confidence: number
  /** Certificado de evidência; quando informado, substitui a média como portão. */
  evidenceVerified?: boolean
  protocolo: string | null | undefined
  hasConflictingProtocol: boolean
  mandateId: string | null | undefined
  autoProtocolEnabled: boolean
  /** Quando o molde não tem âncora de protocolo (ex.: certificados), não exige protocolo oficial. */
  protocolRequired?: boolean
}

export type ProtocolGuardrailResult =
  | { eligible: true; errorCode: null; attentionReason: null }
  | { eligible: false; errorCode: FileErrorCode | null; attentionReason: AttentionReason | null }

/**
 * Protocolo "oficial" = identificador curto alfanumérico com dígitos.
 * Texto livre, "sem protocolo" e marcadores de preenchimento são recusados.
 */
export function isOfficialProtocol(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length < 6 || trimmed.length > 40) return false
  if (!/^[A-Z0-9][A-Z0-9./-]*$/i.test(trimmed)) return false
  return (trimmed.match(/\d/g) ?? []).length >= 4
}

/**
 * Cinco guardrails do protocolo direto (D16). A ordem das negações é estável
 * para que o painel mostre sempre o mesmo motivo para o mesmo documento.
 */
export function evaluateAutoProtocolGuardrails(
  input: ProtocolGuardrailInput,
): ProtocolGuardrailResult {
  if (!input.autoProtocolEnabled) {
    return { eligible: false, errorCode: 'AUTO_PROTOCOL_DISABLED', attentionReason: null }
  }
  if (!input.mandateId || !input.mandateId.trim()) {
    return { eligible: false, errorCode: 'MANDATE_REQUIRED', attentionReason: null }
  }
  if (input.hasConflictingProtocol) {
    return { eligible: false, errorCode: 'PROTOCOL_CONFLICT', attentionReason: 'protocol-exists' }
  }
  const protocolRequired = input.protocolRequired ?? true
  if (protocolRequired && !isOfficialProtocol(input.protocolo)) {
    return { eligible: false, errorCode: null, attentionReason: 'protocol-missing' }
  }
  if (input.evidenceVerified === false) {
    return { eligible: false, errorCode: null, attentionReason: 'low-confidence' }
  }
  if (
    input.evidenceVerified === undefined &&
    (!Number.isFinite(input.confidence) || input.confidence < AUTO_PROTOCOL_MIN_CONFIDENCE)
  ) {
    return { eligible: false, errorCode: null, attentionReason: 'low-confidence' }
  }
  return { eligible: true, errorCode: null, attentionReason: null }
}

export interface ProtocolDeliveryInput {
  clientId: string
  obligationId: string
  competence: string
  fileId: string
  /** Actor que habilitou a baixa ( auditoria ), nunca o valor extraído. */
  actorId?: string | null
}

export interface ProtocolDelivery {
  id: string
  completedAt: string
  /** Ocorrência baixada (mês de entrega = competência + 1). */
  dueDate: string
}

/** Deps injetados — A3 fornece a auditoria e, se quiser, a baixa real. */
export interface ProtocolDeps {
  db: AppDatabase
  /** `files:<rootId>:<hmac16>` — jamais o caminho em claro. */
  resource: (relativePath: string) => string
  audit: (event: FileAuditEventInput) => void
  /** Opcional: grava `obligation_deliveries` e devolve o id/completedAt. */
  registerDelivery?: (input: ProtocolDeliveryInput) => ProtocolDelivery
  now?: () => string
}

export interface RegisterProtocolInput {
  fileId: string
  /** `register` = protocolar; `replace`/`complement`/`keep` = escolha humana. */
  decision: ProtocolDecisionInput
  /**
   * Alvo explícito da substituição/complemento. Sem ele o Main escolhe o
   * primeiro protocolo ativo — com ele, SÓ esse documento vira histórico.
   */
  targetFileId?: string
  /** Quando presente, sobrescreve a competência do arquivo (conferência). */
  competence?: string
  /** Exige os 5 guardrails antes de `register` (modo `direct`). */
  enforceGuardrails?: boolean
  guardrails?: Omit<ProtocolGuardrailInput, 'protocolo' | 'confidence'>
  actorId?: string | null
  actorType?: 'operator' | 'system'
  mandateId?: string | null
  sessionId?: string | null
  correlationId?: string
}

export interface RegisterProtocolResult {
  file: FileEntry
  deliveryId: string | null
  /** Vencimento baixado, quando houve baixa (para protocol_records/auditoria). */
  deliveryDueDate: string | null
  /** Documento marcado como `superseded` nesta operação (apenas o alvo). */
  replacedFileId: string | null
}

function decisionOutcome(decision: ProtocolDecisionInput): FileProtocolStatus {
  switch (decision) {
    case 'register':
    case 'replace':
      return 'registered'
    case 'complement':
      return 'complemented'
    case 'keep':
      return 'pending'
  }
}

/**
 * Registra protocolo/baixa SEMPRE com escolha explícita quando há conflito.
 * `replace` marca o antigo como `superseded`; `complement` cria self-FK;
 * `keep` mantém o novo como `pending`. Nada é sobrescrito silenciosamente.
 */
export function registerProtocol(
  deps: ProtocolDeps,
  input: RegisterProtocolInput,
): RegisterProtocolResult {
  const file = getDocumentFile(deps.db, input.fileId)
  if (!file) throw fileAppError('NOT_FOUND', 'Arquivo não encontrado')
  const competence = input.competence ?? file.competence
  const correlationId = input.correlationId ?? file.jobId ?? file.id
  const relativePath = file.relativePath
  // Preenchido quando a baixa é resolvida; o evento de sucesso o carrega para a
  // trilha encadeada (o vencimento não é reproduzível depois: feriados mudam).
  let deliveryDueDate: string | null = null
  const audit = (
    type: 'delivery.protocol_recorded',
    entityId: string,
    errorCode: FileErrorCode | null,
    outcome: 'success' | 'failure' | 'denied',
  ) =>
    deps.audit({
      type,
      entity: 'file',
      entityId,
      clientId: file.clientId,
      obligationId: file.obligationId,
      templateId: file.templateId,
      competence,
      dueDate: deliveryDueDate,
      resource: deps.resource(relativePath),
      sha256: file.sha256,
      outcome,
      errorCode,
      correlationId,
      actorId: input.actorId ?? null,
      actorType: input.actorType ?? (input.enforceGuardrails ? 'system' : 'operator'),
      mandateId: input.mandateId ?? null,
      sessionId: input.sessionId ?? null,
    })

  if (!file.obligationId || !competence) {
    throw fileAppError('MISSING_COMPETENCE', 'Competência obrigatória para protocolar', undefined, {
      code: 'MISSING_COMPETENCE',
    })
  }

  // Alvo explícito: só ele pode virar histórico. Validado contra o MESMO
  // cliente/obrigação/competência para nunca substituir documento alheio.
  const requestedTarget = input.targetFileId
    ? getDocumentFile(deps.db, input.targetFileId)
    : undefined
  if (input.targetFileId) {
    const target = requestedTarget
    const invalidTarget =
      !target ||
      target.id === file.id ||
      target.clientId !== file.clientId ||
      target.obligationId !== file.obligationId ||
      target.competence !== competence ||
      target.status !== 'archived' ||
      (target.protocolStatus !== 'registered' && target.protocolStatus !== 'complemented')
    if (!target || invalidTarget) {
      audit('delivery.protocol_recorded', file.id, 'PROTOCOL_CONFLICT', 'denied')
      throw fileAppError(
        'PROTOCOL_CONFLICT',
        'Documento de destino inválido para substituição/complemento',
      )
    }
  }
  const conflicting = findConflictingProtocol(deps.db, {
    clientId: file.clientId,
    obligationId: file.obligationId,
    competence,
    sha256: file.sha256,
  })
  // Conflito é por destino (cliente+obrigação+competência), não só por hash:
  // um segundo PDF da mesma competência não pode virar outro `registered`.
  const activeForCompetence = findActiveProtocolForCompetence(deps.db, {
    clientId: file.clientId,
    obligationId: file.obligationId,
    competence,
    excludeId: file.id,
  })
  const other = requestedTarget
    ? requestedTarget
    : conflicting && conflicting.id !== file.id
      ? conflicting
      : activeForCompetence
  const identicalProtocolled = findPreviouslyProtocolledIdentical(deps.db, {
    clientId: file.clientId,
    obligationId: file.obligationId,
    competence,
    sha256: file.sha256,
  })
  const duplicate = identicalProtocolled && identicalProtocolled.id !== file.id

  if (input.decision === 'register' && input.enforceGuardrails) {
    const protocolTemplate = file.templateId ? getTemplate(deps.db, file.templateId) : null
    const protocolRequired = protocolTemplate
      ? hasOfficialProtocolAnchor(protocolTemplate.anchors)
      : true
    const guardrails = evaluateAutoProtocolGuardrails({
      confidence: file.confidence ?? 0,
      // Sem evidência (coorte legada), usa o mesmo critério do preview e do
      // commit: `undefined` ativa o limiar de confiança, em vez de negar
      // sempre por `false` e divergir entre as duas etapas.
      evidenceVerified: file.evidence
        ? file.evidence.status === 'verificado' || file.evidence.status === 'auto'
        : undefined,
      protocolo: file.protocolo,
      hasConflictingProtocol: Boolean(
        other || duplicate || input.guardrails?.hasConflictingProtocol,
      ),
      mandateId: input.mandateId ?? null,
      autoProtocolEnabled: input.guardrails?.autoProtocolEnabled ?? false,
      protocolRequired,
    })
    if (!guardrails.eligible) {
      audit('delivery.protocol_recorded', file.id, guardrails.errorCode, 'denied')
      throw fileAppError(
        guardrails.errorCode ?? 'PROTOCOL_CONFLICT',
        'Documento não é elegível para protocolo direto',
        undefined,
        {
          code: guardrails.errorCode ?? 'PROTOCOL_CONFLICT',
          attentionReason: guardrails.attentionReason,
        },
      )
    }
  }

  if (duplicate && input.decision === 'register') {
    audit('delivery.protocol_recorded', file.id, 'PROTOCOL_CONFLICT', 'denied')
    throw fileAppError(
      'PROTOCOL_CONFLICT',
      'Este documento idêntico já foi protocolado nesta obrigação e competência',
    )
  }

  if (other && input.decision === 'register') {
    audit('delivery.protocol_recorded', file.id, 'PROTOCOL_CONFLICT', 'denied')
    throw fileAppError(
      'PROTOCOL_CONFLICT',
      'Já existe protocolo para esta competência — escolha substituir, complementar ou manter',
    )
  }
  if (!other && (input.decision === 'replace' || input.decision === 'complement')) {
    // Não existe o que substituir/complementar: escolha inválida, fail-closed.
    audit('delivery.protocol_recorded', file.id, 'PROTOCOL_CONFLICT', 'denied')
    throw fileAppError('PROTOCOL_CONFLICT', 'Não existe protocolo anterior para esta decisão')
  }

  const patch: Parameters<typeof updateDocumentFile>[2] = {
    protocolStatus: decisionOutcome(input.decision),
    reviewStatus:
      input.decision === 'keep' ? 'confirmed' : input.enforceGuardrails ? 'direct' : 'confirmed',
    reviewedBy: input.enforceGuardrails ? null : (input.actorId ?? null),
    reviewedAt: input.enforceGuardrails ? null : (deps.now?.() ?? new Date().toISOString()),
    protocolDecision: input.decision === 'register' ? null : input.decision,
    parentFileId: input.decision === 'complement' ? (other?.id ?? null) : null,
    competence,
    // Depois de protocolar, o motivo de atenção e a elegibilidade de direto
    // deixam de valer (B8); o documento já tem destino resolvido.
    attentionReason: null,
    autoProtocolEligible: false,
  }

  let delivery: ProtocolDelivery | null = null
  if (input.decision === 'register' || input.decision === 'replace') {
    if (deps.registerDelivery) {
      delivery = deps.registerDelivery({
        clientId: file.clientId,
        obligationId: file.obligationId,
        competence,
        fileId: file.id,
        actorId: input.actorId,
      })
      patch.deliveryId = delivery.id
      deliveryDueDate = delivery.dueDate
    }
  }

  let replacedFileId: string | null = null
  if (input.decision === 'replace' && other) {
    updateDocumentFile(deps.db, other.id, { protocolStatus: 'superseded' })
    replacedFileId = other.id
    // Auditoria de sucesso do alvo só depois de todas as validações e da
    // gravação efetiva da substituição.
    audit('delivery.protocol_recorded', other.id, null, 'success')
  }

  const updated = updateDocumentFile(deps.db, file.id, patch)
  audit('delivery.protocol_recorded', file.id, null, 'success')
  return { file: updated, deliveryId: delivery?.id ?? null, deliveryDueDate, replacedFileId }
}
