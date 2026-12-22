import { createHash } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type {
  AppSettings,
  EmailAccount,
  EmailAddress,
  EmailBroadcast,
  EmailBroadcastProgress,
  EmailMessageDetail,
  EmailMessageSummary,
  EmailProvider,
  EmailOutboxItem,
  EmailSchedule,
  EmailSyncStatus,
} from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import {
  clientObligations,
  clients,
  emailAttachments,
  obligations,
  settings as settingsTable,
} from '../db/schema'
import { AppError } from '../errors'
import { logger } from '../logger'
import type { VaultService } from '../vault/service'
import { saveSettings } from '../db/seed'
import { readEmailSecret, saveEmailSecret } from './credentials'
import {
  OAuthError,
  defaultOAuthEndpoints,
  defaultOAuthScopes,
  refreshAccessToken,
  type OAuthTokens,
} from './oauth'
import {
  OAUTH_LOOPBACK_PORT,
  runGoogleLoopbackAuth,
  runLoopbackAuth,
  type GoogleAuthResult,
  type RunGoogleLoopbackAuthInput,
} from './oauth-flow'
import type { EmailGoogleOAuthStatus } from '../../../shared/contracts'
import { syncEmailAccount, verifyImapCredentials, type ImapClientFactory } from './imap'
import { syncGraphAccount } from './graph-sync'
import { GraphError, createGraphClient } from './graph'
import { cancelEmailOutbox, enqueueEmail, processEmailOutbox, retryEmailOutbox } from './outbox'
import {
  createEmailAccount as createAccountRow,
  deleteEmailAccount,
  deleteEmailCredential,
  deleteEmailCredentials,
  closeStaleEmailSyncRuns,
  getDefaultEmailAccount,
  getEmailAccount,
  getEmailCredential,
  getEmailMessage,
  listEmailAccounts,
  listEmailMessages,
  listEmailOutbox,
  pendingEmailOutboxCount,
  purgeEmailRetention,
  setDefaultEmailAccount,
  updateEmailAccount,
  type EmailAccountRow,
  type EmailMessageFilter,
  type EmailOutboxRow,
} from './repository'
import { describeSmtpError, isSmtpAuthErrorCode } from './smtp-errors'
import { createSmtpTransport } from './transport'
import { isEmailAddress, normalizeEmailAddress } from './providers'
import {
  approveBroadcast as approveBroadcastRow,
  broadcastProgress as broadcastProgressOf,
  cancelBroadcast as cancelBroadcastRow,
  createBroadcast as createBroadcastRow,
  freezeRecipients,
  getBroadcast,
  listBroadcasts,
  pauseBroadcast as pauseBroadcastRow,
  previewAudience,
  runBroadcastBatch,
  startBroadcast as startBroadcastRow,
  type BroadcastProgress,
  type BroadcastRow,
} from './broadcast'
import {
  computeNextRun,
  createSchedule as createScheduleRow,
  deleteSchedule,
  getSchedule,
  listSchedules,
  tickSchedules,
  toggleSchedule as toggleScheduleRow,
  updateSchedule as updateScheduleRow,
  type ScheduleRow,
} from './scheduler'
import type { DocumentNoticeInput, EmailConnectionTestResult } from './types'

export interface EmailContainerInput {
  db: AppDatabase
  vault: VaultService
  getSettings: () => AppSettings
  broadcast?: (channel: string, payload?: unknown) => void
  transportFactory?: Parameters<typeof processEmailOutbox>[0]['transportFactory']
  now?: () => Date
  /** Seam de teste: false impede o processamento em background. */
  autoProcess?: boolean
  /** Quarentena dos anexos recebidos (fora do renderer). */
  attachmentDir?: string
  /** Seam de teste do fluxo OAuth do Google (loopback real por padrão). */
  googleAuthRunner?: (input: RunGoogleLoopbackAuthInput) => Promise<GoogleAuthResult>
  /** Seam de teste do fluxo OAuth da Microsoft (loopback real por padrão). */
  microsoftAuthRunner?: (input: RunGoogleLoopbackAuthInput) => Promise<GoogleAuthResult>
  /** Seam de teste do cliente IMAP usado pela sincronização. */
  imapClientFactory?: ImapClientFactory
}

export interface CreateEmailAccountInput {
  label: string
  provider: EmailAccount['provider']
  emailAddress: string
  displayName?: string | null
  authKind: EmailAccount['authKind']
  transport?: EmailAccount['transport']
  smtpHost?: string | null
  smtpPort?: number | null
  smtpSecure?: boolean
  imapHost?: string | null
  imapPort?: number | null
  imapSecure?: boolean
  /** false = somente envio (não sincroniza a caixa). */
  receiveEnabled?: boolean
  region?: string | null
  isDefault?: boolean
  password?: string
}

export interface SendEmailInput {
  accountId?: string
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  inReplyTo?: string
  documentFileIds?: string[]
}

export interface EmailContainer {
  start(): void
  stop(): void
  listAccounts(): EmailAccount[]
  createAccount(input: CreateEmailAccountInput): EmailAccount
  updateAccount(input: Partial<CreateEmailAccountInput> & { id: string }): EmailAccount
  removeAccount(id: string): void
  testAccount(id: string): Promise<EmailConnectionTestResult>
  testDraftAccount(draft: {
    emailAddress: string
    authKind: EmailAccount['authKind']
    smtpHost?: string | null
    smtpPort?: number | null
    smtpSecure?: boolean
    password: string
  }): Promise<EmailConnectionTestResult>
  setDefault(id: string): EmailAccount
  googleOAuthStatus(): EmailGoogleOAuthStatus
  setGoogleOAuthConfig(input: { clientId: string; clientSecret?: string }): EmailGoogleOAuthStatus
  startGoogleOAuth(input?: { accountId?: string; loginHint?: string }): Promise<EmailAccount>
  microsoftOAuthStatus(): EmailGoogleOAuthStatus
  setMicrosoftOAuthConfig(input: {
    clientId: string
    clientSecret?: string
  }): EmailGoogleOAuthStatus
  startMicrosoftOAuth(input?: { accountId?: string; loginHint?: string }): Promise<EmailAccount>
  /** Encerra a espera do consentimento (botão Cancelar/fechar o assistente). */
  cancelOAuth(provider: 'google' | 'microsoft'): void
  listMessages(filter?: EmailMessageFilter): EmailMessageSummary[]
  getMessage(id: string): EmailMessageDetail
  sendMessage(input: SendEmailInput): EmailOutboxItem
  listOutbox(filter?: { status?: EmailOutboxItem['status']; limit?: number }): EmailOutboxItem[]
  retryOutbox(id: string): EmailOutboxItem
  cancelOutbox(id: string): EmailOutboxItem
  runSyncNow(): Promise<{ accounts: number; stored: number; errors: number }>
  status(): EmailSyncStatus
  previewBroadcastAudience(channel: 'email' | 'whatsapp' | 'both'): {
    total: number
    email: number
    whatsapp: number
  }
  createBroadcast(input: {
    title: string
    channel: 'email' | 'whatsapp' | 'both'
    body: string
    subject?: string | null
    templateKey?: string | null
    scheduledAt?: string | null
  }): EmailBroadcast
  approveBroadcast(id: string): EmailBroadcast
  startBroadcast(id: string): EmailBroadcast
  pauseBroadcast(id: string): EmailBroadcast
  cancelBroadcast(id: string): EmailBroadcast
  listBroadcasts(): EmailBroadcast[]
  broadcastProgress(id: string): EmailBroadcastProgress
  runBroadcastBatch(id: string): EmailBroadcastProgress
  listSchedules(): EmailSchedule[]
  createSchedule(input: {
    name: string
    kind: EmailSchedule['kind']
    payload?: Record<string, unknown>
    recurrence: EmailSchedule['recurrence']
    runAt: string
    weekdays?: number[] | null
    dayOfMonth?: number | null
  }): EmailSchedule
  updateSchedule(input: {
    id: string
    name?: string
    kind?: EmailSchedule['kind']
    payload?: Record<string, unknown>
    recurrence?: EmailSchedule['recurrence']
    runAt?: string
    weekdays?: number[] | null
    dayOfMonth?: number | null
  }): EmailSchedule
  toggleSchedule(input: { id: string; enabled: boolean }): EmailSchedule
  removeSchedule(id: string): void
  runScheduleNow(id: string): void
  enqueueDocumentNotice(input: DocumentNoticeInput): {
    queued: boolean
    reason?: string
    outboxId?: string
  }
}

