import { sql } from 'drizzle-orm'
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  primaryKey,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core'
import type { AuthMethod, CertificateStatus, SessionStatus } from '../../../shared/constants'
import type {
  ArchivePreview,
  CredentialField,
  DocumentAnchor,
  ManualDocumentData,
} from '../../../shared/types'
import type { RecipeDefinition } from '../../../shared/recipe'

export const clients = sqliteTable(
  'clients',
  {
    id: text('id').primaryKey(),
    type: text('type', { enum: ['PF', 'PJ'] }).notNull(),
    name: text('name').notNull(),
    document: text('document').notNull(),
    email: text('email'),
    phone: text('phone'),
    notes: text('notes'),
    honorariosCents: integer('honorarios_cents'),
    tags: text('tags_json', { mode: 'json' }).$type<string[]>().notNull(),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    consentAt: text('consent_at'),
    nfseEmissionEnabled: integer('nfse_emission_enabled', { mode: 'boolean' })
      .notNull()
      .default(false),
    nfseEnabledAt: text('nfse_enabled_at'),
    nfseEnabledBy: text('nfse_enabled_by'),
    nfseEnabledReason: text('nfse_enabled_reason'),
    nfseEnabledApprovedBy: text('nfse_enabled_approved_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('clients_document_unique').on(table.document),
    index('clients_name_idx').on(table.name),
    index('clients_status_idx').on(table.status),
  ],
)

export const clientNotes = sqliteTable(
  'client_notes',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('client_notes_client_idx').on(table.clientId)],
)

export const clientContacts = sqliteTable(
  'client_contacts',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    phoneFixed: text('phone_fixed'),
    mobile: text('mobile'),
    email: text('email'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('client_contacts_client_idx').on(table.clientId)],
)

export const certificates = sqliteTable(
  'certificates',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id').references(() => clients.id, { onDelete: 'set null' }),
    label: text('label').notNull(),
    holderName: text('holder_name').notNull(),
    document: text('document'),
    documentType: text('document_type', { enum: ['CPF', 'CNPJ', 'OTHER'] }).notNull(),
    subjectDn: text('subject_dn').notNull(),
    issuerDn: text('issuer_dn').notNull(),
    serialHex: text('serial_hex').notNull(),
    thumbprintSha1: text('thumbprint_sha1').notNull(),
    thumbprintSha256: text('thumbprint_sha256').notNull(),
    validFrom: text('valid_from').notNull(),
    validTo: text('valid_to').notNull(),
    source: text('source', { enum: ['pfx', 'windows'] }).notNull(),
    pfxEnc: text('pfx_enc'),
    pfxPasswordEnc: text('pfx_password_enc'),
    installed: integer('installed', { mode: 'boolean' }).notNull().default(false),
    installedAt: text('installed_at'),
    lastSeenAt: text('last_seen_at'),
    chainStatus: text('chain_status'),
    statusOverride: text('status_override').$type<CertificateStatus | null>(),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('certificates_thumbprint_sha256_unique').on(table.thumbprintSha256),
    index('certificates_client_idx').on(table.clientId),
    index('certificates_valid_to_idx').on(table.validTo),
  ],
)

