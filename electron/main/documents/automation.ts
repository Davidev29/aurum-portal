import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { FILES_JOB_LEASE_MS, FILES_REVIEW_MIN_CONFIDENCE } from '../../../shared/constants'
import { archivePreviewSchema } from '../../../shared/contracts'
import { hasOfficialProtocolAnchor, officialProtocolAnchor } from '../../../shared/document-anchors'
import {
  buildRecognitionEvidence,
  competenceInRange,
  withAutoStatus,
  type ProofId,
  type ProofState,
  type RecognitionEvidence,
} from '../../../shared/recognition-evidence'
import {
  clientLegalNameMatches,
  extractUniqueCnpj,
  onlyDigits,
} from '../../../shared/client-identity'
import type {
  AnchorHit,
  AppSettings,
  ArchivePreview,
  AttentionReason,
  DocumentAnchor,
  DocumentTemplate,
  FileEntry,
  ManualDocumentData,
} from '../../../shared/types'
import { getClient } from '../db/repositories/clients'
import { getObligationRow } from '../db/repositories/obligations'
import {
  acquireJob,
  completeJob,
  createJob,
  failJob,
  getJob,
  getJobByIdempotencyKey,
  releaseStaleLeases,
  reopenJob,
  setJobPreview,
} from '../db/repositories/document-jobs'
import {
  findPreviouslyProtocolledIdentical,
  listDocumentFiles,
  upsertDocumentFile,
} from '../db/repositories/document-files'
import { computeLayoutSignature, getTemplate } from '../db/repositories/document-templates'
import type { AppDatabase } from '../db/database'
import { AppError, fileAppError } from '../errors'
import type { FileAuditEventInput } from '../files/audit'
import {
  assertSafeRelativePath,
  resolveVerified,
  sanitizeFileName,
  sha256Hex,
  writeUniqueFile,
} from '../files/storage'
import type { ExtractionAdapter } from './extract-worker-client'
import { collectRevenueFromDeclaration } from './revenue-collector'
import { evaluateAutoProtocolGuardrails, isOfficialProtocol } from './protocol'

type ModuleSettings = Pick<
  AppSettings,
  'filesModuleEnabled' | 'filesRoot' | 'filesMaxBytes' | 'autoProtocolEnabledDefault'
>

export interface DocumentAutomationDeps {
  db: AppDatabase
  adapter: ExtractionAdapter
  getSettings: () => ModuleSettings
  /** Resource HMAC por allowlist — o caminho nunca entra na auditoria. */
  resource: (relativePath: string) => string
  audit: (event: FileAuditEventInput) => void
  broadcast?: (channel: string, payload?: unknown) => void
  now?: () => string
  /** Seam de I/O para testes (padrão: fs.stat/fs.readFile no caminho verificado). */
  statSource?: (absolutePath: string) => Promise<{ mtimeMs: number }>
  readSource?: (absolutePath: string, maxBytes: number) => Promise<Buffer>
}

/* -------------------------------------------------------------------------- */
/* Competência canônica (D9)                                                  */
/* -------------------------------------------------------------------------- */

const MONTH_ABBR: Record<string, string> = {
  jan: '01',
  janeiro: '01',
  fev: '02',
  fevereiro: '02',
  mar: '03',
  marco: '03',
  abr: '04',
  abril: '04',
  mai: '05',
  maio: '05',
  jun: '06',
  junho: '06',
  jul: '07',
  julho: '07',
  ago: '08',
  agosto: '08',
  set: '09',
  setembro: '09',
  out: '10',
  outubro: '10',
  nov: '11',
  novembro: '11',
  dez: '12',
  dezembro: '12',
}

function inPlausibleYear(year: number, nowYear: number): boolean {
  return Number.isInteger(year) && year >= 1990 && year <= nowYear + 5
}

function competenceOf(month: string, year: number, nowYear: number): string | null {
  if (!MONTH_ABBR[month] && !/^(0[1-9]|1[0-2])$/.test(month)) return null
  if (!inPlausibleYear(year, nowYear)) return null
  return `${year}-${month.padStart(2, '0')}`
}

/** Interpreta os formatos declarados; `invalid` identifica mês/ano impossível. */
export function parseCompetenceValue(
  value: string,
  nowYear = new Date().getFullYear(),
): { competence: string; invalid: false } | { competence: null; invalid: boolean } {
  const text = value
    .trim()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
  if (!text) return { competence: null, invalid: false }

  // Abreviatura ou nome completo do mês, como "NOV/2026" ou "Novembro de 2026".
  const named = text.match(/\b([a-z]{3,})[.\s/-]*(?:de\s*)?((?:19|20)\d{2})\b/i)
  if (named && MONTH_ABBR[named[1]!.toLowerCase()]) {
    const competence = competenceOf(
      MONTH_ABBR[named[1]!.toLowerCase()] ?? '',
      Number(named[2]),
      nowYear,
    )
    return competence ? { competence, invalid: false } : { competence: null, invalid: true }
  }

  const yyyyDashMm = text.match(/\b((?:19|20)\d{2})[./-](0[1-9]|1[0-2])\b/)
  if (yyyyDashMm) {
    const competence = competenceOf(yyyyDashMm[2]!, Number(yyyyDashMm[1]), nowYear)
    return competence ? { competence, invalid: false } : { competence: null, invalid: true }
  }

  const mmSeparated = text.match(/\b(\d{1,2})[./-]((?:19|20)\d{2})\b/)
  if (mmSeparated) {
    const month = Number(mmSeparated[1])
    const year = Number(mmSeparated[2])
    return month >= 1 && month <= 12 && inPlausibleYear(year, nowYear)
      ? { competence: `${year}-${String(month).padStart(2, '0')}`, invalid: false }
      : { competence: null, invalid: true }
  }

  const sixDigits = text.match(/\b(\d{6})\b/)
  if (sixDigits) {
    const digits = sixDigits[1]!
    const firstFour = Number(digits.slice(0, 4))
    const lastFour = Number(digits.slice(2))
    if (inPlausibleYear(firstFour, nowYear)) {
      const month = Number(digits.slice(4))
      return month >= 1 && month <= 12
        ? { competence: `${firstFour}-${String(month).padStart(2, '0')}`, invalid: false }
        : { competence: null, invalid: true }
    }
    if (inPlausibleYear(lastFour, nowYear)) {
      const month = Number(digits.slice(0, 2))
      return month >= 1 && month <= 12
        ? { competence: `${lastFour}-${String(month).padStart(2, '0')}`, invalid: false }
        : { competence: null, invalid: true }
    }
    return { competence: null, invalid: true }
  }

  const loose = text.match(/\b(\d{1,2})[./-](\d{4})\b/)
  if (loose) return { competence: null, invalid: true }

  return { competence: null, invalid: false }
}

