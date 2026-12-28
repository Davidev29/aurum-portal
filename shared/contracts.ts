import { z } from 'zod'
import {
  ANCHOR_CONFIDENCES,
  ANCHOR_STRATEGIES,
  DOCUMENT_ANCHOR_TYPES,
  FILES_ANCHOR_MIN_RATIO,
  FILES_MAX_PAGES,
  FILE_ATTENTION_REASONS,
  FILE_ERROR_CODES,
  FILE_JOB_KINDS,
  FILE_JOB_STATUSES,
  FILE_PROTOCOL_STATUSES,
  FILES_RETENTION_MAX_DAYS,
  MANDATE_ID_MAX,
  FILE_REVIEW_STATUSES,
  FILE_STATUSES,
  PROTOCOL_DECISIONS_INPUT,
  SERVICE_CATEGORIES,
} from './constants'
import { matchesDomainPattern } from './network'
import { PROTOCOL_TRACE_PATTERN } from './protocol-trace'
import { PROOF_IDS } from './recognition-evidence'
import { REVENUE_SOURCES } from './revenue-collection'
import { filesRootSchema, letterheadSettingsSchema, officeProfileSchema } from './settings'
import { recipeDefinitionSchema } from './recipe'
import { getDocumentType, isValidCNPJ, isValidCPF, isValidDocument } from './validation'
import type { PickedPdfFile, PdfPreviewData, SignPdfResult, TsaTestResult } from './signature'
import type {
  AnchorHit,
  AnchorSuggestion,
  AppInfo,
  AuditExportResult,
  AuditFilter,
  AuditPage,
  AppSettings,
  ApplyGroupInput,
  ApplyGroupResult,
  ArchivePreview,
  Certificate,
  CertificateDetails,
  CertificateFilter,
  CertificateTestResult,
  Client,
  ClientContact,
  ClientFilter,
  ClientNote,
  ClientPartner,
  ClientObligation,
  Credential,
  CredentialCreateInput,
  CredentialFilter,
  CredentialRevealResult,
  CredentialUpdateInput,
  CnpjLookupResult,
  Department,
  DocumentAnchor,
  DocumentAutoProtocol,
  DocumentMandate,
  DocumentPanelItem,
  DocumentTemplate,
  DocumentTemplateSourcePreview,
  StagedDocumentPreview,
  EmailAccount,
  EmailConnectionTestResult,
  EmailMessageDetail,
  EmailMessageSummary,
  EmailOutboxItem,
  EmailProviderPreset,
  EmailBroadcast,
  EmailBroadcastProgress,
  EmailSchedule,
  EmailSyncStatus,
  FileEntry,
  FilesProgressEvent,
  GeneratedArtifactFilter,
  GeneratedArtifactList,
  FilesRootConfig,
  FilesWatcherDetectedEvent,
  JobStatus,
  ObligationsDocumentsChangedEvent,
  ExtraHoliday,
  GeneratedPassword,
  ImportProgressEvent,
  ImportReport,
  NotificationList,
  Obligation,
  ObligationFilter,
  ObligationGroup,
  ObligationMonthItem,
  PasteLinksInput,
  PasteLinksResult,
  SetDeliveryResult,
  PasswordGeneratorOptions,
  PortalSession,
  RecipeSummary,
  RecipeTestResult,
  Service,
  ServiceFilter,
  SessionDetails,
  SessionErrorEvent,
  SessionOpenRequest,
  SessionOpenResult,
  WizardState,
  SetLinkResult,
  UpdateCheckResult,
  WindowsCertificate,
  WindowsImportSummary,
  ClientBrasilApiRefreshReport,
  ClientBrasilApiRefreshProgress,
} from './types'
import type {
  ClientFoldersProgressEvent,
  ClientFoldersSeedReport,
  ClientFoldersTreeItem,
  ClientFoldersView,
  RootPreview,
} from './client-folders'
import { obligationRuleIssues, RECURRENCE_TYPES } from './obligation-rules'
import { isDateOnly, EXTRA_HOLIDAY_ICONS } from './holidays'

export const IPC = {
  clients: {
    list: 'clients:list',
    get: 'clients:get',
    create: 'clients:create',
    update: 'clients:update',
    archive: 'clients:archive',
    restore: 'clients:restore',
    exportCsv: 'clients:exportCsv',
    cnpjLookup: 'clients:cnpjLookup',
    refreshFromBrasilApi: 'clients:refreshFromBrasilApi',
    listNotes: 'clients:listNotes',
    createNote: 'clients:createNote',
    updateNote: 'clients:updateNote',
    deleteNote: 'clients:deleteNote',
    listContacts: 'clients:listContacts',
    createContact: 'clients:createContact',
    updateContact: 'clients:updateContact',
    deleteContact: 'clients:deleteContact',
    listPartners: 'clients:listPartners',
    addPartner: 'clients:addPartner',
    removePartner: 'clients:removePartner',
  },
  credentials: {
    list: 'credentials:list',
    create: 'credentials:create',
    update: 'credentials:update',
    delete: 'credentials:delete',
    reveal: 'credentials:reveal',
    copy: 'credentials:copy',
    copyPlain: 'credentials:copyPlain',
    generate: 'credentials:generate',
    setDefault: 'credentials:setDefault',
  },
  certificates: {
    list: 'certificates:list',
    get: 'certificates:get',
    details: 'certificates:details',
    pickPfxFiles: 'certificates:pickPfxFiles',
    import: 'certificates:import',
    importBatch: 'certificates:importBatch',
    listWindows: 'certificates:listWindows',
    importFromWindows: 'certificates:importFromWindows',
    install: 'certificates:install',
    uninstall: 'certificates:uninstall',
    test: 'certificates:test',
    linkClient: 'certificates:linkClient',
    unlinkClient: 'certificates:unlinkClient',
    stats: 'certificates:stats',
    refreshAll: 'certificates:refreshAll',
    exportBackup: 'certificates:exportBackup',
  },
  services: {
    list: 'services:list',
    get: 'services:get',
    create: 'services:create',
    update: 'services:update',
    delete: 'services:delete',
    duplicate: 'services:duplicate',
    restoreBuiltins: 'services:restoreBuiltins',
    fetchLogo: 'services:fetchLogo',
    uploadLogo: 'services:uploadLogo',
  },
  sessions: {
    open: 'sessions:open',
    focus: 'sessions:focus',
    close: 'sessions:close',
    list: 'sessions:list',
    details: 'sessions:details',
    navigate: 'sessions:navigate',
    reload: 'sessions:reload',
    stop: 'sessions:stop',
    back: 'sessions:back',
    forward: 'sessions:forward',
    setZoom: 'sessions:setZoom',
    openExternal: 'sessions:openExternal',
    getCredentialForManual: 'sessions:getCredentialForManual',
    retryRecipe: 'sessions:retryRecipe',
    reveal: 'sessions:reveal',
  },
  recipes: {
    get: 'recipes:get',
    save: 'recipes:save',
    test: 'recipes:test',
    reset: 'recipes:reset',
    reRecord: 'recipes:reRecord',
  },
  wizard: {
    startRecord: 'wizard:startRecord',
    state: 'wizard:state',
    finish: 'wizard:finish',
    cancel: 'wizard:cancel',
    save: 'wizard:save',
    discard: 'wizard:discard',
    /** Marca a gravação como teto de 15 min? Não exposto — interno. */
  },
  pdf: {
    pickFile: 'pdf:pickFile',
    loadPreview: 'pdf:loadPreview',
    sign: 'pdf:sign',
    testTsa: 'pdf:testTsa',
    release: 'pdf:release',
    reveal: 'pdf:reveal',
  },
  settings: {
    get: 'settings:get',
    set: 'settings:set',
    reset: 'settings:reset',
  },
  reports: {
    /** Salva um PDF gerado no renderer (relatório timbrado) via diálogo nativo. */
    savePdf: 'reports:savePdf',
  },
  generatedArtifacts: {
    list: 'generatedArtifacts:list',
    reveal: 'generatedArtifacts:reveal',
  },
  audit: {
    list: 'audit:list',
    export: 'audit:export',
  },
  obligations: {
    listDepartments: 'obligations:departments:list',
    createDepartment: 'obligations:departments:create',
    updateDepartment: 'obligations:departments:update',
    setDepartmentActive: 'obligations:departments:setActive',
    deleteDepartment: 'obligations:departments:delete',
    listObligations: 'obligations:list',
    createObligation: 'obligations:create',
    updateObligation: 'obligations:update',
    setObligationActive: 'obligations:setActive',
    deleteObligation: 'obligations:delete',
    listGroups: 'obligations:groups:list',
    createGroup: 'obligations:groups:create',
    updateGroup: 'obligations:groups:update',
    deleteGroup: 'obligations:groups:delete',
    applyGroup: 'obligations:groups:apply',
    listLinks: 'obligations:links:list',
    listLinksByClient: 'obligations:links:listByClient',
    setLink: 'obligations:links:set',
    updateLink: 'obligations:links:update',
    removeLink: 'obligations:links:remove',
    pasteLinks: 'obligations:links:paste',
    listMonth: 'obligations:month:list',
    setDelivery: 'obligations:deliveries:set',
    listNotifications: 'obligations:notifications:list',
    markNotificationRead: 'obligations:notifications:markRead',
    markAllNotificationsRead: 'obligations:notifications:markAllRead',
    clearReadNotifications: 'obligations:notifications:clearRead',
    listHolidays: 'obligations:holidays:list',
    addHoliday: 'obligations:holidays:add',
    removeHoliday: 'obligations:holidays:remove',
    // Painel de documentos na visão mensal (D20).
    documents: 'obligations:documents',
    protocol: 'obligations:protocol',
    protocolBatch: 'obligations:protocolBatch',
    /** Reconciliação automática: confere baixa ↔ arquivo ↔ protocolo e autorremedia. */
    reconcile: 'obligations:reconcile',
    reconcileStatus: 'obligations:reconcileStatus',
  },
  /** Módulo Arquivos e Automação Documental (ADR 0009). */
  files: {
    pickRoot: 'files:pickRoot',
    setRoot: 'files:setRoot',
    list: 'files:list',
    reveal: 'files:reveal',
    rename: 'files:rename',
    move: 'files:move',
    delete: 'files:delete',
    restore: 'files:restore',
    purgePreview: 'files:purgePreview',
    purge: 'files:purge',
    /** Estrutura padrão de pastas por cliente (semeada na raiz). */
    clientFolders: 'files:clientFolders',
    ensureClientFolders: 'files:ensureClientFolders',
    attach: 'files:attach',
    foldersTree: 'files:foldersTree',
    /** Worker de arquivamento canônico: retry + status de pendentes. */
    canonicalSweep: 'files:canonicalSweep',
    canonicalPending: 'files:canonicalPending',
    protocolRecords: 'files:protocolRecords',
    /** Prévia interna de documento já arquivado (por id, nunca por caminho). */
    previewDocument: 'files:previewDocument',
    /** Conferência somente leitura antes de trocar a raiz. */
    rootPreview: 'files:rootPreview',
    explorer: {
      list: 'files:explorer:list',
      createFolder: 'files:explorer:createFolder',
      paste: 'files:explorer:paste',
      rename: 'files:explorer:rename',
      remove: 'files:explorer:remove',
      reveal: 'files:explorer:reveal',
      read: 'files:explorer:read',
      stat: 'files:explorer:stat',
      download: 'files:explorer:download',
    },
  },
  templates: {
    create: 'templates:create',
    list: 'templates:list',
    get: 'templates:get',
    update: 'templates:update',
    delete: 'templates:delete',
    sourcePreview: 'templates:sourcePreview',
    replicate: 'templates:replicate',
    preview: 'templates:preview',
    suggestAnchors: 'templates:suggestAnchors',
    extractPreview: 'templates:extractPreview',
  },
  /** Motor lexical (conselho) — F3/F6. */
  recognition: {
    rankTemplates: 'recognition:rankTemplates',
    similarCases: 'recognition:similarCases',
  },
  /** Histórico de faturamento por cliente. */
  revenue: {
    summary: 'revenue:summary',
    protocoledCandidates: 'revenue:protocoledCandidates',
    collectProtocoled: 'revenue:collectProtocoled',
  },
  nfse: {
    coletas: {
      list: 'nfse:coletas:list',
      import: 'nfse:coletas:import',
      /** Busca automatizada de tomadas na SEFIN (Entradas, com PDF+XML). */
      buscar: 'nfse:coletas:buscar',
      /** Ronda de coleta de TODAS as empresas (tomadas + prestadas) sob demanda. */
      buscarTodas: 'nfse:coletas:buscarTodas',
      get: 'nfse:coletas:get',
      remove: 'nfse:coletas:remove',
      regenerarPdf: 'nfse:coletas:regenerarPdf',
      health: 'nfse:coletas:health',
      /** Contadores por direção (Todas/Entradas/Saídas/Indefinidas) da aba NFS-e. */
      counts: 'nfse:coletas:counts',
      /** Eventos absorvidos (cancelamento/substituição/manifestações) da nota. */
      events: 'nfse:coletas:events',
    },
    status: 'nfse:status',
  },
  dfe: {
    documents: {
      list: 'dfe:documents:list',
      listPage: 'dfe:documents:listPage',
      listIds: 'dfe:documents:listIds',
      coletaProgresso: 'dfe:documents:coletaProgresso',
      coletaCandidato: 'dfe:documents:coletaCandidato',
      partyOptions: 'dfe:documents:partyOptions',
      counts: 'dfe:documents:counts',
      get: 'dfe:documents:get',
      xml: 'dfe:documents:xml',
      pdf: 'dfe:documents:pdf',
      /** Eventos absorvidos (cancelamento, CC-e, manifestações) da nota. */
      events: 'dfe:documents:events',
      impostos: 'dfe:documents:impostos',
    },
    manifestar: 'dfe:documents:manifestar',
    sync: 'dfe:sync:run',
    syncAll: 'dfe:sync:all',
    nsu: 'dfe:nsu:get',
    workerStatus: 'dfe:worker:status',
    workerRunSweep: 'dfe:worker:runSweep',
    // Notas emitidas (SAÍDA): a distribuição nacional não entrega a NF-e ao
    // emitente (NT 2014.002) — a coleta é automática pelo SIGA/SEFAZ-CE
    // (chaves por XLSX analítico + download no portal CE) ou por importação.
    saidas: {
      importar: 'dfe:saidas:importar',
      /** Executa agora a coleta de chaves de saída no SIGA (sob demanda). */
      sigaRunNow: 'dfe:saidas:sigaRunNow',
      /** Fotografia legível da coleta de saída (SIGA, fila por chave, SVRS). */
      status: 'dfe:saidas:status',
      /** Reabre competências encerradas como `sem-dados` (ação explícita). */
      reabrir: 'dfe:saidas:reabrir',
    },
    /**
     * Painel de autonomia do orquestrador. Somente LEITURA: devolve um
     * snapshot agregado (K1–K10, censo, estacionamento, fila e janela), nunca
     * progresso por job.
     */
    orquestrador: {
      autonomia: 'dfe:orquestrador:autonomia',
      /** Estado do mandato/kill switch (pausas e modo por empresa). */
      controles: 'dfe:orquestrador:controles',
      /** Pausa global ou por empresa (auditada: ator, motivo, quando). */
      pausar: 'dfe:orquestrador:pausar',
      /** Retomada global ou por empresa (auditada). */
      retomar: 'dfe:orquestrador:retomar',
      /** Fixa/limpa o modo de UMA empresa para o piloto (auditado). */
      definirModoEmpresa: 'dfe:orquestrador:definirModoEmpresa',
    },
    // Recuperação de NF-e por chave de acesso (fila durável).
    chaves: {
      enqueue: 'dfe:chaves:enqueue',
      list: 'dfe:chaves:list',
      counts: 'dfe:chaves:counts',
      runNow: 'dfe:chaves:runNow',
      retry: 'dfe:chaves:retry',
      cancel: 'dfe:chaves:cancel',
      /** Abre a sessão visível do Portal SVRS para o operador resolver o captcha. */
      abrirPortalCaptcha: 'dfe:chaves:abrirPortalCaptcha',
    },
    // Fila dedicada de download por chave no portal SEFAZ-CE (SIGA/641).
    portal: {
      counts: 'dfe:portal:counts',
      enqueue: 'dfe:portal:enqueue',
      cancel: 'dfe:portal:cancel',
      runNow: 'dfe:portal:runNow',
      /** Captcha/requer-humano agrupado por empresa+motivo (snapshot). */
      requerHumano: 'dfe:portal:requerHumano',
      /** Retomada EXPLÍCITA de um grupo (nunca automática). */
      retomarRequerHumano: 'dfe:portal:retomarRequerHumano',
    },
    quarantine: {
      /** Retomada explícita de UM item em quarentena (auditada). */
      retomar: 'dfe:quarantine:retomar',
    },
    // Relatórios customizados do acervo (DF-e + NFS-e), montados no main.
    relatorios: {
      options: 'dfe:relatorios:options',
      generate: 'dfe:relatorios:generate',
    },
  },

  jobs: {
    submit: 'jobs:submit',
    commit: 'jobs:commit',
    preview: 'jobs:preview',
    discard: 'jobs:discard',
    status: 'jobs:status',
    cancel: 'jobs:cancel',
    retry: 'jobs:retry',
    upload: 'jobs:upload',
  },
  /** Mandato e auto-protocol persistidos por par cliente/obligação. */
  mandates: {
    get: 'mandates:get',
    upsert: 'mandates:upsert',
    list: 'mandates:list',
    deactivate: 'mandates:deactivate',
    getAutoProtocol: 'mandates:getAutoProtocol',
    setAutoProtocol: 'mandates:setAutoProtocol',
  },
  app: {
    info: 'app:info',
    lock: 'app:lock',
    unlock: 'app:unlock',
    openLogs: 'app:openLogs',
    checkUpdates: 'app:checkUpdates',
  },
  /** Módulo de E-mail (peer da comunicação). */
  email: {
    presets: 'email:presets',
    accounts: {
      list: 'email:accounts:list',
      create: 'email:accounts:create',
      update: 'email:accounts:update',
      remove: 'email:accounts:remove',
      test: 'email:accounts:test',
      testDraft: 'email:accounts:testDraft',
      setDefault: 'email:accounts:setDefault',
    },
    oauth: {
      googleStatus: 'email:oauth:googleStatus',
      setGoogleConfig: 'email:oauth:setGoogleConfig',
      startGoogle: 'email:oauth:startGoogle',
      microsoftStatus: 'email:oauth:microsoftStatus',
      setMicrosoftConfig: 'email:oauth:setMicrosoftConfig',
      startMicrosoft: 'email:oauth:startMicrosoft',
      cancel: 'email:oauth:cancel',
    },
    messages: {
      list: 'email:messages:list',
      get: 'email:messages:get',
      send: 'email:messages:send',
    },
    outbox: {
      list: 'email:outbox:list',
      retry: 'email:outbox:retry',
      cancel: 'email:outbox:cancel',
    },
    broadcasts: {
      previewAudience: 'email:broadcasts:previewAudience',
      create: 'email:broadcasts:create',
      approve: 'email:broadcasts:approve',
      start: 'email:broadcasts:start',
      pause: 'email:broadcasts:pause',
      cancel: 'email:broadcasts:cancel',
      list: 'email:broadcasts:list',
      progress: 'email:broadcasts:progress',
      runBatch: 'email:broadcasts:runBatch',
    },
    schedules: {
      list: 'email:schedules:list',
      create: 'email:schedules:create',
      update: 'email:schedules:update',
      toggle: 'email:schedules:toggle',
      remove: 'email:schedules:remove',
      runNow: 'email:schedules:runNow',
    },
    sync: {
      run: 'email:sync:run',
      status: 'email:sync:status',
    },
  },
  events: {
    sessionsChanged: 'sessions:changed',
    certificatesChanged: 'certificates:changed',
    clientsChanged: 'clients:changed',
    clientsRefreshProgress: 'clients:refreshProgress',
    servicesChanged: 'services:changed',
    credentialsChanged: 'credentials:changed',
    importProgress: 'import:progress',
    downloadProgress: 'download:progress',
    appLocked: 'app:locked',
    sessionError: 'session:error',
    updateStatus: 'app:updateStatus',
    obligationsChanged: 'obligations:changed',
    notificationsChanged: 'notifications:changed',
    wizardProgress: 'wizard:progress',
    filesChanged: 'files:changed',
    filesProgress: 'files:progress',
    nfseChanged: 'nfse:changed',
    dfeChanged: 'dfe:changed',
    dfeProgress: 'dfe:progress',
    /** Progresso da semeadura da arquitetura de pastas por cliente. */
    filesFoldersProgress: 'files:foldersProgress',
    templatesChanged: 'templates:changed',
    filesWatcherDetected: 'files:watcherDetected',
    obligationsDocumentsChanged: 'obligations:documentsChanged',
    mandatesChanged: 'mandates:changed',
    emailChanged: 'email:changed',
    emailSyncProgress: 'email:syncProgress',
    emailOutboxChanged: 'email:outboxChanged',
    /** URL de consentimento OAuth (para abrir/copiar manualmente se preciso). */
    emailOAuthUrl: 'email:oauthUrl',
  },
} as const