export const certificateClients = sqliteTable(
  'certificate_clients',
  {
    certificateId: text('certificate_id')
      .notNull()
      .references(() => certificates.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    consentAt: text('consent_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.certificateId, table.clientId] }),
    index('certificate_clients_client_idx').on(table.clientId),
  ],
)

/**
 * Sócio (PF) de uma empresa (PJ). O cliente PF continua existindo, mas sai da
 * listagem principal de clientes e passa a ser exibido dentro do modal da PJ.
 * `certificate_id` registra o A1 escolhido no momento do vínculo (ou o primeiro
 * importado depois para o mesmo CPF).
 */
export const clientPartners = sqliteTable(
  'client_partners',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    partnerId: text('partner_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    certificateId: text('certificate_id').references(() => certificates.id, {
      onDelete: 'set null',
    }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('client_partners_company_partner_unique').on(table.companyId, table.partnerId),
    // Um CPF é sócio de no máximo uma empresa: evita o mesmo titular aparecer
    // como sócio de várias PJ e ambiguidade no vínculo por CPF na importação.
    uniqueIndex('client_partners_partner_unique').on(table.partnerId),
    index('client_partners_company_idx').on(table.companyId),
    index('client_partners_certificate_idx').on(table.certificateId),
  ],
)

/**
 * Mapeamento cliente → pasta semeada na raiz do módulo Arquivos. Guardar o
 * caminho (e o nome de origem) torna a sincronização idempotente e permite
 * renomear a pasta quando a razão social muda, sem perder os documentos.
 */
export const clientFolders = sqliteTable(
  'client_folders',
  {
    clientId: text('client_id')
      .primaryKey()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** Pasta do cliente relativa à raiz dos arquivos (separadores '\'). */
    relativePath: text('relative_path').notNull(),
    /** Razão social usada para gerar `relative_path` — detecta renomeação. */
    sourceName: text('source_name').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('client_folders_path_idx').on(table.relativePath)],
)

/**
 * Saídas geradas pelo sistema: PDFs timbrados e listagens CSV/JSON.
 * O mesmo `tracking_code` do QR/código de barras do PDF é a chave de busca na
 * aba "Arquivos gerados" da auditoria. Nunca guarda caminho absoluto.
 */
export const generatedArtifacts = sqliteTable(
  'generated_artifacts',
  {
    id: text('id').primaryKey(),
    trackingCode: text('tracking_code').notNull(),
    kind: text('kind', { enum: ['pdf', 'csv', 'json'] }).notNull(),
    title: text('title').notNull(),
    fileName: text('file_name').notNull(),
    relativePath: text('relative_path').notNull(),
    storage: text('storage', { enum: ['files', 'local'] }).notNull(),
    sha256: text('sha256').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    clientId: text('client_id').references(() => clients.id, { onDelete: 'set null' }),
    source: text('source').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('generated_artifacts_code_unique').on(table.trackingCode),
    index('generated_artifacts_created_idx').on(table.createdAt),
    index('generated_artifacts_kind_idx').on(table.kind),
    index('generated_artifacts_client_idx').on(table.clientId),
  ],
)

export const services = sqliteTable(
  'services',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull(),
    baseUrl: text('base_url').notNull(),
    allowedDomains: text('allowed_domains_json', { mode: 'json' }).$type<string[]>().notNull(),
    authMethods: text('auth_methods_json', { mode: 'json' }).$type<AuthMethod[]>().notNull(),
    defaultAuth: text('default_auth', { enum: ['certificate', 'password'] }).notNull(),
    logoPath: text('logo_path'),
    notes: text('notes'),
    isBuiltin: integer('is_builtin', { mode: 'boolean' }).notNull().default(false),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('services_slug_unique').on(table.slug),
    index('services_category_idx').on(table.category),
  ],
)

export const credentials = sqliteTable(
  'credentials',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    serviceId: text('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    username: text('username').notNull(),
    usernameType: text('username_type', { enum: ['cpf', 'cnpj', 'email', 'other'] }).notNull(),
    passwordEnc: text('password_enc').notNull(),
    passwordFingerprint: text('password_fingerprint').notNull(),
    notes: text('notes'),
    fields: text('fields_json', { mode: 'json' }).$type<CredentialField[] | null>(),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    lastUsedAt: text('last_used_at'),
    passwordChangedAt: text('password_changed_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('credentials_client_service_idx').on(table.clientId, table.serviceId),
    index('credentials_fingerprint_idx').on(table.passwordFingerprint),
  ],
)

export const recipes = sqliteTable(
  'recipes',
  {
    id: text('id').primaryKey(),
    serviceId: text('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    version: integer('version').notNull().default(1),
    definition: text('definition_json', { mode: 'json' }).$type<RecipeDefinition>().notNull(),
    autoSubmit: integer('auto_submit', { mode: 'boolean' }).notNull().default(false),
    status: text('status', { enum: ['draft', 'verified', 'broken', 'disabled'] })
      .notNull()
      .default('draft'),
    lastVerifiedAt: text('last_verified_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [uniqueIndex('recipes_service_unique').on(table.serviceId)],
)

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'restrict' }),
    certificateId: text('certificate_id').references(() => certificates.id, {
      onDelete: 'set null',
    }),
    serviceId: text('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'restrict' }),
    credentialId: text('credential_id').references(() => credentials.id, {
      onDelete: 'set null',
    }),
    authMethod: text('auth_method', { enum: ['certificate', 'password'] }).notNull(),
    partition: text('partition').notNull(),
    status: text('status', {
      enum: ['opening', 'awaiting_login', 'authenticated', 'manual', 'error', 'closed'],
    })
      .notNull()
      .default('opening'),
    openedAt: text('opened_at').notNull(),
    closedAt: text('closed_at'),
    lastError: text('last_error'),
  },
  (table) => [
    index('sessions_client_idx').on(table.clientId),
    index('sessions_opened_idx').on(table.openedAt),
  ],
)

export const departments = sqliteTable(
  'departments',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('departments_name_unique').on(table.name),
    index('departments_active_idx').on(table.active),
  ],
)

export const obligations = sqliteTable(
  'obligations',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    sigla: text('sigla').notNull(),
    description: text('description'),
    departmentId: text('department_id')
      .notNull()
      .references(() => departments.id, { onDelete: 'restrict' }),
    recurrence: text('recurrence', {
      enum: ['mensal', 'bimestral', 'trimestral', 'semestral', 'anual', 'eventual'],
    }).notNull(),
    dueRule: text('due_rule', { enum: ['dia_fixo', 'dia_util'] }),
    diaFixo: integer('dia_fixo'),
    diaUtil: integer('dia_util'),
    mesReferencia: integer('mes_referencia'),
    antecedenciaNotificacaoDias: integer('antecedencia_notificacao_dias').notNull().default(7),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('obligations_department_sigla_unique').on(table.departmentId, table.sigla),
    index('obligations_department_idx').on(table.departmentId),
    index('obligations_active_idx').on(table.active),
  ],
)

export const obligationGroups = sqliteTable(
  'obligation_groups',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [uniqueIndex('obligation_groups_name_unique').on(table.name)],
)

export const obligationGroupItems = sqliteTable(
  'obligation_group_items',
  {
    groupId: text('group_id')
      .notNull()
      .references(() => obligationGroups.id, { onDelete: 'cascade' }),
    obligationId: text('obligation_id')
      .notNull()
      .references(() => obligations.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.groupId, table.obligationId] }),
    index('obligation_group_items_obligation_idx').on(table.obligationId),
  ],
)

export const clientObligations = sqliteTable(
  'client_obligations',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    obligationId: text('obligation_id')
      .notNull()
      .references(() => obligations.id, { onDelete: 'cascade' }),
    dataInicio: text('data_inicio').notNull(),
    dataFim: text('data_fim'),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('client_obligations_unique').on(table.clientId, table.obligationId),
    index('client_obligations_obligation_idx').on(table.obligationId),
    index('client_obligations_active_idx').on(table.active),
  ],
)

export const obligationDeliveries = sqliteTable(
  'obligation_deliveries',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    obligationId: text('obligation_id')
      .notNull()
      .references(() => obligations.id, { onDelete: 'cascade' }),
    /** AAAA-MM-DD do vencimento da ocorrência. */
    dueDate: text('due_date').notNull(),
    /** ISO timestamp da baixa. */
    completedAt: text('completed_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('obligation_deliveries_unique').on(
      table.clientId,
      table.obligationId,
      table.dueDate,
    ),
    index('obligation_deliveries_due_idx').on(table.dueDate),
  ],
)

export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    type: text('type', { enum: ['obligation.due'] }).notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    obligationId: text('obligation_id').references(() => obligations.id, {
      onDelete: 'set null',
    }),
    clientId: text('client_id').references(() => clients.id, { onDelete: 'cascade' }),
    dueDate: text('due_date'),
    read: integer('read', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('notifications_read_idx').on(table.read),
    index('notifications_created_idx').on(table.createdAt),
    // Espelho do índice único parcial criado pela migração v11 (dedupe de
    // avisos de vencimento). Constraint real no banco é parcial; aqui fica a
    // documentação do contrato.
    uniqueIndex('notifications_dedupe_unique').on(
      table.type,
      table.obligationId,
      table.clientId,
      table.dueDate,
    ),
  ],
)

export const extraHolidays = sqliteTable(
  'extra_holidays',
  {
    id: text('id').primaryKey(),
    date: text('date').notNull(),
    name: text('name').notNull(),
    /** Chave de ícone (flag, palmtree…); null = padrão. */
    icon: text('icon'),
    /** Cor em hex (#RRGGBB); null = padrão. */
    color: text('color'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('extra_holidays_date_unique').on(table.date)],
)

export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    metadata: text('metadata_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('audit_events_created_idx').on(table.createdAt),
    index('audit_events_type_idx').on(table.type),
    index('audit_events_entity_idx').on(table.entity, table.entityId),
  ],
)