export type CompetenceSource = 'override' | 'protocol' | 'text' | 'ocr'

export interface CompetenceCandidate {
  value: string
  source: CompetenceSource
  fieldName?: string
}

export type CompetenceResolution =
  | { status: 'ok'; competence: string; candidates: string[] }
  | {
      status: 'missing' | 'ambiguous' | 'invalid'
      competence: null
      candidates: string[]
      errorCode: 'MISSING_COMPETENCE' | 'AMBIGUOUS_COMPETENCE' | 'INVALID_MONTH'
    }

const SOURCE_PRIORITY: CompetenceSource[] = ['override', 'protocol', 'text', 'ocr']

/** Prioridade override humano > protocolo > texto > OCR; nunca mtime nem nome de arquivo. */
export function resolveCompetence(
  candidates: CompetenceCandidate[],
  options: { nowYear?: number } = {},
): CompetenceResolution {
  const nowYear = options.nowYear ?? new Date().getFullYear()
  const parsed = candidates.map((candidate) => ({
    ...candidate,
    result: parseCompetenceValue(candidate.value, nowYear),
  }))
  const allValues = parsed.map((item) => item.value)
  let sawInvalid = false
  for (const source of SOURCE_PRIORITY) {
    const group = parsed.filter((item) => item.source === source)
    const valid = group
      .filter((item) => !item.result.invalid && item.result.competence)
      .map((item) => item.result.competence!)
    if (group.some((item) => item.result.invalid)) sawInvalid = true
    if (valid.length === 0) continue
    const distinct = [...new Set(valid)].sort()
    if (distinct.length >= 2) {
      return {
        status: 'ambiguous',
        competence: null,
        candidates: distinct,
        errorCode: 'AMBIGUOUS_COMPETENCE',
      }
    }
    return { status: 'ok', competence: distinct[0]!, candidates: distinct }
  }
  if (sawInvalid) {
    return {
      status: 'invalid',
      competence: null,
      candidates: allValues,
      errorCode: 'INVALID_MONTH',
    }
  }
  return { status: 'missing', competence: null, candidates: [], errorCode: 'MISSING_COMPETENCE' }
}

export function candidatesFromHits(
  hits: AnchorHit[],
  extras: CompetenceCandidate[] = [],
): CompetenceCandidate[] {
  const fromHits = hits
    .filter((hit) => hit.fieldName.toLowerCase().includes('compet'))
    .map((hit) => ({
      value: hit.value,
      source: (hit.confidence >= FILES_REVIEW_MIN_CONFIDENCE ? 'text' : 'ocr') as CompetenceSource,
      fieldName: hit.fieldName,
    }))
  return [...extras, ...fromHits]
}

/* -------------------------------------------------------------------------- */
/* Classificação e layout                                                     */
/* -------------------------------------------------------------------------- */

export type CompetenceErrorCode = 'MISSING_COMPETENCE' | 'AMBIGUOUS_COMPETENCE' | 'INVALID_MONTH'

export interface AttentionInput {
  confidence: number
  hasTemplate: boolean
  layoutValid: boolean
  competence: string | null
  competenceErrorCode?: CompetenceErrorCode
  protocolo: string | null
  hasConflictingProtocol: boolean
  mandateId: string | null | undefined
  autoProtocolEnabled: boolean
  encrypted?: boolean
  corrupt?: boolean
  duplicate?: boolean
  /** Falso quando o molde não tem âncora de protocolo — certificados e declarações. */
  protocolRequired?: boolean
  /** Certificado de provas; quando presente é o portão (substitui a média). */
  evidence?: RecognitionEvidence | null
}

export interface AttentionClassification {
  attentionReason: AttentionReason | null
  autoProtocolEligible: boolean
  confidence: number
  evidence: RecognitionEvidence | null
}

function reasonFromEvidence(evidence: RecognitionEvidence): AttentionReason {
  const provas = evidence.provas
  if (provas['no-duplicate'] === 'fail') return 'protocol-exists'
  if (provas['layout-signature'] === 'fail') return 'template-mismatch'
  if (provas['protocol-official'] === 'fail') return 'protocol-missing'
  if (provas['competence-parsed'] === 'fail') return 'missing-competence'
  if (provas['competence-range'] === 'fail') return 'invalid-month'
  return 'low-confidence'
}