function toEmailAccount(row: EmailAccountRow): EmailAccount {
  return {
    id: row.id,
    label: row.label,
    provider: row.provider as EmailAccount['provider'],
    emailAddress: row.emailAddress,
    displayName: row.displayName,
    authKind: row.authKind as EmailAccount['authKind'],
    transport: row.transport as EmailAccount['transport'],
    smtpHost: row.smtpHost,
    smtpPort: row.smtpPort,
    smtpSecure: row.smtpSecure === true,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecure: row.imapSecure === true,
    receiveEnabled: row.receiveEnabled !== false,
    region: row.region,
    status: row.status as EmailAccount['status'],
    isDefault: row.isDefault === true,
    lastSyncAt: row.lastSyncAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function parseAddresses(json: string | null): EmailAddress[] {
  if (!json) return []
  try {
    const parsed: unknown = JSON.parse(json)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is EmailAddress =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as EmailAddress).address === 'string',
      )
      .map((item) => ({ name: item.name ?? null, address: item.address }))
  } catch {
    return []
  }
}

function toMessageSummary(row: ReturnType<typeof getEmailMessage>): EmailMessageSummary {
  if (!row) throw new AppError('NOT_FOUND', 'Mensagem de e-mail não encontrada')
  const from = parseAddresses(row.fromJson)[0]
  return {
    id: row.id,
    accountId: row.accountId,
    direction: row.direction as 'in' | 'out',
    from: from ?? { name: null, address: '' },
    to: parseAddresses(row.toJson),
    subject: row.subject,
    snippet: row.snippet,
    sentAt: row.sentAt,
    seen: row.seen === true,
    hasAttachments: row.hasAttachments === true,
    folder: row.folder,
    clientId: row.clientId,
    deliveryId: row.deliveryId,
  }
}

function toOutboxItem(row: EmailOutboxRow): EmailOutboxItem {
  return {
    id: row.id,
    accountId: row.accountId,
    clientId: row.clientId,
    deliveryId: row.deliveryId,
    kind: row.kind as EmailOutboxItem['kind'],
    to: parseAddresses(row.toJson),
    subject: row.subject,
    status: row.status as EmailOutboxItem['status'],
    attempts: row.attempts,
    lastErrorCode: row.lastErrorCode,
    providerMessageId: row.providerMessageId,
    sentAt: row.sentAt,
    createdAt: row.createdAt,
  }
}

/** Converte HTML de e-mail em texto puro (defesa em profundidade: sem XSS). */
function htmlToText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function sanitizeAttachmentName(value: string): string {
  let cleaned = ''
  for (const char of value) {
    // charCode evita regex de caracteres de controle (no-control-regex).
    cleaned += char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '-' : char
  }
  return cleaned.slice(0, 120) || 'documentos.pdf'
}

/**
 * Verifica credenciais SMTP sem tocar no banco: base do teste de contas salvas
 * e do teste de rascunho do assistente (antes de criar a conta). Em falha,
 * devolve o diagnóstico estruturado (código estável + resposta crua do
 * servidor) para a UI explicar e a auditoria/log guardarem evidência —
 * nunca host/usuário/senha além do necessário ao diagnóstico.
 */
async function verifySmtpCredentials(input: {
  host: string
  port: number
  secure: boolean
  user: string
  password?: string
  accessToken?: string
  provider?: EmailProvider
}): Promise<EmailConnectionTestResult> {
  try {
    const transport = createSmtpTransport({
      host: input.host,
      port: input.port,
      secure: input.secure,
      user: input.user,
      password: input.password,
      accessToken: input.accessToken,
    })
    await transport.test()
    return { ok: true }
  } catch (error) {
    const diagnostics = describeSmtpError(error, { provider: input.provider })
    logger.warn('email.smtp_test_failed', {
      errorCode: diagnostics.errorCode,
      responseCode: diagnostics.responseCode ?? null,
      nodeCode: diagnostics.nodeCode ?? null,
      command: diagnostics.command ?? null,
      permanent: diagnostics.permanent ?? null,
      secure: input.secure,
      port: input.port,
    })
    return {
      ok: false,
      errorCode: diagnostics.errorCode,
      message: diagnostics.message,
      responseCode: diagnostics.responseCode,
      smtpResponse: diagnostics.smtpResponse,
      command: diagnostics.command,
    }
  }
}

// ---------------------------------------------------------------------------
// OAuth2 do Google: configuração do cliente do app + tokens no cofre
// ---------------------------------------------------------------------------

const TOKEN_REFRESH_SKEW_MS = 60_000

type OAuthMailProvider = 'google' | 'microsoft'

interface OAuthProviderSetup {
  /** ID sintético usado no AAD do segredo do cliente (não é conta real). */
  accountId: string
  secretKey: string
  clientIdSetting: 'emailGoogleOAuthClientId' | 'emailMicrosoftOAuthClientId'
  envClientId: string
  envClientSecret: string
  label: string
}

const OAUTH_SETUPS: Record<OAuthMailProvider, OAuthProviderSetup> = {
  google: {
    accountId: 'oauth:google',
    secretKey: 'email:oauth:google',
    clientIdSetting: 'emailGoogleOAuthClientId',
    envClientId: 'AURUMBIT_GOOGLE_CLIENT_ID',
    envClientSecret: 'AURUMBIT_GOOGLE_CLIENT_SECRET',
    label: 'Google',
  },
  microsoft: {
    accountId: 'oauth:microsoft',
    secretKey: 'email:oauth:microsoft',
    clientIdSetting: 'emailMicrosoftOAuthClientId',
    envClientId: 'AURUMBIT_MICROSOFT_CLIENT_ID',
    envClientSecret: 'AURUMBIT_MICROSOFT_CLIENT_SECRET',
    label: 'Microsoft',
  },
}

/**
 * Segredo do cliente OAuth guardado selado numa linha própria de settings —
 * a tabela email_credentials tem FK para contas e enum fechado de kinds, e
 * o segredo do app não pertence a nenhuma conta.
 */
function readOAuthClientSecret(
  db: AppDatabase,
  vault: VaultService,
  provider: OAuthMailProvider,
): string | null {
  const setup = OAUTH_SETUPS[provider]
  const row = db.select().from(settingsTable).where(eq(settingsTable.key, setup.secretKey)).get()
  const value = row?.value as { secretEnc?: unknown } | null
  if (!value || typeof value.secretEnc !== 'string') return null
  return vault.openEmailSecret(setup.accountId, 'client_secret', value.secretEnc)
}

