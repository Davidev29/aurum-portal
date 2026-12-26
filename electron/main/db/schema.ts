import { sql } from 'drizzle-orm'
import {
  index,
  integer,
  real,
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
import type { RecognitionEvidence } from '../../../shared/recognition-evidence'
import type { RevenueSource } from '../../../shared/revenue-collection'
import type { RevenueMonth } from '../../../shared/revenue-declaration'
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
    /** UF do endereço (ex.: CE). Decide quais portais estaduais a coleta usa. */
    uf: text('uf'),
    /** Endereço completo (Brasil API ou manual). CEP só com dígitos. */
    cep: text('cep'),
    logradouro: text('logradouro'),
    numero: text('numero'),
    complemento: text('complemento'),
    bairro: text('bairro'),
    municipio: text('municipio'),
    codigoMunicipioIbge: text('codigo_municipio_ibge'),
    notes: text('notes'),
    honorariosCents: integer('honorarios_cents'),
    tags: text('tags_json', { mode: 'json' }).$type<string[]>().notNull(),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    consentAt: text('consent_at'),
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
    /** Envia aviso por e-mail ao cliente quando a guia é protocolada. */
    sendToClient: integer('send_to_client', { mode: 'boolean' }).notNull().default(false),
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
    /** Coleta de faturamento ligada para documentos deste molde. */
    revenueCollectionEnabled: integer('revenue_collection_enabled', { mode: 'boolean' })
      .notNull()
      .default(false),
    /** Fontes aceitas: `pgdas`, `ecf`, `outros` (JSON). */
    revenueCollectionSources: text('revenue_collection_sources_json', { mode: 'json' }).$type<
      RevenueSource[]
    >(),
    /** Rótulo livre da fonte (ex.: "PGDAS-D"); vazio usa o nome do molde. */
    revenueSourceLabel: text('revenue_source_label'),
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
    /** Inteiro 0..100 — métrica de leitura; NÃO é o portão de protocolo. */
    confidence: integer('confidence'),
    /** Vetor de evidência do reconhecimento (provas, nível, motivos). */
    evidenceJson: text('evidence_json', { mode: 'json' }).$type<RecognitionEvidence | null>(),
    /** `present` = evidência gravada; `legacy` = anterior ao contrato; `missing` = deveria e não há. */
    evidenceStatus: text('evidence_status', { enum: ['present', 'legacy', 'missing'] }),
    /** Versão do motor que produziu a evidência (`legacy` para o passado). */
    engineVersion: text('engine_version'),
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
    /** Código público imutável de rastreio: AUR-XXXXXX-000. */
    traceCode: text('trace_code'),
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

/** Contador global da sequência do código de rastreio (sempre 1 linha). */
export const protocolTraceSequence = sqliteTable('protocol_trace_sequence', {
  id: integer('id').primaryKey(),
  value: integer('value').notNull().default(0),
})

/**
 * Fila de auditoria dos aceitos: uma linha por documento sorteado no evento de
 * protocolo. Guarda a taxa usada (sem ela não há peso para estimar precisão).
 */
export const protocolAudits = sqliteTable(
  'protocol_audits',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .unique()
      .references(() => documentFiles.id, { onDelete: 'cascade' }),
    traceCode: text('trace_code'),
    engineVersion: text('engine_version'),
    /** Taxa vigente no sorteio (0..1). */
    sampleRate: real('sample_rate').notNull(),
    /** Hash determinístico que gerou a inclusão. */
    sampleHash: text('sample_hash').notNull(),
    status: text('status', {
      enum: ['pending', 'accepted', 'corrected', 'rejected', 'skipped'],
    })
      .notNull()
      .default('pending'),
    reviewerId: text('reviewer_id'),
    reviewedAt: text('reviewed_at'),
    notes: text('notes'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('protocol_audits_status_idx').on(table.status, table.createdAt)],
)

/**
 * Telemetria do motor lexical: uma linha por execução em `shadow`/`advisory`.
 * Guarda só IDs de molde, escores e nomes de âncora que casaram — nunca texto
 * do documento. É o que permite comparar sugestão × decisão depois.
 */
export const recognitionRuns = sqliteTable(
  'recognition_runs',
  {
    id: text('id').primaryKey(),
    mode: text('mode', { enum: ['shadow', 'advisory'] }).notNull(),
    stagingPath: text('staging_path').notNull(),
    suggestedJson: text('suggested_json', { mode: 'json' }).$type<
      Array<{ templateId: string; score: number; matched: string[] }>
    >(),
    tookMs: integer('took_ms').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('recognition_runs_created_idx').on(table.createdAt)],
)

/**
 * Ground truth das decisões humanas sobre o reconhecimento. Nunca guarda o
 * corpo do documento: chave de layout, IDs, decisão e snapshot da evidência.
 */
export const recognitionLabels = sqliteTable(
  'recognition_labels',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => documentFiles.id, { onDelete: 'cascade' }),
    layoutSignature: text('layout_signature'),
    clientId: text('client_id'),
    obligationId: text('obligation_id'),
    /** Inteiro AAAAMM para indexar/ordenar, nunca string. */
    competence: integer('competence'),
    templateId: text('template_id'),
    predictedJson: text('predicted_json', { mode: 'json' }).$type<unknown>(),
    decision: text('decision', { enum: ['accepted', 'corrected', 'rejected'] }).notNull(),
    acceptedFieldsJson: text('accepted_fields_json', { mode: 'json' }).$type<string[]>(),
    correctedFieldsJson: text('corrected_fields_json', { mode: 'json' }).$type<string[]>(),
    reasonsJson: text('reasons_json', { mode: 'json' }).$type<string[]>(),
    /** Rótulos das âncoras do layout (nunca valores lidos). */
    anchorNamesJson: text('anchor_names_json', { mode: 'json' }).$type<string[]>(),
    actorId: text('actor_id'),
    evidenceSnapshotJson: text('evidence_snapshot_json', { mode: 'json' }).$type<unknown>(),
    /** 1 quando a linha veio da amostragem de auditoria dos aceitos. */
    sampled: integer('sampled', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('recognition_labels_decision_idx').on(table.decision, table.createdAt),
    index('recognition_labels_layout_idx').on(
      table.layoutSignature,
      table.clientId,
      table.competence,
    ),
  ],
)