/** Preenche `attentionReason`/`autoProtocolEligible`/`confidence` (0..100). */
export function classifyAttention(input: AttentionInput): AttentionClassification {
  const confidence = Math.min(100, Math.max(0, Math.round(input.confidence)))
  const evidence = input.evidence ?? null
  const base = { confidence, evidence }
  if (input.corrupt) return { ...base, attentionReason: 'corrupt', autoProtocolEligible: false }
  if (input.encrypted) return { ...base, attentionReason: 'encrypted', autoProtocolEligible: false }
  if (input.duplicate) return { ...base, attentionReason: 'duplicate', autoProtocolEligible: false }
  if (!input.hasTemplate)
    return { ...base, attentionReason: 'no-template', autoProtocolEligible: false }
  if (!input.layoutValid) {
    return { ...base, attentionReason: 'template-mismatch', autoProtocolEligible: false }
  }
  if (input.competenceErrorCode) {
    const reasons: Record<string, AttentionReason> = {
      MISSING_COMPETENCE: 'missing-competence',
      AMBIGUOUS_COMPETENCE: 'ambiguous-competence',
      INVALID_MONTH: 'invalid-month',
    }
    return {
      ...base,
      attentionReason: reasons[input.competenceErrorCode] ?? 'missing-competence',
      autoProtocolEligible: false,
    }
  }
  if (!input.competence) {
    return { ...base, attentionReason: 'missing-competence', autoProtocolEligible: false }
  }
  // Com evidência, o portão é o certificado (provas), não a média.
  if (!evidence && confidence < FILES_REVIEW_MIN_CONFIDENCE) {
    return { ...base, attentionReason: 'low-confidence', autoProtocolEligible: false }
  }
  if (evidence && (evidence.status === 'review' || evidence.status === 'rejected')) {
    return { ...base, attentionReason: reasonFromEvidence(evidence), autoProtocolEligible: false }
  }
  const guardrails = evaluateAutoProtocolGuardrails({
    confidence,
    evidenceVerified: evidence ? evidence.status === 'verificado' : undefined,
    protocolo: input.protocolo,
    hasConflictingProtocol: input.hasConflictingProtocol,
    mandateId: input.mandateId,
    autoProtocolEnabled: input.autoProtocolEnabled,
    protocolRequired: input.protocolRequired ?? true,
  })
  return {
    attentionReason: guardrails.eligible ? null : guardrails.attentionReason,
    autoProtocolEligible: guardrails.eligible,
    confidence,
    evidence: evidence ? withAutoStatus(evidence, guardrails.eligible) : null,
  }
}

/** D10: assinatura + todas as âncoras presentes e únicas; divergência fecha. */
export function validateLayout(template: DocumentTemplate, hits: AnchorHit[]): void {
  const signature = computeLayoutSignature(template.anchors, template.regime)
  if (signature !== template.layoutSignature) {
    throw fileAppError('TEMPLATE_MISMATCH', 'Assinatura de layout divergente do modelo')
  }
  for (const anchor of template.anchors) {
    const matches = hits.filter((hit) => hit.fieldName === anchor.fieldName)
    if (matches.length !== 1 || !matches[0]!.value.trim()) {
      throw fileAppError('TEMPLATE_MISMATCH', 'Âncora ausente ou duplicada no documento')
    }
  }
}

/**
 * Nome lógico (banco/UI/auditoria): `<Obrigação> -> <MM.AAAA>.<ext>`.
 * Windows não permite `>` no nome de arquivo: o nome FÍSICO em disco troca
 * apenas o separador por ` - `; o rótulo lógico permanece exatamente com `->`.
 */
export function buildLogicalName(
  obligationLabel: string,
  competence: string | null,
  extension: string,
): string {
  const period = competence
    ? `${competence.slice(5)}.${competence.slice(0, 4)}`
    : 'competencia-pendente'
  const ext = extension.startsWith('.') ? extension : extension ? `.${extension}` : '.pdf'
  return `${obligationLabel} -> ${period}${ext}`
}

/** Nome físico seguro: o `->` lógico vira ` - `; colisão recebe ` (2)`. */
export function buildStoredName(
  obligationLabel: string,
  competence: string | null,
  extension: string,
): string {
  return sanitizeFileName(
    buildLogicalName(obligationLabel, competence, extension).replace(' -> ', ' - '),
  )
}

function internalPreview(preview: ArchivePreview, mtimeMs: number, idempotencyKey: string) {
  return { ...preview, mtimeMs, idempotencyKey }
}

/** Valida a prévia com o schema de A1 (competência canônica YYYY-MM, D9). */
function validatedPreview(candidate: ArchivePreview): ArchivePreview {
  const check = archivePreviewSchema.safeParse(candidate)
  if (!check.success) {
    throw fileAppError('VALIDATION', 'Prévia de arquivamento inválida')
  }
  return candidate
}

function settingsOf(deps: DocumentAutomationDeps): ModuleSettings {
  const settings = deps.getSettings()
  if (!settings.filesModuleEnabled) {
    throw new AppError('UNAVAILABLE', 'Módulo de arquivos desativado')
  }
  if (!settings.filesRoot) {
    throw fileAppError('CONFIG_INVALID', 'Diretório raiz dos arquivos não configurado')
  }
  return settings
}

/* -------------------------------------------------------------------------- */
/* prepare / commit                                                           */
/* -------------------------------------------------------------------------- */