/* ---------------------------------------------------------------------------
 * Módulo Arquivos e Automação Documental (ADR 0009 / plano §3.2).
 * Tabelas novas + duas tabelas aditivas de auditoria — NENHUM ALTER/DROP em
 * tabelas existentes (migração v12).
 * ------------------------------------------------------------------------- */

export const documentTemplates = sqliteTable(
  'document_templates',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    version: integer('version').notNull().default(1),
    serviceId: text('service_id').references(() => services.id, { onDelete: 'set null' }),
    obligationId: text('obligation_id').references(() => obligations.id, {
      onDelete: 'set null',
    }),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    visualSourcePath: text('visual_source_path'),
    visualSourceName: text('visual_source_name'),
    anchors: text('anchors_json', { mode: 'json' }).$type<DocumentAnchor[]>().notNull(),
    // Hash do texto-âncora + regime — nunca de valores extraídos.
    layoutSignature: text('layout_signature').notNull(),
    regime: text('regime').notNull().default('generic'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('doc_templates_name_version_unique')
      .on(table.name, table.version)
      .where(sql`${table.active} = 1`),
    index('doc_templates_service_idx').on(table.serviceId),
    index('doc_templates_obligation_idx').on(table.obligationId),
    index('doc_templates_active_idx').on(table.active),
  ],
)

export const documentTemplateClients = sqliteTable(
  'document_template_clients',
  {
    templateId: text('template_id')
      .notNull()
      .references(() => documentTemplates.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.templateId, table.clientId] }),
    index('doc_template_clients_client_idx').on(table.clientId),
  ],
)

export const documentJobs = sqliteTable(
  'document_jobs',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull(),
    kind: text('kind', { enum: ['extract', 'archive', 'replicate'] }).notNull(),
    clientId: text('client_id'),
    obligationId: text('obligation_id'),
    templateId: text('template_id'),
    /** Relativo ao root/staging — nunca absoluto. */
    sourcePath: text('source_path').notNull(),
    sha256: text('sha256'),
    status: text('status', { enum: ['queued', 'running', 'done', 'failed', 'dead'] })
      .notNull()
      .default('queued'),
    attempts: integer('attempts').notNull().default(0),
    leaseUntil: text('lease_until'),
    lastErrorCode: text('last_error_code'),
    preview: text('preview_json', { mode: 'json' }).$type<ArchivePreview | null>(),
    createdAt: text('created_at').notNull(),
    finishedAt: text('finished_at'),
  },
  (table) => [
    uniqueIndex('doc_jobs_idempotency_unique').on(table.idempotencyKey),
    index('doc_jobs_status_lease_idx').on(table.status, table.leaseUntil),
  ],
)

export const documentFiles = sqliteTable(
  'document_files',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    obligationId: text('obligation_id').references(() => obligations.id, {
      onDelete: 'set null',
    }),
    templateId: text('template_id').references(() => documentTemplates.id, {
      onDelete: 'set null',
    }),
    jobId: text('job_id').references(() => documentJobs.id, { onDelete: 'set null' }),
    /** Relativo ao root; nunca absoluto. */
    relativePath: text('relative_path').notNull(),
    storedName: text('stored_name').notNull(),
    /** YYYY-MM canônico (nunca adivinhado por mtime/nome). */
    competence: text('competence'),
    documentType: text('document_type'),
    protocolo: text('protocolo'),
    manualData: text('manual_data_json', { mode: 'json' }).$type<ManualDocumentData | null>(),
    protocolStatus: text('protocol_status', {
      enum: ['none', 'pending', 'registered', 'superseded', 'complemented'],
    })
      .notNull()
      .default('none'),
    protocolDecision: text('protocol_decision', { enum: ['replace', 'complement', 'keep'] }),
    /** Auto-referência: complemento aponta para o documento original. */
    parentFileId: text('parent_file_id').references((): AnySQLiteColumn => documentFiles.id, {
      onDelete: 'set null',
    }),
    deliveryId: text('delivery_id').references(() => obligationDeliveries.id, {
      onDelete: 'set null',
    }),
    attentionReason: text('attention_reason', {
      enum: [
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
      ],
    }),
    autoProtocolEligible: integer('auto_protocol_eligible', { mode: 'boolean' })
      .notNull()
      .default(false),
    reviewStatus: text('review_status', { enum: ['pending', 'confirmed', 'rejected', 'direct'] })
      .notNull()
      .default('pending'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: text('reviewed_at'),
    /** Inteiro 0..100 — comparação direta com AUTO_PROTOCOL_MIN_CONFIDENCE. */
    confidence: integer('confidence'),
    sizeBytes: integer('size_bytes'),
    sha256: text('sha256'),
    status: text('status', { enum: ['staged', 'archived', 'quarantined', 'deleted'] })
      .notNull()
      .default('staged'),
    archivedAt: text('archived_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('doc_files_dest_unique').on(
      table.clientId,
      table.obligationId,
      table.competence,
      table.storedName,
    ),
    index('doc_files_client_status_idx').on(table.clientId, table.status),
    index('doc_files_sha_idx').on(table.sha256),
    // Alimenta diretamente o painel da visão mensal (D20).
    index('doc_files_obligation_panel_idx').on(
      table.clientId,
      table.obligationId,
      table.competence,
      table.protocolStatus,
    ),
  ],
)

/** Registro de protocolo de entrega: 1 linha por arquivo protocolado.
 *  Guarda o local final (canônico ou pendente) — nada some sem rastro.
 *  `canonicalized=0` = protocolou mas ainda não chegou em DEPARTAMENTOS (worker retoma).
 */