/**
 * Histórico de receitas por cliente/competência/fonte. Retificação atualiza a
 * linha guardando valor anterior e diferença; nunca apaga o passado.
 */
export const clientRevenueHistory = sqliteTable(
  'client_revenue_history',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    obligationId: text('obligation_id').references(() => obligations.id, {
      onDelete: 'set null',
    }),
    competence: text('competence').notNull(),
    source: text('source', { enum: ['pgdas', 'ecf', 'outros'] }).notNull(),
    /** Rótulo livre informado pelo molde (ex.: "PGDAS-D"); bucket fica em `source`. */
    sourceLabel: text('source_label'),
    valueCentavos: integer('value_centavos').notNull(),
    previousValueCentavos: integer('previous_value_centavos'),
    deltaCentavos: integer('delta_centavos').notNull().default(0),
    documentFileId: text('document_file_id').references(() => documentFiles.id, {
      onDelete: 'set null',
    }),
    documentSha256: text('document_sha256'),
    retificadora: integer('retificadora', { mode: 'boolean' }).notNull().default(false),
    declaredAt: text('declared_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('client_revenue_history_unique').on(table.clientId, table.competence, table.source),
    index('client_revenue_history_client_idx').on(table.clientId, table.competence),
  ],
)

/** Idempotência: um mesmo documento (sha + fonte) aplica meses uma única vez. */
export const clientRevenueImports = sqliteTable(
  'client_revenue_imports',
  {
    id: text('id').primaryKey(),
    documentFileId: text('document_file_id').references(() => documentFiles.id, {
      onDelete: 'set null',
    }),
    documentSha256: text('document_sha256').notNull(),
    source: text('source').notNull(),
    sourceLabel: text('source_label'),
    monthsJson: text('months_json', { mode: 'json' }).$type<RevenueMonth[]>().notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('client_revenue_imports_unique').on(table.documentSha256, table.source)],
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

// ---------------------------------------------------------------------------
// Módulo de E-mail (peer da comunicação) - Migration 45.
// ---------------------------------------------------------------------------

export const emailAccounts = sqliteTable(
  'email_accounts',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
    provider: text('provider', {
      enum: ['zoho', 'google', 'microsoft', 'outlook', 'generic'],
    }).notNull(),
    emailAddress: text('email_address').notNull(),
    displayName: text('display_name'),
    authKind: text('auth_kind', { enum: ['password', 'app_password', 'oauth2'] }).notNull(),
    transport: text('transport', { enum: ['smtp_imap', 'microsoft_graph'] })
      .notNull()
      .default('smtp_imap'),
    smtpHost: text('smtp_host'),
    smtpPort: integer('smtp_port'),
    smtpSecure: integer('smtp_secure', { mode: 'boolean' }),
    imapHost: text('imap_host'),
    imapPort: integer('imap_port'),
    imapSecure: integer('imap_secure', { mode: 'boolean' }),
    oauthTenant: text('oauth_tenant'),
    oauthIssuer: text('oauth_issuer'),
    region: text('region'),
    oauthGrantedScopes: text('oauth_granted_scopes'),
    // Recebimento ligado por padrão; desligado = conta "somente envio" (o
    // provedor não oferece IMAP ou o usuário não quer sincronizar a caixa).
    receiveEnabled: integer('receive_enabled', { mode: 'boolean' }).notNull().default(true),
    presetVersion: integer('preset_version').notNull().default(1),
    status: text('status', {
      enum: ['disconnected', 'connected', 'auth_error', 'offline', 'disabled'],
    })
      .notNull()
      .default('disconnected'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    lastSyncAt: text('last_sync_at'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('email_accounts_address_unique').on(table.emailAddress),
    // Espelho do índice parcial da Migration 45 (1 conta padrão).
    uniqueIndex('email_accounts_one_default').on(table.isDefault),
  ],
)

export const emailCredentials = sqliteTable(
  'email_credentials',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => emailAccounts.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['password', 'access_token', 'refresh_token'] }).notNull(),
    secretEnc: text('secret_enc').notNull(),
    vaultRef: text('vault_ref').notNull(),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.kind] })],
)

export const emailFolders = sqliteTable(
  'email_folders',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => emailAccounts.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    delimiter: text('delimiter'),
    specialUse: text('special_use'),
    uidValidity: integer('uid_validity'),
    isSelectable: integer('is_selectable', { mode: 'boolean' }).notNull().default(true),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.name] })],
)