export interface PrepareArchiveInput {
  clientId: string
  obligationId: string
  /** Relativo ao root/staging. */
  sourcePath: string
  templateId?: string
  jobId?: string
  /** Nomes de pasta já seguros; ausentes ⇒ usa os ids. */
  clientFolder?: string
  obligationFolder?: string
  obligationLabel?: string
  /** Período declarado no portal (prioridade mais alta). */
  protocolCompetence?: string
  /** Competência escolhida pelo operador (conferência). */
  competenceOverride?: string
  /** Candidato de OCR explícito (menor prioridade). */
  ocrCompetence?: string
  autoProtocolEnabled?: boolean
  mandateId?: string | null
  actorId?: string | null
  sessionId?: string | null
  correlationId?: string
}

export type PreparedArchive = ArchivePreview & { mtimeMs: number; idempotencyKey: string }

/**
 * Dry-run: lê/extrai/calcula destino e grava SOMENTE o job/preview.
 * Nenhuma escrita acontece no diretório do cliente.
 */
export async function prepareArchive(
  deps: DocumentAutomationDeps,
  input: PrepareArchiveInput,
): Promise<PreparedArchive> {
  const settings = settingsOf(deps)
  const root = settings.filesRoot!
  const sourcePath = assertSafeRelativePath(input.sourcePath)
  const absolute = await resolveVerified(root.path, sourcePath)
  const stat = deps.statSource
    ? await deps.statSource(absolute)
    : { mtimeMs: (await fs.stat(absolute)).mtimeMs }
  const maxBytes = settings.filesMaxBytes
  if (stat.mtimeMs === undefined || !Number.isFinite(stat.mtimeMs)) {
    throw fileAppError('INVALID_PDF', 'Não foi possível validar o arquivo de origem')
  }
  const bytes = deps.readSource
    ? await deps.readSource(absolute, maxBytes)
    : await fs.readFile(absolute)
  if (bytes.length > maxBytes) {
    bytes.fill(0)
    throw fileAppError('FILE_TOO_LARGE', 'Arquivo excede o limite permitido')
  }
  const sha256 = sha256Hex(bytes)
  bytes.fill(0)

  const template = input.templateId ? getTemplate(deps.db, input.templateId) : null
  const hasTemplate = Boolean(template && input.templateId)
  const anchors: DocumentAnchor[] = template?.anchors ?? []
  const hits = await deps.adapter.extract({ stagingPath: sourcePath, anchors })
  // Âncora tipada como Competência é a fonte de verdade. Não inferir pelo
  // nome técnico campo_N nem pelo valor que aparecia no documento-modelo.
  const competenceFields = new Set(
    anchors.filter((anchor) => anchor.type === 'competence').map((anchor) => anchor.fieldName),
  )

  const competenceResolution = resolveCompetence([
    ...(input.protocolCompetence
      ? [{ value: input.protocolCompetence, source: 'protocol' as const }]
      : []),
    ...(input.competenceOverride
      ? [{ value: input.competenceOverride, source: 'override' as const }]
      : []),
    ...(input.ocrCompetence ? [{ value: input.ocrCompetence, source: 'ocr' as const }] : []),
    ...hits
      .filter((hit) => competenceFields.has(hit.fieldName))
      .map((hit) => ({
        value: hit.value,
        source: (hit.confidence >= FILES_REVIEW_MIN_CONFIDENCE
          ? 'text'
          : 'ocr') as CompetenceSource,
        fieldName: hit.fieldName,
      })),
  ])

  let layoutValid = true
  if (template) {
    try {
      validateLayout(template, hits)
    } catch {
      layoutValid = false
    }
  }

  const competence = competenceResolution.status === 'ok' ? competenceResolution.competence : null
  const protocolAnchor = officialProtocolAnchor(anchors)
  const protocolHit = protocolAnchor
    ? hits.find((hit) => hit.fieldName === protocolAnchor.fieldName)
    : hits.find((hit) => hit.fieldName.toLowerCase().includes('protocol'))
  const protocolo = protocolHit?.value.trim() || null
  const confidence = hits.length
    ? Math.round(hits.reduce((sum, hit) => sum + hit.confidence, 0) / hits.length)
    : 0
  const cnpjAnchors = anchors.filter((anchor) => anchor.type === 'partner')
  const cnpjHit =
    cnpjAnchors.length === 1
      ? hits.find((hit) => hit.fieldName === cnpjAnchors[0]!.fieldName)
      : undefined
  const client = getClient(deps.db, input.clientId)
  const extractedCnpj = cnpjHit ? extractUniqueCnpj(cnpjHit.value) : null
  const cnpjMatchesClient = Boolean(
    extractedCnpj && client?.status === 'active' && onlyDigits(client.document) === extractedCnpj,
  )
  const clientNameAnchors = anchors.filter((anchor) => anchor.type === 'clientName')
  const clientNameHit =
    clientNameAnchors.length === 1
      ? hits.find((hit) => hit.fieldName === clientNameAnchors[0]!.fieldName)
      : undefined
  const clientNameMatches = Boolean(
    clientNameAnchors.length === 0 ||
    (clientNameAnchors.length === 1 &&
      client &&
      clientNameHit &&
      clientLegalNameMatches(clientNameHit.value, client.name)),
  )
  // Molde sem âncora de CNPJ não pode exigir correspondência de CNPJ: a
  // prova `cnpj-client` é `n/a` nesse caso (identidade via razão social).
  const clientIdentityValid = (cnpjAnchors.length === 0 || cnpjMatchesClient) && clientNameMatches
  const conflictingProtocol = competence
    ? findPreviouslyProtocolledIdentical(deps.db, {
        clientId: input.clientId,
        obligationId: input.obligationId,
        competence,
        sha256,
      })
    : undefined
  const hasConflictingProtocol = Boolean(conflictingProtocol)
  // Protocolo oficial só é exigido quando o molde tem âncora de protocolo.
  // Certificados, declarações e documentos sem número de protocolo passam a ser
  // elegíveis ao direto quando o restante (layout, identidade, competência,
  // mandato, auto-protocolo) está válido.
  const hasProtocolAnchor = hasOfficialProtocolAnchor(anchors)

  // Certificado de provas: nível ordinal de provas independentes. A média de
  // hits continua como métrica de leitura; ela não promove nada a 100.
  const identityAnchors = anchors.filter((anchor) => anchor.type === 'documentType')
  const competenceAnchors = anchors.filter((anchor) => anchor.type === 'competence')
  const obligationRow = input.obligationId ? getObligationRow(deps.db, input.obligationId) : null
  const identityRead =
    identityAnchors.length > 0 &&
    identityAnchors.every((anchor) =>
      hits.some((hit) => hit.fieldName === anchor.fieldName && hit.value.trim().length > 0),
    )
  const provas: Partial<Record<ProofId, ProofState>> = {
    'layout-signature': hasTemplate && layoutValid ? 'pass' : 'fail',
    'identity-anchors': identityRead ? 'pass' : 'fail',
    'cnpj-valid': cnpjAnchors.length > 0 ? (extractedCnpj ? 'pass' : 'fail') : 'n/a',
    'cnpj-client': cnpjAnchors.length > 0 ? (cnpjMatchesClient ? 'pass' : 'fail') : 'n/a',
    'client-name': clientNameAnchors.length > 0 ? (clientNameMatches ? 'pass' : 'fail') : 'n/a',
    'competence-parsed':
      competence !== null ? 'pass' : competenceAnchors.length > 0 ? 'fail' : 'n/a',
    'competence-range':
      competence !== null ? (competenceInRange(competence) ? 'pass' : 'fail') : 'n/a',
    'obligation-active': obligationRow?.active ? 'pass' : 'fail',
    'protocol-official': hasProtocolAnchor
      ? isOfficialProtocol(protocolo)
        ? 'pass'
        : 'fail'
      : 'n/a',
    'no-duplicate': hasConflictingProtocol ? 'fail' : 'pass',
  }
  const applicable: ProofId[] = [
    'layout-signature',
    'identity-anchors',
    'obligation-active',
    'no-duplicate',
  ]
  if (cnpjAnchors.length > 0) applicable.push('cnpj-valid', 'cnpj-client')
  if (clientNameAnchors.length > 0) applicable.push('client-name')
  if (competenceAnchors.length > 0) applicable.push('competence-parsed')
  if (competence !== null) applicable.push('competence-range')
  if (hasProtocolAnchor) applicable.push('protocol-official')
  const evidenceReasons: string[] = []
  if (!hasTemplate) evidenceReasons.push('Nenhum molde vinculado ao documento.')
  else if (!layoutValid) evidenceReasons.push('Layout diverge do modelo.')
  if (!identityRead) evidenceReasons.push('Âncoras de identidade não foram todas lidas.')
  if (cnpjAnchors.length > 0 && !extractedCnpj) {
    evidenceReasons.push('CNPJ ausente, inválido ou ambíguo no documento.')
  }
  if (cnpjAnchors.length > 0 && !cnpjMatchesClient) {
    evidenceReasons.push('CNPJ lido não corresponde ao cliente selecionado.')
  }
  if (clientNameAnchors.length > 0 && !clientNameMatches) {
    evidenceReasons.push('Razão social lida diverge do cliente selecionado.')
  }
  if (!competence) evidenceReasons.push('Competência não resolvida.')
  else if (!competenceInRange(competence)) {
    evidenceReasons.push('Competência fora da faixa (1990-01 até o mês atual).')
  }
  if (!obligationRow?.active) evidenceReasons.push('Obrigação selecionada inexistente ou inativa.')
  if (hasProtocolAnchor && !isOfficialProtocol(protocolo)) {
    evidenceReasons.push('Protocolo oficial ausente ou inválido.')
  }
  if (hasConflictingProtocol) evidenceReasons.push('Documento idêntico já protocolado.')
  const evidence = buildRecognitionEvidence({
    templateId: template?.id ?? null,
    provas,
    applicable,
    reasons: evidenceReasons,
  })

  const classification = classifyAttention({
    confidence,
    evidence,
    hasTemplate,
    layoutValid,
    competence,
    competenceErrorCode:
      competenceResolution.status === 'ok' ? undefined : competenceResolution.errorCode,
    protocolo,
    hasConflictingProtocol,
    mandateId: input.mandateId,
    autoProtocolEnabled: input.autoProtocolEnabled ?? settings.autoProtocolEnabledDefault,
    protocolRequired: hasProtocolAnchor,
  })
  const attentionReason: AttentionReason | null = hasConflictingProtocol
    ? 'protocol-exists'
    : hasTemplate && !clientIdentityValid
      ? 'template-mismatch'
      : classification.attentionReason
  const autoProtocolEligible = classification.autoProtocolEligible && clientIdentityValid
  // Sem validação de identidade, o certificado não pode dizer `auto` mesmo que
  // os guardrails isolados tenham passado.
  const classificationEvidence =
    !clientIdentityValid && classification.evidence?.status === 'auto'
      ? { ...classification.evidence, status: 'verificado' as const }
      : classification.evidence

  const extension = path.win32.extname(sourcePath) || '.pdf'
  const logicalLabel =
    input.obligationLabel ??
    hits.find((hit) => hit.fieldName.toLowerCase().includes('tipo'))?.value ??
    input.obligationFolder ??
    input.obligationId
  // Metadado lógico preserva o `->` pedido pelo dono; disco usa ` - `.
  const documentType = buildLogicalName(logicalLabel, competence, extension)
  const storedName = buildStoredName(
    input.obligationFolder ?? input.obligationLabel ?? input.obligationId,
    competence,
    extension,
  )
  const clientFolder = sanitizeFileName(input.clientFolder ?? input.clientId)
  const obligationFolder = sanitizeFileName(input.obligationFolder ?? input.obligationId)
  const targetRelativePath = assertSafeRelativePath(
    `${clientFolder}\\${obligationFolder}\\${storedName}`,
  )

  // Chave curta: mandateId pode ter 200 chars e estouraria o max 300 do contrato.
  const mandateKey =
    input.mandateId && input.mandateId !== 'none'
      ? `m:${input.mandateId.slice(0, 32)}:${input.mandateId.length}`
      : 'none'
  const idempotencyKey = [
    'archive',
    sha256,
    root.rootId,
    input.templateId ?? 'none',
    template?.version ?? 'none',
    input.clientId,
    input.obligationId,
    competence ?? 'none',
    mandateKey,
    (input.autoProtocolEnabled ?? settings.autoProtocolEnabledDefault) ? 'auto-on' : 'auto-off',
    conflictingProtocol?.id ?? 'no-protocolled-duplicate',
  ].join('|')

  const existing = getJobByIdempotencyKey(deps.db, idempotencyKey)
  if (existing?.preview) {
    let reusable = existing.status !== 'dead' && existing.sourcePath === sourcePath
    if (existing.status === 'done') {
      const existingFile = listDocumentFiles(deps.db, {
        clientId: existing.clientId ?? undefined,
      }).items.find((file) => file.jobId === existing.id)
      let fileOnDisk = false
      if (existingFile && existingFile.status === 'archived') {
        try {
          await resolveVerified(root.path, existingFile.relativePath)
          fileOnDisk = true
        } catch {
          fileOnDisk = false
        }
      }
      // Mesmo para `done`, a prévia só serve ao mesmo staging: o commit
      // revalida `sourcePath` e falha com CONFLICT se o arquivo mudou.
      const stagingOnDisk = await resolveVerified(root.path, existing.sourcePath)
        .then(() => true)
        .catch(() => false)
      reusable = fileOnDisk && stagingOnDisk && existing.sourcePath === sourcePath
    }
    if (reusable) {
      const stored = existing.preview as ArchivePreview & { mtimeMs?: number }
      return internalPreview(existing.preview, stored.mtimeMs ?? stat.mtimeMs, idempotencyKey)
    }
  }

  const jobIdForPreview = input.jobId ?? existing?.id ?? randomUUID()
  const candidate = {
    jobId: jobIdForPreview,
    sourcePath,
    targetRelativePath,
    clientId: input.clientId,
    obligationId: input.obligationId,
    competence,
    documentType,
    protocolo,
    confidence,
    evidence: classificationEvidence,
    templateVersion: template?.version ?? null,
    sha256,
    warnings: [
      ...(hasTemplate ? [] : ['Nenhum template vinculado — conferência obrigatória']),
      ...(layoutValid ? [] : ['Layout diverge do modelo — conferência obrigatória']),
      ...(hasTemplate && !clientIdentityValid
        ? ['CNPJ ou razão social do documento não confere com o cliente selecionado.']
        : []),
      ...(competenceResolution.status === 'ok'
        ? []
        : competenceResolution.candidates.map((value) => `Candidato de competência: ${value}`)),
    ],
    autoProtocolEligible,
    attentionReason,
  }
  const preview = validatedPreview(candidate as ArchivePreview)
  const storedPreview = internalPreview(preview, stat.mtimeMs, idempotencyKey) as ArchivePreview
  const job = existing
    ? reopenJob(deps.db, existing.id, { sourcePath, preview: storedPreview })
    : createJob(deps.db, {
        id: jobIdForPreview,
        idempotencyKey,
        kind: 'extract',
        clientId: input.clientId,
        obligationId: input.obligationId,
        templateId: input.templateId ?? null,
        sourcePath,
        sha256,
        preview: storedPreview,
      })
  if (!job.preview) setJobPreview(deps.db, job.id, storedPreview)

  deps.audit({
    type: 'file.extracted',
    entity: 'file',
    entityId: job.id,
    clientId: input.clientId,
    obligationId: input.obligationId,
    templateId: input.templateId ?? null,
    competence,
    resource: deps.resource(sourcePath),
    sha256,
    outcome: 'success',
    correlationId: input.correlationId ?? job.id,
    actorId: input.actorId ?? null,
    actorType: 'system',
    mandateId: input.mandateId ?? null,
    sessionId: input.sessionId ?? null,
  })
  deps.broadcast?.('files:progress', { jobId: job.id, stage: 'queued' })
  return internalPreview(preview, stat.mtimeMs, idempotencyKey)
}