export const protocolRecords = sqliteTable(
  'protocol_records',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .unique()
      .references(() => documentFiles.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    obligationId: text('obligation_id').references(() => obligations.id, {
      onDelete: 'set null',
    }),
    competence: text('competence'),
    dueDate: text('due_date'),
    deliveryId: text('delivery_id').references(() => obligationDeliveries.id, {
      onDelete: 'set null',
    }),
    /** Caminho final no momento do registro (atualizado pelo worker ao mover). */
    relativePath: text('relative_path').notNull(),
    storedName: text('stored_name').notNull(),
    sha256: text('sha256'),
    origin: text('origin', { enum: ['conference', 'panel', 'batch', 'worker'] })
      .notNull()
      .default('conference'),
    canonicalized: integer('canonicalized', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('protocol_records_client_idx').on(table.clientId),
    index('protocol_records_competence_idx').on(table.competence),
  ],
)

/** Auditoria aditiva: 1:1 com `audit_events`, sem ALTER na tabela antiga. */
export const auditEventMeta = sqliteTable('audit_event_meta', {
  eventId: text('event_id')
    .primaryKey()
    .references(() => auditEvents.id, { onDelete: 'cascade' }),
  actorId: text('actor_id'),
  actorType: text('actor_type', { enum: ['operator', 'system'] }).notNull(),
  mandateId: text('mandate_id'),
  outcome: text('outcome', { enum: ['success', 'failure', 'denied'] }).notNull(),
  correlationId: text('correlation_id').notNull(),
  sessionId: text('session_id'),
  /** `files:<rootId>:<hmac_path16>` — nunca basename/path/CPF. */
  resource: text('resource'),
  errorCode: text('error_code'),
  durationMs: integer('duration_ms'),
})

export const auditChain = sqliteTable(
  'audit_chain',
  {
    // Sem FK: a linha genesis (seq 0) não tem evento em `audit_events`, para
    // não alterar contagens existentes com a feature flag desligada.
    eventId: text('event_id').primaryKey(),
    seq: integer('seq').notNull(),
    /** null apenas no primeiro evento encadeado (sentinela da v12). */
    hashPrev: text('hash_prev'),
    hash: text('hash').notNull(),
    ntpOffsetMs: integer('ntp_offset_ms'),
  },
  (table) => [uniqueIndex('audit_chain_seq_unique').on(table.seq)],
)

/** Mandato por par cliente/obligação (decisão do dono, 28/nov/2026). */
export const documentMandates = sqliteTable(
  'document_mandates',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    obligationId: text('obligation_id')
      .notNull()
      .references(() => obligations.id, { onDelete: 'cascade' }),
    mandateId: text('mandate_id').notNull(),
    finalidade: text('finalidade'),
    consentAt: text('consent_at'),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('document_mandates_pair_unique').on(table.clientId, table.obligationId),
    index('document_mandates_client_idx').on(table.clientId),
  ],
)

/** Auto-protocol por par cliente/obligação; settings é apenas fallback global. */
export const documentAutoProtocol = sqliteTable(
  'document_auto_protocol',
  {
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    obligationId: text('obligation_id')
      .notNull()
      .references(() => obligations.id, { onDelete: 'cascade' }),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.clientId, table.obligationId] })],
)

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value_json', { mode: 'json' }).$type<unknown>().notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const schema = {
  clients,
  clientNotes,
  clientContacts,
  certificates,
  certificateClients,
  clientPartners,
  generatedArtifacts,
  services,
  credentials,
  recipes,
  sessions,
  departments,
  obligations,
  obligationGroups,
  obligationGroupItems,
  clientObligations,
  obligationDeliveries,
  notifications,
  extraHolidays,
  auditEvents,
  auditEventMeta,
  auditChain,
  documentTemplates,
  documentTemplateClients,
  documentJobs,
  documentFiles,
  documentMandates,
  documentAutoProtocol,
  protocolRecords,
  settings,
}

export type ClientRow = typeof clients.$inferSelect
export type ClientNoteRow = typeof clientNotes.$inferSelect
export type ClientContactRow = typeof clientContacts.$inferSelect
export type CertificateRow = typeof certificates.$inferSelect
export type CertificateClientRow = typeof certificateClients.$inferSelect
export type ClientPartnerRow = typeof clientPartners.$inferSelect
export type GeneratedArtifactRow = typeof generatedArtifacts.$inferSelect
export type ServiceRow = typeof services.$inferSelect
export type CredentialRow = typeof credentials.$inferSelect
export type RecipeRow = typeof recipes.$inferSelect
export type SessionRow = typeof sessions.$inferSelect
export type DepartmentRow = typeof departments.$inferSelect
export type ObligationRow = typeof obligations.$inferSelect
export type ObligationGroupRow = typeof obligationGroups.$inferSelect
export type ObligationGroupItemRow = typeof obligationGroupItems.$inferSelect
// ---------------------------------------------------------------------------
// NFS-e (modulo de emissao) - fundacao aditiva.
// ---------------------------------------------------------------------------

export const nfseTomadores = sqliteTable(
  'nfse_tomadores',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    document: text('document').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    /** Modelo completo (v24): contato + endereço + fiscal + observações. */
    phone: text('phone'),
    tipo: text('tipo', { enum: ['PF', 'PJ', 'EXTERIOR', 'NAO_IDENTIFICADO'] }),
    cep: text('cep'),
    logradouro: text('logradouro'),
    numero: text('numero'),
    complemento: text('complemento'),
    bairro: text('bairro'),
    municipio: text('municipio'),
    cMun: text('c_mun'),
    uf: text('uf'),
    paisIso2: text('pais_iso2'),
    nifExterior: text('nif_exterior'),
    inscricaoMunicipal: text('inscricao_municipal'),
    inscricaoEstadual: text('inscricao_estadual'),
    observacao: text('observacao'),
    descricaoExtra: text('descricao_extra'),
    addressJson: text('address_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_tomadores_client_document_unique').on(table.clientId, table.document),
    index('nfse_tomadores_client_idx').on(table.clientId),
  ],
)

export const nfseServiceProfiles = sqliteTable(
  'nfse_service_profiles',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_service_profiles_client_slug_unique').on(table.clientId, table.slug),
    index('nfse_service_profiles_client_idx').on(table.clientId),
  ],
)

export const nfseServiceProfileVersions = sqliteTable(
  'nfse_service_profile_versions',
  {
    id: text('id').primaryKey(),
    profileId: text('profile_id')
      .notNull()
      .references(() => nfseServiceProfiles.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    validFrom: text('valid_from').notNull(),
    validTo: text('valid_to'),
    payloadJson: text('payload_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_service_profile_versions_profile_version_unique').on(
      table.profileId,
      table.version,
    ),
    index('nfse_service_profile_versions_profile_idx').on(table.profileId),
  ],
)

export const nfseDpsSequences = sqliteTable(
  'nfse_dps_sequences',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    serie: text('serie').notNull(),
    ambiente: text('ambiente').notNull(),
    leiaute: text('leiaute').notNull(),
    nextNumber: integer('next_number').notNull().default(1),
    /** NSU e último número autorizado conforme portal nacional (alinhamento). */
    nsu: text('nsu'),
    ultimoNumeroPortal: integer('ultimo_numero_portal'),
    sincronizadoEm: text('sincronizado_em'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_dps_sequences_unique').on(
      table.clientId,
      table.serie,
      table.ambiente,
      table.leiaute,
    ),
    index('nfse_dps_sequences_client_idx').on(table.clientId),
  ],
)

