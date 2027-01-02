import type {
  AnchorConfidence,
  AnchorStrategy,
  AttentionReason,
  AuditActorType,
  AuditType,
  AuditOutcome,
  AuthMethod,
  CertificateStatus,
  DocumentAnchorType,
  FileAuditEntity,
  FileErrorCode,
  FileJobKind,
  FileJobStatus,
  FileProtocolStatus,
  FileReviewStatus,
  FileStatus,
  ProtocolDecision,
  ServiceCategory,
  SessionStatus,
} from './constants'
import type { RecipeDefinition } from './recipe'
import type { RecognitionEvidence } from './recognition-evidence'
import type { RevenueSource } from './revenue-collection'
import type { PickedPdfFile } from './signature'

export type ClientType = 'PF' | 'PJ'
export type ClientStatus = 'active' | 'archived'
export type UsernameType = 'cpf' | 'cnpj' | 'email' | 'other'
export type CertificateSource = 'pfx' | 'windows'
export type RecipeStatus = 'draft' | 'verified' | 'broken' | 'disabled'
export type ThemePreference = 'light' | 'dark' | 'system'
export type CloseBehavior = 'quit' | 'ask'

export interface Client {
  id: string
  type: ClientType
  name: string
  document: string
  email: string | null
  phone: string | null
  /** UF do endereço (ex.: CE); decide quais portais estaduais a coleta usa. */
  uf: string | null
  /** Endereço do cliente (Brasil API ou manual) — o CEP fica só com dígitos. */
  cep: string | null
  logradouro: string | null
  numero: string | null
  complemento: string | null
  bairro: string | null
  municipio: string | null
  /** Código IBGE do município (7 dígitos), quando conhecido. */
  codigoMunicipioIbge: string | null
  notes: string | null
  /** Honorários em centavos (R$ 350,00 → 35000). null = não informado. */
  honorariosCents: number | null
  tags: string[]
  status: ClientStatus
  consentAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ClientNote {
  id: string
  clientId: string
  text: string
  createdAt: string
  updatedAt: string
}

/** Contato relevante do cliente (responsável da empresa ou do CPF). */
export interface ClientContact {
  id: string
  clientId: string
  name: string
  phoneFixed: string | null
  mobile: string | null
  email: string | null
  createdAt: string
  updatedAt: string
}

export interface ClientContactInput {
  name: string
  phoneFixed?: string | null
  mobile?: string | null
  email?: string | null
}

/**
 * Sócio de um cliente PJ. O CPF (pessoa física) passa a viver dentro da
 * empresa — não aparece na listagem principal de clientes — e qualquer
 * certificado A1 importado depois com esse mesmo CPF é vinculado à empresa.
 */
export interface ClientPartner {
  id: string
  companyId: string
  companyName: string
  partnerId: string
  partnerName: string
  /** CPF do sócio, apenas dígitos. */
  document: string
  certificateId: string | null
  certificateLabel: string | null
  /** active = sócio atual; unlinked = sócio desvinculado (histórico da empresa). */
  status: 'active' | 'unlinked'
  unlinkedAt: string | null
  createdAt: string
  updatedAt: string
}

export type PartnerFolderConflictResolution = 'keep-source' | 'keep-target' | 'keep-both'

/** Arquivo em conflito na migração da pasta do sócio — aguarda decisão visual do operador. */
export interface PartnerFolderConflict {
  id: string
  companyId: string
  partnerId: string
  partnerName: string
  /** Caminho relativo à pasta do sócio (ex.: ARMAZENAMENTO\rg.pdf). */
  relativePath: string
  fileName: string
  sourceSizeBytes: number
  targetSizeBytes: number
  status: 'pending' | 'resolved'
  resolution: PartnerFolderConflictResolution | null
  resolvedAt: string | null
  createdAt: string
}

/** Saída gerada pelo sistema (PDF timbrado, CSV/JSON) rastreável na auditoria. */
export interface GeneratedArtifact {
  id: string
  /** Código PV-AAAAMM-XXXXXXXX-DD — o mesmo do QR/código de barras do PDF. */
  trackingCode: string
  kind: 'pdf' | 'csv' | 'json'
  title: string
  /** Nome gravado no destino (já com sufixo de colisão, se houver). */
  fileName: string
  /** Relativo à raiz do módulo Arquivos (ou ao diretório local de fallback). */
  relativePath: string
  storage: 'files' | 'local'
  sha256: string
  sizeBytes: number
  clientId: string | null
  source: string
  createdAt: string
}

export interface GeneratedArtifactFilter {
  search?: string
  kind?: 'pdf' | 'csv' | 'json' | 'all'
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export interface GeneratedArtifactList {
  items: GeneratedArtifact[]
  total: number
}

export interface ClientPartnerInput {
  companyId: string
  /** CPF do sócio (máscara ou apenas dígitos). */
  document: string
  name?: string | null
  /** Certificado A1 já existente no cofre para o mesmo CPF, quando houver. */
  certificateId?: string | null
  consent: boolean
}

export interface CertificateClientLink {
  id: string
  name: string
  document: string
}

export interface Certificate {
  id: string
  clientId: string | null
  clients: CertificateClientLink[]
  label: string
  holderName: string
  document: string | null
  documentType: 'CPF' | 'CNPJ' | 'OTHER'
  subjectDn: string
  issuerDn: string
  serialHex: string
  thumbprintSha1: string
  thumbprintSha256: string
  validFrom: string
  validTo: string
  source: CertificateSource
  installed: boolean
  installedAt: string | null
  lastSeenAt: string | null
  status: CertificateStatus
  daysUntilExpiry: number
  chainStatus: string | null
  hasPfx: boolean
  /** Já foi renovado: existe certificado mais novo, do mesmo documento, ainda válido. */
  isRenewed?: boolean
  /** Existe sucessor com data válida (validTo no futuro). */
  hasNewerValid?: boolean
  /** ID do certificado que renovou este (o sucessor válido mais antigo), quando houver. */
  renewedById?: string | null
  /** validTo do certificado que renovou este, quando houver. */
  renewedByValidTo?: string | null
  /** Há certificado anterior do mesmo documento. */
  hasOlderCertificate?: boolean
  /** Há certificado mais novo do mesmo documento (mesmo que também vencido). */
  hasNewerCertificate?: boolean
  /**
   * Vencimento efetivo da cadeia de renovação: o `validTo` mais distante entre
   * todos os certificados do mesmo documento/titular (o fim da validade do
   * último certificado da cadeia). É a data que a UI deve exibir como validade
   * e usar para o alerta de "a vencer" (30 dias antes). Igual a `validTo`
   * quando não há sucessor mais distante.
   */
  effectiveValidTo?: string | null
  createdAt: string
  updatedAt: string
}

export interface CertificateRenewalEntry {
  id: string
  label: string
  holderName: string
  document: string | null
  documentType: 'CPF' | 'CNPJ' | 'OTHER'
  validFrom: string
  validTo: string
  source: CertificateSource
  installed: boolean
  status: string
  createdAt: string
  isCurrent: boolean
}

/** Detalhe completo exibido no "olhinho": dados + histórico de renovação do documento. */
export interface CertificateDetails {
  certificate: Certificate
  /** Todos os certificados do mesmo documento/titular, em ordem cronológica de validade. */
  history: CertificateRenewalEntry[]
  /** Este certificado já foi renovado (novo importado com data válida). */
  isRenewed: boolean
  /** Sucessor válido que renovou este, quando houver. */
  renewedBy: CertificateRenewalEntry | null
  /** Certificado anterior imediato na linha do tempo, quando houver. */
  previous: CertificateRenewalEntry | null
  /** Próximo certificado na linha do tempo, quando houver. */
  next: CertificateRenewalEntry | null
  hasHistory: boolean
}

export interface Credential {
  id: string
  clientId: string
  clientName: string
  serviceId: string
  serviceName: string
  serviceSlug: string
  label: string
  username: string
  usernameType: UsernameType
  notes: string | null
  isDefault: boolean
  reused: boolean
  lastUsedAt: string | null
  passwordChangedAt: string | null
  fields: CredentialField[] | null
  createdAt: string
  updatedAt: string
}

export interface CredentialField {
  name: string
  kind: 'username' | 'password' | 'text'
  /** Valor cifrado com AES-256-GCM quando `enc` está presente; ausente = sem valor. */
  value?: string
  /** Marcador v2: `value` é envelope AES-256-GCM com AAD `credentials:{id}:field:{name}`. */
  enc?: 'aes-256-gcm'
}

/** Valor revelado de um campo da credencial — só existe em memória, durante a
 * revelação manual no “olhinho”. Nunca é persistido nem registrado em log. */
export interface CredentialFieldReveal {
  /** Legenda/nome salvo (ex.: 'CPF', 'Senha', 'Código da empresa'). */
  name: string
  kind: 'username' | 'password' | 'text'
  /** Texto claro — `null` quando o campo foi salvo sem valor ou o envelope
   * não pôde ser aberto. */
  value: string | null
}

/** Resposta de `credentials:reveal` — todos os campos declarados de uma vez. */
export interface CredentialRevealResult {
  username: string
  password: string
  fields: CredentialFieldReveal[]
  /** Instante em que a exibição expira (a mesma janela vale para todos). */
  expiresAt: string
}

export interface RecipeSummary {
  id: string
  serviceId: string
  version: number
  status: RecipeStatus
  autoSubmit: boolean
  lastVerifiedAt: string | null
  definition: RecipeDefinition
}

export interface Service {
  id: string
  slug: string
  name: string
  category: ServiceCategory
  baseUrl: string
  allowedDomains: string[]
  authMethods: AuthMethod[]
  defaultAuth: AuthMethod
  logoUrl: string | null
  notes: string | null
  recipe: RecipeSummary | null
  isBuiltin: boolean
  enabled: boolean
  favorite: boolean
  sortOrder: number
  openSessions: number
  createdAt: string
  updatedAt: string
}

export interface SessionCertificateSummary {
  id: string
  label: string
  holderName: string
  thumbprintSha256: string
  validTo: string
}

export interface PortalSession {
  id: string
  clientId: string
  clientName: string
  serviceId: string
  serviceName: string
  serviceSlug: string
  certificateId: string | null
  certificate: SessionCertificateSummary | null
  authMethod: AuthMethod
  partition: string
  status: SessionStatus
  statusMessage: string | null
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  recipeRunning: boolean
  openedAt: string
  closedAt: string | null
  lastError: string | null
  /** Sessão aberta por worker em segundo plano (janela oculta até o operador pedir). */
  background?: boolean
}

export type WizardWarningCode =
  | 'credential-mismatch'
  | 'no-credential-bound'
  | 'value-not-recorded'
  | 'otp-not-recorded'
  | 'low-confidence'
  | 'seed-lost'
  | 'step-cap-reached'
  | 'recording-max-duration'

/** Aviso da revisão da gravação — metadados apenas, nunca valores digitados. */
export interface WizardWarning {
  code: WizardWarningCode
  detail: string
}

export type WizardStatus = 'recording' | 'finishing' | 'review' | 'saved' | 'error'

/** Estado do wizard de gravação (poll via `wizard:state`). */
export interface WizardState {
  wizardId: string
  status: WizardStatus
  stepCount: number
  screenCount: number
  /** Eventos perdidos por navegação (lacuna de seq). */
  gaps: number
  warnings: WizardWarning[]
  /** true quando a sonda leve detectou área logada — banner "Parece que você entrou". */
  loggedInHint: boolean
  /** true quando faltam ≤5 min para o teto de 15 min (aviso prévio). */
  durationWarning: boolean
  /** Só em 'review'/'saved': definição compilada, para a revisão. */
  definition?: RecipeDefinition
}

/** Entrada do `wizard:save` (e do botão "Salvar robô"). */
export interface WizardSaveInput {
  wizardId: string
  autoSubmit: boolean
  /** Etapas removidas pelo usuário na revisão (índices 0-based, N3). */
  removedStepIndexes?: number[]
}

export interface SessionDetails extends PortalSession {
  allowedDomains: string[]
  canProvideCredentials: boolean
  credentialId: string | null
  zoomFactor: number
  /** true quando a WebContentsView do portal está visível para o usuário. */
  portalVisible: boolean
  /** true quando a sessão exige interação humana para concluir o login. */
  requiresHumanAction: boolean
  /** true quando a sessão nasceu em modo Gravação Assistida. */
  isRecording: boolean
  /** Presente durante a gravação (para o chrome da sessão exibir a barra de controle). */
  recording?: {
    wizardId: string
    stepCount: number
    screenCount: number
    gaps: number
    loggedInHint: boolean
    durationWarning: boolean
  }
}

export interface WindowsCertificate {
  thumbprintSha1: string
  thumbprintSha256: string | null
  subject: string
  issuer: string
  holderName: string
  document: string | null
  notBefore: string
  notAfter: string
  serialNumber: string
  hasPrivateKey: boolean
  alreadyImported: boolean
  certificateId: string | null
}

export type WindowsImportItemStatus = 'imported' | 'duplicate' | 'error' | 'expired'

export interface WindowsImportItemResult {
  thumbprintSha1: string
  holderName: string | null
  document: string | null
  status: WindowsImportItemStatus
  message: string | null
  certificateId: string | null
}

export interface WindowsImportSummary {
  total: number
  imported: number
  duplicates: number
  errors: number
  certificates: Certificate[]
  items: WindowsImportItemResult[]
}

export interface ImportFileSpec {
  filePath: string
  password?: string
}

export type ImportItemStatus = 'success' | 'duplicate' | 'error' | 'expired'

export interface ImportItemResult {
  filePath: string
  fileName: string
  status: ImportItemStatus
  message: string | null
  certificateId: string | null
  holderName: string | null
  document: string | null
  documentType: 'CPF' | 'CNPJ' | 'OTHER' | null
  validTo: string | null
  installed: boolean
}

export interface ImportReport {
  jobId: string
  total: number
  success: number
  duplicates: number
  errors: number
  expired: number
  items: ImportItemResult[]
  startedAt: string
  finishedAt: string
}

export interface ImportProgressEvent {
  jobId: string
  total: number
  completed: number
  currentFile: string | null
  success: number
  duplicates: number
  errors: number
  stage: 'reading' | 'validating' | 'saving' | 'installing' | 'done'
}

export interface CertificateTestResult {
  ok: boolean
  presentedThumbprintSha256: string | null
  expectedThumbprintSha256: string
  message: string
  testedAt: string
}

export interface ClientFilter {
  search?: string
  status?: ClientStatus | 'all'
  tag?: string
  /**
   * Por padrão a listagem principal oculta os clientes PF que sócios de uma
   * PJ (vínculo em `client_partners`). Use `true` em fluxos que precisam do
   * universo completo (ex.: auditoria, relatórios).
   */
  includePartners?: boolean
}

export interface CredentialFilter {
  clientId?: string
  serviceId?: string
  search?: string
}

export interface CertificateFilter {
  clientId?: string
  status?: CertificateStatus | 'all'
  search?: string
  /** Filtra por tipo de documento do titular (CPF = certificado de pessoa física). */
  documentType?: 'CPF' | 'CNPJ' | 'OTHER'
  /**
   * Interno: inclui os certificados históricos já renovados ("arquivados" pela
   * renovação) no resultado. Por padrão a listagem traz apenas o certificado
   * atual de cada cadeia (mesmo CPF/CNPJ); os históricos só aparecem no
   * histórico de renovação do modal de detalhes.
   */
  includeHistory?: boolean
}

export interface ServiceFilter {
  search?: string
  category?: ServiceCategory | 'all'
  favorite?: boolean
  enabledOnly?: boolean
}

export interface AuditEvent {
  id: string
  type: string
  entity: string
  entityId: string | null
  metadata: Record<string, unknown>
  createdAt: string
  /** Campos aditivos da trilha estendida (ADR 0009 §8.2). Opcionais: eventos
   * anteriores à migração v12 não os possuem e continuam legíveis. */
  actorId?: string | null
  actorType?: AuditActorType
  mandateId?: string | null
  outcome?: AuditOutcome
  correlationId?: string | null
  resource?: string | null
  errorCode?: string | null
  durationMs?: number | null
  seq?: number
  hashPrev?: string | null
  hash?: string | null
}

export interface AuditFilter {
  types?: string[]
  entity?: string
  entityId?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export interface AuditPage {
  events: AuditEvent[]
  total: number
}

export interface AuditExportResult {
  path: string
  count: number
  /** Código PV atribuído à listagem exportada (rastreável na auditoria). */
  trackingCode: string
}

/**
 * Dados do escritório / responsável pelo sistema.
 * Utilizados para relatórios customizados (cabeçalho, identificação e
 * logomarca). `cnpj`/`managerCpf` são armazenados apenas com dígitos;
 * `logoBase64` é um Data URL (`data:image/...;base64,...`) sem o arquivo
 * original.
 */
export interface OfficeProfile {
  /** Razão social do escritório. */
  legalName: string
  /** Nome fantasia (preenchido via Brasil API, quando disponível). */
  tradeName: string
  /** CNPJ do escritório, apenas dígitos (14) ou vazio. */
  cnpj: string
  /** Gestor / responsável pelo escritório. */
  managerName: string
  /** CPF do gestor / responsável, apenas dígitos (11) ou vazio. */
  managerCpf: string
  /** Nome do contador responsável técnico (assinatura de declarações). */
  accountantName: string
  /** CRC do contador (ex.: "CE-012345/O"). */
  accountantCrc: string
  /** Inscrição municipal. */
  municipalRegistration: string
  /** Inscrição estadual. */
  stateRegistration: string
  /** Logradouro / endereço do escritório (timbrado). */
  address: string
  /** Cidade do escritório (timbrado). */
  city: string
  /** UF do escritório (timbrado), ex.: "SP". */
  state: string
  /** Telefone do escritório (timbrado). */
  phone: string
  /** E-mail do escritório (timbrado). */
  email: string
  /** Site do escritório (timbrado). */
  website: string
  /** Registro profissional (CRC etc., timbrado). */
  registration: string
  /** Logomarca em Base64 (Data URL PNG/JPG/WebP) ou null. */
  logoBase64: string | null
}

export type LetterheadBarStyle = 'solid' | 'double' | 'thin'
export type LetterheadLogoSize = 's' | 'm' | 'l'
export type LetterheadTitleFont = 'helvetica' | 'times'

/**
 * Identidade visual do timbrado aplicado a todos os relatórios em PDF.
 * Cores em hexadecimal `#RRGGBB`. O código de rastreio é obrigatório
 * em todo documento (sem lisagem para desativá-lo).
 */
export interface LetterheadSettings {
  /** Preset aplicado por último ('custom' quando o operador editar cores). */
  presetId: string
  /** Cor primária: barra divisória, título e cabeçalho de tabelas. */
  primaryColor: string
  /** Cor de acento: filete fino abaixo da barra e detalhes. */
  accentColor: string
  /** Cor do texto principal. */
  inkColor: string
  /** Cor do texto secundário / metadados. */
  mutedColor: string
  /** Cor de fundo da faixa do título do relatório. */
  surfaceColor: string
  barStyle: LetterheadBarStyle
  /** Espessura da barra primária (1–4pt). */
  barWidth: number
  logoSize: LetterheadLogoSize
  titleFont: LetterheadTitleFont
  showCnpj: boolean
  showRegistrations: boolean
  showAddress: boolean
  showContact: boolean
  showManager: boolean
  showTradeName: boolean
  /**
   * Legado: o barcode (imagem) fica SEMPRE no cabeçalho da primeira
   * página, à direita acima da barra. Este campo é mantido por
   * compatibilidade e ignorado pelo renderizador; o código em texto
   * aparece no rodapé de todas as páginas.
   */
  showBarcodeOnAllPages: boolean
}

// ---------------------------------------------------------------------------
// Módulo de E-mail (peer da comunicação).
// ---------------------------------------------------------------------------

export type EmailProvider = 'zoho' | 'google' | 'microsoft' | 'outlook' | 'generic'
export type EmailTransport = 'smtp_imap' | 'microsoft_graph'
export type EmailAuthKind = 'password' | 'app_password' | 'oauth2'
export type EmailAccountStatus =
  'disconnected' | 'connected' | 'auth_error' | 'offline' | 'disabled'

export interface EmailAddress {
  name: string | null
  address: string
}

/** Conta de e-mail exposta ao renderer: nunca inclui senha ou token. */
export interface EmailAccount {
  id: string
  label: string
  provider: EmailProvider
  emailAddress: string
  displayName: string | null
  authKind: EmailAuthKind
  transport: EmailTransport
  smtpHost: string | null
  smtpPort: number | null
  smtpSecure: boolean
  imapHost: string | null
  imapPort: number | null
  imapSecure: boolean
  /** false = conta "somente envio": não sincroniza (IMAP indisponível/bloqueado). */
  receiveEnabled: boolean
  region: string | null
  status: EmailAccountStatus
  isDefault: boolean
  lastSyncAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

/** Resultado de teste de conexão SMTP (conta salva ou rascunho), com diagnóstico. */
export interface EmailConnectionTestResult {
  ok: boolean
  /** Código estável (smtp_auth_failed, app_password_required, smtp_network…). */
  errorCode?: string
  /** Resumo legível: resposta do servidor quando houver, senão a mensagem do erro. */
  message?: string
  responseCode?: number
  smtpResponse?: string
  command?: string
  /** Etapa que falhou: envio (SMTP) ou recebimento (IMAP). */
  stage?: 'smtp' | 'imap'
}

export interface EmailProviderPreset {
  provider: EmailProvider
  label: string
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  imapHost: string
  imapPort: number
  imapSecure: boolean
  authKinds: EmailAuthKind[]
  requiresAppPassword: boolean
  helpUrl: string | null
}

export interface EmailMessageSummary {
  id: string
  accountId: string
  direction: 'in' | 'out'
  from: EmailAddress
  to: EmailAddress[]
  subject: string | null
  snippet: string | null
  sentAt: string | null
  seen: boolean
  hasAttachments: boolean
  folder: string
  clientId: string | null
  deliveryId: string | null
}

export interface EmailAttachmentSummary {
  id: string
  filename: string
  mime: string
  sizeBytes: number
  scanStatus: 'pending' | 'clean' | 'blocked'
}

export interface EmailMessageDetail extends EmailMessageSummary {
  cc: EmailAddress[]
  bodyText: string | null
  bodyHtml: string | null
  attachments: EmailAttachmentSummary[]
}

export interface EmailOutboxItem {
  id: string
  accountId: string | null
  clientId: string | null
  deliveryId: string | null
  kind: 'document_notice' | 'broadcast' | 'reply' | 'test'
  to: EmailAddress[]
  subject: string | null
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'attention' | 'cancelled'
  attempts: number
  lastErrorCode: string | null
  providerMessageId: string | null
  sentAt: string | null
  createdAt: string
}

export interface EmailBroadcast {
  id: string
  title: string
  channel: 'whatsapp' | 'email' | 'both'
  subject: string | null
  status:
    'draft' | 'pending_approval' | 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled'
  scheduledAt: string | null
  approvedAt: string | null
  approvedBy: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface EmailBroadcastProgress {
  total: number
  pending: number
  sent: number
  failed: number
  skipped: number
}

export interface EmailSchedule {
  id: string
  name: string
  kind: 'broadcast' | 'delivery_notice' | 'delivery_documents'
  recurrence: 'once' | 'daily' | 'weekly' | 'monthly'
  runAt: string
  timezone: string
  weekdays: number[] | null
  dayOfMonth: number | null
  nextRunAt: string | null
  lastRunAt: string | null
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface EmailSyncStatus {
  running: boolean
  lastRunAt: string | null
  lastError: string | null
  pendingOutbox: number
}

export interface AppSettings {
  theme: ThemePreference
  language: 'pt-BR'
  closeBehavior: CloseBehavior
  clipboardClearSeconds: number
  maskPasswords: boolean
  passwordRevealSeconds: number
  confirmOpenExternal: boolean
  sessionLimit: number
  idleLockMinutes: number
  retainAuditDays: number
  externalCnpjLookup: boolean
  signTsaUrl: string
  signStampReason: string
  /** Raiz local validada; null até `files:setRoot`. Nunca absoluta no renderer. */
  filesRoot: FilesRootConfig | null
  /** Módulo habilitado por padrão (decisão do dono, 28/nov/2026). */
  filesModuleEnabled: boolean
  nfseModuleEnabled: boolean
  dfeModuleEnabled: boolean
  /**
   * Distribuição nacional de CT-e (57/67) e MDF-e (58) no Worker DF-e.
   * Nativa: ligada por padrão (default true) sempre que o módulo DF-e está
   * ligado — ligou o módulo, coletou. `false` é apenas kill-switch opcional
   * por serviço (rollback = desligar a flag do serviço).
   */
  dfeCteEnabled: boolean
  dfeMdfeEnabled: boolean
  /**
   * Passo NFS-e (coleta ADN Contribuintes) no Worker DF-e. Default true;
   * `false` é kill-switch. A coleta real continua exigindo transporte mTLS
   * (`nfseRealTransportEnabled`) e, em produção, `nfseProductionEnabled`.
   */
  dfeNfseEnabled: boolean
  /** Transporte mTLS real da NFS-e com o PFX do cofre (spike F0+2, default false). */
  nfseRealTransportEnabled: boolean
  /**
   * Segunda trava de produção da NFS-e (Fase 5, default false). `producao`
   * exige AMBAS as flags ligadas; rollback de 1 linha = desligar qualquer uma.
   */
  nfseProductionEnabled: boolean
  /** Teto de bytes por arquivo (padrão 50 MB). */
  filesMaxBytes: number
  /** Concorrência do robô/dropzone (padrão 5, teto 8). */
  filesRobotConcurrency: number
  /** Regra de duplicidade: strict exige hash+obrigação+competência+departamento. */
  filesDuplicateMode: 'strict' | 'hash-obligation-competence'
  /** Fallback global quando não há linha em `document_auto_protocol`. */
  autoProtocolEnabledDefault: boolean
  /** Dias até purgar originais/OCR (padrão 90). */
  filesRetentionDays: number
  /** Dias até purgar metadados/trilha (padrão 1825 = 5 anos). */
  filesMetadataRetentionDays: number
  office: OfficeProfile
  /**
   * Certificado A1 da empresa responsável pelo sistema (a contabilidade).
   * Quando marcado, o DF-e pode coletar em nome dos clientes que a
   * contabilidade representa como procuradora (vínculo na distribuição),
   * sem exigir o certificado próprio de cada cliente.
   */
  officeCertificateId: string | null
  letterhead: LetterheadSettings
  /** Módulo de e-mail habilitado (menu E-mail). */
  emailModuleEnabled: boolean
  /** Dias até apagar corpo/anexos de e-mail (envelope e auditoria permanecem). */
  emailRetentionDays: number
  /** Guarda um trecho curto do corpo para busca rápida; false = só metadados. */
  emailStoreSnippets: boolean
  /** Marca \Seen no servidor depois de persistir (default false). */
  emailMarkSeenOnServer: boolean
  /** Intervalo do worker de sincronização IMAP, em minutos. */
  emailSyncPollMinutes: number
  /** Limite prático de anexo por mensagem enviada. */
  emailMaxAttachmentMb: number
  /** Client ID do app OAuth do Google (público; o segredo fica no cofre). */
  emailGoogleOAuthClientId: string
  /** Client ID do app OAuth da Microsoft/Azure (público; segredo no cofre). */
  emailMicrosoftOAuthClientId: string
}

export interface AppInfo {
  name: string
  version: string
  electronVersion: string
  chromeVersion: string
  nodeVersion: string
  platform: string
  arch: string
  isDev: boolean
  safeStorageAvailable: boolean
  databasePath: string
  databaseSizeBytes: number
  userDataPath: string
  logsPath: string
  auditCount: number
  updateStatus: 'idle' | 'checking' | 'available' | 'not-available' | 'error' | 'disabled'
}

export interface UpdateCheckResult {
  status: AppInfo['updateStatus']
  version: string | null
  message: string
}

export interface SessionOpenRequest {
  serviceId: string
  clientId: string
  certificateId?: string | null
  authMethod: AuthMethod
  credentialId?: string | null
  forceNew?: boolean
  /** Origem do teste explícito do robô gravado (§14-F) — vai para o metadata do audit. */
  origin?: 'verify-test'
}

export interface SessionOpenResult {
  sessionId: string
  reused: boolean
}

export interface GeneratedPassword {
  password: string
  strength: number
}

export interface PasswordGeneratorOptions {
  length: number
  uppercase: boolean
  lowercase: boolean
  numbers: boolean
  symbols: boolean
}

export interface CredentialCreateInput {
  clientId: string
  serviceId: string
  label: string
  username: string
  usernameType: UsernameType
  password: string
  notes?: string | null
  fields?: CredentialField[] | null
  isDefault?: boolean
}

export interface CredentialUpdateInput {
  label?: string
  username?: string
  usernameType?: UsernameType
  password?: string
  notes?: string | null
  fields?: CredentialField[] | null
  isDefault?: boolean
}

export interface ClientInput {
  type?: ClientType
  name?: string
  document: string
  email?: string | null
  phone?: string | null
  /** UF do endereço (2 letras). Decide quais portais estaduais a coleta usa. */
  uf?: string | null
  /** Endereço (Brasil API ou manual). CEP com ou sem máscara; grava só dígitos. */
  cep?: string | null
  logradouro?: string | null
  numero?: string | null
  complemento?: string | null
  bairro?: string | null
  municipio?: string | null
  codigoMunicipioIbge?: string | null
  notes?: string | null
  /** Honorários em centavos (inteiro ≥ 0). null limpa o valor. */
  honorariosCents?: number | null
  tags?: string[]
  consent?: boolean
}

/** Dados publicos trazidos da Brasil API a partir de um CNPJ. */
export interface CnpjLookupResult {
  name: string | null
  tradeName: string | null
  email: string | null
  phone: string | null
  /** Inscrição municipal retornada pela Brasil API, quando disponível. */
  municipalRegistration?: string | null
  /** Inscrição estadual retornada pela Brasil API, quando disponível. */
  stateRegistration?: string | null
  /** Dados de localização do estabelecimento (Brasil API), quando disponíveis. */
  municipio?: string | null
  uf?: string | null
  codigoMunicipioIbge?: string | null
  logradouro?: string | null
  numero?: string | null
  complemento?: string | null
  bairro?: string | null
  cep?: string | null
}

export type ClientBrasilApiRefreshStatus = 'updated' | 'skipped' | 'error'

export interface ClientBrasilApiRefreshItem {
  clientId: string
  document: string
  status: ClientBrasilApiRefreshStatus
  message: string | null
}

export interface ClientBrasilApiRefreshReport {
  total: number
  updated: number
  skipped: number
  errors: number
  items: ClientBrasilApiRefreshItem[]
}

export type ClientBrasilApiRefreshStage = 'starting' | 'updating' | 'done'

export interface ClientBrasilApiRefreshProgress {
  total: number
  completed: number
  remaining: number
  updated: number
  skipped: number
  errors: number
  currentClientId: string | null
  currentDocument: string | null
  currentName: string | null
  stage: ClientBrasilApiRefreshStage
}

export interface ServiceInput {
  name: string
  slug: string
  category: ServiceCategory
  baseUrl: string
  allowedDomains: string[]
  authMethods: AuthMethod[]
  defaultAuth: AuthMethod
  notes?: string | null
  enabled?: boolean
  favorite?: boolean
}

export interface RecipeTestResult {
  ok: boolean
  status: RecipeStatus
  message: string
  failedStep: number | null
  testedAt: string
}

export interface SessionErrorEvent {
  sessionId: string
  type: 'certificate_not_offered' | 'certificate_missing' | 'recipe_failed' | 'load_failed'
  message: string
}

/* ---------------------------------------------------------------------------
 * Módulo Obrigações
 * ------------------------------------------------------------------------- */

export type RecurrenceType =
  'mensal' | 'bimestral' | 'trimestral' | 'semestral' | 'anual' | 'eventual'
export type DueRuleType = 'dia_fixo' | 'dia_util'

export interface Department {
  id: string
  name: string
  description: string | null
  active: boolean
  /** Quantidade de obrigações vinculadas (ativas ou não). */
  obligationsCount: number
  createdAt: string
  updatedAt: string
}

export interface DepartmentInput {
  name: string
  description?: string | null
  active?: boolean
}

export interface Obligation {
  id: string
  name: string
  sigla: string
  description: string | null
  departmentId: string
  departmentName: string
  recurrence: RecurrenceType
  dueRule: DueRuleType | null
  diaFixo: number | null
  diaUtil: number | null
  mesReferencia: number | null
  antecedenciaNotificacaoDias: number
  active: boolean
  /** Próxima ocorrência (YYYY-MM-DD), null quando eventual. */
  nextDueDate: string | null
  createdAt: string
  updatedAt: string
}

export interface ObligationInput {
  name: string
  sigla: string
  description?: string | null
  departmentId: string
  recurrence: RecurrenceType
  dueRule?: DueRuleType | null
  diaFixo?: number | null
  diaUtil?: number | null
  mesReferencia?: number | null
  antecedenciaNotificacaoDias?: number
  active?: boolean
}

export interface ObligationGroupObligation {
  id: string
  sigla: string
  name: string
  departmentName: string
  recurrence: RecurrenceType
  active: boolean
}

export interface ObligationGroup {
  id: string
  name: string
  description: string | null
  obligationIds: string[]
  obligations: ObligationGroupObligation[]
  createdAt: string
  updatedAt: string
}

export interface ObligationGroupInput {
  name: string
  description?: string | null
  obligationIds: string[]
}

export interface ClientObligation {
  id: string
  clientId: string
  obligationId: string
  dataInicio: string
  dataFim: string | null
  active: boolean
  /** Envia aviso por e-mail ao cliente quando a guia é protocolada. */
  sendToClient: boolean
  createdAt: string
  updatedAt: string
}

export interface ApplyGroupInput {
  groupId: string
  clientIds: string[]
  dataInicio?: string | null
}

export interface ApplyGroupResult {
  created: number
  reactivated: number
  skipped: number
}

export interface PasteLinksInput {
  targetClientId: string
  obligationIds: string[]
  dataInicio?: string | null
}

export interface PasteLinksResult {
  created: number
  reactivated: number
  /** Obrigações que já estavam vinculadas (ativas) e foram ignoradas. */
  skipped: number
}

export interface SetLinkResult {
  link: ClientObligation
  created: boolean
  reactivated: boolean
  /** true quando o estado do vínculo foi efetivamente alterado. */
  changed: boolean
}

export type LinkStatusFilter = 'active' | 'inactive' | 'all'

export interface ObligationFilter {
  search?: string
  departmentId?: string | 'all'
  recurrence?: RecurrenceType | 'all'
  active?: 'active' | 'inactive' | 'all'
}

export interface ExtraHoliday {
  id: string
  /** AAAA-MM-DD */
  date: string
  name: string
  /** Chave de ícone (EXTRA_HOLIDAY_ICONS); null = bandeira. */
  icon: string | null
  /** Cor em hex (#RRGGBB); null = vermelho padrão. */
  color: string | null
  createdAt: string
}

export type NotificationType = 'obligation.due'

export interface AppNotification {
  id: string
  type: NotificationType
  title: string
  message: string
  obligationId: string | null
  clientId: string | null
  /** AAAA-MM-DD do vencimento que originou o aviso. */
  dueDate: string | null
  read: boolean
  createdAt: string
}

export interface NotificationList {
  notifications: AppNotification[]
  unreadCount: number
}

/* ---------------------------------------------------------------------------
 * Obrigações — entregas (baixa) e visão mensal
 * ------------------------------------------------------------------------- */

/**
 * Item da visão mensal: uma ocorrência (ou um vínculo eventual) de obrigação
 * para um cliente no mês selecionado.
 */
export interface ObligationMonthItem {
  linkId: string
  clientId: string
  clientName: string
  clientDocument: string
  obligationId: string
  sigla: string
  obligationName: string
  departmentName: string
  recurrence: RecurrenceType
  /** AAAA-MM-DD do vencimento no mês, ou null para obrigações eventuais. */
  dueDate: string | null
  /** Data de início do vínculo (AAAA-MM-DD). */
  dataInicio: string
  delivered: boolean
  deliveredAt: string | null
}

export interface SetDeliveryResult {
  delivered: boolean
  completedAt: string | null
}

/* ---------------------------------------------------------------------------
 * Módulo Arquivos e Automação Documental (ADR 0009 / plano §3.1).
 * Nenhum tipo aqui contém caminho absoluto, CPF/CNPJ ou valor extraído
 * destinado a log — `AnchorHit`/`ArchivePreview` trafegam só por IPC validado.
 * ------------------------------------------------------------------------- */

export type {
  AnchorConfidence,
  AnchorStrategy,
  AttentionReason,
  AuditActorType,
  AuditOutcome,
  DocumentAnchorType,
  FileAuditEntity,
  FileErrorCode,
  FileJobKind,
  FileJobStatus,
  FileProtocolStatus,
  FileReviewStatus,
  FileStatus,
  ProtocolDecision,
} from './constants'

// Reexportados para que A2/A3/A4 possam importar as constantes de qualquer
// um dos dois módulos (tipos e schemas vivem em `contracts.ts`).
export {
  ANCHOR_CONFIDENCES,
  ANCHOR_STRATEGIES,
  AUDIT_ACTOR_TYPES,
  AUDIT_OUTCOMES,
  DOCUMENT_ANCHOR_TYPES,
  FILE_AUDIT_ENTITIES,
  FILE_ATTENTION_REASONS,
  FILE_ERROR_CODES,
  FILE_JOB_KINDS,
  FILE_JOB_STATUSES,
  FILE_PROTOCOL_STATUSES,
  FILE_REVIEW_STATUSES,
  FILE_STATUSES,
  PROTOCOL_DECISIONS,
  PROTOCOL_DECISIONS_INPUT,
} from './constants'

/** Bbox normalizado 0..1, origem superior-esquerda da página exibida. */
export interface AnchorBbox {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Âncora = geometria + rótulo opcional + estratégia. Nunca contém o valor
 * lido, competência, protocolo, CNPJ/CPF nem assinatura de documento.
 */
export interface DocumentAnchor {
  page: number
  bbox: AnchorBbox
  anchorText?: string
  fieldName: string
  type: DocumentAnchorType
  strategy: AnchorStrategy
  pattern?: string
  multiline: boolean
  expectedFormat?: string
  confidence: AnchorConfidence
}

/** Valor lido na extração — existe só em memória/IPC, nunca no template. */
export interface AnchorHit {
  fieldName: string
  value: string
  confidence: number
  method: AnchorStrategy | 'manual'
  bbox: AnchorBbox
  strategy: AnchorStrategy
}

/** Região sugerida pelo detector de blocos para o editor (snap opcional). */
export interface AnchorSuggestion {
  fieldName: string
  type: DocumentAnchorType
  page: number
  bbox: AnchorBbox
  /** Prévia curta do texto detectado (máx. 200 chars, sem dados sensíveis). */
  textPreview?: string
  confidence: number
}

/** Dry-run de `jobs:submit` — nenhuma mutação de disco acontece aqui. */
export interface ArchivePreview {
  jobId: string
  /** Relativo ao root/staging. NUNCA absoluto. */
  sourcePath: string
  targetRelativePath: string
  clientId: string
  obligationId: string
  competence: string | null
  documentType: string | null
  protocolo: string | null
  /** 0..100. */
  confidence: number
  /** @deprecated Use `evidence.status === 'auto'`. Nunca é 100 por booleano. */
  protocolConfidence?: number
  /** Certificado de provas; `auto` exige `status: 'auto'`. */
  evidence?: RecognitionEvidence | null
  templateVersion: number | null
  sha256: string
  warnings: string[]
  autoProtocolEligible: boolean
  attentionReason: AttentionReason | null
}

export interface DocumentTemplate {
  id: string
  name: string
  version: number
  serviceId: string | null
  /** Obrigação vinculada ao molde (global, vale para todos os clientes). */
  obligationId: string | null
  /** Arquivada pelo operador — preservada para referências/auditoria, oculta da lista. */
  active: boolean
  /** Indica que o documento visual original está persistido no diretório interno. */
  hasVisualSource: boolean
  sourceFileName: string | null
  anchors: DocumentAnchor[]
  /** Hash do texto-âncora + regime — nunca do valor extraído. */
  layoutSignature: string
  regime: string
  /** Coleta de faturamento ligada para documentos deste molde. */
  revenueCollectionEnabled: boolean
  /** Fontes aceitas na coleta (`pgdas`, `ecf`, `outros`). */
  revenueCollectionSources: RevenueSource[]
  /** Rótulo livre da fonte; null/'' usa o nome do molde. */
  revenueSourceLabel: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

/** Source visual de um molde. Caminhos são relativos ao files root, nunca absolutos. */
export type DocumentTemplateSourcePreview =
  | {
      kind: 'pdf'
      stagingPath: string
      picked: PickedPdfFile
    }
  | {
      kind: 'image'
      stagingPath: string
      fileName: string
      sourceHash: string
      mimeType: string
      data: ArrayBuffer
    }

/** Prévia de um documento ainda na fila de conferência, sempre por caminho relativo. */
export type StagedDocumentPreview =
  | { kind: 'pdf'; picked: PickedPdfFile }
  | { kind: 'image'; fileName: string; mimeType: string; data: ArrayBuffer }
  | { kind: 'text'; fileName: string; text: string }

/** Item do explorador — sem `absolutePath`, sem nome do cliente em claro. */
export interface ManualDocumentData {
  /** Valor informado manualmente, texto preservado para não perder precisão/casas decimais. */
  value: string | null
  /** Código de barras de guia, independente do protocolo oficial. */
  barcode: string | null
}

export interface FileEntry {
  id: string
  clientId: string
  obligationId: string | null
  templateId: string | null
  jobId: string | null
  /** Relativo ao root configurado; nunca absoluto. */
  relativePath: string
  storedName: string
  competence: string | null
  documentType: string | null
  protocolo: string | null
  /** Dados auxiliares de uma classificação manual; null indica leitura automatizada. */
  manualData?: ManualDocumentData | null
  protocolStatus: FileProtocolStatus
  protocolDecision: ProtocolDecision | null
  parentFileId: string | null
  deliveryId: string | null
  attentionReason: AttentionReason | null
  autoProtocolEligible: boolean
  reviewStatus: FileReviewStatus
  reviewedBy: string | null
  reviewedAt: string | null
  /** 0..100, inteiro — origem em `extraction_json`. */
  confidence: number | null
  /** Certificado de evidência (null = legado/sem evidência). */
  evidence?: RecognitionEvidence | null
  /** `present`, `legacy` ou `missing`; separa política de defeito. */
  evidenceStatus?: 'present' | 'legacy' | 'missing' | null
  sizeBytes: number | null
  sha256: string | null
  status: FileStatus
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface JobStatus {
  id: string
  idempotencyKey: string
  kind: FileJobKind
  clientId: string | null
  obligationId: string | null
  templateId: string | null
  /** Relativo ao root/staging. */
  sourcePath: string
  sha256: string | null
  status: FileJobStatus
  attempts: number
  leaseUntil: string | null
  lastErrorCode: string | null
  preview: ArchivePreview | null
  createdAt: string
  finishedAt: string | null
}

/** Cartão das faixas "Prontos" × "Atenção" da visão mensal (D20). */
export interface DocumentPanelItem {
  fileId: string
  clientId: string
  obligationId: string
  competence: string
  documentType: string | null
  /** Nome do arquivo arquivado (sem caminho). */
  fileName: string
  /** Data/hora do registro do protocolo; null enquanto não protocolado. */
  protocoledAt: string | null
  /** Vencimento da ocorrência baixada (AAAA-MM-DD), quando registrado. */
  dueDate: string | null
  /** Código público de rastreio do protocolo (`AUR-XXXXXX-000`). */
  traceCode: string | null
  /** Certificado de provas do reconhecimento; null em registros legados. */
  evidence: RecognitionEvidence | null
  manualData?: ManualDocumentData | null
  /** 0..100. */
  confidence: number
  protocolo: string | null
  protocolStatus: FileProtocolStatus
  status: FileStatus
  reviewStatus: FileReviewStatus
  attentionReason: AttentionReason | null
  autoProtocolEligible: boolean
  deliveryId: string | null
  createdAt: string
}

export type AttentionReasonType = AttentionReason
export type ProtocolDecisionType = ProtocolDecision

export interface FilesRootConfig {
  path: string
  canonicalPath: string
  /** UUID persistente, usado no HMAC de `resource`. */
  rootId: string
  validatedAt: string
}

export interface FilesProgressEvent {
  jobId: string
  stage: 'queued' | 'extracting' | 'archiving' | 'done' | 'failed'
  pct?: number
  etaMs?: number
}

export interface FilesWatcherDetectedEvent {
  /** Relativo ao root/staging — nunca absoluto. */
  relativePath: string
  clientId: string | null
  sizeBytes: number | null
}

export interface ObligationsDocumentsChangedEvent {
  clientId: string
  obligationId: string
  competence: string
}

/* --- Reconciliação automática da baixa (auto-remediação) ------------------ */

export type DeliveryReconcileReason =
  | 'missing-delivery'
  | 'delivery-link-mismatch'
  | 'missing-protocol-record'
  | 'protocol-record-incomplete'
  | 'legacy-delivery-month'
  | 'obligation-missing'
  | 'link-missing'
  | 'due-before-link'
  | 'competence-unresolved'

export interface DeliveryReconcileIssue {
  fileId: string
  clientId: string
  obligationId: string | null
  competence: string | null
  dueDate: string | null
  reason: DeliveryReconcileReason
  /** Corrigido automaticamente nesta execução. */
  fixed: boolean
  detail: string
}

export interface DeliveryReconcileReport {
  startedAt: string
  finishedAt: string
  checked: number
  fixed: number
  needsAttention: number
  dryRun: boolean
  issues: DeliveryReconcileIssue[]
}

/** Evento de auditoria por allowlist — ver `buildFileAuditEvent`. */
export interface FileAuditEvent {
  type: AuditType
  entity: FileAuditEntity
  entityId: string
  clientId: string | null
  obligationId: string | null
  templateId: string | null
  /** YYYY-MM — nunca valores extraídos das âncoras. */
  competence: string | null
  /** YYYY-MM-DD da ocorrência baixada (competência + 1 mês) — nunca valor extraído. */
  dueDate: string | null
  /** `files:<rootId>:<hmac_path16>` — nunca basename/path/CPF. */
  resource: string
  sha256: string | null
  outcome: AuditOutcome
  /** Enum fechado; nunca stack ou mensagem livre. */
  errorCode: FileErrorCode | null
  correlationId: string
  actorId: string | null
  actorType: AuditActorType
  mandateId: string | null
  sessionId: string | null
  durationMs: number | null
}

/** Linha 1:1 de `audit_event_meta` (metadados estendidos da trilha). */
export interface AuditEventMeta {
  eventId: string
  actorId: string | null
  actorType: AuditActorType
  mandateId: string | null
  outcome: AuditOutcome
  correlationId: string
  sessionId: string | null
  resource: string | null
  errorCode: string | null
  durationMs: number | null
}

/** Linha de `audit_chain` (encadeamento sha256 canônico). */
export interface AuditChainEntry {
  eventId: string
  seq: number
  hashPrev: string | null
  hash: string
  ntpOffsetMs: number | null
}

export interface AuditChainIssue {
  kind:
    | 'gap'
    | 'duplicate-seq'
    | 'duplicate-event'
    | 'hash-mismatch'
    | 'prev-mismatch'
    | 'missing-event'
    | 'missing-meta'
    | 'missing-chain'
    | 'unexpected-first-seq'
  seq: number | null
  eventId: string | null
}

export interface AuditChainVerification {
  ok: boolean
  checked: number
  /** Eventos anteriores à v12, sem linha em `audit_chain`. */
  legacyCount: number
  issues: AuditChainIssue[]
}

export interface AuditChainAppendResult {
  event: AuditEvent
  meta: AuditEventMeta
  chain: AuditChainEntry
}

/**
 * Mandato por par cliente/obligação — `mandate_id` nunca vem de env var ou
 * de configuração global (decisão do dono, 28/nov/2026).
 */
export interface DocumentMandate {
  id: string
  clientId: string
  obligationId: string
  mandateId: string
  finalidade: string | null
  consentAt: string | null
  active: boolean
  createdAt: string
  updatedAt: string
}

/** Auto-protocol é por par cliente/obligação; settings é só fallback global. */
export interface DocumentAutoProtocol {
  clientId: string
  obligationId: string
  enabled: boolean
  updatedAt: string
}
