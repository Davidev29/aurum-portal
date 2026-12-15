'use client'

import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AurumBitPortalApi } from '@shared/contracts'
import type { EmailAddress, EmailProvider } from '@shared/types'
import { aurumBitPortal } from './api'

type EmailApi = AurumBitPortalApi['email']

/** Tipos de entrada derivados do contrato (sem reimportar os schemas Zod). */
export type EmailAccountInput = Parameters<EmailApi['accounts']['create']>[0]
export type EmailAccountUpdateInput = Parameters<EmailApi['accounts']['update']>[0]
export type EmailSendInput = Parameters<EmailApi['messages']['send']>[0]
export type EmailMessageListInput = NonNullable<Parameters<EmailApi['messages']['list']>[0]>
export type EmailOutboxListInput = NonNullable<Parameters<EmailApi['outbox']['list']>[0]>

/**
 * Chaves hierárquicas: tudo vive sob `['email']`, então eventos do Main
 * invalidam a árvore inteira e cada tela refina o prefixo que lhe interessa.
 */
export const emailKeys = {
  all: ['email'] as const,
  presets: ['email', 'presets'] as const,
  accounts: ['email', 'accounts'] as const,
  messagesRoot: ['email', 'messages'] as const,
  messages: (filter?: EmailMessageListInput) => ['email', 'messages', filter ?? {}] as const,
  message: (id: string) => ['email', 'messages', 'detail', id] as const,
  outboxRoot: ['email', 'outbox'] as const,
  outbox: (filter?: EmailOutboxListInput) => ['email', 'outbox', filter ?? {}] as const,
  syncStatus: ['email', 'syncStatus'] as const,
}

export function useEmailPresets(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: emailKeys.presets,
    queryFn: () => aurumBitPortal().email.presets(),
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60_000,
  })
}

export function useEmailAccounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: emailKeys.accounts,
    queryFn: () => aurumBitPortal().email.accounts.list(),
    enabled: options?.enabled ?? true,
  })
}

export function useEmailMessages(filter?: EmailMessageListInput, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: emailKeys.messages(filter),
    queryFn: () => aurumBitPortal().email.messages.list(filter),
    enabled: options?.enabled ?? true,
  })
}

export function useEmailMessage(id: string | null) {
  return useQuery({
    queryKey: emailKeys.message(id ?? ''),
    queryFn: () => aurumBitPortal().email.messages.get(id as string),
    enabled: Boolean(id),
    // Diferente das listas: nunca mostrar o corpo da mensagem anterior
    // enquanto a nova é buscada (o global usa keepPreviousData).
    placeholderData: () => undefined,
  })
}

export function useEmailOutbox(filter?: EmailOutboxListInput, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: emailKeys.outbox(filter),
    queryFn: () => aurumBitPortal().email.outbox.list(filter),
    enabled: options?.enabled ?? true,
  })
}

export function useEmailSyncStatus(options?: { enabled?: boolean; refetchInterval?: number }) {
  return useQuery({
    queryKey: emailKeys.syncStatus,
    queryFn: () => aurumBitPortal().email.sync.status(),
    enabled: options?.enabled ?? true,
    refetchInterval: options?.refetchInterval ?? false,
  })
}

/** Invalidação por prefixo de queryKey, uma função por área da árvore. */
export function useEmailInvalidate() {
  const queryClient = useQueryClient()
  return React.useMemo(
    () => ({
      all: () => queryClient.invalidateQueries({ queryKey: emailKeys.all }),
      accounts: () => queryClient.invalidateQueries({ queryKey: emailKeys.accounts }),
      messages: () => queryClient.invalidateQueries({ queryKey: emailKeys.messagesRoot }),
      outbox: () => queryClient.invalidateQueries({ queryKey: emailKeys.outboxRoot }),
      syncStatus: () => queryClient.invalidateQueries({ queryKey: emailKeys.syncStatus }),
    }),
    [queryClient],
  )
}

export function useEmailAccountCreate() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (input: EmailAccountInput) => aurumBitPortal().email.accounts.create(input),
    onSuccess: () => {
      void invalidate.accounts()
      void invalidate.syncStatus()
    },
  })
}

export function useEmailAccountUpdate() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (input: EmailAccountUpdateInput) => aurumBitPortal().email.accounts.update(input),
    onSuccess: () => {
      void invalidate.accounts()
      void invalidate.syncStatus()
    },
  })
}

export function useEmailAccountRemove() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (id: string) => aurumBitPortal().email.accounts.remove(id),
    onSuccess: () => {
      void invalidate.accounts()
      void invalidate.syncStatus()
    },
  })
}