export const nfseCertificateLeases = sqliteTable(
  'nfse_certificate_leases',
  {
    id: text('id').primaryKey(),
    certificateId: text('certificate_id')
      .notNull()
      .references(() => certificates.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    leaseUntil: text('lease_until'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_certificate_leases_cert_client_unique').on(
      table.certificateId,
      table.clientId,
    ),
    index('nfse_certificate_leases_client_idx').on(table.clientId),
  ],
)

export const nfseJobs = sqliteTable(
  'nfse_jobs',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    leaseUntil: text('lease_until'),
    payloadHash: text('payload_hash'),
    leiauteVersion: text('leiaute_version'),
    payloadJson: text('payload_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    resultJson: text('result_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    error: text('error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_jobs_idempotency_key_unique').on(table.idempotencyKey),
    index('nfse_jobs_client_idx').on(table.clientId),
    index('nfse_jobs_status_idx').on(table.status),
  ],
)

export const nfseNotes = sqliteTable(
  'nfse_notes',
  {
    id: text('id').primaryKey(),
    dpsId: text('dps_id').notNull(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    chaveAcesso: text('chave_acesso'),
    protocolo: text('protocolo'),
    competencia: text('competencia'),
    dCompet: text('d_compet'),
    dhEmi: text('dh_emi'),
    situacao: text('situacao'),
    ultimaVerificacao: text('ultima_verificacao'),
    situacaoEvento: text('situacao_evento'),
    /** Erro normalizado do portal quando a nota é rejeitada. */
    erroNormalizado: text('erro_normalizado', { mode: 'json' }).$type<Record<
      string,
      unknown
    > | null>(),
    /** Payload original da tentativa — permite reprocessar corrigindo o dado. */
    draftPayload: text('draft_payload', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    replacesNoteId: text('replaces_note_id').references((): AnySQLiteColumn => nfseNotes.id, {
      onDelete: 'set null',
    }),
    snapshotJson: text('snapshot_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_notes_dps_id_unique').on(table.dpsId),
    uniqueIndex('nfse_notes_chave_acesso_unique').on(table.chaveAcesso),
    index('nfse_notes_client_idx').on(table.clientId),
    index('nfse_notes_competencia_idx').on(table.competencia),
  ],
)

export const nfseNoteEvents = sqliteTable(
  'nfse_note_events',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => nfseNotes.id, { onDelete: 'cascade' }),
    tipo: text('tipo').notNull(),
    seq: integer('seq').notNull(),
    payloadJson: text('payload_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_note_events_note_tipo_seq_unique').on(table.noteId, table.tipo, table.seq),
    index('nfse_note_events_note_idx').on(table.noteId),
  ],
)

export const nfseNoteDocuments = sqliteTable(
  'nfse_note_documents',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => nfseNotes.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    relativePath: text('relative_path').notNull(),
    sha256: text('sha256'),
    canonicalized: integer('canonicalized', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_note_documents_note_kind_unique').on(table.noteId, table.kind),
    index('nfse_note_documents_note_idx').on(table.noteId),
  ],
)

export const nfseExportBatches = sqliteTable(
  'nfse_export_batches',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull(),
    clientId: text('client_id').references(() => clients.id, { onDelete: 'set null' }),
    filtersJson: text('filters_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    artifactId: text('artifact_id'),
    zipHash: text('zip_hash'),
    status: text('status').notNull().default('queued'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_export_batches_idempotency_key_unique').on(table.idempotencyKey),
    index('nfse_export_batches_client_idx').on(table.clientId),
    index('nfse_export_batches_status_idx').on(table.status),
  ],
)

export const nfseCollectedNotes = sqliteTable(
  'nfse_collected_notes',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    chaveAcesso: text('chave_acesso').notNull(),
    numero: text('numero'),
    competencia: text('competencia'),
    emitenteNome: text('emitente_nome'),
    emitenteDocumento: text('emitente_documento'),
    valorCentavos: integer('valor_centavos'),
    situacao: text('situacao').notNull().default('coletada'),
    xmlRelativePath: text('xml_relative_path'),
    pdfRelativePath: text('pdf_relative_path'),
    xmlSha256: text('xml_sha256'),
    pdfSha256: text('pdf_sha256'),
    /** Direção fiscal: entrada (tomada), saida (emitida pelo cliente) ou indefinida. */
    direcao: text('direcao').notNull().default('indefinida'),
    /** `oficial` = DANFSe do ADN; `auxiliar` = PDF gerado localmente. */
    pdfOrigem: text('pdf_origem'),
    origem: text('origem').notNull().default('import'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_collected_notes_client_chave_unique').on(table.clientId, table.chaveAcesso),
    index('nfse_collected_notes_client_idx').on(table.clientId),
    index('nfse_collected_notes_competencia_idx').on(table.competencia),
  ],
)

/**
 * Cursor NSU persistido da distribuição ADN/SEFIN de NFS-e tomadas
 * (v37) — espelha `dfe_service_nsu_control`: uma linha por
 * (cliente, ambiente, CNPJ consultado) com o maior NSU já persistido.
 * Sem esta tabela a coleta sempre recomeçava do NSU inicial digitado.
 * O CHECK de ambiente é aplicado na migração v37 (mesmo padrão de
 * `dfe_nsu_control` v36, que não declara o check no Drizzle).
 */
export const nfseNsuControl = sqliteTable(
  'nfse_nsu_control',
  {
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    ambiente: text('ambiente').notNull().default('producao'),
    cnpjConsulta: text('cnpj_consulta').notNull(),
    ultNsu: text('ult_nsu').notNull().default('0'),
    lastSyncAt: text('last_sync_at'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.clientId, table.ambiente, table.cnpjConsulta] }),
    index('nfse_nsu_control_client_idx').on(table.clientId),
  ],
)