export const emailSyncState = sqliteTable(
  'email_sync_state',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => emailAccounts.id, { onDelete: 'cascade' }),
    folder: text('folder').notNull().default('INBOX'),
    uidValidity: integer('uid_validity'),
    uidNext: integer('uid_next'),
    modseq: integer('modseq'),
    deltaLink: text('delta_link'),
    deltaExpiresAt: text('delta_expires_at'),
    graphFolderId: text('graph_folder_id'),
    lastSyncAt: text('last_sync_at'),
    lastError: text('last_error'),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.folder] })],
)

export const emailMessages = sqliteTable(
  'email_messages',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => emailAccounts.id, { onDelete: 'cascade' }),
    direction: text('direction', { enum: ['in', 'out'] }).notNull(),
    messageId: text('message_id'),
    providerRef: text('provider_ref'),
    inReplyTo: text('in_reply_to'),
    referencesJson: text('references_json'),
    threadId: text('thread_id'),
    fromJson: text('from_json').notNull(),
    toJson: text('to_json').notNull(),
    ccJson: text('cc_json'),
    bccJson: text('bcc_json'),
    subject: text('subject'),
    sentAt: text('sent_at'),
    snippet: text('snippet'),
    sizeBytes: integer('size_bytes'),
    bodyTextEnc: text('body_text_enc'),
    bodyHtmlEnc: text('body_html_enc'),
    hasAttachments: integer('has_attachments', { mode: 'boolean' }).notNull().default(false),
    folder: text('folder').notNull().default('INBOX'),
    uid: integer('uid'),
    seen: integer('seen', { mode: 'boolean' }).notNull().default(false),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    isDsn: integer('is_dsn', { mode: 'boolean' }).notNull().default(false),
    authResultsJson: text('auth_results_json'),
    clientId: text('client_id').references(() => clients.id, { onDelete: 'set null' }),
    deliveryId: text('delivery_id').references(() => obligationDeliveries.id, {
      onDelete: 'set null',
    }),
    parsedIntent: text('parsed_intent', { enum: ['yes', 'no', 'opt_out', 'ambiguous'] }),
    reviewedIntent: text('reviewed_intent', { enum: ['yes', 'no', 'opt_out', 'ambiguous'] }),
    reviewedBy: text('reviewed_by'),
    reviewedAt: text('reviewed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('email_messages_message_id').on(table.accountId, table.messageId),
    uniqueIndex('email_messages_folder_uid').on(table.accountId, table.folder, table.uid),
    index('email_messages_inbox_idx').on(table.accountId, table.folder, table.sentAt),
    index('email_messages_thread_idx').on(table.accountId, table.threadId, table.sentAt),
    index('email_messages_client_idx').on(table.clientId, table.sentAt),
  ],
)