const idSchema = z.string().min(1).max(120)
const nameSchema = z.string().trim().min(1).max(200)
const documentSchema = z
  .string()
  .transform((value) => value.replace(/\D+/g, ''))
  .refine(isValidDocument, 'CPF/CNPJ invalido')
const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(253)
  .refine((value) => {
    const withoutWildcard = value.startsWith('*.') ? value.slice(2) : value
    // IP literal (intranets e portais internos por IP) — curinga IPv4 não existe.
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(withoutWildcard)) {
      return withoutWildcard.split('.').every((label) => Number(label) <= 255)
    }
    return /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value)
  }, 'Dominio invalido')

const httpsUrlSchema = z
  .string()
  .trim()
  .url()
  .max(2000)
  .refine((value) => new URL(value).protocol === 'https:', 'A URL deve usar HTTPS')

const authMethodSchema = z.enum(['certificate', 'password'])

// Base sem defaults: o update parcial herda desta base (zod 4 aplicaria
// .default([]) em .partial()).
const clientBaseObject = z.object({
  type: z.enum(['PF', 'PJ']).optional(),
  name: nameSchema.optional(),
  document: documentSchema,
  email: z.string().trim().email().max(254).nullish(),
  phone: z.string().trim().max(30).nullish(),
  uf: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, 'UF deve ter 2 letras (ex.: CE)')
    .nullish(),
  cep: z
    .string()
    .trim()
    .refine(
      (value) => /^[\d.\-\s]+$/.test(value) && value.replace(/\D/g, '').length === 8,
      'CEP inválido (use 00000-000)',
    )
    .nullish(),
  logradouro: z.string().trim().max(200).nullish(),
  numero: z.string().trim().max(20).nullish(),
  complemento: z.string().trim().max(120).nullish(),
  bairro: z.string().trim().max(120).nullish(),
  municipio: z.string().trim().max(120).nullish(),
  codigoMunicipioIbge: z
    .string()
    .trim()
    .regex(/^\d{7}$/, 'Código IBGE do município deve ter 7 dígitos')
    .nullish(),
  notes: z.string().trim().max(5000).nullish(),
  honorariosCents: z.number().int().min(0).max(99_999_999_999).nullish(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20),
  consent: z.boolean().optional(),
})

export const clientInputSchema = clientBaseObject
  .extend({
    tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  })
  .refine(({ type, document }) => {
    if (!type) return true
    const documentType = getDocumentType(document)
    return type === 'PJ' ? documentType === 'CNPJ' : documentType === 'CPF'
  }, 'Tipo do cliente incompatível com o documento (PF usa CPF, PJ usa CNPJ).')

export const clientUpdateSchema = clientBaseObject.partial()

export const clientNoteCreateSchema = z.object({
  clientId: idSchema,
  text: z.string().trim().min(1).max(5000),
})
export const clientNoteUpdateSchema = z.object({
  id: idSchema,
  text: z.string().trim().min(1).max(5000),
})
export const clientNoteListSchema = z.object({ clientId: idSchema })
export const clientNoteDeleteSchema = z.object({ id: idSchema })

const contactText = z.string().trim().max(120).nullish()

export const clientContactCreateSchema = z.object({
  clientId: idSchema,
  name: z.string().trim().min(1).max(120),
  phoneFixed: contactText,
  mobile: contactText,
  email: z.preprocess(
    (value) => (value === '' ? null : value),
    z.string().trim().email().max(160).nullish(),
  ),
})
export const clientContactUpdateSchema = clientContactCreateSchema
  .omit({ clientId: true })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Informe ao menos um campo')
export const clientContactIdSchema = z.object({ id: idSchema })

/** Lista de sócios: sem filtro traz todos; com companyId traz os de uma PJ. */
export const clientPartnerListSchema = z.object({ companyId: idSchema.optional() }).optional()

/**
 * Vincula um CPF (sócio) a um CNPJ (empresa). O nome é opcional quando o
 * certificado A1 existente already traz o titular — nesse caso o backend
 * preenche a partir do certificado.
 */
export const clientPartnerCreateSchema = z
  .object({
    companyId: idSchema,
    document: documentSchema
      .refine((value) => value.length === 11, 'Informe os 11 dígitos de um CPF')
      .refine(isValidCPF, 'CPF invalido'),
    name: nameSchema.optional().nullable(),
    certificateId: idSchema.optional().nullable(),
    consent: z
      .boolean()
      .refine(
        (value) => value === true,
        'Confirme a autorização do titular para vincular o CPF como sócio',
      ),
  })
  .refine((input) => Boolean(input.name?.trim() || input.certificateId), {
    message: 'Informe o nome do sócio ou selecione um certificado A1 existente',
    path: ['name'],
  })

export const clientPartnerRemoveSchema = z.object({ id: idSchema })

export const clientFilterSchema = z
  .object({
    search: z.string().max(200).optional(),
    status: z.enum(['active', 'archived', 'all']).optional(),
    tag: z.string().max(40).optional(),
    includePartners: z.boolean().optional(),
  })
  .optional()

/** Consulta manual solicitada pelo operador no formulario do cliente (CNPJ). */
export const cnpjLookupSchema = z.object({
  document: documentSchema
    .refine((value) => value.length === 14, 'Informe os 14 digitos de um CNPJ')
    .refine((value) => isValidCNPJ(value), 'CNPJ invalido'),
})

export const credentialCreateSchema = z.object({
  clientId: idSchema,
  serviceId: idSchema,
  label: z.string().trim().min(1).max(100),
  username: z.string().trim().min(1).max(200),
  usernameType: z.enum(['cpf', 'cnpj', 'email', 'other']),
  password: z.string().min(1).max(1024),
  notes: z.string().trim().max(2000).nullish(),
  fields: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        value: z.string().max(1024).optional(),
        kind: z.enum(['username', 'password', 'text']),
      }),
    )
    .nullable()
    .optional(),
  isDefault: z.boolean().optional(),
})

export const credentialUpdateSchema = z.object({
  label: z.string().trim().min(1).max(100).optional(),
  username: z.string().trim().min(1).max(200).optional(),
  usernameType: z.enum(['cpf', 'cnpj', 'email', 'other']).optional(),
  password: z.string().min(1).max(1024).optional(),
  notes: z.string().trim().max(2000).nullish(),
  fields: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        value: z.string().max(1024).optional(),
        kind: z.enum(['username', 'password', 'text']),
      }),
    )
    .nullable()
    .optional(),
  isDefault: z.boolean().optional(),
})

export const credentialFilterSchema = z
  .object({
    clientId: idSchema.optional(),
    serviceId: idSchema.optional(),
    search: z.string().max(200).optional(),
  })
  .optional()

export const passwordGeneratorSchema = z.object({
  length: z.number().int().min(8).max(128).default(24),
  uppercase: z.boolean().default(true),
  lowercase: z.boolean().default(true),
  numbers: z.boolean().default(true),
  symbols: z.boolean().default(true),
})

export const certificateFilterSchema = z
  .object({
    clientId: idSchema.optional(),
    status: z
      .enum([
        'valid',
        'expiring',
        'expired',
        'in_vault',
        'missing_windows',
        'chain_incomplete',
        'all',
      ])
      .optional(),
    search: z.string().max(200).optional(),
    /** Titular pessoa física (CPF) ou jurídica (CNPJ). */
    documentType: z.enum(['CPF', 'CNPJ', 'OTHER']).optional(),
    // Interno: inclui certificados históricos já renovados (arquivados pela
    // renovação). Sem isso, a listagem traz apenas o certificado atual de
    // cada CPF/CNPJ.
    includeHistory: z.boolean().optional(),
  })
  .optional()

export const importFileSchema = z.object({
  filePath: z.string().min(3).max(4096),
  password: z.string().max(1024).optional(),
})

export const certificateImportSchema = z
  .object({
    filePath: z.string().min(3).max(4096),
    password: z.string().max(1024),
    clientId: idSchema.nullish(),
    install: z.boolean().default(true),
    consent: z.boolean().optional(),
  })
  .refine(
    ({ clientId, consent }) => !clientId || consent === true,
    'Confirme a autorizacao do titular para vincular o certificado ao cliente.',
  )

export const certificateImportBatchSchema = z
  .object({
    files: z.array(importFileSchema).min(1).max(100),
    sharedPassword: z.string().max(1024).optional(),
    install: z.boolean().default(true),
    clientId: idSchema.nullish(),
    consent: z.boolean().optional(),
  })
  .refine(
    ({ clientId, consent }) => !clientId || consent === true,
    'Confirme a autorizacao do titular para vincular o certificado ao cliente.',
  )

export const importFromWindowsSchema = z
  .object({
    thumbprints: z
      .array(z.string().regex(/^(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$/))
      .max(200)
      .default([]),
    /** Quando true, importa todos os certificados instalados no Windows de uma vez. */
    importAll: z.boolean().optional(),
    clientId: idSchema.nullish(),
    consent: z.boolean().optional(),
  })
  .refine(
    ({ clientId, consent }) => !clientId || consent === true,
    'Confirme a autorizacao do titular para vincular o certificado ao cliente.',
  )

export const certificateIdSchema = z.object({ id: idSchema })

export const certificateLinkSchema = z.object({
  id: idSchema,
  clientId: idSchema,
  consent: z.boolean(),
})

export const certificateUnlinkSchema = z.object({
  id: idSchema,
  clientId: idSchema,
})

export const certificateUninstallSchema = z.object({
  id: idSchema,
  confirmation: z.literal('REMOVER'),
})

export const certificateExportBackupSchema = z.object({
  id: idSchema,
  passphrase: z.string().min(12).max(1024),
})

// Base sem refinamentos: zod 4 não permite .partial() em objeto com checks,
// então o update parcial deriva da base (idêntica à origem do objeto refinado).
const serviceInputBaseObject = z.object({
  name: nameSchema,
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug invalido'),
  category: z.enum(SERVICE_CATEGORIES).default('Outros'),
  baseUrl: httpsUrlSchema,
  allowedDomains: z.array(domainSchema).max(30).default([]),
  authMethods: z.array(authMethodSchema).min(1).max(2).default(['password']),
  defaultAuth: authMethodSchema.optional(),
  notes: z.string().trim().max(5000).nullish(),
  enabled: z.boolean().optional(),
  favorite: z.boolean().optional(),
})

export const serviceInputObjectSchema = serviceInputBaseObject.superRefine((value, ctx) => {
  if (value.defaultAuth !== undefined && !value.authMethods.includes(value.defaultAuth)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['defaultAuth'],
      message: 'O metodo padrao deve estar entre os metodos aceitos',
    })
  }
  if (new Set(value.authMethods).size !== value.authMethods.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['authMethods'],
      message: 'Metodos de autenticacao duplicados',
    })
  }
  const baseHost = new URL(value.baseUrl).hostname.toLowerCase()
  const effectiveDomains = value.allowedDomains.length > 0 ? value.allowedDomains : [baseHost]
  if (!effectiveDomains.some((domain) => matchesDomainPattern(baseHost, domain))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowedDomains'],
      message: 'A allowlist deve incluir o dominio da URL base',
    })
  }
})

export const serviceInputSchema = serviceInputObjectSchema.transform((value) => {
  const authMethods: ('certificate' | 'password')[] =
    value.authMethods && value.authMethods.length > 0
      ? (value.authMethods as ('certificate' | 'password')[])
      : ['password']
  const defaultAuth: 'certificate' | 'password' =
    (value.defaultAuth as 'certificate' | 'password' | undefined) ?? authMethods[0] ?? 'password'
  let allowedDomains = value.allowedDomains
  if (!allowedDomains || allowedDomains.length === 0) {
    try {
      allowedDomains = [new URL(value.baseUrl).hostname.toLowerCase()]
    } catch {
      allowedDomains = value.allowedDomains ?? []
    }
  }
  return {
    ...value,
    category: value.category ?? 'Outros',
    authMethods,
    defaultAuth,
    allowedDomains,
  }
})

// Update parcial: deriva da base (zod 4 proíbe .partial() em schema com checks).
// Refinamento de objeto completo não se aplica a updates parciais — o merge
// é validado pelo repositório no processo principal.
export const serviceUpdateSchema = serviceInputBaseObject.partial()

export const serviceFilterSchema = z
  .object({
    search: z.string().max(200).optional(),
    category: z.enum(SERVICE_CATEGORIES).or(z.literal('all')).optional(),
    favorite: z.boolean().optional(),
    enabledOnly: z.boolean().optional(),
  })
  .optional()

export const sessionOpenSchema = z.object({
  serviceId: idSchema,
  clientId: idSchema,
  certificateId: idSchema.nullish(),
  authMethod: authMethodSchema,
  credentialId: idSchema.nullish(),
  forceNew: z.boolean().optional(),
  /**
   * Marca de origem do teste explícito do robô gravado (§14-F). O audit
   * `session.opened`/`credential` inclui `origin` no metadata — sem tipo novo.
   */
  origin: z.literal('verify-test').optional(),
})

export const sessionIdSchema = z.object({ sessionId: idSchema })

export const sessionNavigateSchema = z.object({
  sessionId: idSchema,
  url: z.string().url().max(4000),
})

export const sessionZoomSchema = z.object({
  sessionId: idSchema,
  zoomFactor: z.number().min(0.5).max(2.5),
})

export const sessionExternalSchema = z.object({
  sessionId: idSchema,
  url: z.string().url().max(4000).optional(),
})

export const sessionManualCredentialSchema = z.object({
  sessionId: idSchema,
  credentialId: idSchema,
  field: z.enum(['username', 'password']),
})

export const recipeSaveSchema = z.object({
  serviceId: idSchema,
  definition: recipeDefinitionSchema,
})