export const dfeNsuControl = sqliteTable(
  'dfe_nsu_control',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj').notNull(),
    // Cursor por ambiente (v36): cada Ambiente Nacional tem sequência NSU
    // própria — espelha `dfe_service_nsu_control` (CT-e/MDF-e).
    ambiente: text('ambiente').notNull().default('producao'),
    ultNsu: text('ult_nsu').notNull().default('000000000000000'),
    maxNsu: text('max_nsu').notNull().default('000000000000000'),
    lastSyncAt: text('last_sync_at'),
    lastError: text('last_error'),
    status: text('status').notNull().default('idle'),
    backoffUntil: text('backoff_until'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.companyId, table.cnpj, table.ambiente] }),
    index('dfe_nsu_control_company_idx').on(table.companyId),
  ],
)

/**
 * Controle de NSU dos serviços de distribuição CT-e/MDF-e (Ambientes Nacionais
 * próprios, com sequência independente da NF-e). A tabela da NF-e
 * (`dfe_nsu_control`) permanece intocada — migração aditiva v33.
 */
export const dfeServiceNsuControl = sqliteTable(
  'dfe_service_nsu_control',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj').notNull(),
    service: text('service').notNull().default('cte'),
    ambiente: text('ambiente').notNull().default('producao'),
    ultNsu: text('ult_nsu').notNull().default('000000000000000'),
    maxNsu: text('max_nsu').notNull().default('000000000000000'),
    lastSyncAt: text('last_sync_at'),
    lastError: text('last_error'),
    status: text('status').notNull().default('idle'),
    backoffUntil: text('backoff_until'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.companyId, table.cnpj, table.service, table.ambiente] }),
    index('dfe_service_nsu_control_company_idx').on(table.companyId),
  ],
)

/**
 * Cobertura fiscal de notas EMITIDAS (SAÍDA) por empresa × CNPJ × competência
 * (migração v38). Uma linha por mês: o worker autônomo de portal decide
 * solicitar/baixar/corrigir a partir deste estado — nunca de memória volátil.
 */
export const dfeSaidaCoverage = sqliteTable(
  'dfe_saida_coverage',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj').notNull(),
    competencia: text('competencia').notNull(),
    status: text('status').notNull().default('pendente'),
    requestedAt: text('requested_at'),
    downloadedAt: text('downloaded_at'),
    attempts: integer('attempts').notNull().default(0),
    nextRetryAt: text('next_retry_at'),
    lastError: text('last_error'),
    lastStep: text('last_step'),
    lastOutcome: text('last_outcome'),
    docsCount: integer('docs_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.companyId, table.cnpj, table.competencia] }),
    index('dfe_saida_coverage_status_idx').on(table.status),
    index('dfe_saida_coverage_company_idx').on(table.companyId),
  ],
)

export const dfeDocuments = sqliteTable(
  'dfe_documents',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    chaveAcesso: text('chave_acesso').notNull(),
    modelo: text('modelo').notNull(),
    tipo: text('tipo').notNull(),
    nsu: text('nsu'),
    status: text('status').notNull().default('RESUMO'),
    emitenteCnpj: text('emitente_cnpj'),
    emitenteNome: text('emitente_nome'),
    destinatarioCnpj: text('destinatario_cnpj'),
    destinatarioNome: text('destinatario_nome'),
    tomadorCnpj: text('tomador_cnpj'),
    tomadorNome: text('tomador_nome'),
    cfop: text('cfop'),
    numero: text('numero'),
    serie: text('serie'),
    // Polos extras do CT-e (57/67) — NULL na NF-e/MDF-e.
    pdfStatus: text('pdf_status').notNull().default('desconhecido'),
    parserVersion: text('parser_version'),
    xmlVerifiedAt: text('xml_verified_at'),
    valorCentavos: integer('valor_centavos'),
    searchBlob: text('search_blob'),
    sortTs: integer('sort_ts'),
    emissionYmd: text('emission_ymd'),
    remetenteCnpj: text('remetente_cnpj'),
    remetenteNome: text('remetente_nome'),
    expedidorCnpj: text('expedidor_cnpj'),
    expedidorNome: text('expedidor_nome'),
    recebedorCnpj: text('recebedor_cnpj'),
    recebedorNome: text('recebedor_nome'),
    // CNPJ consultado na distribuição que trouxe o documento (proveniência;
    // protege o MDF-e recebido como autXML da reconciliação de propriedade).
    consultaCnpj: text('consulta_cnpj'),
    valorTotal: text('valor_total'),
    dataEmissao: text('data_emissao'),
    xmlPath: text('xml_path'),
    xmlHash: text('xml_hash'),
    rawResumoJson: text('raw_resumo_json'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('dfe_documents_company_chave_unique').on(table.companyId, table.chaveAcesso),
    index('dfe_documents_company_modelo_idx').on(table.companyId, table.modelo),
    index('dfe_documents_status_idx').on(table.status),
    index('dfe_documents_data_emissao_idx').on(table.dataEmissao),
    index('dfe_documents_emitente_cnpj_idx').on(table.emitenteCnpj),
    index('dfe_documents_destinatario_cnpj_idx').on(table.destinatarioCnpj),
  ],
)