export interface CommitArchiveInput {
  jobId: string
  mode: 'review' | 'direct'
  /** Correção humana da competência/ tipo / protocolo. */
  competence?: string
  documentType?: string
  manualData?: ManualDocumentData
  protocolo?: string
  obligationLabel?: string
  actorId?: string | null
  mandateId?: string | null
  sessionId?: string | null
  autoProtocolEnabled?: boolean
  hasConflictingProtocol?: boolean
}

/**
 * Confirma o dry-run: revalida sha256+mtime, lease exclusivo, escrita `wx`
 * com sufixo de colisão e registro em `document_files` + auditoria.
 */
export async function commitArchive(
  deps: DocumentAutomationDeps,
  input: CommitArchiveInput,
): Promise<FileEntry> {
  const settings = settingsOf(deps)
  const root = settings.filesRoot!
  const job = getJob(deps.db, input.jobId)
  if (!job) throw fileAppError('NOT_FOUND', 'Job não encontrado')
  if (!job.preview) throw fileAppError('VALIDATION', 'Job ainda não foi preparado')

  if (job.status === 'done') {
    const existing = listDocumentFiles(deps.db, { clientId: job.clientId ?? undefined }).items.find(
      (file) => file.jobId === job.id,
    )
    if (existing && existing.status === 'archived') {
      try {
        await resolveVerified(root.path, existing.relativePath)
        return existing
      } catch {
        // Arquivo foi removido do disco — reabre o job para regravar.
      }
    }
    reopenJob(deps.db, job.id, {
      sourcePath: job.sourcePath,
      preview: job.preview,
    })
  }
  if (job.status === 'dead') throw fileAppError('CONFLICT', 'Job cancelado ou morto')

  const acquired = acquireJob(deps.db, job.id, { leaseMs: FILES_JOB_LEASE_MS })
  if (!acquired) throw fileAppError('CONFLICT', 'Job já está em processamento')

  const preview = job.preview as ArchivePreview & { mtimeMs?: number }
  const absolute = await resolveVerified(root.path, job.sourcePath)
  const stat = deps.statSource
    ? await deps.statSource(absolute)
    : { mtimeMs: (await fs.stat(absolute)).mtimeMs }
  const bytes = deps.readSource
    ? await deps.readSource(absolute, settings.filesMaxBytes)
    : await fs.readFile(absolute)
  const sha256 = sha256Hex(bytes)

  const invalidToken =
    sha256 !== preview.sha256 || (preview.mtimeMs !== undefined && stat.mtimeMs !== preview.mtimeMs)
  if (invalidToken || bytes.length > settings.filesMaxBytes) {
    bytes.fill(0)
    failJob(deps.db, job.id, 'CONFLICT')
    throw fileAppError('CONFLICT', 'O arquivo mudou desde a prévia — prepare novamente')
  }

  const competence = input.competence ?? preview.competence
  const protocolo = input.protocolo ?? preview.protocolo
  const hasConflict =
    input.hasConflictingProtocol ??
    Boolean(
      competence &&
      findPreviouslyProtocolledIdentical(deps.db, {
        clientId: preview.clientId,
        obligationId: preview.obligationId,
        competence,
        sha256,
      }),
    )
  const commitTemplate = job.templateId ? getTemplate(deps.db, job.templateId) : null
  const commitRequiresProtocol = commitTemplate
    ? hasOfficialProtocolAnchor(commitTemplate.anchors)
    : true
  // Correção humana de competência invalida o certificado produzido para a
  // competência original: nunca se protocola direto com provas de outro mês.
  const competenceOverridden = Boolean(input.competence && input.competence !== preview.competence)
  if (input.mode === 'direct' && competenceOverridden) {
    bytes.fill(0)
    failJob(deps.db, job.id, 'VALIDATION')
    throw fileAppError('VALIDATION', 'Competência corrigida exige conferência antes de protocolar')
  }
  const guardrails = evaluateAutoProtocolGuardrails({
    confidence: preview.confidence,
    evidenceVerified:
      preview.evidence?.status === 'verificado' || preview.evidence?.status === 'auto'
        ? true
        : preview.evidence
          ? false
          : undefined,
    protocolo,
    hasConflictingProtocol: hasConflict,
    mandateId: input.mandateId,
    autoProtocolEnabled: input.autoProtocolEnabled ?? settings.autoProtocolEnabledDefault,
    protocolRequired: commitRequiresProtocol,
  })
  if (input.mode === 'direct' && !guardrails.eligible) {
    bytes.fill(0)
    failJob(deps.db, job.id, guardrails.errorCode ?? 'PROTOCOL_CONFLICT')
    deps.audit({
      type: 'file.archived_failed',
      entity: 'file',
      entityId: job.id,
      clientId: preview.clientId,
      obligationId: preview.obligationId,
      templateId: job.templateId,
      competence,
      resource: deps.resource(job.sourcePath),
      sha256: preview.sha256,
      outcome: 'denied',
      errorCode: guardrails.errorCode ?? undefined,
      correlationId: job.id,
      actorId: input.actorId ?? null,
      actorType: 'system',
      mandateId: input.mandateId ?? null,
      sessionId: input.sessionId ?? null,
    })
    throw fileAppError(
      guardrails.errorCode ?? 'PROTOCOL_CONFLICT',
      'Documento não é elegível para protocolar direto',
    )
  }

  // Validação de salvamento em ambos os modos: 1) CNPJ/CPF do cliente; 2) razão social.
  // Sem isso, um cliente corrompido ou inativo poderia ser gravado na árvore.
  // No modo review a confirmação humana na conferência permite salvar mesmo com
  // template-mismatch; o modo direct já bloqueia em guardrails.
  const commitClient = getClient(deps.db, preview.clientId)
  if (!commitClient || commitClient.status !== 'active') {
    bytes.fill(0)
    failJob(deps.db, job.id, 'TEMPLATE_MISMATCH')
    throw fileAppError('VALIDATION', 'Cliente inativo ou não encontrado para arquivamento')
  }
  const commitDigits = onlyDigits(commitClient.document ?? '')
  if (commitDigits.length !== 14 && commitDigits.length !== 11) {
    bytes.fill(0)
    failJob(deps.db, job.id, 'TEMPLATE_MISMATCH')
    throw fileAppError('VALIDATION', 'CNPJ/CPF do cliente inválido para arquivamento')
  }
  if (!(commitClient.name ?? '').trim()) {
    bytes.fill(0)
    failJob(deps.db, job.id, 'TEMPLATE_MISMATCH')
    throw fileAppError('VALIDATION', 'Razão social do cliente ausente para arquivamento')
  }

  const directory = path.win32.dirname(preview.targetRelativePath)
  const previousName = path.win32.basename(preview.targetRelativePath)
  const extension = path.win32.extname(previousName) || '.pdf'
  const overrideLabel =
    input.obligationLabel ??
    input.documentType?.split(' -> ')[0] ??
    preview.documentType?.split(' -> ')[0] ??
    previousName.split(' - ')[0] ??
    previousName
  const storedName =
    input.competence && input.competence !== preview.competence
      ? buildStoredName(overrideLabel, competence, extension)
      : previousName
  const documentType =
    input.documentType ??
    (input.competence && input.competence !== preview.competence
      ? buildLogicalName(overrideLabel, competence, extension)
      : preview.documentType)

  try {
    const written = await writeUniqueFile(root.path, directory, storedName, bytes, {
      maxBytes: settings.filesMaxBytes,
    })
    const entry = upsertDocumentFile(deps.db, {
      id: undefined,
      clientId: preview.clientId,
      obligationId: preview.obligationId,
      templateId: job.templateId,
      jobId: job.id,
      relativePath: written.relativePath,
      storedName: written.storedName,
      competence,
      documentType,
      protocolo,
      manualData: input.manualData ?? null,
      attentionReason: input.manualData || competenceOverridden ? null : preview.attentionReason,
      autoProtocolEligible:
        input.manualData || competenceOverridden ? false : preview.autoProtocolEligible,
      reviewStatus: input.mode === 'direct' ? 'direct' : 'confirmed',
      reviewedBy: input.actorId ?? null,
      reviewedAt: deps.now?.() ?? new Date().toISOString(),
      confidence: preview.confidence,
      evidenceJson: input.manualData || competenceOverridden ? null : (preview.evidence ?? null),
      evidenceStatus:
        input.manualData || competenceOverridden || !preview.evidence ? 'missing' : 'present',
      engineVersion:
        input.manualData || competenceOverridden ? null : (preview.evidence?.engineVersion ?? null),
      sizeBytes: bytes.length,
      sha256,
      status: 'archived',
      archivedAt: deps.now?.() ?? new Date().toISOString(),
    })
    // Coleta de faturamento configurada no molde: lê as âncoras de receita (bloco
    // inteiro ou mês a mês), atualiza o histórico do cliente (retificação aplica
    // a diferença) e nunca derruba o arquivamento. O staging ainda existe aqui.
    const revenueAnchors =
      commitTemplate?.anchors.filter((anchor) => anchor.type === 'revenue') ?? []
    if (commitTemplate?.revenueCollectionEnabled && revenueAnchors.length > 0) {
      try {
        await collectRevenueFromDeclaration(
          { db: deps.db, adapter: deps.adapter },
          {
            stagingPath: job.sourcePath,
            clientId: preview.clientId,
            obligationId: preview.obligationId,
            anchors: revenueAnchors,
            sourceLabel: commitTemplate.revenueSourceLabel,
            fallbackSourceLabel: commitTemplate.name,
            declarationCompetence: competence,
            documentFileId: entry.id,
            documentSha256: sha256,
            declaredAt: deps.now?.() ?? new Date().toISOString(),
          },
        )
      } catch {
        // Coleta acessória: o arquivamento já foi concluído.
      }
    }
    completeJob(deps.db, job.id)
    deps.audit({
      type: 'file.archived',
      entity: 'file',
      entityId: entry.id,
      clientId: entry.clientId,
      obligationId: entry.obligationId,
      templateId: entry.templateId,
      competence: entry.competence,
      resource: deps.resource(written.relativePath),
      sha256: entry.sha256,
      outcome: 'success',
      correlationId: job.id,
      actorId: input.actorId ?? null,
      actorType: input.mode === 'direct' ? 'system' : 'operator',
      mandateId: input.mandateId ?? null,
      sessionId: input.sessionId ?? null,
    })
    deps.broadcast?.('files:changed', undefined)
    deps.broadcast?.('files:progress', { jobId: job.id, stage: 'done' })
    if (competence) {
      deps.broadcast?.('obligations:documentsChanged', {
        clientId: entry.clientId,
        obligationId: entry.obligationId,
        competence,
      })
    }
    return entry
  } catch (error) {
    failJob(
      deps.db,
      job.id,
      error instanceof AppError ? String(error.details?.code ?? 'INVALID_PDF') : 'INVALID_PDF',
    )
    deps.audit({
      type: 'file.archived_failed',
      entity: 'file',
      entityId: job.id,
      clientId: preview.clientId,
      obligationId: preview.obligationId,
      templateId: job.templateId,
      competence,
      resource: deps.resource(job.sourcePath),
      sha256: preview.sha256,
      outcome: 'failure',
      errorCode: 'INVALID_PDF',
      correlationId: job.id,
      actorType: 'system',
    })
    throw error
  } finally {
    bytes.fill(0)
  }
}

/** Libera jobs abandonados — A3 chama no bootstrap. */
export function releaseDocumentJobLeases(db: AppDatabase, now?: string): number {
  return releaseStaleLeases(db, now)
}