export const recipeTestSchema = z.object({ serviceId: idSchema })

export const recipeIdSchema = z.object({ serviceId: idSchema })

export const recipeReRecordSchema = z.object({
  serviceId: idSchema,
  clientId: idSchema,
  authMethod: authMethodSchema,
  /** Opcional (C2) — null ⇒ fingerprint não avaliado (no-credential-bound). */
  credentialId: idSchema.nullish(),
  /** Obrigatório para certificado (A1 válido e vinculado ao cliente). */
  certificateId: idSchema.nullish(),
})

export const wizardStartRecordSchema = z.object({
  serviceId: idSchema,
  /** Opcional: ensinar o robô sem vincular cliente (o portal é o que importa). */
  clientId: idSchema.nullish(),
  authMethod: authMethodSchema,
  /** Opcional (C2). Ausente ⇒ fingerprint NÃO avaliado; warning no-credential-bound. */
  credentialId: idSchema.nullish(),
  /** Obrigatório para certificado (A1 válido e vinculado ao cliente). */
  certificateId: idSchema.nullish(),
})

export const wizardIdSchema = z.object({ wizardId: idSchema })

export const wizardSaveSchema = z.object({
  wizardId: idSchema,
  autoSubmit: z.boolean(),
  /** N3: etapas removidas na revisão (0-based). O servidor descarta e valida ≤60. */
  removedStepIndexes: z.array(z.number().int().min(0).max(59)).max(60).optional(),
})

export const pdfLoadPreviewSchema = z.object({ token: idSchema })

export const pdfReleaseSchema = z.object({ token: idSchema })

/** Caminho absoluto do PDF gerado (mostrar no Explorador). */
export const pdfRevealSchema = z.object({ path: z.string().trim().min(1).max(2048) })

export const pdfSignSchema = z
  .object({
    token: idSchema,
    certificateId: idSchema,
    page: z.number().int().min(1).max(2000),
    /**
     * Frações 0..1 no canto SUPERIOR-ESQUERDO da página EXIBIDA
     * (cropBox∩mediaBox, com /Rotate aplicado — mesma geometria da prévia).
     * O backend converte para user space (origem inferior-esquerda) ao desenhar.
     */
    xPct: z.number().min(0).max(1),
    yPct: z.number().min(0).max(1),
    size: z.enum(['small', 'medium', 'large']),
    /**
     * Tamanho desenhado pelo usuario (fracoes da pagina EXIBIDA). O bloco
     * adota exatamente o retangulo desenhado (como o Adobe Reader); o
     * piso absoluto fica no backend (SIGNATURE_STAMP_FLOOR, ~1 cm).
     * Aqui so se rejeitam valores degenerados/fora da pagina.
     */
    widthPct: z.number().min(0.005).max(0.95).optional(),
    heightPct: z.number().min(0.005).max(0.95).optional(),
    /** @deprecated localizacao removida do carimbo; ignorado. */
    location: z.string().trim().max(120).optional(),
    reason: z.string().trim().max(120).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.widthPct !== undefined && value.xPct + value.widthPct > 1.0001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Carimbo ultrapassa a largura da pagina',
        path: ['widthPct'],
      })
    }
    if (value.heightPct !== undefined && value.yPct + value.heightPct > 1.0001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Carimbo ultrapassa a altura da pagina',
        path: ['heightPct'],
      })
    }
  })

export const pdfTestTsaSchema = z.object({
  url: z
    .string()
    .trim()
    .url()
    .max(2048)
    .refine((value) => /^https?:$/.test(new URL(value).protocol), 'A TSA deve usar HTTP ou HTTPS')
    .optional(),
})

export const settingsUpdateSchema = z
  .object({
    theme: z.enum(['light', 'dark', 'system']),
    language: z.literal('pt-BR'),
    closeBehavior: z.enum(['quit', 'ask']),
    clipboardClearSeconds: z.number().int().min(5).max(300),
    maskPasswords: z.boolean(),
    passwordRevealSeconds: z.number().int().min(3).max(120),
    confirmOpenExternal: z.boolean(),
    sessionLimit: z.number().int().min(2).max(40),
    idleLockMinutes: z.number().int().min(0).max(240),
    retainAuditDays: z.number().int().min(30).max(3650),
    externalCnpjLookup: z.boolean(),
    signTsaUrl: z
      .string()
      .trim()
      .url()
      .max(2048)
      .refine((value) => /^https?:$/.test(new URL(value).protocol), 'A TSA deve usar HTTP ou HTTPS')
      .optional(),
    signStampReason: z.string().trim().min(3).max(120).optional(),
    // Módulo de arquivos (habilitado por padrão por decisão do dono).
    // @deprecated Aceito apenas por compatibilidade com clientes antigos: o
    // handler de settings:set IGNORA este campo. A raiz só muda por
    // files:setRoot (validação de disco, guarda de aninhamento, verificação de
    // órfãos e reinício do watcher).
    filesRoot: filesRootSchema.optional(),
    filesModuleEnabled: z.boolean().optional(),
    nfseModuleEnabled: z.boolean().optional(),
    nfseRealTransportEnabled: z.boolean().optional(),
    nfseProductionEnabled: z.boolean().optional(),
    filesMaxBytes: z
      .number()
      .int()
      .min(1024)
      .max(50 * 1024 * 1024)
      .optional(),
    autoProtocolEnabledDefault: z.boolean().optional(),
    filesRobotConcurrency: z.number().int().min(1).max(8).optional(),
    filesDuplicateMode: z.enum(['strict', 'hash-obligation-competence']).optional(),
    filesRetentionDays: z.number().int().min(1).max(FILES_RETENTION_MAX_DAYS).optional(),
    filesMetadataRetentionDays: z.number().int().min(1).max(FILES_RETENTION_MAX_DAYS).optional(),
    // Módulo de E-mail.
    emailModuleEnabled: z.boolean().optional(),
    emailRetentionDays: z.number().int().min(1).max(3650).optional(),
    emailStoreSnippets: z.boolean().optional(),
    emailMarkSeenOnServer: z.boolean().optional(),
    emailSyncPollMinutes: z.number().int().min(1).max(60).optional(),
    emailMaxAttachmentMb: z.number().int().min(1).max(48).optional(),
    emailGoogleOAuthClientId: z.string().trim().max(255).optional(),
    // Perfil do escritório: aceita atualização parcial campo a campo.
    office: officeProfileSchema.partial(),
    // Timbrado: aceita atualização parcial campo a campo.
    letterhead: letterheadSettingsSchema.partial(),
  })
  .partial()

export const auditFilterSchema = z
  .object({
    types: z.array(z.string().max(100)).max(50).optional(),
    entity: z.string().max(100).optional(),
    entityId: idSchema.optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).optional(),
  })
  .optional()

export const auditExportSchema = z.object({
  format: z.enum(['csv', 'json']),
  filter: auditFilterSchema,
})

/* ---------------------------------------------------------------------------
 * Arquivos e Automação Documental — schemas compartilhados (plano §3.1/§4.1)
 * ------------------------------------------------------------------------- */

/** Detecta regex com risco de backtracking catastrófico antes de compilar. */
export function isSafeRegex(pattern: string): boolean {
  if (!pattern || pattern.length > 200) return false
  // Quantificador aninhado: (a+)+, (a*)*, (a{2,})+ etc.
  if (/\([^)]*(?:\+|\*|\{\d+(?:,\d*)?\})[^)]*\)(?:\+|\*|\{\d+(?:,\d*)?\})/.test(pattern)) {
    return false
  }
  // Alternâncias aninhadas com repetição externa também são suspeitas.
  if (/\([^)]*\|[^)]*\)(?:\+|\*)/.test(pattern)) return false
  try {
    new RegExp(pattern)
    return true
  } catch {
    return false
  }
}

/** Windows: nomes reservados, caracteres proibidos, ponto/espaço no fim. */
export const safeFileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      !/[\\/:*?"<>|]/.test(value) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value) &&
      !/[.\s]$/.test(value),
    'Nome de arquivo inválido no Windows',
  )

/**
 * Caminho relativo: sem unidade, sem UNC/device path, sem barras iniciais.
 * A validação definitiva (realpath/reparse) é feita no Main — daqui só sai
 * a forma sintática, sem depender de `node:path` no renderer.
 */
export const safeRelativePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) => !/^[\\/]/.test(value) && !/^[A-Za-z]:[\\/]/.test(value) && !value.startsWith('\\\\'),
    'Caminho deve ser relativo',
  )

export const competenceSchema = z
  .string()
  .regex(
    /^(19|20)\d{2}-(0[1-9]|1[0-2])$/,
    'Competência deve estar no formato AAAA-MM (ex.: 2026-10), com mês entre 01 e 12',
  )

export const anchorBboxSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(FILES_ANCHOR_MIN_RATIO).max(1),
    height: z.number().min(FILES_ANCHOR_MIN_RATIO).max(1),
  })
  .refine((box) => box.x + box.width <= 1.0001 && box.y + box.height <= 1.0001, {
    message: 'A âncora ultrapassa os limites da página',
  })

export const documentAnchorSchema = z
  .object({
    page: z.number().int().min(1).max(FILES_MAX_PAGES),
    bbox: anchorBboxSchema,
    /** Opcional: região pura é válida (página inteira, tabela, rodapé). */
    anchorText: z.string().trim().max(200).optional(),
    fieldName: z.string().trim().min(1).max(80),
    type: z.enum(DOCUMENT_ANCHOR_TYPES),
    strategy: z.enum(ANCHOR_STRATEGIES).default('region-text'),
    pattern: z.string().max(200).optional(),
    multiline: z.boolean().default(true),
    expectedFormat: z.string().max(60).optional(),
    confidence: z.enum(ANCHOR_CONFIDENCES).default('medium'),
  })
  .superRefine((anchor, ctx) => {
    if (anchor.strategy === 'regex' && (!anchor.pattern || !isSafeRegex(anchor.pattern))) {
      ctx.addIssue({ code: 'custom', message: 'Regex inválida ou insegura', path: ['pattern'] })
    }
    if (anchor.strategy !== 'regex' && anchor.pattern) {
      ctx.addIssue({
        code: 'custom',
        message: 'pattern só é usado com strategy=regex',
        path: ['pattern'],
      })
    }
  })

export const anchorsSchema = z.array(documentAnchorSchema).min(1).max(200)

export const anchorHitSchema = z.object({
  fieldName: z.string().min(1).max(80),
  value: z.string().max(4000),
  confidence: z.number().int().min(0).max(100),
  method: z.enum([...ANCHOR_STRATEGIES, 'manual']),
  bbox: anchorBboxSchema,
  strategy: z.enum(ANCHOR_STRATEGIES),
})

export const anchorSuggestionSchema = z.object({
  fieldName: z.string().min(1).max(80),
  type: z.enum(DOCUMENT_ANCHOR_TYPES),
  page: z.number().int().min(1).max(FILES_MAX_PAGES),
  bbox: anchorBboxSchema,
  textPreview: z.string().max(200).optional(),
  confidence: z.number().int().min(0).max(100),
})

export const filesRootConfigSchema = z.object({
  path: z.string().min(1).max(4096),
  canonicalPath: z.string().min(1).max(4096),
  rootId: z.string().min(1).max(120),
  validatedAt: z.string().datetime(),
})

/** Certificado de provas do reconhecimento (ver `shared/recognition-evidence.ts`). */
export const recognitionEvidenceSchema = z.object({
  nivel: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  status: z.enum(['verificado', 'auto', 'review', 'rejected']),
  provas: z.partialRecord(z.enum(PROOF_IDS), z.enum(['pass', 'fail', 'unknown', 'n/a'])),
  applicable: z.array(z.enum(PROOF_IDS)).max(20),
  reasons: z.array(z.string().max(300)).max(20),
  templateId: idSchema.nullable(),
  engineVersion: z.string().min(1).max(60),
})

export const archivePreviewSchema = z.object({
  jobId: idSchema,
  sourcePath: safeRelativePathSchema,
  targetRelativePath: safeRelativePathSchema,
  clientId: idSchema,
  obligationId: idSchema,
  competence: competenceSchema.nullable(),
  documentType: z.string().trim().min(1).max(120).nullable(),
  protocolo: z.string().trim().max(200).nullable(),
  confidence: z.number().int().min(0).max(100),
  protocolConfidence: z.number().int().min(0).max(100).optional(),
  /** Certificado de provas do reconhecimento; `status: 'auto'` libera o protocolo direto. */
  evidence: recognitionEvidenceSchema.nullable().optional(),
  templateVersion: z.number().int().min(1).nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  warnings: z.array(z.string().max(200)).max(50),
  autoProtocolEligible: z.boolean(),
  attentionReason: z.enum(FILE_ATTENTION_REASONS).nullable(),
})

