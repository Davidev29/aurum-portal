export const APP_NAME = 'AurumBit Portal'
/** Nome de apresentação da ferramenta (marcas/assinatura); APP_NAME segue como nome técnico. */
export const APP_DISPLAY_NAME = 'AurumBit Portal'
/** Logomarca do software (arquivo em `public/`, servido na raiz). */
export const APP_LOGO_FILE = 'Logomarca da empresa.png'
export const APP_LOGO_URL = '/Logomarca%20da%20empresa.png'
export const APP_PROTOCOL = 'aurumbit'
export const APP_SCHEME = 'app'
export const APP_HOST = 'aurumbit-portal'
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`
export const DEFAULT_CLIPBOARD_CLEAR_SECONDS = 30
export const MAX_CLIPBOARD_CLEAR_SECONDS = 300
export const SESSION_WARNING_THRESHOLD = 12
export const DEFAULT_SESSION_LIMIT = 20
export const CERTIFICATE_WARNING_DAYS = [30] as const
export const SESSION_CHROME_HEIGHT = 96
export const SESSION_CHROME_FOOTER_HEIGHT = 26

export const SERVICE_CATEGORIES = [
  'Governo Federal',
  'Governo Estadual',
  'Prefeituras',
  'Outros',
] as const

export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number]

export const AUTH_METHODS = ['certificate', 'password'] as const
export type AuthMethod = (typeof AUTH_METHODS)[number]

export const AUTH_METHOD_LABELS: Record<AuthMethod, string> = {
  certificate: 'Certificado',
  password: 'Senha',
}

export const CERTIFICATE_WARNING_LABEL = 'A vencer'

export const BUILTIN_SERVICE_IDS = {
  govbr: 'builtin-govbr',
  redesim: 'builtin-redesim',
  ecac: 'builtin-ecac',
  jucec: 'builtin-jucec',
  pendenciasCnpj: 'builtin-pendencias-cnpj',
  fgtsDigital: 'builtin-fgts-digital',
  esocial: 'builtin-esocial',
  detTrabalhista: 'builtin-det-trabalhista',

  simplesNacional: 'builtin-simples-nacional',
  registrato: 'builtin-registrato',
  dteSefazCe: 'builtin-dte-sefaz-ce',
  speedgovParacuru: 'builtin-speedgov-paracuru',
} as const

export const AUDIT_TYPES = [
  'app.started',
  'app.locked',
  'app.unlocked',
  'client.created',
  'client.updated',
  'client.archived',
  'client.restored',
  'client.consent_recorded',
  'client.certificate_reused',
  'client.partner_linked',
  'client.partner_unlinked',
  'client.partner_certificate_attached',
  'artifact.generated',
  'artifact.revealed',
  'credential.created',
  'credential.updated',
  'credential.deleted',
  'credential.revealed',
  'credential.copied',
  'credential.password_generated',
  'credential.default_changed',
  'certificate.imported',
  'certificate.import_failed',
  'certificate.batch_started',
  'certificate.batch_finished',
  'certificate.installed',
  'certificate.install_failed',
  'certificate.removed',
  'certificate.linked',
  'certificate.unlinked',
  'certificate.test_completed',
  'certificate.selected',
  'certificate.not_offered',
  'certificate.cancelled',
  'service.created',
  'service.updated',
  'service.deleted',
  'service.restored',
  'session.opened',
  'session.closed',
  'session.auth_detected',
  'session.url_auth_detected',
  'session.boot_timeout',
  'session.reveal_requested',
  'session.manual_required',
  'session.recipe_failed',
  'session.manual_mode',
  'recipe.updated',
  'recipe.record_started',
  'recipe.record_finished',
  'recipe.record_discarded',
  'recipe.record_interrupted',
  'recipe.recorded',
  'settings.updated',
  'audit.exported',
  'backup.created',
  'update.checked',
  'app.second_instance',
  'department.created',
  'department.updated',
  'department.inactivated',
  'department.reactivated',
  'department.deleted',
  'obligation.created',
  'obligation.updated',
  'obligation.inactivated',
  'obligation.reactivated',
  'obligation.deleted',
  'obligation_group.created',
  'obligation_group.updated',
  'obligation_group.deleted',
  'obligation_group.applied',
  'obligation_link.created',
  'obligation_link.reactivated',
  'obligation_link.removed',
  'obligation_link.updated',
  'obligation_link.deleted',
  'obligation_link.pasted',
  'obligation_delivery.completed',
  'obligation_delivery.reverted',
  'holiday.added',
  'holiday.removed',
  'obligation.notifications_sent',
  // Módulo Arquivos e Automação Documental (ADR 0009 / plano §8.2).
  'file.detected',
  'file.downloaded',
  'file.extracted',
  'file.archived',
  'file.attached',
  'file.archived_failed',
  'file.quarantined',
  'file.removed',
  'file.purged',
  'file.revealed',
  'file.protocol_undone',
  'template.created',
  'template.updated',
  'template.deleted',
  'template.replicated',
  'template.replicate_failed',
  'template.mismatch',
  'delivery.protocol_recorded',
  'delivery.reconciled',
  'files.root_validated',
  'files.root_invalid',
  'files.root_reviewed',
  'files.folders_seeded',
  'files.folders_seed_failed',
  'files.partner_folder_migrated',
  'files.partner_folder_conflict_created',
  'files.partner_folder_conflict_resolved',
  'files.partner_folder_mirrored',
  'file.folder_created',
  'file.copied',
  'file.pasted',
  'file.explorer_renamed',
  'file.explorer_quarantined',
  'file.read',
  'file.exported',
  'file.moved',
  'file.canonical_saved',
  'file.canonical_failed',
  'file.canonical_pending',
  'file.properties_viewed',
  'audit.chain_bootstrapped',
  'audit.chain_invalid',
  'mandate.created',
  'mandate.updated',
  'autoProtocol.updated',
  // Módulo de E-mail (peer da comunicação).
  'email.account_created',
  'email.account_updated',
  'email.account_removed',
  'email.account_tested',
  'email.account_default_changed',
  'email.message_read',
  'email.sent',
  'email.outbox_retried',
  'email.outbox_cancelled',
  'email.sync_run',
  'email.broadcast_changed',
  'email.broadcast_batch',
  'email.schedule_changed',
  'email.schedule_run',
  'email.notice_enqueued',
  'email.notice_skipped',
] as const

export type AuditType = (typeof AUDIT_TYPES)[number]

export const RECIPE_ACTIONS = [
  'goto',
  'waitFor',
  'waitForURL',
  'click',
  'fill',
  'press',
  'evaluate',
  'assert',
  'sleep',
] as const

export type RecipeAction = (typeof RECIPE_ACTIONS)[number]

/**
 * Gravação Assistida (Fase 1): teto de duração de uma gravação. Aos 10 min
 * o wizard avisa; no teto, a gravação auto-finaliza como draft parcial.
 * `RECORDING_MAX_DURATION_MS` = 15 minutos.
 */
export const RECORDING_MAX_DURATION_MS = 15 * 60_000
export const RECORDING_WARNING_DURATION_MS = 10 * 60_000

export const SESSION_STATUSES = [
  'opening',
  'awaiting_login',
  'authenticated',
  'manual',
  'error',
  'closed',
] as const

export type SessionStatus = (typeof SESSION_STATUSES)[number]

export const CERTIFICATE_STATUSES = [
  'valid',
  'expiring',
  'expired',
  'in_vault',
  'missing_windows',
  'chain_incomplete',
] as const

/* ---------------------------------------------------------------------------
 * Módulo Arquivos e Automação Documental (ADR 0009, plano §3.1 e §8.1).
 * Bloco aditivo: nenhuma constante existente foi alterada.
 * ------------------------------------------------------------------------- */

/** Tipos de âncora — a geometria é o dado, nunca o valor extraído. */
export const DOCUMENT_ANCHOR_TYPES = [
  'competence',
  'documentType',
  'clientName',
  'protocol',
  'partner',
  'value',
  'revenue',
  'free',
] as const
export type DocumentAnchorType = (typeof DOCUMENT_ANCHOR_TYPES)[number]

/** Estratégias de leitura: `region-text` funciona em QUALQUER tamanho (D19). */
export const ANCHOR_STRATEGIES = [
  'region-text',
  'label-right',
  'label-below',
  'nearest',
  'regex',
] as const
export type AnchorStrategy = (typeof ANCHOR_STRATEGIES)[number]

export const ANCHOR_CONFIDENCES = ['high', 'medium', 'low'] as const
export type AnchorConfidence = (typeof ANCHOR_CONFIDENCES)[number]

export const FILE_ATTENTION_REASONS = [
  'no-template',
  'template-mismatch',
  'ambiguous-competence',
  'missing-competence',
  'invalid-month',
  'low-confidence',
  'protocol-missing',
  'protocol-exists',
  'duplicate',
  'encrypted',
  'corrupt',
] as const
export type AttentionReason = (typeof FILE_ATTENTION_REASONS)[number]

export const FILE_PROTOCOL_STATUSES = [
  'none',
  'pending',
  'registered',
  'superseded',
  'complemented',
] as const
export type FileProtocolStatus = (typeof FILE_PROTOCOL_STATUSES)[number]

/** Decisões persistidas em `document_files.protocol_decision` (D20). */
export const PROTOCOL_DECISIONS = ['replace', 'complement', 'keep'] as const
export type ProtocolDecision = (typeof PROTOCOL_DECISIONS)[number]
/** Inclui `register` (protocolar direto/conferido), que não é persistido como decisão. */
export const PROTOCOL_DECISIONS_INPUT = ['register', ...PROTOCOL_DECISIONS] as const
export type ProtocolDecisionInput = (typeof PROTOCOL_DECISIONS_INPUT)[number]

export const FILE_JOB_KINDS = ['extract', 'archive', 'replicate'] as const
export type FileJobKind = (typeof FILE_JOB_KINDS)[number]

export const FILE_JOB_STATUSES = ['queued', 'running', 'done', 'failed', 'dead'] as const
export type FileJobStatus = (typeof FILE_JOB_STATUSES)[number]

export const FILE_REVIEW_STATUSES = ['pending', 'confirmed', 'rejected', 'direct'] as const
export type FileReviewStatus = (typeof FILE_REVIEW_STATUSES)[number]

export const FILE_STATUSES = ['staged', 'archived', 'quarantined', 'deleted'] as const
export type FileStatus = (typeof FILE_STATUSES)[number]

export const FILE_AUDIT_ENTITIES = ['file', 'template', 'settings'] as const
export type FileAuditEntity = (typeof FILE_AUDIT_ENTITIES)[number]
export const AUDIT_ACTOR_TYPES = ['operator', 'system'] as const
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number]
export const AUDIT_OUTCOMES = ['success', 'failure', 'denied'] as const
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number]

/** Códigos de domínio estáveis em `details.code` (nunca mensagem livre/stack). */
export const FILE_ERROR_CODES = [
  'OUTSIDE_ROOT',
  'REPARSE_POINT',
  'FILE_TOO_LARGE',
  'ENCRYPTED_PDF',
  'INVALID_PDF',
  'INVALID_MONTH',
  'AMBIGUOUS_COMPETENCE',
  'MISSING_COMPETENCE',
  'TEMPLATE_MISMATCH',
  'WORKER_TIMEOUT',
  'MANDATE_REQUIRED',
  'DUPLICATE_JOB',
  'ANCHOR_INVALID_REGION',
  'PROTOCOL_CONFLICT',
  'AUTO_PROTOCOL_DISABLED',
  'CONFIG_INVALID',
  'COLLISION',
  'OUTSIDE_CLIENT_TREE',
  'PROBE_EXPIRED',
  'COPY_FAILED',
  'CYCLE',
  'DEPTH_LIMIT',
  'ALREADY_QUARANTINED',
  'MOVE_FAILED',
  'CANONICAL_PENDING',
] as const
export type FileErrorCode = (typeof FILE_ERROR_CODES)[number]

/**
 * Confiança usa a escala 0..100 do banco (`document_files.confidence` é INTEGER
 * 0..100, ver ADR 0009 §3.2 / plano §6.4 F-20: 89/90/91). As variantes
 * `_RATIO` existem para consumidores que trabalham em 0..1 (plano §8.1).
 */
export const FILES_REVIEW_MIN_CONFIDENCE = 80
export const FILES_REVIEW_MIN_CONFIDENCE_RATIO = 0.8
export const AUTO_PROTOCOL_MIN_CONFIDENCE = 90
export const AUTO_PROTOCOL_MIN_CONFIDENCE_RATIO = 0.9

export const FILES_MAX_BYTES = 50 * 1024 * 1024
export const FILES_MAX_DECOMPRESSED_BYTES = 200 * 1024 * 1024
export const FILES_MAX_PAGES = 200
export const FILES_MAX_PIXELS = 40 * 1_000_000
export const FILES_WORKER_TIMEOUT_MS = 90_000
export const FILES_OCR_WORKER_TIMEOUT_MS = 120_000
export const FILES_UNDOM_MS = 5 * 60_000
export const FILES_JOB_LEASE_MS = 60_000
/** Concorrência padrão do robô/dropzone: 5 uploads simultâneos, fila até 100. */
export const FILES_ROBOT_CONCURRENCY_DEFAULT = 5
export const FILES_ROBOT_CONCURRENCY_MAX = 8
export const FILES_ROBOT_BATCH_MAX = 100
/** Detecção de duplicidade: hash + obrigação + competência + departamento. */
export const DUPLICATE_CHECK_FIELDS = [
  'sha256',
  'obligationId',
  'competence',
  'departmentId',
] as const
export type DuplicateCheckField = (typeof DUPLICATE_CHECK_FIELDS)[number]
export const FILES_ANCHOR_MIN_RATIO = 0.0005
export const FILES_ANCHOR_UNDO_STACK = 50

/** Decisão do dono (28/nov/2026): originais/OCR por 90 dias, trilha por 5 anos. */
export const FILES_RETENTION_DAYS = 90
export const FILES_METADATA_RETENTION_DAYS = 1825
/** Teto configurável para ambos os prazos (10 anos). */
export const FILES_RETENTION_MAX_DAYS = 3650
/** Tamanho máximo do `mandate_id` persistido por par cliente/obligação. */
export const MANDATE_ID_MAX = 200

export type CertificateStatus = (typeof CERTIFICATE_STATUSES)[number]