function saveOAuthClientSecret(
  db: AppDatabase,
  vault: VaultService,
  provider: OAuthMailProvider,
  secret: string,
): void {
  const setup = OAUTH_SETUPS[provider]
  const secretEnc = vault.sealEmailSecret(setup.accountId, 'client_secret', secret)
  const updatedAt = new Date().toISOString()
  db.insert(settingsTable)
    .values({ key: setup.secretKey, value: { secretEnc }, updatedAt })
    .onConflictDoUpdate({
      target: settingsTable.key,
      set: { value: { secretEnc }, updatedAt },
    })
    .run()
}

/** String vazia remove o segredo antigo (rotação/troca de Client ID). */
function deleteOAuthClientSecret(db: AppDatabase, provider: OAuthMailProvider): void {
  db.delete(settingsTable).where(eq(settingsTable.key, OAUTH_SETUPS[provider].secretKey)).run()
}

interface OAuthClientConfig {
  clientId: string
  clientSecret?: string
  /** De onde veio o Client ID efetivo (env tem prioridade silenciosa). */
  source: 'env' | 'settings'
}

function resolveOAuthConfig(
  db: AppDatabase,
  vault: VaultService,
  getSettings: () => AppSettings,
  provider: OAuthMailProvider,
): OAuthClientConfig | null {
  const setup = OAUTH_SETUPS[provider]
  const envId = process.env[setup.envClientId]?.trim()
  const envSecret = process.env[setup.envClientSecret]?.trim()
  const settingsId = getSettings()[setup.clientIdSetting]?.trim() || ''
  const clientId = envId || settingsId
  if (!clientId) return null
  const clientSecret = envSecret || readOAuthClientSecret(db, vault, provider) || undefined
  return { clientId, clientSecret, source: envId ? 'env' : 'settings' }
}

function oauthStatus(
  db: AppDatabase,
  vault: VaultService,
  getSettings: () => AppSettings,
  provider: OAuthMailProvider,
): EmailGoogleOAuthStatus {
  const setup = OAUTH_SETUPS[provider]
  const envConfigured = Boolean(process.env[setup.envClientId]?.trim())
  const settingsConfigured = Boolean(getSettings()[setup.clientIdSetting]?.trim())
  const clientIdConfigured = envConfigured || settingsConfigured
  const secretConfigured = Boolean(
    process.env[setup.envClientSecret]?.trim() || readOAuthClientSecret(db, vault, provider),
  )
  return {
    clientIdConfigured,
    secretConfigured,
    // Cliente Desktop é público: PKCE substitui o segredo, que é opcional
    // inclusive na documentação do Google. Exigi-lo aqui fazia o botão
    // "Entrar com Google" parecer inerte quando só o Client ID foi preenchido.
    configured: clientIdConfigured,
    // Env tem prioridade sobre o campo salvo: a UI precisa poder avisar que
    // o valor digitado é ignorado (era uma causa silenciosa de mismatch).
    clientIdSource: envConfigured ? 'env' : settingsConfigured ? 'settings' : null,
  }
}

function saveOAuthTokens(
  db: AppDatabase,
  vault: VaultService,
  accountId: string,
  tokens: OAuthTokens,
): void {
  saveEmailSecret(db, vault, accountId, 'access_token', tokens.accessToken, tokens.expiresAt)
  if (tokens.refreshToken) {
    saveEmailSecret(db, vault, accountId, 'refresh_token', tokens.refreshToken)
  }
}

function oauthAppError(code: string, message: string): AppError {
  return new AppError('UNAVAILABLE', message, message, { code })
}

/**
 * Transporte efetivo da conta: Graph para Microsoft/Outlook quando o
 * transporte foi escolhido ou quando OAuth2 foi configurado (o token
 * Microsoft é de Graph, não serve para XOAUTH2 em smtp.office365.com).
 */
type MailSource = 'google_oauth' | 'microsoft_graph' | 'smtp'

function mailSourceOf(account: EmailAccountRow): MailSource {
  if (account.transport === 'microsoft_graph') return 'microsoft_graph'
  if (account.authKind === 'oauth2') {
    if (account.provider === 'google') return 'google_oauth'
    if (account.provider === 'microsoft' || account.provider === 'outlook') {
      return 'microsoft_graph'
    }
  }
  return 'smtp'
}

/** Microsoft 365 e Outlook.com compartilham o mesmo login/Graph. */
function sameProviderFamily(a: EmailProvider, b: EmailProvider): boolean {
  const microsoftFamily = (provider: EmailProvider) =>
    provider === 'microsoft' || provider === 'outlook'
  return a === b || (microsoftFamily(a) && microsoftFamily(b))
}

/** Traduz falha do Graph/OAuth Microsoft em código estável + status da conta. */
function describeGraphFailure(error: unknown): {
  code: string
  message: string
  status: EmailAccount['status']
} {
  if (error instanceof AppError && typeof error.details?.code === 'string') {
    return { code: error.details.code, message: error.message, status: 'auth_error' }
  }
  if (error instanceof GraphError) {
    if (error.code === 'graph_auth_failed') {
      return {
        code: 'oauth_reconnect_required',
        message: 'A sessão com a Microsoft expirou ou foi revogada. Reconecte a conta.',
        status: 'auth_error',
      }
    }
    if (error.code === 'graph_rate_limited') {
      return {
        code: 'graph_rate_limited',
        message: 'O Microsoft Graph limitou as requisições; tente novamente em instantes.',
        status: 'offline',
      }
    }
    return { code: 'graph_error', message: error.message, status: 'offline' }
  }
  return {
    code: 'graph_error',
    message: error instanceof Error ? error.message : 'Falha ao falar com o Microsoft Graph',
    status: 'offline',
  }
}

/**
 * Single-flight por conta: duas renovações simultâneas do mesmo refresh token
 * podem rotacioná-lo duas vezes (Microsoft rotaciona) e invalidar a primeira.
 */
const oauthRefreshes = new Map<string, Promise<string>>()

/**
 * Access token OAuth2 válido para a conta (renova com o refresh_token quando
 * perto de expirar). Lança AppError com código estável para a UI traduzir:
 * `oauth_client_not_configured` ou `oauth_reconnect_required`.
 */
async function getValidOAuthAccessToken(deps: {
  provider: OAuthMailProvider
  db: AppDatabase
  vault: VaultService
  getSettings: () => AppSettings
  account: EmailAccountRow
}): Promise<string> {
  const setup = OAUTH_SETUPS[deps.provider]
  const config = resolveOAuthConfig(deps.db, deps.vault, deps.getSettings, deps.provider)
  if (!config) {
    throw oauthAppError(
      'oauth_client_not_configured',
      `O login com ${setup.label} não está configurado. Defina o Client ID em Configurações de e-mail (o segredo é opcional em app Desktop).`,
    )
  }
  const accessRow = getEmailCredential(deps.db, deps.account.id, 'access_token')
  const current = accessRow
    ? deps.vault.openEmailSecret(deps.account.id, 'access_token', accessRow.secretEnc)
    : null
  const fresh =
    current !== null &&
    (accessRow?.expiresAt == null ||
      Date.parse(accessRow.expiresAt) > Date.now() + TOKEN_REFRESH_SKEW_MS)
  if (fresh) return current

  const refreshToken = readEmailSecret(deps.db, deps.vault, deps.account.id, 'refresh_token')
  if (!refreshToken) {
    throw oauthAppError(
      'oauth_reconnect_required',
      `A sessão com ${setup.label} expirou. Reconecte a conta para continuar.`,
    )
  }
  const pendingRefresh = oauthRefreshes.get(deps.account.id)
  if (pendingRefresh) return pendingRefresh
  const refreshTask = (async (): Promise<string> => {
    try {
      const tokens = await refreshAccessToken({
        tokenEndpoint: defaultOAuthEndpoints(deps.provider).tokenEndpoint,
        refreshToken,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
      })
      saveOAuthTokens(deps.db, deps.vault, deps.account.id, tokens)
      return tokens.accessToken
    } catch (error) {
      const code = error instanceof OAuthError ? error.code : 'unknown'
      // Token revogado não volta a funcionar: purge local para evitar retry
      // cego contra o endpoint do provedor a cada envio/sincronização.
      if (code === 'invalid_grant') {
        deleteEmailCredentials(deps.db, deps.account.id)
        updateEmailAccount(deps.db, deps.account.id, {
          status: 'auth_error',
          lastError: `Sessão de ${setup.label} revogada; reconecte a conta.`,
        })
        logger.info('email.oauth_token_revoked', { provider: deps.account.provider })
      }
      const detail =
        code === 'invalid_grant'
          ? `A sessão com ${setup.label} foi revogada ou expirou. Reconecte a conta.`
          : error instanceof OAuthError
            ? error.message
            : `Não foi possível renovar a sessão com ${setup.label}.`
      throw oauthAppError('oauth_reconnect_required', detail)
    }
  })()
  oauthRefreshes.set(deps.account.id, refreshTask)
  try {
    return await refreshTask
  } finally {
    oauthRefreshes.delete(deps.account.id)
  }
}