export const documentTemplateSchema = z.object({
  id: idSchema,
  name: nameSchema,
  version: z.number().int().min(1),
  serviceId: idSchema.nullable(),
  anchors: anchorsSchema,
  layoutSignature: z.string().min(1).max(200),
  regime: z.string().trim().min(1).max(80),
  /** Coleta de faturamento deste molde (desligada por padrão). */
  revenueCollectionEnabled: z.boolean().default(false),
  revenueCollectionSources: z.array(z.enum(REVENUE_SOURCES)).default([]),
  revenueSourceLabel: z.string().trim().max(80).nullable(),
  createdBy: z.string().min(1).max(120),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const fileEntrySchema = z.object({
  id: idSchema,
  clientId: idSchema,
  obligationId: idSchema.nullable(),
  templateId: idSchema.nullable(),
  jobId: idSchema.nullable(),
  relativePath: safeRelativePathSchema,
  storedName: safeFileNameSchema,
  competence: competenceSchema.nullable(),
  documentType: z.string().trim().max(120).nullable(),
  protocolo: z.string().trim().max(200).nullable(),
  manualData: z
    .object({
      value: z.string().trim().max(80).nullable(),
      barcode: z.string().trim().max(200).nullable(),
    })
    .strict()
    .nullable()
    .optional(),
  protocolStatus: z.enum(FILE_PROTOCOL_STATUSES),
  protocolDecision: z.enum(['replace', 'complement', 'keep']).nullable(),
  parentFileId: idSchema.nullable(),
  deliveryId: idSchema.nullable(),
  attentionReason: z.enum(FILE_ATTENTION_REASONS).nullable(),
  autoProtocolEligible: z.boolean(),
  reviewStatus: z.enum(FILE_REVIEW_STATUSES),
  reviewedBy: z.string().max(120).nullable(),
  reviewedAt: z.string().datetime().nullable(),
  confidence: z.number().int().min(0).max(100).nullable(),
  evidence: recognitionEvidenceSchema.nullable().optional(),
  evidenceStatus: z.enum(['present', 'legacy', 'missing']).nullable().optional(),
  sizeBytes: z.number().int().min(0).nullable(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .nullable(),
  status: z.enum(FILE_STATUSES),
  archivedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const jobStatusSchema = z.object({
  id: idSchema,
  idempotencyKey: z.string().min(1).max(300),
  kind: z.enum(FILE_JOB_KINDS),
  clientId: idSchema.nullable(),
  obligationId: idSchema.nullable(),
  templateId: idSchema.nullable(),
  sourcePath: safeRelativePathSchema,
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .nullable(),
  status: z.enum(FILE_JOB_STATUSES),
  attempts: z.number().int().min(0),
  leaseUntil: z.string().datetime().nullable(),
  lastErrorCode: z.string().max(80).nullable(),
  preview: archivePreviewSchema.nullable(),
  createdAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
})

export const documentPanelItemSchema = z.object({
  fileId: idSchema,
  clientId: idSchema,
  obligationId: idSchema,
  competence: competenceSchema,
  documentType: z.string().trim().max(120).nullable(),
  /** Nome do arquivo arquivado (sem caminho). */
  fileName: z.string().trim().min(1).max(255),
  /** Data/hora do registro do protocolo; null enquanto não protocolado. */
  protocoledAt: z.string().datetime().nullable(),
  /** Vencimento da ocorrência baixada (AAAA-MM-DD), quando registrado. */
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  /** Código público de rastreio do protocolo (`AUR-XXXXXX-000`). */
  traceCode: z.string().regex(PROTOCOL_TRACE_PATTERN).nullable(),
  /** Certificado de provas do reconhecimento; null em registros legados. */
  evidence: recognitionEvidenceSchema.nullable(),
  manualData: z
    .object({
      value: z.string().trim().max(80).nullable(),
      barcode: z.string().trim().max(200).nullable(),
    })
    .strict()
    .nullable()
    .optional(),
  confidence: z.number().int().min(0).max(100),
  protocolo: z.string().trim().max(200).nullable(),
  protocolStatus: z.enum(FILE_PROTOCOL_STATUSES),
  status: z.enum(FILE_STATUSES),
  reviewStatus: z.enum(FILE_REVIEW_STATUSES),
  attentionReason: z.enum(FILE_ATTENTION_REASONS).nullable(),
  autoProtocolEligible: z.boolean(),
  deliveryId: idSchema.nullable(),
  createdAt: z.string().datetime(),
})

/** Nada de basename, path, CPF ou valores extraídos entra neste schema. */
export const fileAuditEventSchema = z.object({
  type: z.string().min(1).max(120),
  entity: z.enum(['file', 'template', 'settings']),
  entityId: z.string().min(1).max(120),
  clientId: idSchema.nullable(),
  obligationId: idSchema.nullable(),
  templateId: idSchema.nullable(),
  competence: competenceSchema.nullable(),
  resource: z.string().min(1).max(300),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .nullable(),
  outcome: z.enum(['success', 'failure', 'denied']),
  errorCode: z.enum(FILE_ERROR_CODES).nullable(),
  correlationId: z.string().min(1).max(120),
  actorId: z.string().max(120).nullable(),
  actorType: z.enum(['operator', 'system']),
  mandateId: idSchema.nullable(),
  sessionId: idSchema.nullable(),
  durationMs: z.number().int().min(0).nullable(),
})

export const auditEventMetaSchema = z.object({
  eventId: idSchema,
  actorId: z.string().max(120).nullable(),
  actorType: z.enum(['operator', 'system']),
  mandateId: idSchema.nullable(),
  outcome: z.enum(['success', 'failure', 'denied']),
  correlationId: z.string().min(1).max(120),
  sessionId: idSchema.nullable(),
  resource: z.string().max(300).nullable(),
  errorCode: z.string().max(80).nullable(),
  durationMs: z.number().int().min(0).nullable(),
})

export const auditChainEntrySchema = z.object({
  eventId: idSchema,
  seq: z.number().int().min(0),
  hashPrev: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .nullable(),
  hash: z.string().regex(/^[a-f0-9]{64}$/i),
  ntpOffsetMs: z.number().int().nullable(),
})

export const auditChainVerificationSchema = z.object({
  ok: z.boolean(),
  checked: z.number().int().min(0),
  legacyCount: z.number().int().min(0),
  issues: z.array(
    z.object({
      kind: z.enum([
        'gap',
        'duplicate-seq',
        'duplicate-event',
        'hash-mismatch',
        'prev-mismatch',
        'missing-event',
        'missing-meta',
        'missing-chain',
        'unexpected-first-seq',
      ]),
      seq: z.number().int().nullable(),
      eventId: idSchema.nullable(),
    }),
  ),
})

/* --- entradas IPC (§4.1) -------------------------------------------------- */

export const filesSetRootSchema = z.object({
  path: z.string().trim().min(1).max(4096),
  /** Após a prévia: reaproveita pastas já existentes no novo diretório. */
  adopt: z.boolean().optional(),
})
export const filesListSchema = z
  .object({
    clientId: idSchema.optional(),
    status: z.enum(FILE_STATUSES).optional(),
    cursor: idSchema.optional(),
    limit: z.number().int().min(1).max(200).default(100),
  })
  .optional()
export const fileIdSchema = z.object({ id: idSchema })
export const filesRenameSchema = z.object({ id: idSchema, storedName: safeFileNameSchema })
export const filesMoveSchema = z.object({
  id: idSchema,
  clientId: idSchema,
  obligationId: idSchema,
})
export const filesListResultSchema = z.object({
  items: z.array(fileEntrySchema),
  nextCursor: idSchema.optional(),
})

/** Estrutura padrão de pastas — contratos usados pela árvore e pelo anexo manual. */
export const clientFolderInfoSchema = z.object({
  relativePath: safeRelativePathSchema,
  relativeToClient: safeRelativePathSchema,
  label: z.string().min(1).max(300),
  kind: z.enum(['default', 'partner']),
  partnerId: idSchema.nullable(),
})
export const clientFoldersViewSchema = z.object({
  clientId: idSchema,
  clientFolder: safeFileNameSchema,
  folders: z.array(clientFolderInfoSchema).max(500),
})
export const clientFoldersInputSchema = z.object({ clientId: idSchema })
export const filesEnsureFoldersSchema = z.object({ clientId: idSchema.optional() }).optional()
export const filesEnsureFoldersResultSchema = z.object({
  clients: z.number().int().min(0),
  created: z.number().int().min(0),
  alreadyPresent: z.number().int().min(0),
  renamed: z.number().int().min(0),
  skipped: z.number().int().min(0),
})
export const filesAttachSchema = z.object({
  clientId: idSchema,
  /** Uma das pastas devolvidas por `files:clientFolders` (relativa à raiz). */
  relativeDir: safeRelativePathSchema,
  fileName: safeFileNameSchema,
  bytesBase64: z.string().min(8).max(70_000_000),
})
export const clientFoldersTreeItemSchema = clientFoldersViewSchema.extend({
  clientName: nameSchema,
  status: z.enum(['active', 'archived']),
})
export const clientFoldersTreeResultSchema = z.array(clientFoldersTreeItemSchema).max(500)
/** Conferência de diretório — somente leitura, antes de qualquer gravação. */
export const rootPreviewSchema = z.object({
  path: z.string().max(4096),
  canonicalPath: z.string().max(4096).nullable(),
  valid: z.boolean(),
  reason: z.string().max(300).optional(),
  clients: z
    .array(
      z.object({
        clientId: idSchema,
        clientName: nameSchema,
        mappedFolder: safeFileNameSchema,
        foundFolder: safeFileNameSchema.nullable(),
        status: z.enum(['match', 'adopt', 'missing', 'collision']),
        fileCount: z.number().int().min(0),
        folderCount: z.number().int().min(0),
      }),
    )
    .max(500),
  collisions: z
    .array(z.object({ name: z.string().max(200), clientIds: z.array(idSchema).max(500) }))
    .max(500),
  untracked: z.array(safeFileNameSchema).max(500),
  totalFiles: z.number().int().min(0),
})

/** Operações do explorador de disco. `dir`/`relativePath` são relativos à raiz. */
export const explorerDirSchema = z.object({ dir: z.string().max(4096).default('') })
export const explorerListSchema = z.object({
  dir: z.string().max(4096).default(''),
  query: z.string().trim().max(200).optional(),
  kind: z.enum(['all', 'dir', 'file']).default('all'),
  sortBy: z.enum(['name', 'size', 'modified', 'kind']).default('name'),
  sortOrder: z.enum(['asc', 'desc']).default('asc'),
})
export const explorerEntrySchema = z.object({
  name: safeFileNameSchema,
  relativePath: safeRelativePathSchema,
  kind: z.enum(['dir', 'file']),
  sizeBytes: z.number().int().min(0).nullable(),
  modifiedAt: z.string().datetime().nullable(),
  extension: z.string().max(12).nullable(),
  fileId: idSchema.nullable(),
  clientId: idSchema.nullable(),
  status: z.string().max(40).nullable(),
  canCreateFolder: z.boolean(),
  canPaste: z.boolean(),
  canRename: z.boolean(),
  canDelete: z.boolean(),
})
export const explorerListResultSchema = z.object({
  rootId: z.string().max(120),
  dir: z.string().max(4096),
  total: z.number().int().min(0),
  entries: z.array(explorerEntrySchema).max(1000),
})
export const explorerCreateFolderSchema = z.object({
  dir: z.string().max(4096),
  name: safeFileNameSchema,
})
export const explorerPasteSchema = z.object({
  sources: z.array(safeRelativePathSchema).min(1).max(200),
  targetDir: z.string().max(4096),
  /** copy (padrão) duplica; move recorta — nunca sobrescreve, usa sufixo (2). */
  mode: z.enum(['copy', 'move']).default('copy'),
})
export const explorerPasteResultSchema = z.object({
  done: z.array(safeRelativePathSchema).max(500),
  failed: z
    .array(z.object({ relativePath: z.string().max(4096), errorCode: z.string().max(80) }))
    .max(200),
})
export const explorerRenameSchema = z.object({
  relativePath: safeRelativePathSchema,
  newName: safeFileNameSchema,
})
export const explorerRenameResultSchema = z.object({
  relativePath: safeRelativePathSchema,
  name: safeFileNameSchema,
})
export const explorerRemoveSchema = z.object({
  relativePaths: z.array(safeRelativePathSchema).min(1).max(200),
})
export const explorerRemoveResultSchema = z.object({
  moved: z.array(safeRelativePathSchema).max(200),
  failed: z
    .array(z.object({ relativePath: z.string().max(4096), errorCode: z.string().max(80) }))
    .max(200),
})
export const explorerRevealSchema = z.object({ relativePath: safeRelativePathSchema })
/** Leitura para prévia interna: até 10 MB, auditada, sem caminho absoluto. */
export const explorerReadSchema = z.object({ relativePath: safeRelativePathSchema })
export const explorerReadResultSchema = z.object({
  name: safeFileNameSchema,
  mime: z.string().max(120),
  sizeBytes: z.number().int().min(0),
  /** base64 do conteúdo (teto 10 MB); txt exibe inline, pdf via blob. */
  bytesBase64: z.string().max(15_000_000),
  truncated: z.boolean(),
})
/** Propriedades para o painel de detalhes: tamanho, datas, hash, vínculo. */
export const explorerStatSchema = z.object({ relativePath: safeRelativePathSchema })
export const explorerStatResultSchema = z.object({
  name: safeFileNameSchema,
  relativePath: safeRelativePathSchema,
  kind: z.enum(['dir', 'file']),
  sizeBytes: z.number().int().min(0).nullable(),
  modifiedAt: z.string().datetime().nullable(),
  fileId: idSchema.nullable(),
  clientId: idSchema.nullable(),
  clientName: z.string().max(200).nullable(),
  obligationId: idSchema.nullable(),
  obligationLabel: z.string().max(200).nullable(),
  competence: competenceSchema.nullable(),
  protocolo: z.string().max(200).nullable(),
  protocolStatus: z.string().max(40).nullable(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .nullable(),
})

export const clientFoldersProgressSchema = z.object({
  phase: z.enum(['start', 'client', 'done', 'error']),
  clientId: idSchema.nullable(),
  clientName: nameSchema.nullable(),
  clientFolder: safeRelativePathSchema.nullable(),
  current: z.number().int().min(0),
  total: z.number().int().min(0),
  foldersCreated: z.number().int().min(0),
  created: z.number().int().min(0),
  message: z.string().max(300).optional(),
})

export const templatesCreateSchema = z.object({
  name: nameSchema,
  serviceId: idSchema.nullish(),
  /** Obrigação vinculada ao molde (global, vale para todos os clientes). */
  obligationId: idSchema.nullish(),
  /** Source staged inside files root; Main moves it into the hidden template folder. */
  sourceStagingPath: safeRelativePathSchema.optional(),
  regime: z.string().trim().min(1).max(80).default('generic'),
  anchors: anchorsSchema,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/i),
  /** Coleta de faturamento (opcional; desligada por padrão). */
  revenueCollectionEnabled: z.boolean().optional(),
  revenueCollectionSources: z.array(z.enum(REVENUE_SOURCES)).optional(),
  revenueSourceLabel: z.string().trim().max(80).optional(),
  createdBy: z.string().trim().min(1).max(120).optional(),
})
export const templatesListSchema = z.object({ clientId: idSchema.optional() }).optional()
export const templatesGetSchema = z.object({ id: idSchema })
export const templatesDeleteSchema = templatesGetSchema
export const templatesSourcePreviewSchema = templatesGetSchema
export const templatesUpdateSchema = z
  .object({
    id: idSchema,
    name: nameSchema.optional(),
    obligationId: idSchema.nullish(),
    sourceStagingPath: safeRelativePathSchema.optional(),
    regime: z.string().trim().min(1).max(80).optional(),
    anchors: anchorsSchema.optional(),
    revenueCollectionEnabled: z.boolean().optional(),
    revenueCollectionSources: z.array(z.enum(REVENUE_SOURCES)).optional(),
    revenueSourceLabel: z.string().trim().max(80).optional(),
    sourceHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .optional(),
    createdBy: z.string().trim().min(1).max(120).optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.regime !== undefined ||
      value.anchors !== undefined ||
      value.sourceHash !== undefined ||
      value.obligationId !== undefined ||
      value.revenueCollectionEnabled !== undefined ||
      value.revenueCollectionSources !== undefined ||
      value.revenueSourceLabel !== undefined ||
      value.sourceStagingPath !== undefined,
    'Informe ao menos um campo para atualizar',
  )
export const templatesReplicateSchema = z.object({
  templateId: idSchema,
  clientIds: z.array(idSchema).min(1).max(500),
})
export const templatesPreviewSchema = z.object({
  id: idSchema,
})
export const templatesPreviewResultSchema = z.object({
  pages: z.number().int().min(1).max(FILES_MAX_PAGES),
  anchors: anchorsSchema,
})
export const templatesSuggestAnchorsSchema = z.object({
  stagingPath: safeRelativePathSchema,
  page: z.number().int().min(1).max(FILES_MAX_PAGES).optional(),
  textQuery: z.string().trim().max(200).optional(),
})
export const templatesExtractPreviewSchema = z.object({
  stagingPath: safeRelativePathSchema,
  anchors: anchorsSchema,
})
export const templatesExtractPreviewResultSchema = z.object({
  values: z.array(anchorHitSchema),
  confidence: z.number().int().min(0).max(100),
})

export const recognitionRankTemplatesSchema = z.object({
  stagingPath: safeRelativePathSchema,
})

export const recognitionRankTemplatesResultSchema = z.object({
  enabled: z.boolean(),
  templates: z.array(
    z.object({
      templateId: idSchema,
      score: z.number(),
      matched: z.array(z.string().max(200)),
    }),
  ),
  tookMs: z.number().int().min(0),
})

export const recognitionSimilarCasesSchema = z.object({
  signature: z.string().trim().min(1).max(2000),
})

export const recognitionSimilarCasesResultSchema = z.object({
  enabled: z.boolean(),
  cases: z.array(
    z.object({
      caseId: z.string(),
      score: z.number(),
      matched: z.array(z.string().max(200)),
    }),
  ),
  tookMs: z.number().int().min(0),
})

export const jobsSubmitSchema = z.object({
  kind: z.enum(FILE_JOB_KINDS),
  clientId: idSchema,
  obligationId: idSchema,
  templateId: idSchema.optional(),
  sourcePath: safeRelativePathSchema,
  /** true (padrão) ⇒ dry-run; nenhuma mutação de disco. */
  preconfirm: z.boolean().default(true),
})
export const jobsCommitSchema = z.object({
  jobId: idSchema,
  mode: z.enum(['review', 'direct']),
  competence: competenceSchema.optional(),
  documentType: z.string().trim().min(1).max(120).optional(),
  manualData: z
    .object({
      value: z.string().trim().max(80).nullable(),
      barcode: z.string().trim().max(200).nullable(),
    })
    .strict()
    .optional(),
})
export const jobIdSchema = z.object({ jobId: idSchema })
export const jobsUploadSchema = z.object({
  fileName: safeFileNameSchema,
  /** 50 MB em base64 ≈ 69,9 M caracteres. Magic bytes validados no Main. */
  bytesBase64: z.string().min(8).max(70_000_000),
})
export const jobsUploadResultSchema = z.object({ stagingPath: safeRelativePathSchema })
export const jobsPreviewSchema = z.object({ stagingPath: safeRelativePathSchema })
/** Prévia de documento arquivado: o Main resolve o caminho pelo id. */
export const filesPreviewDocumentSchema = z.object({ fileId: idSchema })
export const jobsDiscardSchema = z
  .object({
    stagingPath: safeRelativePathSchema.optional(),
    jobId: idSchema.optional(),
    fileId: idSchema.optional(),
  })
  .refine(
    (value) =>
      value.stagingPath !== undefined || value.fileId !== undefined || value.jobId !== undefined,
    'Informe o item da fila a excluir',
  )
export const jobsDiscardResultSchema = z.object({
  discarded: z.literal(true),
  archivedFileDeleted: z.boolean(),
})

export const obligationsDocumentsSchema = z.object({
  clientId: idSchema,
  obligationId: idSchema,
  competence: competenceSchema,
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
})
export const obligationsProtocolSchema = z.object({
  fileId: idSchema,
  decision: z.enum(PROTOCOL_DECISIONS_INPUT),
  competence: competenceSchema.optional(),
  /** Documento existente a substituir/complementar; ausente = o Main escolhe. */
  targetFileId: idSchema.optional(),
  /** Protocolo digitado pelo operador; validado como oficial antes de registrar. */
  protocolo: z.string().trim().max(40).optional(),
})
export const obligationsProtocolResultSchema = z.object({
  file: fileEntrySchema,
  deliveryId: idSchema.optional(),
  /** Documento que virou histórico nesta substituição (só o alvo). */
  replacedFileId: idSchema.optional(),
})
export const obligationsProtocolBatchSchema = z.object({
  fileIds: z.array(idSchema).min(1).max(200),
})
export const obligationsProtocolBatchResultSchema = z.object({
  done: z.number().int().min(0),
  failed: z.array(z.object({ fileId: idSchema, errorCode: z.string().max(80) })),
})
/** Linha consolidada do histórico de faturamento do cliente. */
export const clientRevenueMonthSchema = z.object({
  competence: competenceSchema,
  source: z.enum(REVENUE_SOURCES),
  /** Rótulo livre informado no molde (ex.: "PGDAS-D"). */
  sourceLabel: z.string().trim().max(80).nullable(),
  valueCentavos: z.number().int().min(0),
  previousValueCentavos: z.number().int().min(0).nullable(),
  /** Valor novo − anterior (negativo em retificação para baixo). */
  deltaCentavos: z.number().int(),
  retificadora: z.boolean(),
  documentFileId: idSchema.nullable(),
  updatedAt: z.string().datetime(),
})
export const revenueSummaryInputSchema = z.object({
  clientId: idSchema,
  from: competenceSchema,
  to: competenceSchema,
})
export const revenueSummaryResultSchema = z.object({
  clientId: idSchema,
  months: z.array(clientRevenueMonthSchema),
  maxMonth: clientRevenueMonthSchema.nullable(),
  minMonth: clientRevenueMonthSchema.nullable(),
  totalCentavos: z.number().int().min(0),
})

/** Documento já protocolado que pode conter bloco de faturamento. */
export const revenueProtocoledCandidateSchema = z.object({
  fileId: idSchema,
  fileName: z.string().max(255),
  competence: competenceSchema.nullable(),
  templateName: z.string().max(200),
})
export const revenueProtocoledInputSchema = z.object({ clientId: idSchema })
export const revenueProtocoledResultSchema = z.object({
  candidates: z.array(revenueProtocoledCandidateSchema),
})
export const revenueCollectProtocoledResultSchema = z.object({
  examined: z.number().int().min(0),
  collected: z.number().int().min(0),
  skipped: z.number().int().min(0),
  months: z.number().int().min(0),
})

export const obligationsDocumentsResultSchema = z.object({
  ready: z.array(documentPanelItemSchema),
  attention: z.array(documentPanelItemSchema),
  /** Já protocolados (principal/complementar) nesta competência — alvos de substituição. */
  protocoled: z.array(documentPanelItemSchema).default([]),
  /** Verdadeiro apenas para bytes idênticos já protocolados nesta competência. */
  duplicateExists: z.boolean().optional(),
  delivery: z
    .object({
      id: idSchema,
      completedAt: z.string().datetime(),
      /** Ocorrência baixada (mês de entrega = competência + 1). */
      dueDate: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/)
        .optional(),
    })
    .optional(),
})

/* --- Reconciliação automática da baixa (auto-remediação) ------------------ */

export const deliveryReconcileReasonSchema = z.enum([
  'missing-delivery',
  'delivery-link-mismatch',
  'missing-protocol-record',
  'protocol-record-incomplete',
  'legacy-delivery-month',
  'obligation-missing',
  'link-missing',
  'due-before-link',
  'competence-unresolved',
])

export const deliveryReconcileIssueSchema = z.object({
  fileId: idSchema,
  clientId: idSchema,
  obligationId: idSchema.nullable(),
  competence: competenceSchema.nullable(),
  dueDate: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/)
    .nullable(),
  reason: deliveryReconcileReasonSchema,
  fixed: z.boolean(),
  detail: z.string().max(500),
})

export const deliveryReconcileReportSchema = z.object({
  startedAt: z.string(),
  finishedAt: z.string(),
  checked: z.number().int().min(0),
  fixed: z.number().int().min(0),
  needsAttention: z.number().int().min(0),
  dryRun: z.boolean(),
  issues: z.array(deliveryReconcileIssueSchema),
})

export const deliveryReconcileSchema = z
  .object({
    /** Apenas diagnostica, sem gravar correções. */
    dryRun: z.boolean().optional(),
    clientId: idSchema.optional(),
    obligationId: idSchema.optional(),
    limit: z.number().int().min(1).max(5000).optional(),
  })
  .optional()

/* --- mandato e auto-protocol por par cliente/obligação --------------------- */

export const documentMandateSchema = z.object({
  id: idSchema,
  clientId: idSchema,
  obligationId: idSchema,
  mandateId: z.string().trim().min(1).max(MANDATE_ID_MAX),
  finalidade: z.string().trim().max(500).nullable(),
  consentAt: z.string().datetime().nullable(),
  active: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const documentAutoProtocolSchema = z.object({
  clientId: idSchema,
  obligationId: idSchema,
  enabled: z.boolean(),
  updatedAt: z.string().datetime(),
})

export const mandatePairSchema = z.object({ clientId: idSchema, obligationId: idSchema })
export const mandateUpsertSchema = mandatePairSchema.extend({
  mandateId: z.string().trim().min(1).max(MANDATE_ID_MAX),
  finalidade: z.string().trim().max(500).nullish(),
  consentAt: z.string().datetime().nullish(),
})
export const mandateListSchema = z.object({ clientId: idSchema.optional() }).optional()
export const autoProtocolSetSchema = mandatePairSchema.extend({ enabled: z.boolean() })

/* --- retenção e purga (A1/retention.ts) ------------------------------------ */

export const purgeReasonSchema = z.enum([
  'documents-retention',
  'metadata-retention',
  'protocol-registered',
  'within-retention',
  'status-excluded',
  'invalid-date',
])
export const purgeEntrySchema = z.object({
  id: idSchema,
  clientId: idSchema,
  obligationId: idSchema.nullable(),
  status: z.enum(FILE_STATUSES),
  protocolStatus: z.enum(FILE_PROTOCOL_STATUSES),
  archivedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  fileId: idSchema,
  ageDays: z.number().int(),
  reason: purgeReasonSchema,
})
export const purgePlanSchema = z.object({
  generatedAt: z.string().datetime(),
  retentionDays: z.number().int().min(1),
  metadataRetentionDays: z.number().int().min(1),
  documents: z.array(purgeEntrySchema),
  metadata: z.array(purgeEntrySchema),
  keep: z.array(purgeEntrySchema),
})
export const purgeResultSchema = z.object({
  documentsPurged: z.number().int().min(0),
  metadataPurged: z.number().int().min(0),
  skipped: z.number().int().min(0),
  plan: purgePlanSchema,
})

export { filesRootSchema }

/* ---------------------------------------------------------------------------
 * Obrigações — schemas
 * ------------------------------------------------------------------------- */

const dateOnlySchema = z.string().refine(isDateOnly, 'Informe uma data válida (AAAA-MM-DD)')

export const departmentInputSchema = z.object({
  name: z.string().trim().min(1, 'Informe o nome do departamento').max(120),
  description: z.string().trim().max(500).nullish(),
  active: z.boolean().optional(),
})
export const departmentUpdateSchema = departmentInputSchema.partial()
export const departmentIdSchema = z.object({ id: idSchema })
export const departmentSetActiveSchema = z.object({
  id: idSchema,
  active: z.boolean(),
})

const siglaSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(1, 'Informe a sigla')
  .max(12, 'A sigla deve ter no máximo 12 caracteres')
  .regex(/^[A-Z0-9.\-/]+$/, 'Use apenas letras, números, ponto, hífen e barra na sigla')

const nullableInt = z.number().int().nullable().optional()

export const obligationInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Informe o nome da obrigação').max(160),
    sigla: siglaSchema,
    description: z.string().trim().max(500).nullish(),
    departmentId: idSchema,
    recurrence: z.enum(RECURRENCE_TYPES),
    dueRule: z.enum(['dia_fixo', 'dia_util']).nullable().optional(),
    diaFixo: nullableInt,
    diaUtil: nullableInt,
    mesReferencia: nullableInt,
    antecedenciaNotificacaoDias: z.number().int().min(0).max(90).default(7),
    active: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    for (const issue of obligationRuleIssues(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue })
    }
  })

export const obligationUpdateSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  sigla: siglaSchema.optional(),
  description: z.string().trim().max(500).nullish(),
  departmentId: idSchema.optional(),
  recurrence: z.enum(RECURRENCE_TYPES).optional(),
  dueRule: z.enum(['dia_fixo', 'dia_util']).nullable().optional(),
  diaFixo: nullableInt,
  diaUtil: nullableInt,
  mesReferencia: nullableInt,
  antecedenciaNotificacaoDias: z.number().int().min(0).max(90).optional(),
  active: z.boolean().optional(),
})

export const obligationFilterSchema = z
  .object({
    search: z.string().max(200).optional(),
    departmentId: z.string().max(120).optional(),
    recurrence: z.enum([...RECURRENCE_TYPES, 'all']).optional(),
    active: z.enum(['active', 'inactive', 'all']).optional(),
  })
  .optional()

export const obligationIdSchema = z.object({ id: idSchema })
export const obligationSetActiveSchema = z.object({
  id: idSchema,
  active: z.boolean(),
})

export const obligationGroupInputSchema = z.object({
  name: z.string().trim().min(1, 'Informe o nome do grupo').max(120),
  description: z.string().trim().max(500).nullish(),
  obligationIds: z.array(idSchema).max(300).default([]),
})
export const obligationGroupUpdateSchema = obligationGroupInputSchema.partial()
export const obligationGroupIdSchema = z.object({ id: idSchema })

export const applyGroupSchema = z.object({
  groupId: idSchema,
  clientIds: z.array(idSchema).min(1, 'Selecione ao menos um cliente').max(500),
  dataInicio: dateOnlySchema.nullish(),
})

export const setLinkSchema = z.object({
  clientId: idSchema,
  obligationId: idSchema,
  active: z.boolean(),
  dataInicio: dateOnlySchema.optional(),
  /** Enviar aviso por e-mail ao cliente quando a guia for protocolada. */
  sendToClient: z.boolean().optional(),
})
export const updateLinkSchema = z.object({
  id: idSchema,
  dataInicio: dateOnlySchema.optional(),
  dataFim: dateOnlySchema.nullish(),
  active: z.boolean().optional(),
  sendToClient: z.boolean().optional(),
})
export const removeLinkSchema = z.object({ id: idSchema })
export const listLinksByClientSchema = z.object({ clientId: idSchema })

export const pasteLinksSchema = z.object({
  targetClientId: idSchema,
  obligationIds: z.array(idSchema).min(1).max(500),
  dataInicio: dateOnlySchema.nullish(),
})

export const markNotificationReadSchema = z.object({ id: idSchema })
export const clearReadNotificationsSchema = z.object({}).optional()

export const monthOverviewSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Informe o mês no formato AAAA-MM'),
})