export const dfeEvents = sqliteTable(
  'dfe_events',
  {
    id: text('id').primaryKey(),
    dfeDocumentId: text('dfe_document_id').references(() => dfeDocuments.id, {
      onDelete: 'set null',
    }),
    chaveAcesso: text('chave_acesso').notNull(),
    tpEvento: text('tp_evento').notNull(),
    descricaoEvento: text('descricao_evento'),
    nsu: text('nsu'),
    xmlPath: text('xml_path'),
    dataEvento: text('data_evento'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('dfe_events_chave_idx').on(table.chaveAcesso),
    index('dfe_events_doc_idx').on(table.dfeDocumentId),
  ],
)

export const dfeSyncLogs = sqliteTable(
  'dfe_sync_logs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    service: text('service').notNull().default('nfe'),
    ultNsuInicio: text('ult_nsu_inicio'),
    ultNsuFim: text('ult_nsu_fim'),
    qtdDocumentos: integer('qtd_documentos').notNull().default(0),
    qtdEventos: integer('qtd_eventos').notNull().default(0),
    recebidos: integer('recebidos').notNull().default(0),
    docsNovos: integer('docs_novos').notNull().default(0),
    docsUpgrade: integer('docs_upgrade').notNull().default(0),
    duplicados: integer('duplicados').notNull().default(0),
    quarentena: integer('quarentena').notNull().default(0),
    cstat: text('cstat'),
    erro: text('erro'),
    duracaoMs: integer('duracao_ms'),
    // Trilha de coleta por ambiente/CNPJ consultado (v36, append-only):
    // quantos documentos entraram/saíram na distribuição e quem originou a rodada.
    ambiente: text('ambiente'),
    cnpjConsulta: text('cnpj_consulta'),
    qtdEntradas: integer('qtd_entradas').notNull().default(0),
    qtdSaidas: integer('qtd_saidas').notNull().default(0),
    origem: text('origem'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('dfe_sync_logs_company_idx').on(table.companyId),
    index('dfe_sync_logs_company_cnpj_ambiente_idx').on(
      table.companyId,
      table.cnpjConsulta,
      table.ambiente,
    ),
  ],
)

/**
 * Inbox durável da distribuição DF-e (migração v34): cada `docZip` recebido é
 * gravado cru e registrado antes de avançar o cursor NSU, tornando a ingestão
 * resumível e o documento recuperável mesmo quando o parser/classificador
 * falha (quarentena).
 */
export const dfeInboxItems = sqliteTable(
  'dfe_inbox_items',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpjConsulta: text('cnpj_consulta').notNull(),
    service: text('service').notNull().default('nfe'),
    ambiente: text('ambiente').notNull().default('producao'),
    nsu: text('nsu'),
    schemaName: text('schema_name'),
    xmlHash: text('xml_hash').notNull(),
    xmlPath: text('xml_path').notNull(),
    status: text('status').notNull().default('received'),
    reasonCode: text('reason_code'),
    reasonMessage: text('reason_message'),
    parserVersion: text('parser_version').notNull().default('2'),
    attemptCount: integer('attempt_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    appliedAt: text('applied_at'),
  },
  (table) => [
    index('dfe_inbox_status_idx').on(table.status, table.createdAt),
    index('dfe_inbox_company_status_idx').on(table.companyId, table.status),
  ],
)

export const dfeQuarantine = sqliteTable(
  'dfe_quarantine',
  {
    id: text('id').primaryKey(),
    inboxItemId: text('inbox_item_id')
      .notNull()
      .unique()
      .references(() => dfeInboxItems.id, { onDelete: 'cascade' }),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpjConsulta: text('cnpj_consulta').notNull(),
    service: text('service').notNull().default('nfe'),
    ambiente: text('ambiente').notNull().default('producao'),
    nsu: text('nsu'),
    chaveAcesso: text('chave_acesso'),
    reasonCode: text('reason_code').notNull(),
    reasonMessage: text('reason_message'),
    schemaName: text('schema_name'),
    xmlHash: text('xml_hash').notNull(),
    xmlPath: text('xml_path').notNull(),
    parserVersion: text('parser_version').notNull().default('2'),
    status: text('status').notNull().default('open'),
    attemptCount: integer('attempt_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    resolvedAt: text('resolved_at'),
  },
  (table) => [
    index('dfe_quarantine_status_idx').on(table.status, table.createdAt),
    index('dfe_quarantine_company_idx').on(table.companyId, table.status),
  ],
)

export const dfeJobs = sqliteTable(
  'dfe_jobs',
  {
    id: text('id').primaryKey(),
    jobType: text('job_type').notNull(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj'),
    service: text('service').notNull().default('nfe'),
    ambiente: text('ambiente').notNull().default('producao'),
    chaveAcesso: text('chave_acesso'),
    dfeDocumentId: text('dfe_document_id').references(() => dfeDocuments.id, {
      onDelete: 'set null',
    }),
    dedupeKey: text('dedupe_key').notNull().unique(),
    priority: integer('priority').notNull().default(100),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextRunAt: text('next_run_at').notNull(),
    leaseExpiresAt: text('lease_expires_at'),
    claimedBy: text('claimed_by'),
    lastErrorCode: text('last_error_code'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [
    index('dfe_jobs_due_idx').on(table.status, table.nextRunAt, table.priority),
    index('dfe_jobs_company_idx').on(table.companyId, table.jobType, table.status),
  ],
)

export const nfseTaxSettings = sqliteTable(
  'nfse_tax_settings',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .unique()
      .references(() => clients.id, { onDelete: 'cascade' }),
    regimeTributario: text('regime_tributario').notNull().default('simples_nacional'),
    issAliquota: text('iss_aliquota'),
    simplesAnexo: text('simples_anexo'),
    simplesFaixa: text('simples_faixa'),
    simplesAliquota: text('simples_aliquota'),
    simplesParcelaDeducao: text('simples_parcela_deducao'),
    simplesFatorR: text('simples_fator_r'),
    /** Sistemática IBS/CBS do Simples (v25): simples_das | regime_regular | hibrido | imune_isenta. */
    simplesSistematica: text('simples_sistematica'),
    ibsAliquota: text('ibs_aliquota'),
    cbsAliquota: text('cbs_aliquota'),
    /** Retenções padrão (% — aplicadas sobre o bruto na emissão). */
    pisAliquota: text('pis_aliquota'),
    cofinsAliquota: text('cofins_aliquota'),
    csllAliquota: text('csll_aliquota'),
    irrfAliquota: text('irrf_aliquota'),
    inssAliquota: text('inss_aliquota'),
    issRetidoPadrao: text('iss_retido_padrao'),
    /** Dados do PRESTADOR (empresa emissora) — obrigatórios para DPS real. */
    prestadorCMun: text('prestador_c_mun'),
    prestadorUf: text('prestador_uf'),
    prestadorInscricaoMunicipal: text('prestador_inscricao_municipal'),
    prestadorLogradouro: text('prestador_logradouro'),
    prestadorNumero: text('prestador_numero'),
    prestadorComplemento: text('prestador_complemento'),
    prestadorBairro: text('prestador_bairro'),
    prestadorCep: text('prestador_cep'),
    prestadorMunicipio: text('prestador_municipio'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('nfse_tax_settings_client_idx').on(table.clientId)],
)

export const nfseHomologacaoChecklist = sqliteTable(
  'nfse_homologacao_checklist',
  {
    id: text('id').primaryKey(),
    scope: text('scope').notNull().default('global'),
    clientId: text('client_id').references(() => clients.id, { onDelete: 'cascade' }),
    itemKey: text('item_key').notNull(),
    category: text('category').notNull(),
    title: text('title').notNull(),
    status: text('status').notNull().default('pendente'),
    responsible: text('responsible'),
    evidenceNote: text('evidence_note'),
    evidenceRef: text('evidence_ref'),
    checkedAt: text('checked_at'),
    updatedBy: text('updated_by'),
    metadataJson: text('metadata_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('nfse_homologacao_checklist_scope_idx').on(table.scope, table.clientId)],
)

export const nfseMunicipalParams = sqliteTable(
  'nfse_municipal_params',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cMun: text('c_mun').notNull(),
    uf: text('uf'),
    municipio: text('municipio'),
    source: text('source').notNull().default('manual'),
    status: text('status').notNull().default('pendente'),
    payloadJson: text('payload_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    fetchedAt: text('fetched_at'),
    validFrom: text('valid_from'),
    validTo: text('valid_to'),
    notes: text('notes'),
    updatedBy: text('updated_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('nfse_municipal_params_client_idx').on(table.clientId)],
)

export type ClientObligationRow = typeof clientObligations.$inferSelect
export type ObligationDeliveryRow = typeof obligationDeliveries.$inferSelect
export type NotificationRow = typeof notifications.$inferSelect
export type ExtraHolidayRow = typeof extraHolidays.$inferSelect
export type AuditEventRow = typeof auditEvents.$inferSelect
export type AuditEventMetaRow = typeof auditEventMeta.$inferSelect
export type AuditChainRow = typeof auditChain.$inferSelect
export type DocumentTemplateRow = typeof documentTemplates.$inferSelect
export type DocumentTemplateClientRow = typeof documentTemplateClients.$inferSelect
export type DocumentJobRow = typeof documentJobs.$inferSelect
export type DocumentFileRow = typeof documentFiles.$inferSelect
export type ProtocolRecordRow = typeof protocolRecords.$inferSelect
export type DocumentMandateRow = typeof documentMandates.$inferSelect
export type DocumentAutoProtocolRow = typeof documentAutoProtocol.$inferSelect
export type SettingRow = typeof settings.$inferSelect
export type NewAuditEventMetaRow = typeof auditEventMeta.$inferInsert
export type NewAuditChainRow = typeof auditChain.$inferInsert
export type NewDocumentTemplateRow = typeof documentTemplates.$inferInsert
export type NewDocumentTemplateClientRow = typeof documentTemplateClients.$inferInsert
export type NewDocumentJobRow = typeof documentJobs.$inferInsert
export type NewDocumentFileRow = typeof documentFiles.$inferInsert
export type NewDocumentMandateRow = typeof documentMandates.$inferInsert
export type NewDocumentAutoProtocolRow = typeof documentAutoProtocol.$inferInsert
export type NewClientRow = typeof clients.$inferInsert
export type NewCertificateRow = typeof certificates.$inferInsert
export type NewCredentialRow = typeof credentials.$inferInsert
export type NewServiceRow = typeof services.$inferInsert
export type NewRecipeRow = typeof recipes.$inferInsert
export type NewSessionRow = typeof sessions.$inferInsert
export type NewDepartmentRow = typeof departments.$inferInsert
export type NewObligationRow = typeof obligations.$inferInsert
export type NewObligationGroupRow = typeof obligationGroups.$inferInsert
export type NewClientObligationRow = typeof clientObligations.$inferInsert
export type NewObligationDeliveryRow = typeof obligationDeliveries.$inferInsert
export type NewNotificationRow = typeof notifications.$inferInsert
export type NewExtraHolidayRow = typeof extraHolidays.$inferInsert
export type NewAuditEventRow = typeof auditEvents.$inferInsert
export type SessionStatusDb = Extract<SessionStatus, string>

export type NfseTomadorRow = typeof nfseTomadores.$inferSelect
export type NfseServiceProfileRow = typeof nfseServiceProfiles.$inferSelect
export type NfseServiceProfileVersionRow = typeof nfseServiceProfileVersions.$inferSelect
export type NfseDpsSequenceRow = typeof nfseDpsSequences.$inferSelect
export type NfseCertificateLeaseRow = typeof nfseCertificateLeases.$inferSelect
export type NfseJobRow = typeof nfseJobs.$inferSelect
export type NfseNoteRow = typeof nfseNotes.$inferSelect
export type NfseNoteEventRow = typeof nfseNoteEvents.$inferSelect
export type NfseNoteDocumentRow = typeof nfseNoteDocuments.$inferSelect
export type NfseExportBatchRow = typeof nfseExportBatches.$inferSelect
export type NfseTaxSettingsRow = typeof nfseTaxSettings.$inferSelect
export type NewNfseTaxSettingsRow = typeof nfseTaxSettings.$inferInsert
export type NfseCollectedNoteRow = typeof nfseCollectedNotes.$inferSelect
export type NewNfseCollectedNoteRow = typeof nfseCollectedNotes.$inferInsert

export type DfeNsuControlRow = typeof dfeNsuControl.$inferSelect
export type NewDfeNsuControlRow = typeof dfeNsuControl.$inferInsert
export type DfeServiceNsuControlRow = typeof dfeServiceNsuControl.$inferSelect
export type NewDfeServiceNsuControlRow = typeof dfeServiceNsuControl.$inferInsert

export type NfseNsuControlRow = typeof nfseNsuControl.$inferSelect
export type NewNfseNsuControlRow = typeof nfseNsuControl.$inferInsert
export type DfeDocumentRow = typeof dfeDocuments.$inferSelect
export type NewDfeDocumentRow = typeof dfeDocuments.$inferInsert
export type DfeEventRow = typeof dfeEvents.$inferSelect
export type NewDfeEventRow = typeof dfeEvents.$inferInsert
export type DfeSyncLogRow = typeof dfeSyncLogs.$inferSelect
export type NewDfeSyncLogRow = typeof dfeSyncLogs.$inferInsert
export type DfeInboxItemRow = typeof dfeInboxItems.$inferSelect
export type NewDfeInboxItemRow = typeof dfeInboxItems.$inferInsert
export type DfeQuarantineRow = typeof dfeQuarantine.$inferSelect
export type NewDfeQuarantineRow = typeof dfeQuarantine.$inferInsert
export type DfeSaidaCoverageRow = typeof dfeSaidaCoverage.$inferSelect
export type NewDfeSaidaCoverageRow = typeof dfeSaidaCoverage.$inferInsert
export type DfeJobRow = typeof dfeJobs.$inferSelect
export type NewDfeJobRow = typeof dfeJobs.$inferInsert