function toBroadcast(row: BroadcastRow): EmailBroadcast {
  return {
    id: row.id,
    title: row.title,
    channel: row.channel,
    subject: row.subject,
    status: row.status,
    scheduledAt: row.scheduledAt,
    approvedAt: row.approvedAt,
    approvedBy: row.approvedBy,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toBroadcastProgress(progress: BroadcastProgress): EmailBroadcastProgress {
  return {
    total: progress.total,
    pending: progress.pending,
    sent: progress.sent,
    failed: progress.failed,
    skipped: progress.skipped,
  }
}

function weekdaysFromDb(json: string | null): number[] | null {
  if (!json) return null
  try {
    const parsed: unknown = JSON.parse(json)
    if (!Array.isArray(parsed)) return null
    const days = parsed.filter(
      (day): day is number => Number.isInteger(day) && day >= 0 && day <= 6,
    )
    // O banco usa 0=domingo (Date.getDay); a UI usa 1=segunda..7=domingo.
    return days.length ? days.map((day) => (day === 0 ? 7 : day)) : null
  } catch {
    return null
  }
}

function weekdaysToDb(days: number[] | null | undefined): string | null {
  if (!days?.length) return null
  const normalized = [...new Set(days.map((day) => day % 7))].sort((a, b) => a - b)
  return JSON.stringify(normalized)
}

function toSchedule(row: ScheduleRow): EmailSchedule {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    recurrence: row.recurrence,
    runAt: new Date(row.runAt).toTimeString().slice(0, 5),
    timezone: row.timezone,
    weekdays: weekdaysFromDb(row.weekdaysJson),
    dayOfMonth: row.dayOfMonth,
    nextRunAt: row.nextRunAt,
    lastRunAt: row.lastRunAt,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** Converte "HH:MM" no anchor completo que o agendador usa. */
function anchorRunAt(runAt: string, from: Date = new Date()): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(runAt.trim())
  const hour = Math.min(23, Math.max(0, Number(match?.[1] ?? 9)))
  const minute = Math.min(59, Math.max(0, Number(match?.[2] ?? 0)))
  const anchor = new Date(from)
  anchor.setHours(hour, minute, 0, 0)
  return anchor.toISOString()
}

/** Container do módulo de e-mail: serviço, worker e mapeamentos para o IPC. */
export function createEmailContainer(input: EmailContainerInput): EmailContainer {
  const { db, vault, getSettings } = input
  const now = input.now ?? (() => new Date())
  const autoProcess = input.autoProcess !== false
  let timer: ReturnType<typeof setInterval> | null = null
  let startup: ReturnType<typeof setTimeout> | null = null
  let running = false
  let lastRunAt: string | null = null
  let lastError: string | null = null
  let lastSyncAt = 0
  let lastPurgeAt = 0
  /** Falhas consecutivas por conta: evita retry a cada minuto em erro persistente. */
  const syncBackoff = new Map<string, { failures: number; nextAt: number }>()
  const SYNC_BACKOFF_MS = [60_000, 120_000, 300_000, 900_000, 1_800_000]
  /** Credencial recusada: nova tentativa espaçada (recupera se o servidor mudar). */
  const AUTH_ERROR_RETRY_MS = 15 * 60_000
  let syncInFlight: Promise<{ accounts: number; stored: number; errors: number }> | null = null

  const runOutbox = async (): Promise<void> => {
    if (!getSettings().emailModuleEnabled) return
    try {
      await processEmailOutbox({
        db,
        vault,
        getSettings,
        transportFactory: input.transportFactory,
        accessTokenForAccount: async (account) =>
          getValidOAuthAccessToken({
            provider: account.provider === 'google' ? 'google' : 'microsoft',
            db,
            vault,
            getSettings,
            account,
          }),
        broadcast: input.broadcast,
        now: input.now,
      })
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      logger.warn('email.outbox_failed', { message: lastError })
    }
  }

  /** Single-flight da outbox: tick, envio manual, retry e broadcast não se sobrepõem. */
  let outboxInFlight: Promise<void> | null = null
  const processOutbox = (): Promise<void> => {
    if (outboxInFlight) return outboxInFlight
    const task = runOutbox().finally(() => {
      if (outboxInFlight === task) outboxInFlight = null
    })
    outboxInFlight = task
    return task
  }

  const runSyncAll = async (
    manual = false,
  ): Promise<{ accounts: number; stored: number; errors: number }> => {
    const settings = getSettings()
    const result = { accounts: 0, stored: 0, errors: 0 }
    if (!settings.emailModuleEnabled) return result
    for (const account of listEmailAccounts(db)) {
      if (account.status === 'disabled') continue
      // "Somente envio": o provedor não oferece IMAP (ou o usuário desligou);
      // tentar de novo só repetiria o erro de login.
      if (account.receiveEnabled === false) continue
      // Backoff por conta: erro transitório cresce 1→30 min; credencial
      // recusada espera 15 min. Não desiste de vez: se o provedor for
      // corrigido do lado do servidor, a conta se recupera sozinha.
      if (!manual) {
        const backoff = syncBackoff.get(account.id)
        if (backoff && Date.now() < backoff.nextAt) continue
      }
      result.accounts += 1
      try {
        const source = mailSourceOf(account)
        if (source === 'microsoft_graph') {
          const accessToken = await getValidOAuthAccessToken({
            provider: 'microsoft',
            db,
            vault,
            getSettings,
            account,
          })
          const synced = await syncGraphAccount({
            db,
            vault,
            account,
            accessToken,
            storeSnippet: settings.emailStoreSnippets,
            now: () => now().toISOString(),
          })
          result.stored += synced.stored
          syncBackoff.delete(account.id)
          continue
        }
        const accessToken =
          source === 'google_oauth'
            ? await getValidOAuthAccessToken({
                provider: 'google',
                db,
                vault,
                getSettings,
                account,
              })
            : undefined
        const synced = await syncEmailAccount({
          db,
          vault,
          account,
          settings,
          attachmentDir: input.attachmentDir,
          accessToken,
          clientFactory: input.imapClientFactory,
          now: () => now().toISOString(),
        })
        result.stored += synced.stored
        syncBackoff.delete(account.id)
      } catch (error) {
        result.errors += 1
        lastError = error instanceof Error ? error.message : String(error)
        const failures = (syncBackoff.get(account.id)?.failures ?? 0) + 1
        // O status atual (pós-falha) decide a espera: auth recusada = 15 min.
        const authBlocked = getEmailAccount(db, account.id)?.status === 'auth_error'
        syncBackoff.set(account.id, {
          failures,
          nextAt:
            Date.now() +
            (authBlocked
              ? AUTH_ERROR_RETRY_MS
              : (SYNC_BACKOFF_MS[Math.min(failures - 1, SYNC_BACKOFF_MS.length - 1)] ?? 1_800_000)),
        })
      }
    }
    // Sem falhas nesta rodada, o banner de erro antigo deixa de ser verdade.
    if (result.errors === 0) lastError = null
    if (result.accounts > 0) lastRunAt = now().toISOString()
    if (result.stored > 0) input.broadcast?.('email:changed', null)
    return result
  }

  /**
   * Single-flight: tick automático e "Sincronizar agora" não podem varrer as
   * mesmas caixas ao mesmo tempo (cursor duplicado e logins concorrentes no
   * provedor). Um pedido manual durante rodada automática roda de novo ao
   * final, senão ele herdaria o backoff do modo automático.
   */
  let syncInFlightManual = false
  const syncAll = (
    manual = false,
  ): Promise<{ accounts: number; stored: number; errors: number }> => {
    if (syncInFlight) {
      if (!manual || syncInFlightManual) return syncInFlight
      return syncInFlight.then(() => syncAll(true))
    }
    const task = runSyncAll(manual).finally(() => {
      if (syncInFlight === task) {
        syncInFlight = null
        syncInFlightManual = false
      }
    })
    syncInFlight = task
    syncInFlightManual = manual
    return task
  }

  const runScheduleAction = async (schedule: ScheduleRow): Promise<void> => {
    let payload: { broadcastId?: string } = {}
    try {
      payload = JSON.parse(schedule.payloadJson) as { broadcastId?: string }
    } catch {
      payload = {}
    }
    if (schedule.kind === 'broadcast' && payload.broadcastId) {
      const broadcast = getBroadcast(db, payload.broadcastId)
      if (broadcast?.status === 'running') {
        runBroadcastBatch({ db, vault, broadcastId: payload.broadcastId })
        if (autoProcess) await processOutbox()
      }
    }
  }

  const tick = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      await processOutbox()
      const settings = getSettings()
      if (!settings.emailModuleEnabled) return
      if (Date.now() - lastPurgeAt > 86_400_000) {
        lastPurgeAt = Date.now()
        try {
          purgeEmailRetention(db, settings.emailRetentionDays)
        } catch (error) {
          logger.warn('email.retention_failed', {
            message: error instanceof Error ? error.message : String(error),
          })
        }
      }
      await tickSchedules({ db, now: now(), run: runScheduleAction }).catch((error: unknown) => {
        logger.warn('email.schedule_tick_failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      })
      if (Date.now() - lastSyncAt < settings.emailSyncPollMinutes * 60_000) return
      lastSyncAt = Date.now()
      await syncAll()
    } finally {
      running = false
    }
  }

  const applyOAuthConfig = (
    provider: OAuthMailProvider,
    config: { clientId: string; clientSecret?: string },
  ): EmailGoogleOAuthStatus => {
    saveSettings(
      db,
      provider === 'google'
        ? { emailGoogleOAuthClientId: config.clientId }
        : { emailMicrosoftOAuthClientId: config.clientId },
    )
    if (!config.clientId) {
      // Sem Client ID não há como usar o segredo: apagar evita órfão no cofre.
      deleteOAuthClientSecret(db, provider)
    } else if (config.clientSecret === '') {
      // '' = apagar segredo antigo (o provedor mostra o segredo só uma vez).
      deleteOAuthClientSecret(db, provider)
    } else if (config.clientSecret) {
      saveOAuthClientSecret(db, vault, provider, config.clientSecret)
    }
    return oauthStatus(db, vault, getSettings, provider)
  }

  const oauthAborts = new Map<OAuthMailProvider, AbortController>()

  /**
   * Login OAuth2 (Google/Microsoft) de ponta a ponta: consentimento no
   * navegador, tokens no cofre e conta criada/reconectada. Microsoft sempre
   * termina em Graph (o token não serve para XOAUTH2 no SMTP do Office 365).
   */
  const startOAuthFlow = async (
    provider: OAuthMailProvider,
    oauthInput?: { accountId?: string; loginHint?: string },
  ): Promise<EmailAccount> => {
    const setup = OAUTH_SETUPS[provider]
    const config = resolveOAuthConfig(db, vault, getSettings, provider)
    if (!config) {
      logger.warn(`email.oauth_${provider}_not_configured`)
      throw oauthAppError(
        'oauth_client_not_configured',
        `O login com ${setup.label} não está configurado. Defina o Client ID em Configurações de e-mail (o segredo é opcional em app Desktop).`,
      )
    }
    const loginHint =
      oauthInput?.loginHint ??
      (oauthInput?.accountId
        ? (getEmailAccount(db, oauthInput.accountId)?.emailAddress ?? undefined)
        : undefined)
    // Um fluxo por provedor: um segundo login sobrescreveria o AbortController
    // do primeiro, que ficaria não cancelável até o timeout.
    const pending = oauthAborts.get(provider)
    if (pending && !pending.signal.aborted) {
      throw oauthAppError(
        'oauth_in_progress',
        `Já existe um login com ${setup.label} em andamento. Cancele antes de iniciar outro.`,
      )
    }
    const runner =
      provider === 'google'
        ? (input.googleAuthRunner ?? runGoogleLoopbackAuth)
        : (input.microsoftAuthRunner ??
          ((flowInput: RunGoogleLoopbackAuthInput) =>
            runLoopbackAuth({ ...flowInput, provider: 'microsoft' })))
    logger.info(`email.oauth_${provider}_start`, {
      reconnect: Boolean(oauthInput?.accountId),
      hasLoginHint: Boolean(loginHint),
      clientIdSource: config.source,
    })
    let tokens: Awaited<ReturnType<typeof runner>>
    const controller = new AbortController()
    oauthAborts.set(provider, controller)
    try {
      tokens = await runner({
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        loginHint,
        signal: controller.signal,
        preferredPort: OAUTH_LOOPBACK_PORT,
        onAuthorizationUrl: (url, redirectUri) =>
          input.broadcast?.('email:oauthUrl', { url, redirectUri }),
      })
    } catch (error) {
      logger.warn(`email.oauth_${provider}_failed`, {
        code: error instanceof OAuthError ? error.code : 'unknown',
        // A mensagem de browser_open_failed carrega a URL de consentimento
        // (client_id, state): nunca mandar URL para o log.
        message:
          error instanceof Error
            ? error.message.replace(/https?:\/\/\S+/g, '[url]').slice(0, 200)
            : 'erro desconhecido',
      })
      throw error
    } finally {
      if (oauthAborts.get(provider) === controller) oauthAborts.delete(provider)
    }
    logger.info(`email.oauth_${provider}_consent_ok`, {
      hasRefreshToken: Boolean(tokens.refreshToken),
      hasEmail: Boolean(tokens.email),
      emailVerified: tokens.emailVerified === true,
    })
    // Nunca vincular uma conta de escritório a um e-mail não confirmado.
    if (
      !tokens.emailVerified ||
      !tokens.email ||
      !isEmailAddress(normalizeEmailAddress(tokens.email))
    ) {
      throw new AppError(
        'VALIDATION',
        `O ${setup.label} não confirmou um e-mail verificado para esta conta. Tente novamente.`,
      )
    }
    const grantedScopes = tokens.scopes.length ? tokens.scopes : defaultOAuthScopes(provider)
    if (provider === 'google' && !grantedScopes.includes('https://mail.google.com/')) {
      throw oauthAppError(
        'oauth_scope_missing',
        'O consentimento não concedeu acesso ao Gmail (IMAP/SMTP). Reconecte e aceite todas as permissões.',
      )
    }
    if (
      provider === 'microsoft' &&
      (!grantedScopes.some((scope) => /Mail\.Read$/i.test(scope)) ||
        !grantedScopes.some((scope) => /Mail\.Send$/i.test(scope)))
    ) {
      throw oauthAppError(
        'oauth_scope_missing',
        'O consentimento não concedeu Mail.Read/Mail.Send do Microsoft Graph. Reconecte e aceite todas as permissões.',
      )
    }
    if (!tokens.refreshToken) logger.warn(`email.oauth_${provider}_no_refresh_token`)
    const email = normalizeEmailAddress(tokens.email)
    const accountProvider: EmailProvider =
      provider === 'google'
        ? 'google'
        : /@(outlook|hotmail|live|msn)\./i.test(email)
          ? 'outlook'
          : 'microsoft'

    let row = oauthInput?.accountId ? getEmailAccount(db, oauthInput.accountId) : null
    // Reconectar não pode trocar silenciosamente a identidade da conta: os
    // tokens do consentimento iriam para a linha de outro e-mail/provedor,
    // misturando mensagens e sync state já existentes.
    if (
      row &&
      (row.emailAddress !== email ||
        !sameProviderFamily(row.provider as EmailProvider, accountProvider))
    ) {
      throw oauthAppError(
        'oauth_account_mismatch',
        `A conta selecionada é ${row.emailAddress}, mas o consentimento autorizou ${email}. Conecte a conta certa ou crie uma nova conta de e-mail.`,
      )
    }
    if (!row) {
      row =
        listEmailAccounts(db).find(
          (candidate) =>
            sameProviderFamily(candidate.provider as EmailProvider, accountProvider) &&
            candidate.emailAddress === email,
        ) ?? null
    }
    if (row) {
      saveOAuthTokens(db, vault, row.id, tokens)
      updateEmailAccount(db, row.id, {
        provider: accountProvider,
        emailAddress: email,
        authKind: 'oauth2',
        ...(provider === 'microsoft' ? { transport: 'microsoft_graph' as const } : {}),
        status: 'disconnected',
        lastError: null,
      })
    } else {
      const localPart = email.split('@')[0] ?? email
      row = createAccountRow(db, {
        label: localPart.charAt(0).toUpperCase() + localPart.slice(1),
        provider: accountProvider,
        emailAddress: email,
        authKind: 'oauth2',
        ...(provider === 'microsoft' ? { transport: 'microsoft_graph' as const } : {}),
        isDefault: listEmailAccounts(db).length === 0,
      })
      saveOAuthTokens(db, vault, row.id, tokens)
    }
    input.broadcast?.('email:changed', null)
    return toEmailAccount(getEmailAccount(db, row.id) ?? row)
  }

  const container: EmailContainer = {
    start() {
      if (timer) return
      // Crash/encerramento abrupto deixa execuções abertas: fecha para o
      // histórico não mentir que ainda estão rodando.
      try {
        const stale = closeStaleEmailSyncRuns(db)
        if (stale > 0) logger.info('email.sync_runs_closed', { count: stale })
      } catch (error) {
        logger.warn('email.sync_runs_cleanup_failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      }
      startup = setTimeout(() => void tick(), 15_000)
      timer = setInterval(() => void tick(), 60_000)
    },
    stop() {
      if (startup) clearTimeout(startup)
      if (timer) clearInterval(timer)
      startup = null
      timer = null
    },
    listAccounts() {
      return listEmailAccounts(db).map(toEmailAccount)
    },
    createAccount(createInput) {
      const row = createAccountRow(db, createInput)
      if (createInput.password) {
        saveEmailSecret(db, vault, row.id, 'password', createInput.password)
      }
      input.broadcast?.('email:changed', null)
      return toEmailAccount(row)
    },
    updateAccount(updateInput) {
      const { id, password, ...patch } = updateInput
      const before = getEmailAccount(db, id)
      const hostChanged =
        before !== null &&
        ((patch.smtpHost !== undefined && patch.smtpHost !== before.smtpHost) ||
          (patch.smtpPort !== undefined && patch.smtpPort !== before.smtpPort) ||
          (patch.imapHost !== undefined && patch.imapHost !== before.imapHost) ||
          (patch.imapPort !== undefined && patch.imapPort !== before.imapPort) ||
          (patch.emailAddress !== undefined &&
            patch.emailAddress.toLowerCase() !== before.emailAddress))
      // authKind decide o transporte: OAuth2 Microsoft/Outlook só funciona via
      // Graph; qualquer outro modo é SMTP/IMAP. Sem isso, uma conta editada de
      // OAuth para senha continuava marcada como Graph e a outbox chamava o
      // Graph sem token (401 confuso em vez de usar o SMTP recém-configurado).
      const nextAuthKind = patch.authKind ?? before?.authKind
      const nextProvider = patch.provider ?? before?.provider
      if (before && nextAuthKind !== undefined && nextProvider !== undefined) {
        if (
          nextAuthKind === 'oauth2' &&
          (nextProvider === 'microsoft' || nextProvider === 'outlook')
        ) {
          patch.transport = 'microsoft_graph'
        } else if (nextAuthKind !== 'oauth2' || nextProvider === 'google') {
          patch.transport = 'smtp_imap'
        }
      }
      const row = updateEmailAccount(db, id, patch)
      const authKindChanged =
        before !== null && patch.authKind !== undefined && patch.authKind !== before.authKind
      if (authKindChanged && before) {
        // Credencial do tipo anterior não serve ao novo e confundiria o teste.
        if (patch.authKind === 'oauth2') {
          deleteEmailCredential(db, id, 'password')
        } else {
          deleteEmailCredential(db, id, 'access_token')
          deleteEmailCredential(db, id, 'refresh_token')
        }
      }
      if (password && nextAuthKind !== 'oauth2') {
        saveEmailSecret(db, vault, id, 'password', password)
      } else if (hostChanged) {
        // Trocar servidor sem redigitar a senha desviaria o segredo guardado.
        deleteEmailCredentials(db, id)
        updateEmailAccount(db, id, { status: 'disconnected', lastError: null })
      }
      // Credencial nova (ou tipo novo) reabre a conta: o status auth_error
      // antigo não pode impedir o retry automático depois da correção.
      if ((password || authKindChanged) && before) {
        updateEmailAccount(db, id, { status: 'disconnected', lastError: null })
        // Credencial nova zera o backoff: a próxima rodada deve tentar já.
        syncBackoff.delete(id)
      }
      // Desligar o recebimento encerra a insistência no IMAP e limpa o banner
      // de erro antigo; o envio continua independente do status.
      if (patch.receiveEnabled === false && before) {
        updateEmailAccount(db, id, { status: 'disconnected', lastError: null })
        syncBackoff.delete(id)
      }
      input.broadcast?.('email:changed', null)
      return toEmailAccount(getEmailAccount(db, id) ?? row)
    },
    removeAccount(id) {
      deleteEmailAccount(db, id)
      input.broadcast?.('email:changed', null)
    },
    async testAccount(id) {
      const account = getEmailAccount(db, id)
      if (!account) throw new AppError('NOT_FOUND', 'Conta de e-mail não encontrada')
      const source = mailSourceOf(account)
      let result: EmailConnectionTestResult
      // Credencial usada no teste para reaproveitar no IMAP logo abaixo.
      let testedPassword: string | undefined
      let testedAccessToken: string | undefined
      if (source === 'microsoft_graph') {
        try {
          const accessToken = await getValidOAuthAccessToken({
            provider: 'microsoft',
            db,
            vault,
            getSettings,
            account,
          })
          // Uma chamada real ao Graph valida token, escopos e caixa.
          await createGraphClient({ accessToken }).listMessages({ top: 1, maxPages: 1 })
          result = { ok: true }
        } catch (error) {
          const failure = describeGraphFailure(error)
          updateEmailAccount(db, id, { status: failure.status, lastError: failure.message })
          input.broadcast?.('email:changed', null)
          return { ok: false, errorCode: failure.code, message: failure.message }
        }
      } else if (!account.smtpHost || !account.smtpPort) {
        return { ok: false, errorCode: 'email_not_configured' }
      } else if (account.authKind === 'oauth2') {
        if (source !== 'google_oauth') {
          return {
            ok: false,
            errorCode: 'oauth_not_configured',
            message: 'O login OAuth2 ainda não está conectado para este provedor.',
          }
        }
        try {
          const accessToken = await getValidOAuthAccessToken({
            provider: 'google',
            db,
            vault,
            getSettings,
            account,
          })
          testedAccessToken = accessToken
          result = await verifySmtpCredentials({
            host: account.smtpHost,
            port: account.smtpPort,
            secure: account.smtpSecure === true,
            user: account.emailAddress,
            accessToken,
            provider: account.provider,
          })
        } catch (error) {
          const code =
            error instanceof AppError && typeof error.details?.code === 'string'
              ? error.details.code
              : 'oauth_reconnect_required'
          const message = error instanceof Error ? error.message : 'Sessão Google indisponível'
          updateEmailAccount(db, id, { status: 'auth_error', lastError: message })
          input.broadcast?.('email:changed', null)
          return { ok: false, errorCode: code, message }
        }
      } else {
        const password = readEmailSecret(db, vault, id, 'password')
        if (!password) {
          updateEmailAccount(db, id, { status: 'auth_error', lastError: 'Credenciais ausentes' })
          return { ok: false, errorCode: 'smtp_auth_failed' }
        }
        testedPassword = password
        result = await verifySmtpCredentials({
          host: account.smtpHost,
          port: account.smtpPort,
          secure: account.smtpSecure === true,
          user: account.emailAddress,
          password,
          provider: account.provider,
        })
      }
      // Envio aceito não garante recebimento: testar o IMAP com a mesma
      // credencial evita marcar "conectada" uma conta que nunca sincroniza
      // (ex.: Zoho com acesso IMAP desligado).
      if (
        result.ok &&
        source !== 'microsoft_graph' &&
        account.receiveEnabled !== false &&
        account.imapHost &&
        account.imapPort
      ) {
        result = await verifyImapCredentials({
          host: account.imapHost,
          port: account.imapPort,
          secure: account.imapSecure !== false,
          user: account.emailAddress,
          password: testedPassword,
          accessToken: testedAccessToken,
          provider: account.provider as EmailProvider,
        })
      }
      if (result.ok) {
        updateEmailAccount(db, id, { status: 'connected', lastError: null })
        syncBackoff.delete(id)
      } else {
        updateEmailAccount(db, id, {
          status: isSmtpAuthErrorCode(result.errorCode) ? 'auth_error' : 'offline',
          lastError: result.message ?? result.errorCode ?? 'Falha no teste de conexão',
        })
      }
      input.broadcast?.('email:changed', null)
      return result
    },
    async testDraftAccount(draft: {
      emailAddress: string
      provider?: EmailProvider
      authKind: EmailAccount['authKind']
      smtpHost?: string | null
      smtpPort?: number | null
      smtpSecure?: boolean
      imapHost?: string | null
      imapPort?: number | null
      imapSecure?: boolean
      receiveEnabled?: boolean
      password: string
    }) {
      if (draft.authKind === 'oauth2') {
        return { ok: false, errorCode: 'oauth_not_configured' }
      }
      if (!draft.smtpHost || !draft.smtpPort || !draft.password) {
        return { ok: false, errorCode: 'email_not_configured' }
      }
      const smtpResult = await verifySmtpCredentials({
        host: draft.smtpHost,
        port: draft.smtpPort,
        secure: draft.smtpSecure === true,
        user: draft.emailAddress,
        password: draft.password,
        provider: draft.provider,
      })
      if (!smtpResult.ok) return smtpResult
      // SMTP aceito não garante recebimento: a caixa depende do IMAP, que pode
      // recusar a mesma credencial (ex.: Zoho com acesso IMAP desligado).
      if (draft.imapHost && draft.imapPort && draft.receiveEnabled !== false) {
        const imapResult = await verifyImapCredentials({
          host: draft.imapHost,
          port: draft.imapPort,
          secure: draft.imapSecure !== false,
          user: draft.emailAddress,
          password: draft.password,
          provider: draft.provider,
        })
        if (!imapResult.ok) return imapResult
      }
      return smtpResult
    },
    setDefault(id) {
      const row = setDefaultEmailAccount(db, id)
      input.broadcast?.('email:changed', null)
      return toEmailAccount(row)
    },
    googleOAuthStatus() {
      return oauthStatus(db, vault, getSettings, 'google')
    },
    microsoftOAuthStatus() {
      return oauthStatus(db, vault, getSettings, 'microsoft')
    },
    setGoogleOAuthConfig(config) {
      return applyOAuthConfig('google', config)
    },
    setMicrosoftOAuthConfig(config) {
      return applyOAuthConfig('microsoft', config)
    },
    startGoogleOAuth(oauthInput) {
      return startOAuthFlow('google', oauthInput)
    },
    startMicrosoftOAuth(oauthInput) {
      return startOAuthFlow('microsoft', oauthInput)
    },
    cancelOAuth(provider) {
      oauthAborts.get(provider)?.abort()
    },
    listMessages(filter = {}) {
      return listEmailMessages(db, filter).map((row) => toMessageSummary(row))
    },
    getMessage(id) {
      const row = getEmailMessage(db, id)
      if (!row) throw new AppError('NOT_FOUND', 'Mensagem de e-mail não encontrada')
      const summary = toMessageSummary(row)
      const attachments = db
        .select()
        .from(emailAttachments)
        .where(eq(emailAttachments.emailId, id))
        .all()
        .map((attachment) => ({
          id: attachment.id,
          filename: attachment.filename,
          mime: attachment.mime,
          sizeBytes: attachment.sizeBytes,
          scanStatus: attachment.scanStatus as 'pending' | 'clean' | 'blocked',
        }))
      const text = row.bodyTextEnc
        ? vault.openEmailContent('email_messages', id, 'body_text_enc', row.bodyTextEnc)
        : null
      const rawHtml = row.bodyHtmlEnc
        ? vault.openEmailContent('email_messages', id, 'body_html_enc', row.bodyHtmlEnc)
        : null
      return {
        ...summary,
        cc: parseAddresses(row.ccJson),
        // HTML de e-mail é dado não confiável: por ora só texto puro. A
        // renderização rica exige sanitizador dedicado na UI.
        bodyText: text ?? (rawHtml ? htmlToText(rawHtml) : null),
        bodyHtml: null,
        attachments,
      }
    },
    sendMessage(sendInput) {
      const account = sendInput.accountId
        ? getEmailAccount(db, sendInput.accountId)
        : getDefaultEmailAccount(db)
      if (!account) {
        throw new AppError('UNAVAILABLE', 'Nenhuma conta de e-mail configurada', undefined, {
          code: 'email_not_configured',
        })
      }
      const row = enqueueEmail(db, vault, {
        accountId: account.id,
        to: sendInput.to.map((address) => ({ name: null, address })),
        cc: sendInput.cc?.map((address) => ({ name: null, address })),
        bcc: sendInput.bcc?.map((address) => ({ name: null, address })),
        subject: sendInput.subject,
        body: sendInput.body,
        kind: 'reply',
        documentFileId: sendInput.documentFileIds?.[0] ?? null,
        idempotencyKey: `reply:${account.id}:${createHash('sha256')
          .update(
            `${sendInput.subject}\n${sendInput.body}\n${sendInput.documentFileIds?.[0] ?? ''}`,
          )
          .digest('hex')
          .slice(0, 16)}:${Math.floor(now().getTime() / 10_000)}`,
        undoSeconds: 8,
      })
      if (autoProcess) void processOutbox()
      return toOutboxItem(row)
    },
    listOutbox(filter) {
      return listEmailOutbox(db, filter).map(toOutboxItem)
    },
    retryOutbox(id) {
      const row = retryEmailOutbox(db, id)
      void processOutbox()
      return toOutboxItem(row)
    },
    cancelOutbox(id) {
      return toOutboxItem(cancelEmailOutbox(db, id))
    },
    runSyncNow() {
      return syncAll(true)
    },
    status() {
      return {
        running,
        lastRunAt,
        lastError,
        pendingOutbox: pendingEmailOutboxCount(db),
      }
    },
    previewBroadcastAudience(channel) {
      return previewAudience(db, channel)
    },
    createBroadcast(broadcastInput) {
      const row = createBroadcastRow(db, broadcastInput)
      freezeRecipients(db, row.id)
      input.broadcast?.('email:changed', null)
      return toBroadcast(getBroadcast(db, row.id) ?? row)
    },
    approveBroadcast(id) {
      const row = approveBroadcastRow(db, id, 'operator')
      input.broadcast?.('email:changed', null)
      return toBroadcast(row)
    },
    startBroadcast(id) {
      const row = startBroadcastRow(db, id)
      input.broadcast?.('email:changed', null)
      return toBroadcast(row)
    },
    pauseBroadcast(id) {
      const row = pauseBroadcastRow(db, id)
      input.broadcast?.('email:changed', null)
      return toBroadcast(row)
    },
    cancelBroadcast(id) {
      const row = cancelBroadcastRow(db, id)
      input.broadcast?.('email:changed', null)
      return toBroadcast(row)
    },
    listBroadcasts() {
      return listBroadcasts(db).map(toBroadcast)
    },
    broadcastProgress(id) {
      return toBroadcastProgress(broadcastProgressOf(db, id))
    },
    runBroadcastBatch(id) {
      runBroadcastBatch({ db, vault, broadcastId: id })
      if (autoProcess) void processOutbox()
      input.broadcast?.('email:changed', null)
      return toBroadcastProgress(broadcastProgressOf(db, id))
    },
    listSchedules() {
      return listSchedules(db).map(toSchedule)
    },
    createSchedule(scheduleInput) {
      const row = createScheduleRow(db, {
        name: scheduleInput.name,
        kind: scheduleInput.kind,
        payloadJson: JSON.stringify(scheduleInput.payload ?? {}),
        recurrence: scheduleInput.recurrence,
        runAt: anchorRunAt(scheduleInput.runAt),
        weekdaysJson: weekdaysToDb(scheduleInput.weekdays),
        dayOfMonth: scheduleInput.dayOfMonth ?? null,
      })
      input.broadcast?.('email:changed', null)
      return toSchedule(row)
    },
    updateSchedule(scheduleInput) {
      const { id, payload, weekdays, runAt, ...rest } = scheduleInput
      const patch: Parameters<typeof updateScheduleRow>[2] = { ...rest }
      if (payload !== undefined) patch.payloadJson = JSON.stringify(payload)
      if (weekdays !== undefined) patch.weekdaysJson = weekdaysToDb(weekdays)
      if (runAt !== undefined) patch.runAt = anchorRunAt(runAt)
      const row = updateScheduleRow(db, id, patch)
      input.broadcast?.('email:changed', null)
      return toSchedule(row)
    },
    toggleSchedule(toggleInput) {
      const row = toggleScheduleRow(db, toggleInput.id, toggleInput.enabled)
      input.broadcast?.('email:changed', null)
      return toSchedule(row)
    },
    removeSchedule(id) {
      deleteSchedule(db, id)
      input.broadcast?.('email:changed', null)
    },
    runScheduleNow(id) {
      const schedule = getSchedule(db, id)
      if (!schedule) throw new AppError('NOT_FOUND', 'Rotina não encontrada')
      void runScheduleAction(schedule).finally(() => {
        updateScheduleRow(db, id, {
          nextRunAt: computeNextRun(schedule, new Date())?.toISOString() ?? null,
        })
        input.broadcast?.('email:changed', null)
      })
    },
    enqueueDocumentNotice(notice) {
      const link = db
        .select({ sendToClient: clientObligations.sendToClient })
        .from(clientObligations)
        .where(
          and(
            eq(clientObligations.clientId, notice.clientId),
            eq(clientObligations.obligationId, notice.obligationId),
            eq(clientObligations.active, true),
          ),
        )
        .get()
      // O vínculo é a fonte da flag; sem vínculo ativo o envio não acontece.
      if (!link?.sendToClient) return { queued: false, reason: 'flag_off' }

      const client = db
        .select({ name: clients.name, email: clients.email })
        .from(clients)
        .where(eq(clients.id, notice.clientId))
        .get()
      // Só o e-mail do cadastro do cliente: o primeiro contato da lista pode
      // ser outra pessoa e receberia documentos sigilosos.
      const recipient = (client?.email ?? '').trim()
      const hasRecipient = isEmailAddress(recipient)
      const obligation = db
        .select({ name: obligations.name, sigla: obligations.sigla })
        .from(obligations)
        .where(eq(obligations.id, notice.obligationId))
        .get()
      const obligationName = obligation?.name || obligation?.sigla || 'sua obrigação'
      const clientName = client?.name ?? 'cliente'

      const settings = getSettings()
      const officeName = settings.office.tradeName || settings.office.legalName || 'Escritório'
      const subject = `Documentos disponíveis - ${obligationName} (${notice.competence})`
      const body = [
        `Olá, ${clientName}!`,
        '',
        `O escritório protocolou ${obligationName} referente a ${notice.competence} e os documentos estão anexos neste e-mail.`,
        '',
        'Se você não esperava este e-mail, responda esta mensagem para falarmos.',
        '',
        `Atenciosamente,`,
        officeName,
      ].join('\n')

      const attachmentName = sanitizeAttachmentName(`${obligationName}-${notice.competence}.pdf`)
      const row = enqueueEmail(db, vault, {
        clientId: notice.clientId,
        deliveryId: notice.deliveryId,
        documentFileId: notice.documentFileId,
        kind: 'document_notice',
        to: hasRecipient ? [{ name: clientName, address: recipient }] : [],
        subject,
        body,
        attachmentName,
        idempotencyKey: `document_notice:${notice.deliveryId}:${notice.documentFileId}`,
        status: hasRecipient ? 'queued' : 'attention',
        lastErrorCode: hasRecipient ? null : 'client_email_missing',
      })
      if (autoProcess) void processOutbox()
      input.broadcast?.('email:outboxChanged', null)
      return {
        queued: hasRecipient,
        reason: hasRecipient ? undefined : 'client_email_missing',
        outboxId: row.id,
      }
    },
  }

  return container
}