export const setDeliverySchema = z.object({
  clientId: idSchema,
  obligationId: idSchema,
  dueDate: dateOnlySchema,
  delivered: z.boolean(),
})

export const holidayInputSchema = z.object({
  date: dateOnlySchema,
  name: z.string().trim().min(1, 'Informe o nome do feriado').max(120),
  icon: z.enum(EXTRA_HOLIDAY_ICONS).nullish(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Informe uma cor em hexadecimal (#RRGGBB)')
    .nullish(),
})
export const holidayIdSchema = z.object({ id: idSchema })

/** PDF de relatório timbrado gerado no renderer (bytes em base64). */
export const reportSavePdfSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  // 5 MB binários ≈ 6.7 MB em base64 — deixa uma margem pequena.
  dataBase64: z.string().min(8).max(7_000_000),
  trackingCode: z.string().trim().max(40).optional(),
  title: z.string().trim().max(200).optional(),
})

export interface ReportSavePdfResult {
  path: string
  trackingCode: string | null
  /** Cópia(rastreável) gravada pelo módulo Arquivos, quando disponível. */
  storedRelativePath: string | null
}

/**
 * Busca das saídas geradas na aba "Arquivos gerados" da auditoria. Busca aceita
 * código PV completo ou trecho, título e nome de arquivo — todos normalizados
 * para maiúsculas no repositório.
 */
export const generatedArtifactFilterSchema = z
  .object({
    search: z.string().max(120).optional(),
    kind: z.enum(['pdf', 'csv', 'json', 'all']).optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    limit: z.number().int().min(1).max(200),
    offset: z.number().int().min(0).default(0),
  })
  .default({ limit: 50, offset: 0 })

export const generatedArtifactIdSchema = z.object({ id: idSchema })

export const appUnlockSchema = z.object({}).optional()

export interface DownloadProgress {
  id: string
  filename: string
  state: 'started' | 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  receivedBytes: number
  totalBytes: number
  savePath: string | null
  /** Sessão de origem quando identificável (isola capturas entre empresas). */
  sessionId?: string
}

/* ---------------------------------------------------------------------------
 * Módulo de E-mail
 * ------------------------------------------------------------------------- */

export const emailProviderSchema = z.enum(['zoho', 'google', 'microsoft', 'outlook', 'generic'])
export const emailAuthKindSchema = z.enum(['password', 'app_password', 'oauth2'])
export const emailTransportSchema = z.enum(['smtp_imap', 'microsoft_graph'])

const emailAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .refine((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'E-mail inválido')

/**
 * Senha/senha de app: trim nas pontas remove o espaço invisível de colar —
 * causa clássica de "senha inválida" com a senha certa. Espaços internos de
 * senha de app são removidos no wizard (agrupamento de exibição do provedor).
 */
const emailPasswordSchema = z
  .string()
  .max(1024)
  .transform((value) => value.trim())
  .pipe(z.string().min(1).max(1024))

export const emailAccountInputSchema = z.object({
  label: z.string().trim().min(1).max(80),
  provider: emailProviderSchema,
  emailAddress: emailAddressSchema,
  displayName: z.string().trim().max(120).optional().nullable(),
  authKind: emailAuthKindSchema,
  transport: emailTransportSchema.optional(),
  smtpHost: z.string().trim().max(255).optional().nullable(),
  smtpPort: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .refine((port) => port !== 25, 'A porta 25 é bloqueada')
    .optional()
    .nullable(),
  smtpSecure: z.boolean().optional(),
  imapHost: z.string().trim().max(255).optional().nullable(),
  imapPort: z.number().int().min(1).max(65535).optional().nullable(),
  imapSecure: z.boolean().optional(),
  /** false = somente envio: não tenta sincronizar a caixa. */
  receiveEnabled: z.boolean().optional(),
  region: z.string().trim().max(40).optional().nullable(),
  /** Senha ou senha de app; nunca volta do Main. Trim remove espaço colado por engano. */
  password: emailPasswordSchema.optional(),
  isDefault: z.boolean().optional(),
})

export const emailAccountUpdateSchema = emailAccountInputSchema.partial().extend({ id: idSchema })

/**
 * Teste de conexão com rascunho ainda não salvo (assistente de configuração):
 * valida o servidor SMTP com as credenciais digitadas sem persistir nada.
 */
export const emailAccountTestDraftSchema = z.object({
  emailAddress: emailAddressSchema,
  /** Contexto de diagnóstico (preset escolhido); não afeta o teste. */
  provider: emailProviderSchema.optional(),
  authKind: emailAuthKindSchema,
  smtpHost: z.string().trim().max(255).optional().nullable(),
  smtpPort: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .refine((port) => port !== 25, 'A porta 25 é bloqueada')
    .optional()
    .nullable(),
  smtpSecure: z.boolean().optional(),
  imapHost: z.string().trim().max(255).optional().nullable(),
  imapPort: z.number().int().min(1).max(65535).optional().nullable(),
  imapSecure: z.boolean().optional(),
  /** false = somente envio: o teste não valida o IMAP. */
  receiveEnabled: z.boolean().optional(),
  password: emailPasswordSchema,
})
export const emailAccountIdSchema = z.object({ id: idSchema })

/** Configuração do app OAuth do Google: ID público + segredo (vai ao cofre). */
export const emailGoogleOAuthSetConfigSchema = z.object({
  clientId: z.string().trim().min(1).max(255),
  /** '' = remover o segredo antigo; cliente Desktop pode funcionar só com PKCE. */
  clientSecret: z.string().trim().max(1024).optional(),
})

/** Configuração do app OAuth da Microsoft/Azure (mesmo formato do Google). */
export const emailMicrosoftOAuthSetConfigSchema = emailGoogleOAuthSetConfigSchema

/** Inicia (ou reconecta) o login Google; com accountId, atualiza tokens dela. */
export const emailGoogleOAuthStartSchema = z.object({
  accountId: idSchema.optional(),
  loginHint: emailAddressSchema.optional(),
})

/** Inicia (ou reconecta) o login Microsoft; com accountId, atualiza tokens dela. */
export const emailMicrosoftOAuthStartSchema = emailGoogleOAuthStartSchema

/** Cancela a espera do consentimento OAuth em andamento. */
export const emailOAuthCancelSchema = z.object({
  provider: z.enum(['google', 'microsoft']),
})

/** Estado de configuração do OAuth do Google — só booleanos, nunca o segredo. */
export interface EmailGoogleOAuthStatus {
  configured: boolean
  clientIdConfigured: boolean
  secretConfigured: boolean
  /** Origem do Client ID efetivo; env tem prioridade sobre o valor salvo. */
  clientIdSource?: 'env' | 'settings' | null
}
export const emailMessageListSchema = z
  .object({
    accountId: idSchema.optional(),
    folder: z.string().trim().max(120).optional(),
    clientId: idSchema.optional(),
    query: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    before: z.string().datetime().optional(),
  })
  .optional()
export const emailMessageGetSchema = z.object({ id: idSchema })
export const emailSendSchema = z.object({
  accountId: idSchema.optional(),
  to: z.array(emailAddressSchema).min(1).max(20),
  cc: z.array(emailAddressSchema).max(20).optional(),
  bcc: z.array(emailAddressSchema).max(20).optional(),
  subject: z.string().trim().min(1).max(300),
  body: z.string().min(1).max(100_000),
  inReplyTo: z.string().max(500).optional(),
  documentFileIds: z.array(idSchema).max(10).optional(),
})
export const emailOutboxActionSchema = z.object({ id: idSchema })
export const emailOutboxListSchema = z
  .object({
    status: z.enum(['queued', 'sending', 'sent', 'failed', 'attention', 'cancelled']).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .optional()

export const emailBroadcastInputSchema = z.object({
  title: z.string().trim().min(1).max(160),
  channel: z.enum(['email', 'whatsapp', 'both']).default('email'),
  subject: z.string().trim().max(300).optional().nullable(),
  body: z.string().min(1).max(100_000),
  templateKey: z.string().trim().max(120).optional().nullable(),
  scheduledAt: z.string().datetime().optional().nullable(),
})
export const emailBroadcastIdSchema = z.object({ id: idSchema })
export const emailBroadcastPreviewSchema = z.object({
  channel: z.enum(['email', 'whatsapp', 'both']).default('email'),
})
export const emailScheduleInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['broadcast', 'delivery_notice', 'delivery_documents']),
  payload: z.record(z.string(), z.unknown()).optional(),
  recurrence: z.enum(['once', 'daily', 'weekly', 'monthly']),
  runAt: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM'),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional().nullable(),
  dayOfMonth: z.number().int().min(1).max(31).optional().nullable(),
})
export const emailScheduleUpdateSchema = emailScheduleInputSchema.partial().extend({ id: idSchema })
export const emailScheduleToggleSchema = z.object({ id: idSchema, enabled: z.boolean() })
export const emailScheduleIdSchema = z.object({ id: idSchema })