export function useEmailAccountTest() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (id: string) => aurumBitPortal().email.accounts.test(id),
    onSuccess: () => {
      void invalidate.accounts()
    },
  })
}

export type EmailAccountTestDraftInput = Parameters<EmailApi['accounts']['testDraft']>[0]

/** Teste de conexão com rascunho não salvo (assistente) — não persiste nada. */
export function useEmailAccountTestDraft() {
  return useMutation({
    mutationFn: (input: EmailAccountTestDraftInput) =>
      aurumBitPortal().email.accounts.testDraft(input),
  })
}

export const googleOAuthStatusKey = ['email', 'oauth', 'googleStatus'] as const

export function useGoogleOAuthStatus(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: googleOAuthStatusKey,
    queryFn: () => aurumBitPortal().email.oauth.googleStatus(),
    enabled: options?.enabled ?? true,
  })
}

export function useGoogleOAuthSetConfig() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { clientId: string; clientSecret?: string }) =>
      aurumBitPortal().email.oauth.setGoogleConfig(input),
    onSuccess: (status) => {
      queryClient.setQueryData(googleOAuthStatusKey, status)
    },
  })
}

export function useGoogleOAuthStart() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (input: { accountId?: string; loginHint?: string }) =>
      aurumBitPortal().email.oauth.startGoogle(input),
    onSuccess: () => {
      void invalidate.accounts()
      void invalidate.syncStatus()
    },
  })
}

export const microsoftOAuthStatusKey = ['email', 'oauth', 'microsoftStatus'] as const

export function useMicrosoftOAuthStatus(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: microsoftOAuthStatusKey,
    queryFn: () => aurumBitPortal().email.oauth.microsoftStatus(),
    enabled: options?.enabled ?? true,
  })
}

export function useMicrosoftOAuthSetConfig() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { clientId: string; clientSecret?: string }) =>
      aurumBitPortal().email.oauth.setMicrosoftConfig(input),
    onSuccess: (status) => {
      queryClient.setQueryData(microsoftOAuthStatusKey, status)
    },
  })
}

export function useMicrosoftOAuthStart() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (input: { accountId?: string; loginHint?: string }) =>
      aurumBitPortal().email.oauth.startMicrosoft(input),
    onSuccess: () => {
      void invalidate.accounts()
      void invalidate.syncStatus()
    },
  })
}

/** Encerra a espera do consentimento (o start em andamento rejeita). */
export function useOAuthCancel() {
  return useMutation({
    mutationFn: (provider: 'google' | 'microsoft') =>
      aurumBitPortal().email.oauth.cancel({ provider }),
  })
}

export function useEmailAccountSetDefault() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (id: string) => aurumBitPortal().email.accounts.setDefault(id),
    onSuccess: () => {
      void invalidate.accounts()
    },
  })
}

export function useEmailSend() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (input: EmailSendInput) => aurumBitPortal().email.messages.send(input),
    onSuccess: () => {
      void invalidate.outbox()
      void invalidate.syncStatus()
    },
  })
}

export function useEmailOutboxRetry() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (id: string) => aurumBitPortal().email.outbox.retry(id),
    onSuccess: () => {
      void invalidate.outbox()
      void invalidate.syncStatus()
    },
  })
}

export function useEmailOutboxCancel() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: (id: string) => aurumBitPortal().email.outbox.cancel(id),
    onSuccess: () => {
      void invalidate.outbox()
      void invalidate.syncStatus()
    },
  })
}

export function useEmailSyncRun() {
  const invalidate = useEmailInvalidate()
  return useMutation({
    mutationFn: () => aurumBitPortal().email.sync.run(),
    onSuccess: () => {
      void invalidate.messages()
      void invalidate.outbox()
      void invalidate.syncStatus()
      void invalidate.accounts()
    },
  })
}

// ---------------------------------------------------------------------------
// Helpers puros de apresentação/segurança
// ---------------------------------------------------------------------------

export const EMAIL_PROVIDER_LABELS: Record<EmailProvider, string> = {
  zoho: 'Zoho Mail',
  google: 'Google (Gmail/Workspace)',
  microsoft: 'Microsoft 365',
  outlook: 'Outlook.com',
  generic: 'Outro (SMTP/IMAP)',
}

export function formatEmailAddress(address: EmailAddress | null | undefined): string {
  if (!address) return '—'
  if (address.name) return `${address.name} <${address.address}>`
  return address.address || '—'
}

export function addressesToText(list: EmailAddress[] | undefined): string {
  if (!list?.length) return ''
  return list.map((item) => formatEmailAddress(item)).join(', ')
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isValidEmailAddress(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim())
}