export const emailAttachments = sqliteTable(
  'email_attachments',
  {
    id: text('id').primaryKey(),
    emailId: text('email_id')
      .notNull()
      .references(() => emailMessages.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    contentId: text('content_id'),
    storagePath: text('storage_path'),
    scanStatus: text('scan_status', { enum: ['pending', 'clean', 'blocked'] })
      .notNull()
      .default('pending'),
    blockedReason: text('blocked_reason'),
  },
  (table) => [index('email_attachments_email_idx').on(table.emailId)],
)

export const emailDrafts = sqliteTable(
  'email_drafts',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => emailAccounts.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull().default(1),
    toJson: text('to_json').notNull(),
    ccJson: text('cc_json'),
    bccJson: text('bcc_json'),
    subject: text('subject'),
    bodyTextEnc: text('body_text_enc'),
    bodyHtmlEnc: text('body_html_enc'),
    inReplyTo: text('in_reply_to'),
    referencesJson: text('references_json'),
    attachmentsJson: text('attachments_json'),
    sentMessageId: text('sent_message_id'),
    sentAt: text('sent_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('email_drafts_account_idx').on(table.accountId, table.updatedAt)],
)

export const emailOutbox = sqliteTable(
  'email_outbox',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').references(() => emailAccounts.id, { onDelete: 'set null' }),
    draftId: text('draft_id').references(() => emailDrafts.id, { onDelete: 'set null' }),
    clientId: text('client_id').references(() => clients.id, { onDelete: 'set null' }),
    deliveryId: text('delivery_id').references(() => obligationDeliveries.id, {
      onDelete: 'set null',
    }),
    documentFileId: text('document_file_id').references(() => documentFiles.id, {
      onDelete: 'set null',
    }),
    kind: text('kind', { enum: ['document_notice', 'broadcast', 'reply', 'test'] })
      .notNull()
      .default('document_notice'),
    toJson: text('to_json').notNull(),
    ccJson: text('cc_json'),
    bccJson: text('bcc_json'),
    subject: text('subject'),
    bodyEnc: text('body_enc').notNull(),
    attachmentName: text('attachment_name'),
    status: text('status', {
      enum: ['queued', 'sending', 'sent', 'failed', 'attention', 'cancelled'],
    })
      .notNull()
      .default('queued'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at'),
    undoUntil: text('undo_until'),
    lastErrorCode: text('last_error_code'),
    idempotencyKey: text('idempotency_key').notNull(),
    providerMessageId: text('provider_message_id'),
    sentAt: text('sent_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('email_outbox_idempotency_unique').on(table.idempotencyKey),
    index('email_outbox_status_idx').on(table.status, table.nextAttemptAt),
    index('email_outbox_client_idx').on(table.clientId, table.createdAt),
  ],
)

export const emailSignatures = sqliteTable('email_signatures', {
  id: text('id').primaryKey(),
  accountId: text('account_id').references(() => emailAccounts.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  body: text('body').notNull(),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const emailSyncRuns = sqliteTable(
  'email_sync_runs',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => emailAccounts.id, { onDelete: 'cascade' }),
    folder: text('folder'),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    fetched: integer('fetched').notNull().default(0),
    stored: integer('stored').notNull().default(0),
    errors: integer('errors').notNull().default(0),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    latencyMs: integer('latency_ms'),
  },
  (table) => [index('email_sync_runs_account_idx').on(table.accountId, table.startedAt)],
)

export const broadcasts = sqliteTable(
  'broadcasts',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    channel: text('channel', { enum: ['whatsapp', 'email', 'both'] }).notNull(),
    templateKey: text('template_key'),
    subject: text('subject'),
    body: text('body').notNull(),
    mediaId: text('media_id'),
    status: text('status', {
      enum: [
        'draft',
        'pending_approval',
        'scheduled',
        'running',
        'paused',
        'completed',
        'cancelled',
      ],
    })
      .notNull()
      .default('draft'),
    scheduledAt: text('scheduled_at'),
    approvedAt: text('approved_at'),
    approvedBy: text('approved_by'),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('broadcasts_status_idx').on(table.status, table.scheduledAt)],
)

export const broadcastRecipients = sqliteTable(
  'broadcast_recipients',
  {
    id: text('id').primaryKey(),
    broadcastId: text('broadcast_id')
      .notNull()
      .references(() => broadcasts.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    channelId: text('channel_id'),
    provider: text('provider', { enum: ['whatsapp', 'email'] }).notNull(),
    status: text('status', {
      enum: [
        'pending',
        'sending',
        'sent',
        'failed',
        'skipped_opted_out',
        'skipped_no_channel',
        'skipped_unverified',
      ],
    })
      .notNull()
      .default('pending'),
    messageId: text('message_id'),
    errorCode: text('error_code'),
    sentAt: text('sent_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('broadcast_recipients_broadcast_idx').on(table.broadcastId, table.status),
    uniqueIndex('broadcast_recipients_unique').on(
      table.broadcastId,
      table.clientId,
      table.provider,
    ),
  ],
)

export const communicationSchedules = sqliteTable(
  'communication_schedules',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    kind: text('kind', {
      enum: ['broadcast', 'delivery_notice', 'delivery_documents'],
    }).notNull(),
    payloadJson: text('payload_json').notNull(),
    recurrence: text('recurrence', { enum: ['once', 'daily', 'weekly', 'monthly'] }).notNull(),
    runAt: text('run_at').notNull(),
    timezone: text('timezone').notNull().default('America/Fortaleza'),
    weekdaysJson: text('weekdays_json'),
    dayOfMonth: integer('day_of_month'),
    nextRunAt: text('next_run_at'),
    lastRunAt: text('last_run_at'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('communication_schedules_next_idx').on(table.enabled, table.nextRunAt)],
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
  protocolTraceSequence,
  protocolAudits,
  recognitionRuns,
  recognitionLabels,
  clientRevenueHistory,
  clientRevenueImports,
  emailAccounts,
  emailCredentials,
  emailFolders,
  emailSyncState,
  emailMessages,
  emailAttachments,
  emailDrafts,
  emailOutbox,
  emailSignatures,
  emailSyncRuns,
  broadcasts,
  broadcastRecipients,
  communicationSchedules,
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
    /**
     * Tipo do documento arquivado: `nfse` (documento fiscal), `evento`
     * (cancelamento/substituição — nunca é nota), `outro` (DPS/resumo XML) ou
     * `indeterminado` (XML ilegível). NULL = linha legada ainda não classificada.
     */
    tipoDocumento: text('tipo_documento'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_collected_notes_client_chave_unique').on(table.clientId, table.chaveAcesso),
    index('nfse_collected_notes_client_idx').on(table.clientId),
    index('nfse_collected_notes_competencia_idx').on(table.competencia),
    index('nfse_collected_notes_tipo_idx').on(table.tipoDocumento),
  ],
)

/**
 * Eventos da NFS-e (cancelamento/substituição/manifestação) como documentos
 * próprios — nunca colidem com a nota em `nfse_collected_notes` e são
 * reaplicados à nota-pai quando ela chega/é atualizada (v48).
 */
export const nfseEvents = sqliteTable(
  'nfse_events',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** Chave NFS-e referenciada (50 posições alfanuméricas). */
    chaveNfse: text('chave_nfse').notNull(),
    /** Identidade idempotente: Id do evento (EVT...) ou chave+tipo+sequência. */
    dedupeKey: text('dedupe_key').notNull(),
    idEvento: text('id_evento'),
    tipoEvento: text('tipo_evento'),
    nSeqEvento: text('n_seq_evento'),
    descricao: text('descricao'),
    dataEvento: text('data_evento'),
    /** Situação comprovada pelo evento: cancelada/substituida; null = informativo. */
    efeito: text('efeito'),
    /** pendente (sem nota-pai) | aplicado | ignorado (sem efeito). */
    status: text('status').notNull().default('pendente'),
    nsu: text('nsu'),
    xmlRelativePath: text('xml_relative_path'),
    xmlSha256: text('xml_sha256'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('nfse_events_client_dedupe_unique').on(table.clientId, table.dedupeKey),
    index('nfse_events_client_chave_idx').on(table.clientId, table.chaveNfse),
    index('nfse_events_status_idx').on(table.status),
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
    /** Backoff até (ISO) após falha de coleta; null = sem bloqueio. */
    backoffUntil: text('backoff_until'),
    /** Falhas consecutivas (escala 1h→6h→24h); zera no sucesso. */
    errorCount: integer('error_count').notNull().default(0),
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
    /** Início da janela móvel de consultas (orçamento anti-656 por CNPJ). */
    janelaInicio: text('janela_inicio'),
    /** Consultas já feitas dentro da janela. */
    janelaCount: integer('janela_count').notNull().default(0),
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

/**
 * Fila durável de recuperação de NF-e por CHAVE DE ACESSO (migração v43).
 * Cada linha é um pedido do usuário (colagem/importação de chaves): o
 * orquestrador tenta a distribuição por chave (consChNFe) e, quando a SEFAZ
 * recusa por ser nota emitida (cStat 641), encaminha a competência da chave
 * para a cobertura do portal DT-e. Nunca é estado volátil.
 */
/**
 * Historico de execucoes da coleta de SAIDA (migracao v44). Uma linha por
 * tentativa/acao (solicitar/baixar/importar/captura/download) para rastreabilidade
 * completa na ferramenta. Append-only (nunca sobrescreve execucoes anteriores).
 */
export const dfeSaidaRuns = sqliteTable(
  'dfe_saida_runs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj'),
    competencia: text('competencia'),
    action: text('action').notNull(),
    origin: text('origin').notNull(),
    status: text('status').notNull(),
    reasonCode: text('reason_code'),
    detail: text('detail'),
    sessionId: text('session_id'),
    docsImported: integer('docs_imported').notNull().default(0),
    docsUpdated: integer('docs_updated').notNull().default(0),
    docsRejected: integer('docs_rejected').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('dfe_saida_runs_company_idx').on(table.companyId, table.createdAt),
    index('dfe_saida_runs_competencia_idx').on(table.companyId, table.competencia),
  ],
)

export const dfeChaveJobs = sqliteTable(
  'dfe_chave_jobs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj').notNull(),
    chaveAcesso: text('chave_acesso').notNull(),
    /** producao | homologacao (v71): a mesma chave pode existir nos dois. */
    ambiente: text('ambiente').notNull().default('producao'),
    /** pendente | consultando | baixado | evento | aguardando_ciencia | sem_acesso | nao_distribuivel | portal | bloqueado | nao_encontrado | requer_humano | erro | cancelado */
    status: text('status').notNull().default('pendente'),
    /** manual | lote | arquivo */
    origem: text('origem').notNull().default('manual'),
    attempts: integer('attempts').notNull().default(0),
    nextRetryAt: text('next_retry_at'),
    lastError: text('last_error'),
    cstat: text('cstat'),
    documentId: text('document_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('dfe_chave_jobs_company_chave_ambiente_unique').on(
      table.companyId,
      table.chaveAcesso,
      table.ambiente,
    ),
    index('dfe_chave_jobs_status_idx').on(table.status, table.nextRetryAt),
    index('dfe_chave_jobs_company_idx').on(table.companyId),
  ],
)

/**
 * Fila DEDICADA de download pelo portal da SEFAZ-CE (migração v46). Separada
 * de `dfe_chave_jobs` para não misturar a distribuição nacional com o portal:
 * o lease (locked_at/locked_until) garante um único download por chave e o
 * retry é agendado em next_retry_at. `source_ref` aponta para a origem
 * (pedido/lote do SIGA); `document_id` para o documento já importado.
 */
export const dfePortalJobs = sqliteTable(
  'dfe_portal_jobs',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj').notNull(),
    chaveAcesso: text('chave_acesso').notNull(),
    /** siga | siget | manual */
    origem: text('origem').notNull().default('siga'),
    /** pendente | baixando | importado | ja_arquivado | erro | requer-humano | cancelado */
    status: text('status').notNull().default('pendente'),
    attempts: integer('attempts').notNull().default(0),
    nextRetryAt: text('next_retry_at'),
    lastError: text('last_error'),
    httpStatus: integer('http_status'),
    documentId: text('document_id'),
    sourceRef: text('source_ref'),
    lockedAt: text('locked_at'),
    lockedUntil: text('locked_until'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('dfe_portal_jobs_company_chave_unique').on(table.companyId, table.chaveAcesso),
    index('dfe_portal_jobs_status_idx').on(table.status, table.nextRetryAt),
    index('dfe_portal_jobs_company_idx').on(table.companyId, table.status),
  ],
)

/**
 * Cursor da varredura do portal (SIGA) por empresa (migração v46): uma linha
 * por cliente com o último cursor lido, o resultado da última varredura e o
 * próximo horário permitido. `status`: aguardando | executando | erro.
 */
export const dfePortalScans = sqliteTable(
  'dfe_portal_scans',
  {
    companyId: text('company_id')
      .primaryKey()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj'),
    status: text('status').notNull().default('aguardando'),
    cursor: text('cursor'),
    lastScanAt: text('last_scan_at'),
    nextScanAt: text('next_scan_at'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('dfe_portal_scans_status_idx').on(table.status, table.nextScanAt)],
)

export const dfeSigaCompetencias = sqliteTable(
  'dfe_siga_competencias',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    cnpj: text('cnpj').notNull(),
    modelo: text('modelo').notNull(),
    competencia: text('competencia').notNull(),
    /** SAIDA (emitidas pela empresa) | ENTRADA (destinadas à empresa). */
    tipoOperacao: text('tipo_operacao').notNull().default('SAIDA'),
    status: text('status').notNull().default('pendente'),
    origem: text('origem').notNull().default('automatico'),
    attempts: integer('attempts').notNull().default(0),
    nextRetryAt: text('next_retry_at'),
    lastError: text('last_error'),
    chaves: integer('chaves').notNull().default(0),
    enfileiradas: integer('enfileiradas').notNull().default(0),
    documentadas: integer('documentadas').notNull().default(0),
    lockedAt: text('locked_at'),
    lockedUntil: text('locked_until'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('dfe_siga_competencias_unique').on(
      table.companyId,
      table.modelo,
      table.competencia,
      table.tipoOperacao,
    ),
    index('dfe_siga_competencias_status_idx').on(table.status, table.nextRetryAt),
    index('dfe_siga_competencias_company_idx').on(table.companyId, table.status),
  ],
)

/**
 * Agenda durável da verificação de status (consSitNFe) por empresa × chave ×
 * ambiente (v53). `situacao` é o veredito da última consulta; `proxima_consulta_at`
 * é a próxima janela (nula = terminal). O lease evita duas lanes na mesma chave.
 */
export const dfeStatusChecks = sqliteTable(
  'dfe_status_checks',
  {
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    chaveAcesso: text('chave_acesso').notNull(),
    ambiente: text('ambiente').notNull().default('producao'),
    modelo: text('modelo'),
    cnpjConsulta: text('cnpj_consulta'),
    /** pendente | consultando | autorizada | cancelada | denegada | inexistente | bloqueada | erro */
    situacao: text('situacao').notNull().default('pendente'),
    cstat: text('cstat'),
    xmotivo: text('xmotivo'),
    nprot: text('nprot'),
    dhRecbto: text('dh_recbto'),
    ultimaConsultaAt: text('ultima_consulta_at'),
    proximaConsultaAt: text('proxima_consulta_at'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    lockedAt: text('locked_at'),
    lockedUntil: text('locked_until'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.companyId, table.chaveAcesso, table.ambiente] }),
    index('dfe_status_checks_agenda_idx').on(table.situacao, table.proximaConsultaAt),
    index('dfe_status_checks_company_idx').on(table.companyId, table.proximaConsultaAt),
  ],
)

/**
 * Orçamento durável por serviço de portal (v54). Hoje só o Portal SVRS, cujo
 * limite é por IP: precisa sobreviver a reinício e ser compartilhado por todas
 * as empresas, diferente do orçamento por CNPJ (`dfe_nsu_control`).
 */
export const dfePortalConsumo = sqliteTable('dfe_portal_consumo', {
  servico: text('servico').primaryKey(),
  janelaInicio: text('janela_inicio'),
  janelaCount: integer('janela_count').notNull().default(0),
  bloqueadoAte: text('bloqueado_ate'),
  lastError: text('last_error'),
  updatedAt: text('updated_at').notNull(),
})

export const dfeDocuments = sqliteTable(
  'dfe_documents',
  {
    id: text('id').primaryKey(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    chaveAcesso: text('chave_acesso').notNull(),
    /** producao | homologacao (v71). */
    ambiente: text('ambiente').notNull().default('producao'),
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
    uniqueIndex('dfe_documents_company_chave_ambiente_unique').on(
      table.companyId,
      table.chaveAcesso,
      table.ambiente,
    ),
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
    /** Sequencial do evento para o mesmo tipo (dedupe). */
    nSeqEvento: text('n_seq_evento'),
    /** `pendente` (sem nota-pai) | `aplicado` | `ignorado` (sem efeito fiscal). */
    status: text('status').notNull().default('pendente'),
    /** Efeito comprovado pelo código: cancelado ou nulo (informativo). */
    efeito: text('efeito'),
    /** Identidade idempotente: chave|tipo|sequência (ou NSU/manual). */
    dedupeKey: text('dedupe_key'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at'),
  },
  (table) => [
    index('dfe_events_chave_idx').on(table.chaveAcesso),
    index('dfe_events_doc_idx').on(table.dfeDocumentId),
    index('dfe_events_dedupe_idx').on(table.dedupeKey),
    index('dfe_events_status_idx').on(table.status),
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
export type ProtocolTraceSequenceRow = typeof protocolTraceSequence.$inferSelect
export type ProtocolAuditRow = typeof protocolAudits.$inferSelect
export type RecognitionRunRow = typeof recognitionRuns.$inferSelect
export type RecognitionLabelRow = typeof recognitionLabels.$inferSelect
export type ClientRevenueHistoryRow = typeof clientRevenueHistory.$inferSelect
export type ClientRevenueImportRow = typeof clientRevenueImports.$inferSelect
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

export type NfseCollectedNoteRow = typeof nfseCollectedNotes.$inferSelect
export type NewNfseCollectedNoteRow = typeof nfseCollectedNotes.$inferInsert

export type DfeNsuControlRow = typeof dfeNsuControl.$inferSelect
export type NewDfeNsuControlRow = typeof dfeNsuControl.$inferInsert
export type DfeServiceNsuControlRow = typeof dfeServiceNsuControl.$inferSelect
export type NewDfeServiceNsuControlRow = typeof dfeServiceNsuControl.$inferInsert

export type NfseNsuControlRow = typeof nfseNsuControl.$inferSelect
export type NewNfseNsuControlRow = typeof nfseNsuControl.$inferInsert
export type NfseEventRow = typeof nfseEvents.$inferSelect
export type NewNfseEventRow = typeof nfseEvents.$inferInsert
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
export type DfeSaidaRunRow = typeof dfeSaidaRuns.$inferSelect
export type NewDfeSaidaRunRow = typeof dfeSaidaRuns.$inferInsert
export type NewDfeSaidaCoverageRow = typeof dfeSaidaCoverage.$inferInsert
export type DfeChaveJobRow = typeof dfeChaveJobs.$inferSelect
export type NewDfeChaveJobRow = typeof dfeChaveJobs.$inferInsert
export type DfePortalJobRow = typeof dfePortalJobs.$inferSelect
export type NewDfePortalJobRow = typeof dfePortalJobs.$inferInsert
export type DfePortalScanRow = typeof dfePortalScans.$inferSelect
export type NewDfePortalScanRow = typeof dfePortalScans.$inferInsert
export type DfeSigaCompetenciaRow = typeof dfeSigaCompetencias.$inferSelect
export type NewDfeSigaCompetenciaRow = typeof dfeSigaCompetencias.$inferInsert
export type DfeStatusCheckRow = typeof dfeStatusChecks.$inferSelect
export type NewDfeStatusCheckRow = typeof dfeStatusChecks.$inferInsert
export type DfeJobRow = typeof dfeJobs.$inferSelect
export type NewDfeJobRow = typeof dfeJobs.$inferInsert

// ---------------------------------------------------------------------------
// Orquestrador autônomo da coleta de saída (v56)
// ---------------------------------------------------------------------------

/**
 * Ledger único de agendamento da coleta de saída: um caso por identidade
 * fiscal (`chave` ou `competencia`). `proximoEm` é o único relógio da
 * autonomia; as filas existentes viram registros de tentativa subordinados.
 */
export const dfeColetaCasos = sqliteTable(
  'dfe_coleta_casos',
  {
    id: text('id').primaryKey(),
    tipo: text('tipo', { enum: ['chave', 'competencia'] }).notNull(),
    companyId: text('company_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    ambiente: text('ambiente').notNull().default('producao'),
    chaveAcesso: text('chave_acesso'),
    modelo: text('modelo'),
    competencia: text('competencia'),
    direcao: text('direcao'),
    /** Identidade estável e única (tipo + empresa + ambiente + fato). */
    identidade: text('identidade').notNull(),
    /** novo | em_coleta | ... | resolvido | fundido | cancelado */
    estado: text('estado').notNull().default('novo'),
    motivo: text('motivo'),
    proximoEm: text('proximo_em').notNull(),
    tentativas: integer('tentativas').notNull().default(0),
    leaseToken: integer('lease_token').notNull().default(0),
    lastEventId: integer('last_event_id'),
    versao: integer('versao').notNull().default(0),
    criadoEm: text('criado_em').notNull(),
    atualizadoEm: text('atualizado_em').notNull(),
  },
  (table) => [
    uniqueIndex('dfe_coleta_casos_identidade_unique').on(table.identidade),
    index('dfe_coleta_casos_agenda_idx').on(table.estado, table.proximoEm),
    index('dfe_coleta_casos_company_idx').on(table.companyId, table.estado),
  ],
)

/**
 * Trilha de evidência append-only e encadeada por hash. Imutável por trigger;
 * a âncora externa do topo da cadeia detecta remoção da última linha.
 */
export const dfeColetaEventos = sqliteTable(
  'dfe_coleta_eventos',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    casoId: text('caso_id').notNull(),
    eventoChave: text('evento_chave').notNull(),
    agente: text('agente').notNull(),
    agenteVersao: text('agente_versao').notNull(),
    acao: text('acao').notNull(),
    desfecho: text('desfecho').notNull(),
    classeErro: text('classe_erro'),
    detalhe: text('detalhe'),
    hashDocumento: text('hash_documento'),
    chaveAcesso: text('chave_acesso'),
    protocolo: text('protocolo'),
    correlationId: text('correlation_id'),
    sessionId: text('session_id'),
    ntpOffsetMs: integer('ntp_offset_ms'),
    ocorridoEm: text('ocorrido_em').notNull(),
    hashPrev: text('hash_prev').notNull(),
    hash: text('hash').notNull(),
  },
  (table) => [
    index('dfe_coleta_eventos_caso_idx').on(table.casoId, table.seq),
    index('dfe_coleta_eventos_ocorrido_idx').on(table.ocorridoEm),
  ],
)

/** Censo de erros: todo desfecho desconhecido vira fingerprint triável. */
export const dfeErroCenso = sqliteTable(
  'dfe_erro_censo',
  {
    fingerprint: text('fingerprint').primaryKey(),
    lane: text('lane'),
    endpoint: text('endpoint'),
    httpStatus: integer('http_status'),
    cstat: text('cstat'),
    classe: text('classe').notNull(),
    status: text('status').notNull().default('novo'),
    ocorrencias: integer('ocorrencias').notNull().default(1),
    primeiraEm: text('primeira_em').notNull(),
    ultimaEm: text('ultima_em').notNull(),
    exemplo: text('exemplo'),
    regraRef: text('regra_ref'),
    fixtureRef: text('fixture_ref'),
    atualizadoEm: text('atualizado_em').notNull(),
  },
  (table) => [index('dfe_erro_censo_status_idx').on(table.status, table.ultimaEm)],
)

/** Um contador por dimensão real de orçamento (CNPJ, IP, sessão, certificado). */
export const dfeOrcamentos = sqliteTable(
  'dfe_orcamentos',
  {
    dimensao: text('dimensao').notNull(),
    chave: text('chave').notNull(),
    janelaInicio: text('janela_inicio'),
    contagem: integer('contagem').notNull().default(0),
    limite: integer('limite').notNull(),
    bloqueadoAte: text('bloqueado_ate'),
    /** Último instante de bloqueio registrado (mesmo após expirar): escalonamento. */
    ultimoBloqueioAt: text('ultimo_bloqueio_ate'),
    /** Consecutivas de recusa do portal (escalonamento 1h→2h→4h→6h). */
    recusas: integer('recusas').notNull().default(0),
    atualizadoEm: text('atualizado_em').notNull(),
    /** Último motivo de bloqueio/erro observado (painel); não substitui bloqueio maior. */
    ultimoErro: text('ultimo_erro'),
  },
  (table) => [primaryKey({ columns: [table.dimensao, table.chave] })],
)

/** Lease durável com token de fencing monotônico por dimensão. */
export const dfeLeases = sqliteTable(
  'dfe_leases',
  {
    dimensao: text('dimensao').notNull(),
    chave: text('chave').notNull(),
    dono: text('dono').notNull(),
    token: integer('token').notNull().default(0),
    expiresEm: text('expires_em').notNull(),
    heartbeatEm: text('heartbeat_em').notNull(),
  },
  (table) => [primaryKey({ columns: [table.dimensao, table.chave] })],
)

/**
 * Estado durável da recuperação de sessão SIGA por empresa (camadas L1–L4):
 * sobrevive a reinício do app, guarda backoff, ciclos e época para não
 * martelar o portal nem perder o orçamento entre ticks.
 */
export const dfeSigaRecuperacao = sqliteTable('dfe_siga_recuperacao', {
  companyId: text('company_id').primaryKey().notNull(),
  fase: text('fase').notNull().default('sadio'),
  /** Classe estável da última falha (SESSAO, CERTIFICADO, CAPTCHA, THROTTLE, CONTRATO...). */
  classe: text('classe'),
  motivo: text('motivo'),
  ciclos: integer('ciclos').notNull().default(0),
  epoca: integer('epoca').notNull().default(0),
  proximaEm: text('proxima_em').notNull(),
  ultimoSucessoEm: text('ultimo_sucesso_em'),
  atualizadoEm: text('atualizado_em').notNull(),
})

/**
 * Histórico append-only por tentativa das filas fiscais (v68). Os contadores
 * `attempts` continuam nas filas; aqui fica a trilha de cada transição, imutável
 * por trigger (sem UPDATE/DELETE), para nunca perder o porquê de um estado.
 */
export const dfeFilaTentativas = sqliteTable(
  'dfe_fila_tentativas',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    /** chave | portal */
    fila: text('fila').notNull(),
    jobId: text('job_id').notNull(),
    companyId: text('company_id'),
    chaveAcesso: text('chave_acesso'),
    /** enfileirado | reaberto | reivindicado | liberado | recuperado | estacionado | migrado */
    evento: text('evento').notNull(),
    statusAnterior: text('status_anterior'),
    statusNovo: text('status_novo'),
    tentativa: integer('tentativa'),
    motivo: text('motivo'),
    em: text('em').notNull(),
  },
  (table) => [
    index('dfe_fila_tentativas_job_idx').on(table.fila, table.jobId, table.seq),
    index('dfe_fila_tentativas_em_idx').on(table.em),
  ],
)

export type DfeColetaCasoRow = typeof dfeColetaCasos.$inferSelect
export type NewDfeColetaCasoRow = typeof dfeColetaCasos.$inferInsert
export type DfeColetaEventoRow = typeof dfeColetaEventos.$inferSelect
export type NewDfeColetaEventoRow = typeof dfeColetaEventos.$inferInsert
export type DfeErroCensoRow = typeof dfeErroCenso.$inferSelect
export type NewDfeErroCensoRow = typeof dfeErroCenso.$inferInsert
export type DfeOrcamentoRow = typeof dfeOrcamentos.$inferSelect
export type NewDfeOrcamentoRow = typeof dfeOrcamentos.$inferInsert
export type DfeLeaseRow = typeof dfeLeases.$inferSelect
export type NewDfeLeaseRow = typeof dfeLeases.$inferInsert
export type DfeSigaRecuperacaoRow = typeof dfeSigaRecuperacao.$inferSelect
export type NewDfeSigaRecuperacaoRow = typeof dfeSigaRecuperacao.$inferInsert
export type DfeFilaTentativaRow = typeof dfeFilaTentativas.$inferSelect
export type NewDfeFilaTentativaRow = typeof dfeFilaTentativas.$inferInsert