// ---------------------------------------------------------------------------
// Orquestrador autônomo da coleta de saída — painel de autonomia (leitura).
//
// Contrato honesto do KPI: ou é `medido` (valor numérico + fonte, com evidência
// obrigatória quando o valor é zero) ou é `nao-medido` (valor null e motivo
// obrigatório). Um zero sem evidência é recusado pelo próprio schema: é a
// regra do zero silencioso expressa no contrato.
// ---------------------------------------------------------------------------

export const dfeAutonomiaKpiIdSchema = z.enum([
  'K1',
  'K2',
  'K3',
  'K4',
  'K5',
  'K6',
  'K7',
  'K8',
  'K9',
  'K10',
])

export const dfeAutonomiaKpiSchema = z
  .object({
    id: dfeAutonomiaKpiIdSchema,
    titulo: z.string().min(1).max(120),
    estado: z.enum(['medido', 'nao-medido']),
    /** null quando nao-medido — nunca 0 por ausência de fonte. */
    valor: z.number().nullable(),
    unidade: z.enum(['contagem', 'porcentagem', 'milissegundos']).nullable(),
    meta: z.string().max(120).nullable(),
    fonte: z.string().max(200).nullable(),
    /** Obrigatório quando nao-medido: por que não há medida. */
    motivo: z.string().max(600).nullable(),
    /** Ressalva de leitura quando medido (ex.: piso do censo). */
    observacao: z.string().max(600).nullable(),
    evidencia: z.array(z.string().min(1).max(300)).max(20),
    amostras: z.number().int().nonnegative().nullable(),
  })
  .strict()
  .superRefine((kpi, ctx) => {
    if (kpi.estado === 'medido') {
      if (kpi.valor === null) {
        ctx.addIssue({ code: 'custom', message: `${kpi.id}: medido exige valor`, path: ['valor'] })
      }
      if (kpi.unidade === null) {
        ctx.addIssue({
          code: 'custom',
          message: `${kpi.id}: medido exige unidade`,
          path: ['unidade'],
        })
      }
      if (kpi.motivo !== null) {
        ctx.addIssue({
          code: 'custom',
          message: `${kpi.id}: medido não carrega motivo de não-medida`,
          path: ['motivo'],
        })
      }
      if (kpi.valor === 0 && kpi.evidencia.length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: `${kpi.id}: zero exige evidência (zero silencioso proibido)`,
          path: ['evidencia'],
        })
      }
    } else {
      if (kpi.valor !== null) {
        ctx.addIssue({
          code: 'custom',
          message: `${kpi.id}: nao-medido não pode carregar valor`,
          path: ['valor'],
        })
      }
      if (kpi.unidade !== null) {
        ctx.addIssue({
          code: 'custom',
          message: `${kpi.id}: nao-medido não pode carregar unidade`,
          path: ['unidade'],
        })
      }
      if (!kpi.motivo) {
        ctx.addIssue({
          code: 'custom',
          message: `${kpi.id}: nao-medido exige motivo`,
          path: ['motivo'],
        })
      }
    }
  })

export const dfeAutonomiaMttrClasseSchema = z
  .object({
    classe: z.string().min(1).max(60),
    amostras: z.number().int().positive(),
    p50Ms: z.number().nonnegative(),
    p90Ms: z.number().nonnegative(),
  })
  .strict()

export const dfeAutonomiaMttrSchema = z.discriminatedUnion('estado', [
  z
    .object({
      estado: z.literal('medido'),
      janelaDias: z.number().int().positive(),
      amostras: z.number().int().positive(),
      p50Ms: z.number().nonnegative(),
      p90Ms: z.number().nonnegative(),
      porClasse: z.array(dfeAutonomiaMttrClasseSchema).max(50),
    })
    .strict(),
  z
    .object({
      estado: z.literal('nao-medido'),
      motivo: z.string().min(1).max(600),
    })
    .strict(),
])

export const dfeAutonomiaOrcamentoSchema = z
  .object({
    dimensao: z.string().min(1).max(40),
    chave: z.string().min(1).max(160),
    contagem: z.number().int().nonnegative(),
    limite: z.number().int().positive(),
    restantes: z.number().int().nonnegative(),
    janelaInicio: z.string().nullable(),
    bloqueadoAte: z.string().nullable(),
    atualizadoEm: z.string().min(1),
  })
  .strict()

export const dfeAutonomiaReconciliacaoSchema = z.discriminatedUnion('estado', [
  z
    .object({
      estado: z.literal('medido'),
      dimensao: z.string().min(1),
      chave: z.string().min(1),
      orcamentoContagem: z.number().int().nonnegative(),
      portalUsadas: z.number().int().nonnegative(),
      /** orçamento − portal: > 0 sugere débito duplo; < 0, contador separado. */
      divergencia: z.number().int(),
      /** As duas janelas começam no mesmo instante? Sem isso a diferença é só indício. */
      janelaAlinhada: z.boolean(),
    })
    .strict(),
  z
    .object({
      estado: z.literal('nao-medido'),
      motivo: z.string().min(1).max(600),
    })
    .strict(),
])

export const dfeAutonomiaJanelaSchema = z
  .object({
    servico: z.string().min(1),
    janelaInicio: z.string().min(1),
    usadas: z.number().int().nonnegative(),
    limite: z.number().int().positive(),
    restantes: z.number().int().nonnegative(),
    bloqueadoAte: z.string().nullable(),
    ultimoErro: z.string().nullable(),
    reconciliacao: dfeAutonomiaReconciliacaoSchema,
  })
  .strict()

export const dfeAutonomiaCensoItemSchema = z
  .object({
    fingerprint: z.string().min(1),
    classe: z.string().min(1),
    lane: z.string().nullable(),
    httpStatus: z.number().int().nullable(),
    cstat: z.string().nullable(),
    ocorrencias: z.number().int().positive(),
    primeiraEm: z.string().min(1),
    ultimaEm: z.string().min(1),
  })
  .strict()

export const dfeAutonomiaCensoSchema = z
  .object({
    abertos: z.number().int().nonnegative(),
    porClasse: z.array(
      z.object({ classe: z.string().min(1), total: z.number().int().positive() }).strict(),
    ),
    itens: z.array(dfeAutonomiaCensoItemSchema).max(50),
  })
  .strict()

export const dfeAutonomiaEstacionamentoSchema = z
  .object({
    total: z.number().int().nonnegative(),
    porEstado: z.array(
      z.object({ estado: z.string().min(1), total: z.number().int().positive() }).strict(),
    ),
    porMotivo: z.array(
      z.object({ motivo: z.string().min(1), total: z.number().int().positive() }).strict(),
    ),
  })
  .strict()

export const dfeAutonomiaFilaSchema = z
  .object({
    totalCasos: z.number().int().nonnegative(),
    ativos: z.number().int().nonnegative(),
    devidosAgora: z.number().int().nonnegative(),
    limbo: z.number().int().nonnegative(),
    terminaisSemEvidencia: z.number().int().nonnegative(),
    proximoEm: z.string().nullable(),
    porEstado: z.array(
      z.object({ estado: z.string().min(1), total: z.number().int().positive() }).strict(),
    ),
  })
  .strict()

export const dfeAutonomiaDuplicidadeSchema = z
  .object({
    totalExcedente: z.number().int().nonnegative(),
    grupos: z
      .array(
        z
          .object({
            companyId: z.string().min(1),
            chaveAcesso: z.string().min(1),
            ambiente: z.string().min(1),
            total: z.number().int().min(2),
          })
          .strict(),
      )
      .max(50),
  })
  .strict()

export const dfeAutonomiaSnapshotSchema = z
  .object({
    geradoEm: z.string().min(1),
    modo: z.enum(['off', 'shadow', 'on']),
    kpis: z.array(dfeAutonomiaKpiSchema).length(10),
    mttr: dfeAutonomiaMttrSchema,
    censo: dfeAutonomiaCensoSchema,
    estacionamento: dfeAutonomiaEstacionamentoSchema,
    fila: dfeAutonomiaFilaSchema,
    janela: dfeAutonomiaJanelaSchema,
    orcamentos: z.array(dfeAutonomiaOrcamentoSchema).max(200),
    duplicidade: dfeAutonomiaDuplicidadeSchema,
  })
  .strict()
  .superRefine((snapshot, ctx) => {
    const ids = new Set(snapshot.kpis.map((kpi) => kpi.id))
    if (ids.size !== snapshot.kpis.length) {
      ctx.addIssue({ code: 'custom', message: 'KPIs repetidos no snapshot', path: ['kpis'] })
    }
  })

export type DfeAutonomiaKpi = z.infer<typeof dfeAutonomiaKpiSchema>
export type DfeAutonomiaMttr = z.infer<typeof dfeAutonomiaMttrSchema>
export type DfeAutonomiaSnapshot = z.infer<typeof dfeAutonomiaSnapshotSchema>

// ---------------------------------------------------------------------------
// Orquestrador autônomo da coleta de saída — mandato e kill switch em runtime.
//
// O estado é persistido no banco (settings, chave própria) e toda escrita passa
// por um canal IPC auditado: pausar/retomar global, pausar/retomar por empresa e
// fixar o modo por empresa (piloto: uma empresa `on` com as demais em
// `shadow`/`off`). O modo do ambiente continua sendo o teto: `AURUMBIT_ORQUESTRADOR=off`
// desliga o worker no boot e nenhum override o ressuscita.
// ---------------------------------------------------------------------------

export const dfeOrquestradorModoSchema = z.enum(['off', 'shadow', 'on'])
export type DfeOrquestradorModo = z.infer<typeof dfeOrquestradorModoSchema>

/** Quem pausou, por quê e quando: o mandato é sempre datado e atribuído. */
export const dfeOrquestradorPausaSchema = z
  .object({
    motivo: z.string().trim().min(1).max(500),
    ator: z.string().trim().min(1).max(120),
    em: z.string().min(1).max(40),
  })
  .strict()

export const dfeOrquestradorEmpresaControleSchema = z
  .object({
    /** Pausa vigente da empresa (null = sem pausa). */
    pausa: dfeOrquestradorPausaSchema.nullable(),
    /** Override do modo (null = herda o modo do ambiente). */
    modo: dfeOrquestradorModoSchema.nullable(),
  })
  .strict()

/** Estado persistido. Versão 1: qualquer mudança de forma exige nova versão. */
export const dfeOrquestradorControlesSchema = z
  .object({
    versao: z.literal(1),
    pausaGlobal: dfeOrquestradorPausaSchema.nullable(),
    empresas: z.record(z.string().min(1).max(64), dfeOrquestradorEmpresaControleSchema),
    /** null = nunca configurado (não é "agora"). */
    atualizadoEm: z.string().min(1).max(40).nullable(),
  })
  .strict()

export const dfeOrquestradorControleEmpresaViewSchema = z
  .object({
    companyId: z.string().min(1),
    nome: z.string().nullable(),
    /** Override fixado (null = herda). */
    modoConfigurado: dfeOrquestradorModoSchema.nullable(),
    /** Modo resolvido para a empresa (override ?? ambiente), sem considerar pausa. */
    modoEfetivo: dfeOrquestradorModoSchema,
    pausa: dfeOrquestradorPausaSchema.nullable(),
    /** Pausa global ou da empresa: a execução está parada. */
    pausada: z.boolean(),
  })
  .strict()

export const dfeOrquestradorControlesViewSchema = z
  .object({
    modoAmbiente: dfeOrquestradorModoSchema,
    /** Modo de despacho do worker agora (pausa global ⇒ off). */
    modoEfetivo: dfeOrquestradorModoSchema,
    pausaGlobal: dfeOrquestradorPausaSchema.nullable(),
    empresas: z.array(dfeOrquestradorControleEmpresaViewSchema).max(5000),
    atualizadoEm: z.string().min(1).nullable(),
    /** Mandato persistido ilegível: fail-closed, nenhuma empresa coleta. */
    mandatoCorrompido: z.boolean(),
    /** Motivo legível quando o mandato está ilegível (null = legível). */
    motivoMandato: z.string().nullable(),
  })
  .strict()

export const dfeOrquestradorPausaInputSchema = z
  .object({
    escopo: z.enum(['global', 'empresa']),
    companyId: z.string().min(1).max(64).optional(),
    motivo: z.string().trim().min(1).max(500),
    ator: z.string().trim().min(1).max(120),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.escopo === 'empresa' && !input.companyId) {
      ctx.addIssue({
        code: 'custom',
        message: 'pausa por empresa exige companyId',
        path: ['companyId'],
      })
    }
  })

export const dfeOrquestradorRetomadaInputSchema = z
  .object({
    escopo: z.enum(['global', 'empresa']),
    companyId: z.string().min(1).max(64).optional(),
    ator: z.string().trim().min(1).max(120),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.escopo === 'empresa' && !input.companyId) {
      ctx.addIssue({
        code: 'custom',
        message: 'retomada por empresa exige companyId',
        path: ['companyId'],
      })
    }
  })

export const dfeOrquestradorModoEmpresaInputSchema = z
  .object({
    companyId: z.string().min(1).max(64),
    /** null limpa o override e a empresa volta a herdar o modo do ambiente. */
    modo: dfeOrquestradorModoSchema.nullable(),
    motivo: z.string().trim().min(1).max(500),
    ator: z.string().trim().min(1).max(120),
  })
  .strict()

export type DfeOrquestradorControles = z.infer<typeof dfeOrquestradorControlesSchema>
export type DfeOrquestradorControlesView = z.infer<typeof dfeOrquestradorControlesViewSchema>
export type DfeOrquestradorControleEmpresaView = z.infer<
  typeof dfeOrquestradorControleEmpresaViewSchema
>
export type DfeOrquestradorPausa = z.infer<typeof dfeOrquestradorPausaSchema>
export type DfeOrquestradorPausaInput = z.infer<typeof dfeOrquestradorPausaInputSchema>
export type DfeOrquestradorRetomadaInput = z.infer<typeof dfeOrquestradorRetomadaInputSchema>
export type DfeOrquestradorModoEmpresaInput = z.infer<typeof dfeOrquestradorModoEmpresaInputSchema>

// ---------------------------------------------------------------------------
// Captcha / requer-humano: uma linha por EMPRESA, retomada EXPLÍCITA.
//
// Captcha nunca é resolvido automaticamente: o job sai da fila automática como
// `requer-humano` (portal SEFAZ-CE) ou `requer_humano` (fila de chaves/SVRS) e
// só volta por decisão humana confirmada. Retomar reenfileira os jobs da
// empresa (ou de todas), preservando o histórico; se o portal pedir captcha de
// novo, eles voltam a estacionar em vez de girar em retry.
// ---------------------------------------------------------------------------

export const dfeRequerHumanoGrupoSchema = z
  .object({
    companyId: z.string().min(1),
    companyName: z.string().nullable(),
    /** Fonte que estacionou os jobs: fila do portal CE ou fila de chaves (SVRS). */
    portal: z.enum(['SEFAZ-CE', 'SVRS']),
    /** Motivos distintos do grupo, resumidos (o total conta todos os jobs). */
    motivos: z.array(z.string().min(1).max(8000)).max(20),
    total: z.number().int().positive(),
    proximaVerificacao: z.string().nullable(),
  })
  .strict()

export const dfeRequerHumanoSnapshotSchema = z
  .object({
    geradoEm: z.string().min(1),
    total: z.number().int().nonnegative(),
    grupos: z.array(dfeRequerHumanoGrupoSchema).max(5000),
  })
  .strict()

export const dfeRequerHumanoRetomarInputSchema = z
  .object({
    /** Ausente = recolocar na fila os jobs de TODAS as empresas. */
    companyId: z.string().min(1).max(64).optional(),
    /**
     * Fonte/portal do grupo (`SEFAZ-CE` = fila do portal; `SVRS` = fila de
     * chaves estacionada por captcha do Portal SVRS). Ausente = ambas.
     */
    portal: z.enum(['SEFAZ-CE', 'SVRS']).optional(),
    /** Confirmação explícita: nada é retomado por engano ou em retry automático. */
    confirmado: z.literal(true),
  })
  .strict()

export const dfeRequerHumanoRetomarResultSchema = z
  .object({
    retomados: z.number().int().nonnegative(),
    ignorados: z.number().int().nonnegative(),
  })
  .strict()

export type DfeRequerHumanoGrupo = z.infer<typeof dfeRequerHumanoGrupoSchema>
export type DfeRequerHumanoSnapshot = z.infer<typeof dfeRequerHumanoSnapshotSchema>
export type DfeRequerHumanoRetomarInput = z.infer<typeof dfeRequerHumanoRetomarInputSchema>
export type DfeRequerHumanoRetomarResult = z.infer<typeof dfeRequerHumanoRetomarResultSchema>