/** "a@x.com, b@y.com; c@z.com" → ['a@x.com', 'b@y.com', 'c@z.com']. */
export function parseEmailAddressList(value: string): string[] {
  return value
    .split(/[,;\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
}

const TEST_ERROR_LABELS: Record<string, string> = {
  smtp_auth_failed:
    'O servidor rejeitou usuário/senha (535). Confira a senha — em Google/Zoho com verificação em duas etapas, use a senha de app gerada pelo provedor, não a senha normal. Contas Google Workspace costumam exigir "Entrar com Google" (OAuth2) em vez de senha.',
  google_less_secure_blocked:
    'O Google bloqueou o acesso por senha (política "menos seguros", 535 5.7.14). A senha pode estar correta: use "Entrar com Google" (OAuth2) no assistente.',
  zoho_region_mismatch:
    'O Zoho recusou a credencial no datacenter errado. Confira a região da conta (.com, .eu, .in, .com.au, .jp) em "Ajustar servidores".',
  app_password_required:
    'Este provedor exige uma senha de app, não a senha normal da conta. Gere uma em "Contas → Segurança → Senhas de app" do provedor e use-a aqui.',
  smtp_auth_disabled:
    'O servidor desativou o login por senha (SMTP AUTH/básica). Nenhuma senha funciona assim: use OAuth2 quando disponível ou peça ao administrador para habilitar o SMTP AUTH da conta.',
  smtp_auth_unsupported:
    'O servidor não anunciou o método de autenticação esperado para esta configuração. Confira o provedor e os dados avançados.',
  smtp_tls_error:
    'Falha na negociação TLS com o servidor (certificado ou porta/TLS incompatíveis). Confira host, porta e se a opção TLS corresponde à porta.',
  smtp_timeout:
    'O servidor não respondeu a tempo (timeout). Verifique sua conexão, host e porta, e tente de novo.',
  smtp_network: 'Não foi possível conectar ao servidor. Verifique host, porta e rede.',
  smtp_error: 'O servidor recusou a conexão de teste.',
  email_not_configured: 'Nenhuma conta de e-mail configurada ou servidor SMTP incompleto.',
  oauth_not_configured:
    'Para testar o login OAuth2, clique em "Entrar com Google" no passo da conta. Senha e senha de app continuam disponíveis para provedores que as aceitam.',
  oauth_client_not_configured:
    'O login com o Google não está configurado. Defina o Client ID em Configurações de e-mail → Login com Google. O segredo é opcional em app Desktop (PKCE).',
  oauth_reconnect_required:
    'A sessão com o Google expirou ou foi revogada. Reconecte a conta com "Entrar com Google".',
  oauth_scope_missing:
    'O consentimento do Google não concedeu acesso ao Gmail (IMAP/SMTP). Reconecte e aceite todas as permissões.',
  graph_not_configured:
    'O transporte Microsoft Graph ainda não está ligado nesta versão. Use SMTP/IMAP com senha de app quando o SMTP AUTH estiver habilitado.',
  client_email_missing: 'O cliente não possui e-mail cadastrado.',
}

/** Códigos de erro de conexão que indicam problema de autenticação. */
export const EMAIL_AUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  'smtp_auth_failed',
  'app_password_required',
  'smtp_auth_disabled',
  'smtp_auth_unsupported',
  'google_less_secure_blocked',
  'zoho_region_mismatch',
  'oauth_reconnect_required',
  'oauth_client_not_configured',
  'oauth_scope_missing',
  'oauth_not_configured',
])

/** Códigos técnicos do Main → frase legível em pt-BR. */
export function emailErrorLabel(code: string | null | undefined): string {
  if (!code) return 'Falha desconhecida ao testar a conexão.'
  return TEST_ERROR_LABELS[code] ?? code
}

function safeCodePoint(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ''
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    const lower = code.toLowerCase()
    if (lower.startsWith('#x')) return safeCodePoint(Number.parseInt(lower.slice(2), 16))
    if (lower.startsWith('#')) return safeCodePoint(Number.parseInt(lower.slice(1), 10))
    return NAMED_ENTITIES[lower] ?? match
  })
}

/**
 * Converte HTML em texto puro SEM interpretar o markup: remove scripts/styles
 * e comentários, transforma blocos em quebras de linha e decodifica entidades.
 * Nunca use `dangerouslySetInnerHTML` com corpo de e-mail.
 */
export function htmlToPlainText(html: string): string {
  const withoutHidden = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  const withBreaks = withoutHidden
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|section|article|header|footer|pre)>/gi, '\n')
    .replace(/<(p|div|tr|h[1-6]|blockquote|section|article|header|footer|pre)\b[^>]*>/gi, '\n')
  return decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