// ---------------------------------------------------------------------------
// Resolução manual do captcha do Portal SVRS (sessão visível no app).
//
// O renderer só pede a abertura (empresa e, opcionalmente, o job): o main
// deriva chave/modelo/certificado do banco, abre a janela do portal com a
// chave pré-preenchida e captura a resposta quando o operador enviar. O
// captcha é resolvido pelo humano na janela — nunca pelo código.
// ---------------------------------------------------------------------------

export const dfeabrirPortalCaptchaSvrsInputSchema = z
  .object({
    companyId: z.string().min(1).max(64),
    /** Job específico `requer_humano`; ausente = o mais antigo da empresa. */
    jobId: z.string().min(1).max(64).optional(),
  })
  .strict()

export const dfeabrirPortalCaptchaSvrsResultSchema = z
  .object({
    sessionId: z.string().min(1),
    jobId: z.string().min(1),
    /** true quando uma resolução já estava em andamento e só foi focada. */
    reused: z.boolean(),
  })
  .strict()

export type DfeabrirPortalCaptchaSvrsInput = z.infer<typeof dfeabrirPortalCaptchaSvrsInputSchema>
export type DfeabrirPortalCaptchaSvrsResult = z.infer<typeof dfeabrirPortalCaptchaSvrsResultSchema>

// ---------------------------------------------------------------------------
// Retomada de quarentena: uma tentativa explícita e auditada por item.
//
// Sucesso aplica o XML e resolve a quarentena; falha registra a tentativa e a
// quarentena continua aberta (nada é apagado). O resultado devolve o estado
// posterior para a UI nunca afirmar sucesso sem prova.
// ---------------------------------------------------------------------------

export const dfeQuarantineRetomarInputSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    ator: z.string().trim().min(1).max(120),
    motivo: z.string().trim().min(1).max(500),
    confirmado: z.literal(true),
  })
  .strict()

export const dfeQuarantineRetomarResultSchema = z
  .object({
    ok: z.boolean(),
    motivo: z.string().max(600).nullable(),
    documentId: z.string().nullable(),
    evento: z.boolean(),
    quarentenaResolvida: z.boolean(),
    /** Estado da quarentena depois da tentativa: falha continua `open`. */
    status: z.enum(['open', 'resolved']).nullable(),
  })
  .strict()

export type DfeQuarantineRetomarInput = z.infer<typeof dfeQuarantineRetomarInputSchema>
export type DfeQuarantineRetomarResult = z.infer<typeof dfeQuarantineRetomarResultSchema>

export interface AurumBitPortalEvents {
  onSessionsChanged(callback: (sessions: PortalSession[]) => void): () => void
  onCertificatesChanged(callback: () => void): () => void
  onClientsChanged(callback: () => void): () => void
  onCredentialsChanged(callback: () => void): () => void
  onClientsRefreshProgress(callback: (progress: ClientBrasilApiRefreshProgress) => void): () => void
  onServicesChanged(callback: () => void): () => void
  onImportProgress(callback: (progress: ImportProgressEvent) => void): () => void
  onDownloadProgress(callback: (progress: DownloadProgress) => void): () => void
  onAppLocked(callback: (locked: boolean) => void): () => void
  onSessionError(callback: (event: SessionErrorEvent) => void): () => void
  onUpdateStatus(callback: (result: UpdateCheckResult) => void): () => void
  onObligationsChanged(callback: () => void): () => void
  onNotificationsChanged(callback: (payload: { created: number } | null) => void): () => void
  onWizardProgress(
    callback: (progress: {
      wizardId: string
      stepCount: number
      screen: number
      gaps: number
    }) => void,
  ): () => void
  // Opcionais até o preload ser estendido (A3).
  onFilesChanged?(callback: () => void): () => void
  onFilesProgress?(callback: (progress: FilesProgressEvent) => void): () => void
  onFilesFoldersProgress?(callback: (progress: ClientFoldersProgressEvent) => void): () => void
  onTemplatesChanged?(callback: () => void): () => void
  onFilesWatcherDetected?(callback: (event: FilesWatcherDetectedEvent) => void): () => void
  onObligationsDocumentsChanged?(
    callback: (payload: ObligationsDocumentsChangedEvent) => void,
  ): () => void
  onMandatesChanged?(callback: () => void): () => void
  onNfseChanged?(callback: () => void): () => void
  onDfeProgress?(callback: (progress: unknown) => void): () => void
  onDfeChanged?(callback: (payload?: unknown) => void): () => void
  onEmailChanged?(callback: () => void): () => void
  /** URL de consentimento OAuth assim que o servidor local estiver pronto. */
  onEmailOAuthUrl?(callback: (payload: { url: string; redirectUri?: string }) => void): () => void
  onEmailSyncProgress?(
    callback: (progress: {
      accountId: string
      folder: string
      fetched: number
      stored: number
      error: string | null
    }) => void,
  ): () => void
  onEmailOutboxChanged?(callback: () => void): () => void
}

export interface AurumBitPortalApi {
  clients: {
    list(filter?: ClientFilter): Promise<Client[]>
    get(id: string): Promise<Client | null>
    create(input: z.input<typeof clientInputSchema>): Promise<Client>
    update(id: string, input: z.input<typeof clientUpdateSchema>): Promise<Client>
    archive(id: string): Promise<Client>
    restore(id: string): Promise<Client>
    exportCsv(): Promise<{ path: string; count: number; trackingCode: string }>
    cnpjLookup(input: z.input<typeof cnpjLookupSchema>): Promise<CnpjLookupResult>
    refreshFromBrasilApi(): Promise<ClientBrasilApiRefreshReport>
    listNotes(clientId: string): Promise<ClientNote[]>
    createNote(input: z.input<typeof clientNoteCreateSchema>): Promise<ClientNote>
    updateNote(input: z.input<typeof clientNoteUpdateSchema>): Promise<ClientNote>
    deleteNote(id: string): Promise<void>
    listContacts(clientId: string): Promise<ClientContact[]>
    createContact(input: z.input<typeof clientContactCreateSchema>): Promise<ClientContact>
    updateContact(
      id: string,
      input: z.input<typeof clientContactUpdateSchema>,
    ): Promise<ClientContact>
    deleteContact(id: string): Promise<void>
    /** Sócios (PF) vinculados a uma PJ. Sem companyId devolve todos. */
    listPartners(filter?: { companyId?: string }): Promise<ClientPartner[]>
    addPartner(input: z.input<typeof clientPartnerCreateSchema>): Promise<ClientPartner>
    removePartner(id: string): Promise<void>
  }
  credentials: {
    list(filter?: CredentialFilter): Promise<Credential[]>
    create(input: CredentialCreateInput): Promise<Credential>
    update(id: string, input: CredentialUpdateInput): Promise<Credential>
    delete(id: string): Promise<void>
    /** Todos os campos declarados, resolvidos em memória (extras já
     * descriptografados). Nada persiste. */
    reveal(id: string): Promise<CredentialRevealResult>
    /** Copia um campo para a área de transferência (limpeza automática).
     * Sem `field`, copia a senha principal. O texto claro não passa pelo
     * renderer — a cópia acontece no processo principal. */
    copy(id: string, field?: string): Promise<{ expiresAt: string }>
    /** Copia um texto arbitrário (ex.: valor revelado na sessão) para a área
     * de transferência COM limpeza automática e auditoria. Limite de 4 KB. */
    copyPlain(value: string): Promise<{ expiresAt: string }>
    generate(options: Partial<PasswordGeneratorOptions>): Promise<GeneratedPassword>
    setDefault(id: string): Promise<Credential>
  }
  certificates: {
    list(filter?: CertificateFilter): Promise<Certificate[]>
    get(id: string): Promise<Certificate | null>
    details(id: string): Promise<CertificateDetails>
    pickPfxFiles(): Promise<string[]>
    import(input: z.input<typeof certificateImportSchema>): Promise<ImportReport>
    importBatch(input: z.input<typeof certificateImportBatchSchema>): Promise<ImportReport>
    listWindows(): Promise<WindowsCertificate[]>
    importFromWindows(input: z.input<typeof importFromWindowsSchema>): Promise<WindowsImportSummary>
    install(id: string): Promise<Certificate>
    uninstall(input: z.input<typeof certificateUninstallSchema>): Promise<Certificate>
    test(id: string): Promise<CertificateTestResult>
    linkClient(input: z.input<typeof certificateLinkSchema>): Promise<Certificate>
    unlinkClient(input: z.input<typeof certificateUnlinkSchema>): Promise<Certificate>
    stats(): Promise<{
      total: number
      expiring: number
      expired: number
      missingWindows: number
      installed: number
    }>
    refreshAll(): Promise<{
      certificates: Certificate[]
      stats: {
        total: number
        expiring: number
        expired: number
        missingWindows: number
        installed: number
      }
    }>
    exportBackup(input: z.input<typeof certificateExportBackupSchema>): Promise<{ path: string }>
  }
  services: {
    list(filter?: ServiceFilter): Promise<Service[]>
    get(id: string): Promise<Service | null>
    create(input: z.input<typeof serviceInputSchema>): Promise<Service>
    update(id: string, input: z.input<typeof serviceUpdateSchema>): Promise<Service>
    delete(id: string): Promise<void>
    duplicate(id: string): Promise<Service>
    restoreBuiltins(): Promise<Service[]>
    fetchLogo(id: string): Promise<Service>
    uploadLogo(id: string): Promise<Service>
  }
  sessions: {
    open(input: SessionOpenRequest): Promise<SessionOpenResult>
    focus(sessionId: string): Promise<void>
    close(sessionId: string): Promise<void>
    list(): Promise<PortalSession[]>
    details(sessionId: string): Promise<SessionDetails | null>
    navigate(sessionId: string, url: string): Promise<void>
    reload(sessionId: string): Promise<void>
    stop(sessionId: string): Promise<void>
    back(sessionId: string): Promise<void>
    forward(sessionId: string): Promise<void>
    setZoom(sessionId: string, zoomFactor: number): Promise<void>
    openExternal(sessionId: string, url?: string): Promise<void>
    getCredentialForManual(
      sessionId: string,
      credentialId: string,
      field: 'username' | 'password',
    ): Promise<{ value: string; expiresAt: string }>
    retryRecipe(sessionId: string): Promise<RecipeTestResult>
    reveal(sessionId: string): Promise<void>
  }
  recipes: {
    get(serviceId: string): Promise<RecipeSummary | null>
    save(input: z.input<typeof recipeSaveSchema>): Promise<RecipeSummary>
    test(serviceId: string): Promise<RecipeTestResult>
    reset(serviceId: string): Promise<RecipeSummary | null>
    reRecord(input: z.input<typeof recipeReRecordSchema>): Promise<{
      wizardId: string
      sessionId: string
    }>
  }
  wizard: {
    startRecord(input: z.input<typeof wizardStartRecordSchema>): Promise<{
      wizardId: string
      sessionId: string
    }>
    state(wizardId: string): Promise<WizardState>
    finish(wizardId: string): Promise<WizardState>
    cancel(wizardId: string): Promise<void>
    save(input: z.input<typeof wizardSaveSchema>): Promise<RecipeSummary>
    discard(wizardId: string): Promise<void>
  }
  pdf: {
    pickFile(): Promise<PickedPdfFile>
    loadPreview(token: string): Promise<PdfPreviewData>
    sign(input: z.input<typeof pdfSignSchema>): Promise<SignPdfResult>
    testTsa(input?: z.input<typeof pdfTestTsaSchema>): Promise<TsaTestResult>
    release(token: string): Promise<void>
    /** Mostra o arquivo assinado no Explorador do Windows. */
    reveal(input: z.input<typeof pdfRevealSchema>): Promise<void>
  }
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
    reset(): Promise<AppSettings>
  }
  reports: {
    savePdf(input: z.input<typeof reportSavePdfSchema>): Promise<ReportSavePdfResult>
  }
  /** Histórico de faturamento consolidado do cliente (por período). */
  revenue: {
    summary(
      input: z.input<typeof revenueSummaryInputSchema>,
    ): Promise<z.output<typeof revenueSummaryResultSchema>>
    protocoledCandidates(
      input: z.input<typeof revenueProtocoledInputSchema>,
    ): Promise<z.output<typeof revenueProtocoledResultSchema>>
    collectProtocoled(
      input: z.input<typeof revenueProtocoledInputSchema>,
    ): Promise<z.output<typeof revenueCollectProtocoledResultSchema>>
  }
  /** Saídas geradas (PDFs timbrados e listagens) rastreáveis na auditoria. */
  generatedArtifacts: {
    list(filter?: GeneratedArtifactFilter): Promise<GeneratedArtifactList>
    reveal(id: string): Promise<void>
  }
  audit: {
    list(filter?: AuditFilter): Promise<AuditPage>
    export(format: 'csv' | 'json', filter?: AuditFilter): Promise<AuditExportResult>
  }
  obligations: {
    listDepartments(): Promise<Department[]>
    createDepartment(input: z.input<typeof departmentInputSchema>): Promise<Department>
    updateDepartment(id: string, input: z.input<typeof departmentUpdateSchema>): Promise<Department>
    setDepartmentActive(id: string, active: boolean): Promise<Department>
    deleteDepartment(id: string): Promise<void>
    listObligations(filter?: ObligationFilter): Promise<Obligation[]>
    createObligation(input: z.input<typeof obligationInputSchema>): Promise<Obligation>
    updateObligation(id: string, input: z.input<typeof obligationUpdateSchema>): Promise<Obligation>
    setObligationActive(id: string, active: boolean): Promise<Obligation>
    deleteObligation(id: string): Promise<void>
    listGroups(): Promise<ObligationGroup[]>
    createGroup(input: z.input<typeof obligationGroupInputSchema>): Promise<ObligationGroup>
    updateGroup(
      id: string,
      input: z.input<typeof obligationGroupUpdateSchema>,
    ): Promise<ObligationGroup>
    deleteGroup(id: string): Promise<void>
    applyGroup(input: ApplyGroupInput): Promise<ApplyGroupResult>
    listLinks(): Promise<ClientObligation[]>
    listLinksByClient(clientId: string): Promise<ClientObligation[]>
    setLink(input: z.input<typeof setLinkSchema>): Promise<SetLinkResult>
    updateLink(input: z.input<typeof updateLinkSchema>): Promise<ClientObligation>
    removeLink(id: string): Promise<void>
    pasteLinks(input: PasteLinksInput): Promise<PasteLinksResult>
    listMonth(input: z.input<typeof monthOverviewSchema>): Promise<ObligationMonthItem[]>
    setDelivery(input: z.input<typeof setDeliverySchema>): Promise<SetDeliveryResult>
    listNotifications(): Promise<NotificationList>
    markNotificationRead(id: string): Promise<void>
    markAllNotificationsRead(): Promise<void>
    clearReadNotifications(): Promise<void>
    listHolidays(): Promise<ExtraHoliday[]>
    addHoliday(input: z.input<typeof holidayInputSchema>): Promise<ExtraHoliday>
    removeHoliday(id: string): Promise<void>
    documents?(input: z.input<typeof obligationsDocumentsSchema>): Promise<{
      ready: DocumentPanelItem[]
      attention: DocumentPanelItem[]
      /** Já protocolados na competência (principal/complementar) — alvos de substituição. */
      protocoled?: DocumentPanelItem[]
      duplicateExists?: boolean
      delivery?: { id: string; completedAt: string; dueDate?: string }
    }>
    protocol?(input: z.input<typeof obligationsProtocolSchema>): Promise<{
      file: FileEntry
      deliveryId?: string
      /** Documento que virou histórico nesta substituição (só o alvo). */
      replacedFileId?: string
    }>
    protocolBatch?(input: z.input<typeof obligationsProtocolBatchSchema>): Promise<{
      done: number
      failed: { fileId: string; errorCode: string }[]
    }>
    /** Reconciliação automática da baixa: confere e autorremedia inconsistências. */
    reconcile?(
      input?: z.input<typeof deliveryReconcileSchema>,
    ): Promise<z.infer<typeof deliveryReconcileReportSchema>>
    /** Último relatório da reconciliação automática (sem executar). */
    reconcileStatus?(): Promise<z.infer<typeof deliveryReconcileReportSchema> | null>
  }
  /** Todas as chamadas exigem cofre desbloqueado e `filesModuleEnabled`.
   * Opcionais até o preload ser estendido (A3). */
  files?: {
    pickRoot(): Promise<RootPreview | null>
    setRoot(input: z.input<typeof filesSetRootSchema>): Promise<FilesRootConfig>
    list(input?: z.input<typeof filesListSchema>): Promise<{
      items: FileEntry[]
      nextCursor?: string
    }>
    reveal(input: z.input<typeof fileIdSchema>): Promise<{ revealed: true }>
    rename(input: z.input<typeof filesRenameSchema>): Promise<FileEntry>
    move(input: z.input<typeof filesMoveSchema>): Promise<FileEntry>
    delete(input: z.input<typeof fileIdSchema>): Promise<{ queuedForPurge: true }>
    restore(input: z.input<typeof fileIdSchema>): Promise<FileEntry>
    purgePreview(): Promise<z.output<typeof purgePlanSchema>>
    purge(): Promise<z.output<typeof purgeResultSchema>>
    clientFolders(input: z.input<typeof clientFoldersInputSchema>): Promise<ClientFoldersView>
    ensureClientFolders?(
      input?: z.input<typeof filesEnsureFoldersSchema>,
    ): Promise<ClientFoldersSeedReport>
    attach(input: z.input<typeof filesAttachSchema>): Promise<FileEntry>
    foldersTree(): Promise<ClientFoldersTreeItem[]>
    rootPreview(input: z.input<typeof filesSetRootSchema>): Promise<RootPreview>
    canonicalSweep(): Promise<{
      checked: number
      moved: number
      alreadyCanonical: number
      skipped: number
      failed: Array<{ fileId: string; errorCode: string }>
    }>
    canonicalPending(): Promise<{ pending: number; sample: string[] }>
    previewDocument?(
      input: z.input<typeof filesPreviewDocumentSchema>,
    ): Promise<StagedDocumentPreview>
    protocolRecords(input?: { limit?: number }): Promise<
      Array<{
        id: string
        fileId: string
        clientId: string
        obligationId: string | null
        competence: string | null
        deliveryId: string | null
        relativePath: string
        storedName: string
        traceCode: string | null
        canonicalized: boolean
        createdAt: string
      }>
    >
    explorer?: {
      list(
        input?: z.input<typeof explorerListSchema>,
      ): Promise<z.output<typeof explorerListResultSchema>>
      createFolder(
        input: z.input<typeof explorerCreateFolderSchema>,
      ): Promise<z.output<typeof explorerEntrySchema>>
      paste(
        input: z.input<typeof explorerPasteSchema>,
      ): Promise<z.output<typeof explorerPasteResultSchema>>
      rename(
        input: z.input<typeof explorerRenameSchema>,
      ): Promise<z.output<typeof explorerRenameResultSchema>>
      remove(
        input: z.input<typeof explorerRemoveSchema>,
      ): Promise<z.output<typeof explorerRemoveResultSchema>>
      reveal(input: z.input<typeof explorerRevealSchema>): Promise<{ revealed: true }>
      read(
        input: z.input<typeof explorerReadSchema>,
      ): Promise<z.output<typeof explorerReadResultSchema>>
      stat(
        input: z.input<typeof explorerStatSchema>,
      ): Promise<z.output<typeof explorerStatResultSchema>>
      download(
        input: z.input<typeof explorerReadSchema>,
      ): Promise<z.output<typeof explorerReadResultSchema>>
    }
  }
  templates?: {
    create(input: z.input<typeof templatesCreateSchema>): Promise<DocumentTemplate>
    list(input?: z.input<typeof templatesListSchema>): Promise<DocumentTemplate[]>
    get(id: string): Promise<DocumentTemplate | null>
    update(input: z.input<typeof templatesUpdateSchema>): Promise<DocumentTemplate>
    delete(input: z.input<typeof templatesDeleteSchema>): Promise<{
      deleted: true
      sourceRemoved: boolean
    }>
    sourcePreview(
      input: z.input<typeof templatesSourcePreviewSchema>,
    ): Promise<DocumentTemplateSourcePreview>
    replicate(input: z.input<typeof templatesReplicateSchema>): Promise<{
      created: number
      skipped: number
    }>
    preview(input: z.input<typeof templatesPreviewSchema>): Promise<{
      pages: number
      anchors: DocumentAnchor[]
    }>
    suggestAnchors(
      input: z.input<typeof templatesSuggestAnchorsSchema>,
    ): Promise<AnchorSuggestion[]>
    extractPreview(input: z.input<typeof templatesExtractPreviewSchema>): Promise<{
      values: AnchorHit[]
      confidence: number
    }>
  }
  /** Motor lexical (conselho) — F3/F6. Opcional até o preload ser estendido. */
  recognition?: {
    rankTemplates(
      input: z.input<typeof recognitionRankTemplatesSchema>,
    ): Promise<z.infer<typeof recognitionRankTemplatesResultSchema>>
    similarCases?(
      input: z.input<typeof recognitionSimilarCasesSchema>,
    ): Promise<z.infer<typeof recognitionSimilarCasesResultSchema>>
  }
  jobs?: {
    submit(input: z.input<typeof jobsSubmitSchema>): Promise<ArchivePreview | JobStatus>
    commit(input: z.input<typeof jobsCommitSchema>): Promise<FileEntry>
    preview(input: z.input<typeof jobsPreviewSchema>): Promise<StagedDocumentPreview>
    discard(
      input: z.input<typeof jobsDiscardSchema>,
    ): Promise<z.output<typeof jobsDiscardResultSchema>>
    status(jobId: string): Promise<JobStatus | null>
    cancel(jobId: string): Promise<JobStatus>
    retry(jobId: string): Promise<JobStatus>
    upload(input: z.input<typeof jobsUploadSchema>): Promise<{ stagingPath: string }>
  }
  /** Opcional até A3 ligar os handlers/preload. */
  mandates?: {
    get(input: z.input<typeof mandatePairSchema>): Promise<DocumentMandate | null>
    upsert(input: z.input<typeof mandateUpsertSchema>): Promise<DocumentMandate>
    list(input?: z.input<typeof mandateListSchema>): Promise<DocumentMandate[]>
    deactivate(input: z.input<typeof mandatePairSchema>): Promise<DocumentMandate | null>
    getAutoProtocol(input: z.input<typeof mandatePairSchema>): Promise<DocumentAutoProtocol | null>
    setAutoProtocol(input: z.input<typeof autoProtocolSetSchema>): Promise<DocumentAutoProtocol>
  }
  nfse?: {
    status(): Promise<unknown>
    coletas: {
      list(clientId?: string | null): Promise<unknown[]>
      import(clientId: string): Promise<unknown>
      /** Busca automatizada de NFS-e tomadas (Entradas) na SEFIN. */
      buscar(input: {
        clientId: string
        competencia?: string
        periodoInicio?: string
        periodoFim?: string
        limite?: number
        certificateId?: string
        ambiente?: 'homologacao' | 'producao'
      }): Promise<{
        encontradas: number
        novas: number
        atualizadas: number
        simulado: boolean
        tomadas: unknown[]
      }>
      /** Ronda de coleta de todas as empresas (Worker NFS-e sob demanda). */
      buscarTodas(input?: { maxEmpresas?: number }): Promise<unknown>
      get(id: string): Promise<unknown>
      remove(id: string): Promise<{ deleted: true }>
      regenerarPdf(
        id: string,
      ): Promise<{ name: string; mime: string; bytesBase64: string; relativePath: string }>
      health(): Promise<{
        ambiente: string
        flags: {
          nfseModuleEnabled: boolean
          dfeNfseEnabled: boolean
          transporteReal: boolean
          producao: boolean
        }
        items: Array<{
          clientId: string
          cnpjConsulta: string
          ambiente: string
          ultNsu: string
          lastSyncAt: string | null
          lastError: string | null
          backoffUntil: string | null
          errorCount: number
          proximoPermitido: string | null
          emBackoff: boolean
        }>
      }>
      counts(clientId?: string | null): Promise<{
        todas: number
        entrada: number
        saida: number
        indefinida: number
      }>
      events(id: string): Promise<
        Array<{
          id: string
          tpEvento: string
          descricaoEvento: string | null
          nSeqEvento: string | null
          dataEvento: string | null
          status: string
          efeito: string | null
          nsu: string | null
          temXml: boolean
          createdAt: string
        }>
      >
    }
  }
  dfe?: {
    documents: {
      list(
        companyId?:
          | string
          | {
              companyId?: string | null
              modelo?: string | null
              status?: string | null
              cfop?: string | null
              search?: string | null
              fromDate?: string | null
              toDate?: string | null
            },
        modelo?: string,
      ): Promise<unknown[]>
      listPage(input?: unknown): Promise<unknown>
      listIds(input?: unknown): Promise<unknown>
      coletaProgresso(input: { companyId?: string | null; chaves: string[] }): Promise<
        Array<{
          chaveAcesso: string
          fase: string
          fonte: string
          detalhe: string | null
          proximaEm: string | null
          tentativas: number
          atualizadoEm: string | null
        }>
      >
      coletaCandidato(input?: { companyId?: string | null }): Promise<{
        chaveAcesso: string
        empresa: string
        modelo: string
        numero: string | null
        serie: string | null
        fase: string
        detalhe: string | null
        tentativas: number
        proximaEm: string | null
        atualizadoEm: string | null
        posicao: number
        naFila: number
        executando: boolean
      } | null>
      partyOptions(input?: unknown): Promise<unknown>
      counts(companyId?: string | null): Promise<unknown>
      get(id: string): Promise<unknown>
      xml(id: string): Promise<{
        id: string
        chaveAcesso: string
        fileName: string
        mime: string
        xml: string
        bytesBase64: string
      }>
      pdf(id: string): Promise<{
        id: string
        chaveAcesso: string
        fileName: string
        mime: string
        bytesBase64: string
      }>
      events(id: string): Promise<
        Array<{
          id: string
          tpEvento: string
          descricaoEvento: string | null
          nSeqEvento: string | null
          dataEvento: string | null
          status: string
          efeito: string | null
          nsu: string | null
          temXml: boolean
          createdAt: string
        }>
      >
      impostos(id: string): Promise<unknown>
    }
    manifestar(input: {
      documentId: string
      tipo: 'CONFIRMACAO' | 'DESCONHECIMENTO' | 'OPERACAO_NAO_REALIZADA' | 'CIENCIA'
    }): Promise<unknown>
    sync(input: {
      companyId: string
      cnpj: string
      ambiente?: 'producao' | 'homologacao'
    }): Promise<unknown>
    syncAll(input?: { companyId?: string; ambiente?: 'producao' | 'homologacao' }): Promise<{
      totalCompanies: number
      processedCompanies: number
      locatedCount: number
      savedCount: number
      eventosCount: number
      throttledCount: number
      results: Array<{
        companyId: string
        companyName: string
        cnpj: string
        cStat: string
        qtdDocumentos: number
        qtdEventos: number
        status: 'completed' | 'throttled' | 'no_certificate' | 'error'
        erro?: string
      }>
    }>
    nsu(companyId: string, cnpj: string): Promise<unknown>
    workerStatus?(): Promise<unknown>
    workerRunSweep?(): Promise<unknown>
    saidas?: {
      importar?(input: { companyId: string }): Promise<unknown>
      sigaRunNow?(input?: {
        companyId?: string
        modelos?: Array<'55' | '65'>
        periodoIni?: string
        periodoFim?: string
      }): Promise<unknown>
      status?(): Promise<unknown>
      reabrir?(input?: {
        companyId?: string
        periodoIni?: string
        periodoFim?: string
      }): Promise<unknown>
    }
    /** Painel de autonomia: snapshot agregado e somente leitura. */
    orquestrador?: {
      autonomia(): Promise<DfeAutonomiaSnapshot>
      controles(): Promise<DfeOrquestradorControlesView>
      pausar(input: DfeOrquestradorPausaInput): Promise<DfeOrquestradorControlesView>
      retomar(input: DfeOrquestradorRetomadaInput): Promise<DfeOrquestradorControlesView>
      definirModoEmpresa(
        input: DfeOrquestradorModoEmpresaInput,
      ): Promise<DfeOrquestradorControlesView>
    }
    chaves?: {
      enqueue(input: { companyId: string; text: string; origem?: string }): Promise<{
        enfileiradas: number
        reabertas: number
        duplicadas: number
        invalidas: string[]
      }>
      list(input?: { companyId?: string | null; status?: string; limit?: number }): Promise<
        Array<{
          id: string
          companyId: string
          cnpj: string
          chaveAcesso: string
          status: string
          origem: string
          attempts: number
          nextRetryAt: string | null
          lastError: string | null
          cstat: string | null
          documentId: string | null
          /** Documento arquivado, enriquecido só para exibição (competência/direção/arquivo). */
          documento?: {
            id: string
            modelo: string
            direcao: string
            competencia: string | null
            numero: string | null
            xmlPath: string | null
          } | null
          createdAt: string
          updatedAt: string
        }>
      >
      counts(companyId?: string | null): Promise<{
        total: number
        pendentes: number
        processando: number
        baixados: number
        portal: number
        naoEncontrados: number
        requerHumanos: number
        erros: number
        cancelados: number
      }>
      runNow(input?: { maxPerRun?: number }): Promise<unknown>
      retry(id: string): Promise<unknown>
      cancel(id: string): Promise<unknown>
      abrirPortalCaptcha?(
        input: DfeabrirPortalCaptchaSvrsInput,
      ): Promise<DfeabrirPortalCaptchaSvrsResult>
    }
    simplesNacional?: {
      list(): Promise<unknown>
      consultarAgora(): Promise<{
        ran: boolean
        skipped?: string
        processados: number
        comDados: number
        erros: number
        proximaExecucao: string | null
      }>
      limpar(companyId: string): Promise<{ ok: boolean }>
    }
    portal?: {
      counts(): Promise<Record<string, number>>
      enqueue(input: {
        companyId: string
        chaveAcesso: string
      }): Promise<{ id: string; inserted: boolean }>
      cancel(id: string): Promise<boolean>
      runNow(input?: { maxPerTick?: number }): Promise<unknown>
      requerHumano(): Promise<DfeRequerHumanoSnapshot>
      retomarRequerHumano(input: DfeRequerHumanoRetomarInput): Promise<DfeRequerHumanoRetomarResult>
    }
    /** Retomada de quarentena (uma tentativa explícita por item). */
    quarantineRetomar?(input: DfeQuarantineRetomarInput): Promise<DfeQuarantineRetomarResult>
    /** Relatórios customizados do acervo (DF-e + NFS-e) montados no main. */
    relatorios?: {
      options(input: unknown): Promise<unknown>
      generate(input: unknown): Promise<unknown>
    }
  }
  email: {
    presets(): Promise<EmailProviderPreset[]>
    accounts: {
      list(): Promise<EmailAccount[]>
      create(input: z.input<typeof emailAccountInputSchema>): Promise<EmailAccount>
      update(input: z.input<typeof emailAccountUpdateSchema>): Promise<EmailAccount>
      remove(id: string): Promise<void>
      test(id: string): Promise<EmailConnectionTestResult>
      testDraft(
        input: z.input<typeof emailAccountTestDraftSchema>,
      ): Promise<EmailConnectionTestResult>
      setDefault(id: string): Promise<EmailAccount>
    }
    oauth: {
      googleStatus(): Promise<EmailGoogleOAuthStatus>
      setGoogleConfig(
        input: z.input<typeof emailGoogleOAuthSetConfigSchema>,
      ): Promise<EmailGoogleOAuthStatus>
      startGoogle(input?: z.input<typeof emailGoogleOAuthStartSchema>): Promise<EmailAccount>
      microsoftStatus(): Promise<EmailGoogleOAuthStatus>
      setMicrosoftConfig(
        input: z.input<typeof emailMicrosoftOAuthSetConfigSchema>,
      ): Promise<EmailGoogleOAuthStatus>
      startMicrosoft(input?: z.input<typeof emailMicrosoftOAuthStartSchema>): Promise<EmailAccount>
      cancel(input: z.input<typeof emailOAuthCancelSchema>): Promise<{ cancelled: boolean }>
    }
    messages: {
      list(input?: z.input<typeof emailMessageListSchema>): Promise<EmailMessageSummary[]>
      get(id: string): Promise<EmailMessageDetail>
      send(input: z.input<typeof emailSendSchema>): Promise<EmailOutboxItem>
    }
    outbox: {
      list(input?: z.input<typeof emailOutboxListSchema>): Promise<EmailOutboxItem[]>
      retry(id: string): Promise<EmailOutboxItem>
      cancel(id: string): Promise<EmailOutboxItem>
    }
    broadcasts: {
      previewAudience(
        input: z.input<typeof emailBroadcastPreviewSchema>,
      ): Promise<{ total: number; email: number; whatsapp: number }>
      create(input: z.input<typeof emailBroadcastInputSchema>): Promise<EmailBroadcast>
      approve(id: string): Promise<EmailBroadcast>
      start(id: string): Promise<EmailBroadcast>
      pause(id: string): Promise<EmailBroadcast>
      cancel(id: string): Promise<EmailBroadcast>
      list(): Promise<EmailBroadcast[]>
      progress(id: string): Promise<EmailBroadcastProgress>
      runBatch(id: string): Promise<EmailBroadcastProgress>
    }
    schedules: {
      list(): Promise<EmailSchedule[]>
      create(input: z.input<typeof emailScheduleInputSchema>): Promise<EmailSchedule>
      update(input: z.input<typeof emailScheduleUpdateSchema>): Promise<EmailSchedule>
      toggle(input: z.input<typeof emailScheduleToggleSchema>): Promise<EmailSchedule>
      remove(id: string): Promise<void>
      runNow(id: string): Promise<void>
    }
    sync: {
      run(): Promise<{ accounts: number; stored: number; errors: number }>
      status(): Promise<EmailSyncStatus>
    }
  }
  app: {
    info(): Promise<AppInfo>
    lock(): Promise<void>
    unlock(): Promise<void>
    openLogs(): Promise<void>
    checkUpdates(): Promise<UpdateCheckResult>
  }
  events: AurumBitPortalEvents
}

// Tipos do módulo de arquivos reexportados para quem importa só `contracts`.
export type {
  AnchorBbox,
  AttentionReason,
  AuditChainAppendResult,
  AuditChainVerification,
  AuditEventMeta,
  FileAuditEvent,
} from './types'

// matchesDomainPattern/isAllowedHost vivem em ./network (única fonte de
// verdade) e são reexportados aqui por compatibilidade com imports antigos.
export { isAllowedHost, matchesDomainPattern } from './network'
