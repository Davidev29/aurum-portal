'use client'

import * as React from 'react'
import {
  ArrowLeft,
  ArrowRight,
  AtSign,
  Building2,
  Check,
  Globe,
  Copy,
  Eye,
  EyeOff,
  Info,
  Loader2,
  PlugZap,
  SlidersHorizontal,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import type {
  EmailAccount,
  EmailAuthKind,
  EmailConnectionTestResult,
  EmailProvider,
  EmailProviderPreset,
} from '@shared/types'
import { errorMessage } from '@/lib/api'
import { cn } from '@/lib/utils'
import {
  EMAIL_AUTH_ERROR_CODES,
  emailErrorLabel,
  isValidEmailAddress,
  useEmailAccountCreate,
  useEmailAccountTest,
  useEmailAccountTestDraft,
  useEmailAccountUpdate,
  useGoogleOAuthStart,
  useGoogleOAuthStatus,
  useGoogleOAuthSetConfig,
  useMicrosoftOAuthStart,
  useMicrosoftOAuthStatus,
  useMicrosoftOAuthSetConfig,
  useOAuthCancel,
  type EmailAccountInput,
} from '@/lib/email-queries'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, Input, Label } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ConnectionAnimation, type ConnectionTestState } from './connection-animation'

const AUTH_KIND_LABELS: Record<EmailAuthKind, string> = {
  password: 'Senha',
  app_password: 'Senha de app',
  oauth2: 'OAuth2',
}

function preferredAuthKind(preset: EmailProviderPreset | undefined): EmailAuthKind {
  if (!preset) return 'password'
  // Google e Microsoft: OAuth2 é o caminho principal (senha básica é recusada
  // por política em grande parte das contas Workspace/M365/Outlook atuais).
  if (
    (preset.provider === 'google' ||
      preset.provider === 'microsoft' ||
      preset.provider === 'outlook') &&
    preset.authKinds.includes('oauth2')
  ) {
    return 'oauth2'
  }
  if (preset.authKinds.includes('app_password')) return 'app_password'
  if (preset.authKinds.includes('password')) return 'password'
  return preset.authKinds[0] ?? 'password'
}

type FieldErrors = Partial<
  Record<'label' | 'emailAddress' | 'password' | 'smtpPort' | 'imapPort', string>
>

const STEPS = [
  { id: 'provider', label: 'Provedor', icon: Building2 },
  { id: 'account', label: 'Sua conta', icon: AtSign },
  { id: 'sender', label: 'Remetente', icon: SlidersHorizontal },
  { id: 'connect', label: 'Conectar', icon: PlugZap },
] as const

const MIN_TEST_MS = 1200

/**
 * Normaliza a credencial colada: senha de app costuma vir agrupada com
 * espaços ("xxxx xxxx xxxx") — esses espaços são só exibição e quebram o
 * login se enviados. Senha comum ganha apenas trim nas pontas.
 */
function normalizePassword(value: string, kind: EmailAuthKind): string {
  return kind === 'app_password' ? value.replace(/\s+/g, '') : value.trim()
}

/** Datacenters Zoho: o host errado devolve 535 "credencial inválida" com a senha correta. */
const ZOHO_REGIONS = [
  { id: 'com', label: 'Global (.com)' },
  { id: 'eu', label: 'Europa (.eu)' },
  { id: 'in', label: 'Índia (.in)' },
  { id: 'com.au', label: 'Austrália (.com.au)' },
  { id: 'jp', label: 'Japão (.jp)' },
] as const

function zohoHostsForRegion(region: string | null): { smtpHost: string; imapHost: string } {
  const suffix = ZOHO_REGIONS.some((item) => item.id === region) ? region : 'com'
  return { smtpHost: `smtp.zoho.${suffix}`, imapHost: `imap.zoho.${suffix}` }
}

/**
 * Passo a passo do que fazer FORA do sistema para obter o Client ID.
 * Texto simples e curto: o popup é consultado durante a configuração.
 */
function OAuthSetupHelp({ provider }: { provider: 'google' | 'microsoft' }) {
  const google = provider === 'google'
  return (
    <div className="space-y-2 text-xs leading-snug">
      <p className="font-medium text-[var(--pv-text)]">
        {google ? 'Onde pegar o Client ID do Google' : 'Onde pegar o Client ID da Microsoft'}
      </p>
      <ol className="list-decimal space-y-1.5 pl-4 text-[var(--pv-muted)]">
        {google ? (
          <>
            <li>
              Abra <code className="font-mono">console.cloud.google.com</code> e crie (ou selecione)
              um projeto.
            </li>
            <li>
              Em <strong>APIs e serviços → Biblioteca</strong>, ative a <strong>Gmail API</strong>.
            </li>
            <li>
              Em <strong>Tela de consentimento OAuth</strong>, escolha <strong>Externo</strong>, dê
              um nome ao app, adicione seu e-mail em <strong>Usuários de teste</strong> e o escopo{' '}
              <code className="font-mono">https://mail.google.com/</code>.
            </li>
            <li>
              Em <strong>Credenciais → Criar credenciais → ID do cliente OAuth</strong>, escolha{' '}
              <strong>App para computador</strong>.
            </li>
            <li>
              Copie o <strong>Client ID</strong> (termina em{' '}
              <code className="font-mono">.apps.googleusercontent.com</code>) e cole no campo ao
              lado. O segredo é opcional.
            </li>
          </>
        ) : (
          <>
            <li>
              Abra <code className="font-mono">portal.azure.com</code> →{' '}
              <strong>Microsoft Entra ID</strong> → <strong>Registros de aplicativo</strong> →{' '}
              <strong>Novo registro</strong>.
            </li>
            <li>
              Em tipos de conta, escolha{' '}
              <strong>qualquer diretório organizacional e contas pessoais</strong>.
            </li>
            <li>
              Em <strong>Autenticação → Adicionar plataforma → Aplicativo móvel e desktop</strong>,
              marque <code className="font-mono">http://127.0.0.1</code>.
            </li>
            <li>
              Em <strong>Permissões de API → Microsoft Graph → Permissões delegadas</strong>,
              adicione <code className="font-mono">Mail.Read</code> e{' '}
              <code className="font-mono">Mail.Send</code>.
            </li>
            <li>
              Copie o <strong>Application (client) ID</strong> e cole no campo ao lado.
            </li>
          </>
        )}
        <li>
          Clique em <strong>Salvar e conectar</strong> e conclua o login no navegador.
        </li>
      </ol>
      <p className="text-[11px] text-[var(--pv-faint)]">
        Isso é feito uma vez por escritório; depois é só clicar em Entrar com{' '}
        {google ? 'Google' : 'Microsoft'}.
      </p>
      {google ? (
        <p className="text-[11px] text-[var(--pv-faint)]">
          Alternativa mais simples, se a conta tiver verificação em duas etapas: gere uma senha de
          app em <code className="font-mono">myaccount.google.com/apppasswords</code> e escolha
          &quot;Senha de app&quot; em vez do OAuth.
        </p>
      ) : null}
    </div>
  )
}

function portError(value: string): string | undefined {
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? undefined
    : 'Porta entre 1 e 65535.'
}

/** Passo que provavelmente corrige cada código de erro do teste. */
function stepForError(code: string | undefined): number {
  if ((code && EMAIL_AUTH_ERROR_CODES.has(code)) || code === 'oauth_not_configured') return 1
  return 2
}

/** Fase da animação (0 discar · 1 autenticar · 2 registrar) onde a falha cai. */
function failedPhaseForError(code: string | undefined): number | undefined {
  if ((code && EMAIL_AUTH_ERROR_CODES.has(code)) || code === 'oauth_not_configured') return 1
  if (code === 'smtp_tls_error' || code === 'smtp_network' || code === 'smtp_timeout') return 0
  return undefined
}

interface TestDiagnostics {
  message?: string
  responseCode?: number
  smtpResponse?: string
  command?: string
  stage?: 'smtp' | 'imap'
}

export function AccountDialog({
  open,
  onOpenChange,
  account,
  presets,
  hasDefaultAccount,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  account: EmailAccount | null
  presets: EmailProviderPreset[]
  hasDefaultAccount: boolean
}) {
  const create = useEmailAccountCreate()
  const update = useEmailAccountUpdate()
  const test = useEmailAccountTest()
  const testDraft = useEmailAccountTestDraft()
  const googleOAuth = useGoogleOAuthStart()
  const microsoftOAuth = useMicrosoftOAuthStart()
  const setGoogleConfig = useGoogleOAuthSetConfig()
  const setMicrosoftConfig = useMicrosoftOAuthSetConfig()
  const cancelOAuth = useOAuthCancel()
  const [oauthClientId, setOauthClientId] = React.useState('')
  const [oauthClientSecret, setOauthClientSecret] = React.useState('')
  // Conta criada pelo login Google no meio do wizard (passa a valer como edição).
  const [createdAccount, setCreatedAccount] = React.useState<EmailAccount | null>(null)
  const [oauthError, setOauthError] = React.useState<string | null>(null)
  const [oauthUrl, setOauthUrl] = React.useState<string | null>(null)
  const [oauthRedirectUri, setOauthRedirectUri] = React.useState<string | null>(null)
  const router = useRouter()

  const [step, setStep] = React.useState(0)
  const [direction, setDirection] = React.useState(1)
  const [advancedOpen, setAdvancedOpen] = React.useState(false)
  const [showPassword, setShowPassword] = React.useState(false)
  const [testState, setTestState] = React.useState<ConnectionTestState>('idle')
  const [testErrorCode, setTestErrorCode] = React.useState<string | undefined>(undefined)
  const [testErrorMessage, setTestErrorMessage] = React.useState<string | null>(null)
  const [testDiagnostics, setTestDiagnostics] = React.useState<TestDiagnostics | null>(null)
  const labelTouched = React.useRef(false)
  const stepPanelRef = React.useRef<HTMLDivElement>(null)

  const [label, setLabel] = React.useState('')
  const [emailAddress, setEmailAddress] = React.useState('')
  const [displayName, setDisplayName] = React.useState('')
  const [provider, setProvider] = React.useState<EmailProvider>('generic')
  const [authKind, setAuthKind] = React.useState<EmailAuthKind>('password')
  const [password, setPassword] = React.useState('')
  const [isDefault, setIsDefault] = React.useState(false)
  const [smtpHost, setSmtpHost] = React.useState('')
  const [smtpPort, setSmtpPort] = React.useState('')
  const [smtpSecure, setSmtpSecure] = React.useState(false)
  const [imapHost, setImapHost] = React.useState('')
  const [imapPort, setImapPort] = React.useState('')
  const [imapSecure, setImapSecure] = React.useState(true)
  const [receiveEnabled, setReceiveEnabled] = React.useState(true)
  const [region, setRegion] = React.useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({})

  const applyPreset = React.useCallback(
    (nextProvider: EmailProvider, nextPresets: EmailProviderPreset[]) => {
      const preset = nextPresets.find((item) => item.provider === nextProvider)
      if (!preset) return
      setSmtpHost(preset.smtpHost)
      setSmtpPort(preset.smtpHost ? String(preset.smtpPort) : '')
      setSmtpSecure(preset.smtpSecure)
      setImapHost(preset.imapHost)
      setImapPort(preset.imapHost ? String(preset.imapPort) : '')
      setImapSecure(preset.imapSecure)
      // Estado OAuth/teste do provedor anterior não pode sobreviver à troca.
      setCreatedAccount(null)
      setOauthError(null)
      setOauthUrl(null)
      setOauthRedirectUri(null)
      setOauthClientId('')
      setOauthClientSecret('')
      setTestState('idle')
      setTestErrorCode(undefined)
      setTestErrorMessage(null)
      setTestDiagnostics(null)
      // applyPreset só roda ao abrir ou ao TROCAR de provedor: cada provedor
      // começa com o seu tipo preferido (Google → OAuth2, Zoho → senha de app).
      setAuthKind(preferredAuthKind(preset))
      setRegion(nextProvider === 'zoho' ? 'com' : null)
    },
    [],
  )

  React.useEffect(() => {
    if (!open) return
    if (account) {
      setLabel(account.label)
      setEmailAddress(account.emailAddress)
      setDisplayName(account.displayName ?? '')
      setProvider(account.provider)
      setAuthKind(account.authKind)
      setIsDefault(account.isDefault)
      setSmtpHost(account.smtpHost ?? '')
      setSmtpPort(account.smtpPort ? String(account.smtpPort) : '')
      setSmtpSecure(account.smtpSecure)
      setImapHost(account.imapHost ?? '')
      setImapPort(account.imapPort ? String(account.imapPort) : '')
      setImapSecure(account.imapSecure)
      setReceiveEnabled(account.receiveEnabled !== false)
      setRegion(account.region ?? (account.provider === 'zoho' ? 'com' : null))
    } else {
      const preset = presets[0]
      setLabel('')
      setEmailAddress('')
      setDisplayName('')
      setProvider(preset?.provider ?? 'generic')
      setAuthKind(preferredAuthKind(preset))
      setIsDefault(!hasDefaultAccount)
      if (preset) applyPreset(preset.provider, presets)
      else {
        setSmtpHost('')
        setSmtpPort('')
        setSmtpSecure(false)
        setImapHost('')
        setImapPort('')
        setImapSecure(true)
      }
    }
    labelTouched.current = Boolean(account)
    setPassword('')
    setFieldErrors({})
    setStep(0)
    setDirection(1)
    setAdvancedOpen(false)
    setShowPassword(false)
    setTestState('idle')
    setTestErrorCode(undefined)
    setTestErrorMessage(null)
    setTestDiagnostics(null)
    setCreatedAccount(null)
    setOauthError(null)
    setOauthUrl(null)
    // Inicializa apenas na abertura: refetch de contas não pode sobrescrever o formulário.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  React.useEffect(() => {
    if (open) stepPanelRef.current?.focus({ preventScroll: true })
  }, [step, open])

  const microsoftFamily = provider === 'microsoft' || provider === 'outlook'
  // OAuth2 realmente conectável: Google (SMTP/IMAP XOAUTH2) e Microsoft (Graph).
  const oauthProvider: 'google' | 'microsoft' | null =
    authKind === 'oauth2'
      ? provider === 'google'
        ? 'google'
        : microsoftFamily
          ? 'microsoft'
          : null
      : null
  const oauthMode = oauthProvider !== null
  const oauthLabel = oauthProvider === 'microsoft' ? 'Microsoft' : 'Google'

  // Enquanto o consentimento está aberto, o Main publica a URL do navegador:
  // se o navegador não abrir, o usuário copia e cola o link manualmente.
  React.useEffect(() => {
    if (!open || !oauthMode) return
    if (typeof window === 'undefined' || !window.aurumBitPortal) return
    const unsubscribe = window.aurumBitPortal.events?.onEmailOAuthUrl?.((payload) => {
      setOauthUrl(payload.url)
      setOauthRedirectUri(payload.redirectUri ?? null)
    })
    return () => unsubscribe?.()
  }, [open, oauthMode])

  const preset = presets.find((item) => item.provider === provider)
  const authKinds = preset?.authKinds ?? ['password', 'app_password', 'oauth2']
  const editing = account ?? createdAccount
  const needsOAuthLogin = oauthMode && !editing
  const googleOAuthStatusQ = useGoogleOAuthStatus({
    enabled: open && oauthProvider === 'google',
  })
  const microsoftOAuthStatusQ = useMicrosoftOAuthStatus({
    enabled: open && oauthProvider === 'microsoft',
  })
  const oauthStatusQ = oauthProvider === 'microsoft' ? microsoftOAuthStatusQ : googleOAuthStatusQ
  const oauthMutation = oauthProvider === 'microsoft' ? microsoftOAuth : googleOAuth
  const busy =
    create.isPending ||
    update.isPending ||
    testDraft.isPending ||
    googleOAuth.isPending ||
    microsoftOAuth.isPending ||
    testState === 'connecting'

  const goToStep = (next: number) => {
    if (busy) return
    setDirection(next >= step ? 1 : -1)
    setStep(next)
  }

  const invalidateTest = () => {
    if (testState === 'connecting') return
    setTestState('idle')
    setTestErrorCode(undefined)
    setTestErrorMessage(null)
    setTestDiagnostics(null)
  }

  const validateStep = (current: number): boolean => {
    const errors: FieldErrors = { ...fieldErrors }
    if (current === 1) {
      if (oauthMode) {
        // E-mail é dica de login opcional; o provedor devolve o endereço verificado.
        if (emailAddress.trim() && !isValidEmailAddress(emailAddress))
          errors.emailAddress = 'E-mail inválido.'
        else delete errors.emailAddress
        delete errors.password
      } else {
        if (!isValidEmailAddress(emailAddress)) errors.emailAddress = 'E-mail inválido.'
        else delete errors.emailAddress
        if (!editing && !normalizePassword(password, authKind))
          errors.password = 'Informe a senha ou a senha de app.'
        else delete errors.password
      }
    }
    if (current === 2) {
      if (!label.trim()) errors.label = 'Informe um rótulo para identificar a conta.'
      else delete errors.label
      const smtp = portError(smtpPort)
      if (smtp) errors.smtpPort = smtp
      else delete errors.smtpPort
      const imap = portError(imapPort)
      if (imap) errors.imapPort = imap
      else delete errors.imapPort
    }
    setFieldErrors(errors)
    if (current === 1) return !errors.emailAddress && !errors.password
    if (current === 2) return !errors.label && !errors.smtpPort && !errors.imapPort
    return true
  }

  const buildPayload = (): EmailAccountInput | null => {
    const errors: FieldErrors = {}
    if (!label.trim()) errors.label = 'Informe um rótulo para identificar a conta.'
    if (!isValidEmailAddress(emailAddress)) errors.emailAddress = 'E-mail inválido.'
    if (!editing && !oauthMode && !normalizePassword(password, authKind))
      errors.password = 'Informe a senha ou a senha de app.'
    const smtp = portError(smtpPort)
    if (smtp) errors.smtpPort = smtp
    const imap = portError(imapPort)
    if (imap) errors.imapPort = imap
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return null
    const payload: EmailAccountInput = {
      label: label.trim(),
      provider,
      emailAddress: emailAddress.trim().toLowerCase(),
      displayName: displayName.trim() || null,
      authKind,
      smtpHost: smtpHost.trim() || null,
      smtpPort: smtpPort ? Number(smtpPort) : null,
      smtpSecure,
      imapHost: imapHost.trim() || null,
      imapPort: imapPort ? Number(imapPort) : null,
      imapSecure,
      receiveEnabled,
      region: provider === 'zoho' ? region : null,
      isDefault,
    }
    if (password) payload.password = normalizePassword(password, authKind)
    return payload
  }

  const runTest = async () => {
    // Sem login OAuth feito, "Testar conexão" não teria token. Abrimos o
    // consentimento diretamente em vez de falhar com erro técnico.
    if (needsOAuthLogin) {
      await runOAuth()
      return
    }
    if (!buildPayloadForTest()) {
      setDirection(-1)
      setStep(
        !isValidEmailAddress(emailAddress) ||
          (!editing && !oauthMode && !normalizePassword(password, authKind))
          ? 1
          : 2,
      )
      return
    }
    setTestState('connecting')
    setTestErrorCode(undefined)
    setTestErrorMessage(null)
    setTestDiagnostics(null)
    const startedAt = Date.now()
    try {
      let result: EmailConnectionTestResult
      if (editing) {
        const payload = buildPayload()
        if (!payload) {
          setTestState('idle')
          return
        }
        await update.mutateAsync({ id: editing.id, ...payload })
        result = await test.mutateAsync(editing.id)
      } else {
        result = await testDraft.mutateAsync({
          provider,
          emailAddress: emailAddress.trim().toLowerCase(),
          authKind,
          smtpHost: smtpHost.trim() || null,
          smtpPort: smtpPort ? Number(smtpPort) : null,
          smtpSecure,
          imapHost: imapHost.trim() || null,
          imapPort: imapPort ? Number(imapPort) : null,
          imapSecure,
          receiveEnabled,
          password: normalizePassword(password, authKind),
        })
      }
      const elapsed = Date.now() - startedAt
      if (elapsed < MIN_TEST_MS) {
        await new Promise((resolve) => setTimeout(resolve, MIN_TEST_MS - elapsed))
      }
      if (result.ok) {
        setTestState('success')
      } else {
        setTestErrorCode(result.errorCode)
        setTestDiagnostics({
          message: result.message,
          responseCode: result.responseCode,
          smtpResponse: result.smtpResponse,
          command: result.command,
          stage: result.stage,
        })
        setTestState('failed')
      }
    } catch (error) {
      setTestErrorMessage(errorMessage(error))
      setTestState('failed')
    }
  }

  /** Valida sem montar payload completo; usado pelo teste de rascunho. */
  const buildPayloadForTest = (): boolean => {
    const errors: FieldErrors = {}
    if (!isValidEmailAddress(emailAddress)) errors.emailAddress = 'E-mail inválido.'
    if (!editing && !oauthMode && !normalizePassword(password, authKind))
      errors.password = 'Informe a senha ou a senha de app.'
    if (!label.trim()) errors.label = 'Informe um rótulo para identificar a conta.'
    const smtp = portError(smtpPort)
    if (smtp) errors.smtpPort = smtp
    const imap = portError(imapPort)
    if (imap) errors.imapPort = imap
    setFieldErrors(errors)
    return Object.keys(errors).length === 0
  }

  /** Copia o diagnóstico para suporte — nunca inclui senha, e o e-mail é mascarado. */
  const copyDiagnostic = async () => {
    const rawUser = emailAddress.trim().toLowerCase()
    const [localPart = '', domain = ''] = rawUser.split('@')
    const maskedUser = localPart
      ? `${localPart.slice(0, 3)}${'*'.repeat(Math.max(1, localPart.length - 3))}@${domain}`
      : '—'
    const text = [
      'Diagnóstico de conexão SMTP — AurumBit Portal',
      `Provedor: ${preset?.label ?? provider}`,
      `Servidor: ${smtpHost.trim() || '—'}${smtpPort ? `:${smtpPort}` : ''}${smtpSecure ? ' (TLS implícito)' : ''}`,
      `Usuário: ${maskedUser}`,
      `Autenticação: ${authKind}`,
      `Código: ${testErrorCode ?? '—'}`,
      testDiagnostics?.responseCode != null
        ? `Resposta SMTP: ${testDiagnostics.responseCode}`
        : null,
      testDiagnostics?.command ? `Comando: ${testDiagnostics.command}` : null,
      testDiagnostics?.smtpResponse
        ? `Servidor: ${testDiagnostics.smtpResponse}`
        : (testDiagnostics?.message ?? testErrorMessage)
          ? `Detalhe: ${testDiagnostics?.message ?? testErrorMessage}`
          : null,
    ]
      .filter(Boolean)
      .join('\n')
    try {
      await navigator.clipboard.writeText(text)
      toast.success('Diagnóstico copiado.')
    } catch {
      toast.error('Não foi possível copiar automaticamente.')
    }
  }

  /**
   * Login OAuth2 (Google/Microsoft): abre o navegador, recebe o código no
   * loopback local e o Main guarda os tokens no cofre (criando a conta, se for
   * a 1ª vez). Depois o wizard segue para remetente/teste como uma edição.
   */
  const runOAuth = async (options?: { configSaved?: boolean }) => {
    if (!oauthProvider) return
    setOauthError(null)
    setOauthUrl(null)
    // Sem o Client ID o provedor nem abriria o consentimento: orienta a
    // preencher o painel inline em vez de tirar o usuário do assistente.
    if (!options?.configSaved && oauthStatusQ.data && !oauthStatusQ.data.clientIdConfigured) {
      toast.error(`Login com ${oauthLabel}`, {
        description: `Cole o Client ID do app ${oauthLabel} no campo abaixo e clique em "Salvar e conectar".`,
      })
      document.getElementById('oauth-client-id')?.focus()
      return
    }
    try {
      const connected = await oauthMutation.mutateAsync({
        accountId: editing?.id,
        loginHint: isValidEmailAddress(emailAddress) ? emailAddress.trim() : undefined,
      })
      setCreatedAccount(connected)
      setEmailAddress(connected.emailAddress)
      if (oauthProvider === 'google') setProvider('google')
      setAuthKind('oauth2')
      setLabel(connected.label)
      labelTouched.current = true
      invalidateTest()
      toast.success(`Login com ${oauthLabel} conectado.`)
      setDirection(1)
      setStep(2)
    } catch (error) {
      const message = errorMessage(error)
      // Cancelamento é uma ação do usuário, não uma falha.
      if (/oauth_cancelled|cancelad/i.test(message)) {
        setOauthError(null)
        toast.info('Login cancelado.')
        return
      }
      setOauthError(message)
      // O Alert do OAuth vive no passo da conta: voltar garante que o erro
      // não fique escondido atrás da animação de conexão.
      setDirection(-1)
      setStep(1)
      // Toast além do Alert: a falha nunca passa despercebida.
      toast.error(`Login com ${oauthLabel}`, { description: message })
    }
  }

  /** Salva Client ID/segredo inline e já abre o consentimento. */
  const saveOAuthConfigAndConnect = async () => {
    if (!oauthProvider || !oauthClientId.trim()) return
    try {
      const mutation = oauthProvider === 'microsoft' ? setMicrosoftConfig : setGoogleConfig
      await mutation.mutateAsync({
        clientId: oauthClientId.trim(),
        clientSecret: oauthClientSecret.trim() || undefined,
      })
      setOauthClientSecret('')
      await runOAuth({ configSaved: true })
    } catch (error) {
      setOauthError(errorMessage(error))
      toast.error(`Configuração do ${oauthLabel}`, { description: errorMessage(error) })
    }
  }

  const copyOauthUrl = async () => {
    if (!oauthUrl) return
    try {
      await navigator.clipboard.writeText(oauthUrl)
      toast.success('Link de login copiado.')
    } catch {
      toast.error('Não foi possível copiar o link.')
    }
  }

  const copyRedirectUri = async () => {
    if (!oauthRedirectUri) return
    try {
      await navigator.clipboard.writeText(oauthRedirectUri)
      toast.success('URI de redirecionamento copiado.')
    } catch {
      toast.error('Não foi possível copiar o URI.')
    }
  }

  const activate = async () => {
    const payload = buildPayload()
    if (!payload) {
      goToStep(stepForError(testErrorCode))
      return
    }
    try {
      if (editing) {
        toast.success('Alterações salvas.')
      } else {
        await create.mutateAsync(payload)
        toast.success('Conta de e-mail conectada.')
      }
      onOpenChange(false)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const primaryAction = () => {
    if (busy) return
    if (step < 3) {
      if (validateStep(step)) goToStep(step + 1)
      return
    }
    if (testState === 'success') void activate()
    else void runTest()
  }

  const suggestLabel = () => {
    if (labelTouched.current || editing) return
    const localPart = emailAddress.trim().split('@')[0] ?? ''
    if (localPart) setLabel(localPart.charAt(0).toUpperCase() + localPart.slice(1))
  }

  const providerOptions =
    presets.length > 0
      ? presets
      : [
          {
            provider: 'generic' as EmailProvider,
            label: 'Outro (SMTP/IMAP)',
            smtpHost: '',
            smtpPort: 0,
            smtpSecure: false,
            imapHost: '',
            imapPort: 0,
            imapSecure: true,
            authKinds: ['password', 'app_password', 'oauth2'] as EmailAuthKind[],
            requiresAppPassword: false,
          },
        ]

  const serverSummary = `SMTP ${smtpHost.trim() || '—'}${smtpPort ? `:${smtpPort}` : ''}${
    smtpSecure ? ' (TLS)' : ''
  } · IMAP ${imapHost.trim() || '—'}${imapPort ? `:${imapPort}` : ''}${imapSecure ? ' (TLS)' : ''}`

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Fechar durante o OAuth cancela a espera em vez de prendê-la por 3 min.
        if (!next && oauthMutation.isPending) {
          if (oauthProvider) void cancelOAuth.mutateAsync(oauthProvider)
          onOpenChange(false)
          return
        }
        if (!next && busy) return
        onOpenChange(next)
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {account ? 'Editar conta de e-mail' : 'Conectar caixa de e-mail'}
          </DialogTitle>
          <DialogDescription>
            {account
              ? 'Revise provedor, conta e servidores. A conexão é testada antes de salvar.'
              : 'Quatro passos rápidos: provedor, conta, remetente e o teste de conexão. Nada é salvo antes do teste passar.'}
          </DialogDescription>
        </DialogHeader>

        {/* Indicador de progresso */}
        <ol className="flex items-start" aria-label="Etapas de configuração">
          {STEPS.map((item, index) => {
            const Icon = item.icon
            const completed =
              index < step || (index === STEPS.length - 1 && testState === 'success')
            const current = index === step
            return (
              <React.Fragment key={item.id}>
                <li className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => goToStep(index)}
                    disabled={!completed || busy}
                    aria-current={current ? 'step' : undefined}
                    aria-label={`${index + 1}. ${item.label}${completed ? ' (concluída)' : ''}`}
                    className={cn(
                      'flex h-9 w-9 items-center justify-center rounded-full border transition-colors duration-200',
                      completed
                        ? 'border-transparent bg-[var(--pv-accent-solid)] text-[var(--pv-on-accent)] hover:bg-[var(--pv-accent-solid-hover)]'
                        : current
                          ? 'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)] ring-2 ring-[var(--pv-accent)]/30'
                          : 'border-[var(--pv-border)] bg-[var(--pv-panel-2)] text-[var(--pv-faint)]',
                      completed && 'cursor-pointer',
                    )}
                  >
                    {completed ? (
                      <Check className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
                    ) : (
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                  <span
                    className={cn(
                      'text-[11px] font-medium whitespace-nowrap transition-colors duration-200',
                      current ? 'text-[var(--pv-text)]' : 'text-[var(--pv-faint)]',
                    )}
                  >
                    {item.label}
                  </span>
                </li>
                {index < STEPS.length - 1 ? (
                  <li
                    aria-hidden="true"
                    className="mx-2 mt-[17px] h-0.5 flex-1 overflow-hidden rounded-full bg-[var(--pv-panel-3)]"
                  >
                    <div
                      className="h-full bg-[var(--pv-accent-solid)] transition-[width] duration-300 ease-out"
                      style={{ width: index < step ? '100%' : '0%' }}
                    />
                  </li>
                ) : null}
              </React.Fragment>
            )
          })}
        </ol>

        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            primaryAction()
          }}
          noValidate
        >
          <div
            key={step}
            ref={stepPanelRef}
            tabIndex={-1}
            className={cn(
              'min-h-[280px] outline-none',
              direction > 0 ? 'pv-anim-slide-left' : 'pv-anim-slide-right',
            )}
          >
            {step === 0 ? (
              <div
                className="grid gap-3 sm:grid-cols-2"
                role="radiogroup"
                aria-label="Provedor de e-mail"
              >
                {providerOptions.map((option) => {
                  const selected = option.provider === provider
                  return (
                    <button
                      key={option.provider}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => {
                        if (option.provider === provider) return
                        setProvider(option.provider)
                        invalidateTest()
                        if (presets.length) applyPreset(option.provider, presets)
                      }}
                      className={cn(
                        'relative rounded-[var(--pv-radius)] border px-4 py-3.5 text-left transition-[border-color,background-color,box-shadow] duration-200',
                        selected
                          ? 'border-[var(--pv-accent-solid)] bg-[var(--pv-accent-soft)] shadow-[var(--pv-shadow-sm)]'
                          : 'border-[var(--pv-border)] bg-[var(--pv-panel)] hover:border-[var(--pv-border-strong)] hover:bg-[var(--pv-panel-2)]',
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-[var(--pv-text)]">
                          {option.label}
                        </span>
                        {selected ? (
                          <span
                            className="pv-anim-check-pop flex h-5 w-5 items-center justify-center rounded-full bg-[var(--pv-accent-solid)] text-[var(--pv-on-accent)]"
                            aria-hidden="true"
                          >
                            <Check className="h-3 w-3" strokeWidth={3} />
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-1 block truncate text-xs text-[var(--pv-muted)]">
                        {option.smtpHost
                          ? `${option.smtpHost}:${option.smtpPort}`
                          : 'Servidor personalizado (SMTP/IMAP)'}
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : null}

            {step === 1 ? (
              <div className="grid gap-4">
                {oauthError ? (
                  <Alert variant="danger" title={`Login com ${oauthLabel}`}>
                    <span className="break-words">{oauthError}</span>
                  </Alert>
                ) : null}
                <Field
                  label="E-mail"
                  required
                  error={fieldErrors.emailAddress}
                  hint="O endereço completo da caixa que você vai conectar."
                >
                  <Input
                    value={emailAddress}
                    onChange={(event) => {
                      setEmailAddress(event.target.value)
                      invalidateTest()
                    }}
                    onBlur={suggestLabel}
                    placeholder="financeiro@escritorio.com.br"
                    inputMode="email"
                    autoComplete="off"
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Autenticação">
                    <Select
                      value={authKind}
                      onChange={(event) => {
                        setAuthKind(event.target.value as EmailAuthKind)
                        invalidateTest()
                      }}
                    >
                      {authKinds.map((kind) => (
                        <option key={kind} value={kind}>
                          {AUTH_KIND_LABELS[kind]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {oauthMode ? (
                    <div className="grid content-start gap-1.5">
                      <div className="flex items-center gap-1">
                        <Label>Login com {oauthLabel}</Label>
                        <Popover>
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              aria-label={`Como configurar o login com ${oauthLabel}`}
                              className="rounded-full text-[var(--pv-faint)] transition-colors hover:text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-[var(--pv-focus-ring)] focus-visible:outline-none"
                            >
                              <Info className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </PopoverTrigger>
                          <PopoverContent align="start" className="w-[340px] p-3">
                            <OAuthSetupHelp
                              provider={oauthProvider === 'microsoft' ? 'microsoft' : 'google'}
                            />
                          </PopoverContent>
                        </Popover>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => void runOAuth()}
                        disabled={busy}
                        className="h-10 justify-start"
                      >
                        {oauthMutation.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : oauthProvider === 'microsoft' ? (
                          <Building2 className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Globe className="h-4 w-4" aria-hidden="true" />
                        )}
                        {oauthMutation.isPending
                          ? 'Aguardando no navegador…'
                          : editing
                            ? `Reconectar com ${oauthLabel}`
                            : `Entrar com ${oauthLabel}`}
                      </Button>
                      {oauthStatusQ.data && !oauthStatusQ.data.clientIdConfigured ? (
                        <div className="space-y-1.5 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 p-2.5 text-xs leading-snug text-[var(--pv-muted)]">
                          <p className="font-medium text-[var(--pv-text)]">
                            Conecte o {oauthLabel} uma vez
                          </p>
                          <p>
                            {oauthProvider === 'microsoft'
                              ? 'Cole o Application (client) ID do app no Entra ID.'
                              : 'Cole o Client ID do app no Google Cloud Console.'}{' '}
                            O segredo é opcional em app Desktop (PKCE).
                          </p>
                          <Input
                            id="oauth-client-id"
                            value={oauthClientId}
                            onChange={(event) => setOauthClientId(event.target.value)}
                            placeholder={
                              oauthProvider === 'microsoft'
                                ? '00000000-0000-0000-0000-000000000000'
                                : '123456789012-abc…apps.googleusercontent.com'
                            }
                            autoComplete="off"
                            aria-label="Client ID"
                          />
                          <Input
                            type="password"
                            value={oauthClientSecret}
                            onChange={(event) => setOauthClientSecret(event.target.value)}
                            placeholder="Client secret (opcional)"
                            autoComplete="new-password"
                            aria-label="Client secret"
                          />
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => void saveOAuthConfigAndConnect()}
                              disabled={
                                !oauthClientId.trim() ||
                                setGoogleConfig.isPending ||
                                setMicrosoftConfig.isPending
                              }
                            >
                              {setGoogleConfig.isPending || setMicrosoftConfig.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : null}
                              Salvar e conectar
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2"
                              onClick={() => {
                                onOpenChange(false)
                                router.push('/email/configuracao')
                              }}
                            >
                              Ver instruções completas
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <p className="text-xs leading-snug text-[var(--pv-muted)]">
                          {editing
                            ? `Sessão salva no cofre e renovada automaticamente; reconectar só se ${oauthLabel} revogar o acesso.`
                            : 'Abre o navegador para você fazer login e consentir — a senha nunca é digitada aqui.'}
                        </p>
                      )}
                      {oauthMutation.isPending ? (
                        <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/50 px-2.5 py-2">
                          <p className="text-[11px] leading-snug text-[var(--pv-muted)]">
                            Se o navegador não abrir, copie o link e cole no seu navegador:
                          </p>
                          <div className="mt-1 flex items-center gap-1.5">
                            <code
                              className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[var(--pv-faint)]"
                              title={oauthUrl ?? undefined}
                            >
                              {oauthUrl ?? 'Gerando link…'}
                            </code>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1.5 text-[11px]"
                              onClick={() => void copyOauthUrl()}
                              disabled={!oauthUrl}
                            >
                              <Copy className="h-3 w-3" aria-hidden="true" />
                              Copiar
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1.5 text-[11px]"
                              onClick={() => {
                                if (oauthProvider) void cancelOAuth.mutateAsync(oauthProvider)
                              }}
                            >
                              Cancelar
                            </Button>
                          </div>
                          {oauthRedirectUri ? (
                            <div className="mt-1 flex items-center gap-1.5">
                              <span className="shrink-0 text-[10.5px] text-[var(--pv-faint)]">
                                URI de retorno:
                              </span>
                              <code
                                className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[var(--pv-faint)]"
                                title={oauthRedirectUri}
                              >
                                {oauthRedirectUri}
                              </code>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1.5 text-[11px]"
                                onClick={() => void copyRedirectUri()}
                              >
                                <Copy className="h-3 w-3" aria-hidden="true" />
                                Copiar
                              </Button>
                            </div>
                          ) : null}
                          <p className="mt-1.5 text-[10.5px] leading-snug text-[var(--pv-faint)]">
                            Se {oauthLabel} mostrar <strong>redirect_uri_mismatch</strong>, a
                            credencial OAuth não aceita esse URI de retorno: crie no provedor uma
                            credencial do tipo <strong>App para computador (Desktop)</strong> (o
                            loopback com qualquer porta é aceito) ou cadastre exatamente o URI
                            acima, se a credencial for do tipo “Aplicativo Web”. Também revise{' '}
                            <strong>unverified app</strong> e <strong>admin_policy_enforced</strong>
                            .
                          </p>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {/* Composição manual: o botão de visibilidade envolve o input
                      e quebraria a associação automática do Field. */}
                  {!oauthMode ? (
                    <div className="grid content-start gap-1.5">
                      <Label htmlFor="email-account-password">
                        {account ? 'Nova senha (opcional)' : 'Senha / senha de app'}
                        {!account ? (
                          <span
                            className="ml-1 font-bold text-[var(--pv-danger)]"
                            aria-hidden="true"
                          >
                            *
                          </span>
                        ) : null}
                      </Label>
                      <div className="relative">
                        <Input
                          id="email-account-password"
                          type={showPassword ? 'text' : 'password'}
                          value={password}
                          onChange={(event) => {
                            setPassword(event.target.value)
                            invalidateTest()
                          }}
                          autoComplete="new-password"
                          placeholder={account ? '•••••••• (manter)' : ''}
                          className="pr-11"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((current) => !current)}
                          aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                          aria-pressed={showPassword}
                          className="pv-icon-btn absolute top-1/2 right-1 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-[var(--pv-radius-control)] text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)]"
                        >
                          {showPassword ? (
                            <EyeOff className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      {fieldErrors.password ? (
                        <p className="pv-error pv-anim-slide-up" role="alert">
                          {fieldErrors.password}
                        </p>
                      ) : account ? (
                        <p className="text-xs text-[var(--pv-muted)]">
                          Deixe em branco para manter a senha atual.
                        </p>
                      ) : authKind === 'app_password' ? (
                        <p className="text-xs text-[var(--pv-muted)]">
                          Senha de app: espaços são ignorados (só formatação do provedor).
                        </p>
                      ) : preset?.requiresAppPassword ? (
                        <p className="text-xs text-[var(--pv-muted)]">
                          Este provedor normalmente exige senha de app.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {authKind === 'oauth2' && oauthProvider === null ? (
                  <Alert variant="warning" title="OAuth2 ainda não conecta nesta versão">
                    Use senha ou senha de app enquanto a autorização OAuth2 não estiver disponível.
                  </Alert>
                ) : null}
                <p className="text-[11px] leading-snug text-[var(--pv-faint)]">
                  A senha fica cifrada no cofre do AurumBit e nunca é exibida de volta.
                </p>
              </div>
            ) : null}

            {step === 2 ? (
              <div className="grid gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Rótulo"
                    required
                    error={fieldErrors.label}
                    hint="Ex.: Financeiro, Matriz"
                  >
                    <Input
                      value={label}
                      onChange={(event) => {
                        labelTouched.current = true
                        setLabel(event.target.value)
                      }}
                      maxLength={80}
                    />
                  </Field>
                  <Field label="Nome de exibição" hint="Aparece como remetente.">
                    <Input
                      value={displayName}
                      onChange={(event) => setDisplayName(event.target.value)}
                      maxLength={120}
                    />
                  </Field>
                </div>

                <div className="flex items-center justify-between gap-4 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/50 px-3 py-2.5">
                  <div>
                    <Label htmlFor="email-account-default">Definir como padrão</Label>
                    <p className="mt-0.5 text-xs text-[var(--pv-muted)]">
                      Usada nos envios quando nenhuma conta é escolhida.
                    </p>
                  </div>
                  <Switch
                    id="email-account-default"
                    checked={isDefault}
                    onCheckedChange={setIsDefault}
                    aria-label="Definir como conta padrão"
                  />
                </div>

                <div className="rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p
                      className="min-w-0 truncate text-xs text-[var(--pv-muted)]"
                      title={serverSummary}
                    >
                      <span className="font-semibold text-[var(--pv-faint)]">Servidores </span>
                      {serverSummary}
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setAdvancedOpen((current) => !current)}
                      aria-expanded={advancedOpen}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      {advancedOpen ? 'Recolher' : 'Ajustar servidores'}
                    </Button>
                  </div>
                  {provider === 'zoho' ? (
                    <div className="pt-1.5">
                      <Field label="Datacenter Zoho">
                        <Select
                          value={region ?? 'com'}
                          onChange={(event) => {
                            const next = event.target.value
                            setRegion(next)
                            const hosts = zohoHostsForRegion(next)
                            setSmtpHost(hosts.smtpHost)
                            setImapHost(hosts.imapHost)
                            invalidateTest()
                          }}
                        >
                          {ZOHO_REGIONS.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.label}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <p className="pt-1 text-[11px] leading-snug text-[var(--pv-faint)]">
                        O host é ajustado automaticamente por região.
                      </p>
                    </div>
                  ) : null}
                  {advancedOpen ? (
                    <div className="pv-anim-fade-up grid gap-3 pt-3">
                      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_110px_auto] sm:items-end">
                        <Field label="Host SMTP">
                          <Input
                            value={smtpHost}
                            onChange={(event) => {
                              setSmtpHost(event.target.value)
                              invalidateTest()
                            }}
                            placeholder="smtp.provedor.com"
                            autoComplete="off"
                          />
                        </Field>
                        <Field label="Porta SMTP" error={fieldErrors.smtpPort}>
                          <Input
                            type="number"
                            min={1}
                            max={65535}
                            value={smtpPort}
                            onChange={(event) => {
                              setSmtpPort(event.target.value)
                              invalidateTest()
                            }}
                          />
                        </Field>
                        <div className="flex h-10 items-center gap-2">
                          <Switch
                            checked={smtpSecure}
                            onCheckedChange={(checked) => {
                              setSmtpSecure(checked)
                              invalidateTest()
                            }}
                            aria-label="SMTP seguro (TLS)"
                          />
                          <span className="text-xs text-[var(--pv-muted)]">TLS</span>
                        </div>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_110px_auto] sm:items-end">
                        <Field label="Host IMAP">
                          <Input
                            value={imapHost}
                            onChange={(event) => {
                              setImapHost(event.target.value)
                              invalidateTest()
                            }}
                            placeholder="imap.provedor.com"
                            autoComplete="off"
                          />
                        </Field>
                        <Field label="Porta IMAP" error={fieldErrors.imapPort}>
                          <Input
                            type="number"
                            min={1}
                            max={65535}
                            value={imapPort}
                            onChange={(event) => {
                              setImapPort(event.target.value)
                              invalidateTest()
                            }}
                          />
                        </Field>
                        <div className="flex h-10 items-center gap-2">
                          <Switch
                            checked={imapSecure}
                            onCheckedChange={(checked) => {
                              setImapSecure(checked)
                              invalidateTest()
                            }}
                            aria-label="IMAP seguro (TLS)"
                          />
                          <span className="text-xs text-[var(--pv-muted)]">TLS</span>
                        </div>
                      </div>
                    </div>
                  ) : null}
                  <div className="flex items-start justify-between gap-4 rounded-[var(--pv-radius-control)] border border-[var(--pv-border)] bg-[var(--pv-panel-2)]/40 px-3 py-2.5">
                    <div className="min-w-0">
                      <Label htmlFor="email-receive-enabled">
                        Receber e sincronizar esta caixa
                      </Label>
                      <p className="mt-0.5 text-xs leading-snug text-[var(--pv-muted)]">
                        Desligue se o provedor não oferece IMAP (ex.: Zoho): o envio por SMTP
                        continua funcionando.
                      </p>
                    </div>
                    <Switch
                      id="email-receive-enabled"
                      checked={receiveEnabled}
                      onCheckedChange={(checked) => {
                        setReceiveEnabled(checked)
                        invalidateTest()
                      }}
                      aria-label="Receber e sincronizar esta caixa"
                    />
                  </div>
                </div>
              </div>
            ) : null}

            {step === 3 ? (
              <div className="grid gap-4">
                <ConnectionAnimation
                  state={testState}
                  host={smtpHost}
                  user={emailAddress}
                  failedPhase={failedPhaseForError(testErrorCode)}
                />
                {testState === 'idle' ? (
                  <p className="text-center text-xs leading-snug text-[var(--pv-muted)]">
                    {needsOAuthLogin
                      ? `Falta entrar com ${oauthLabel}: o botão abaixo abre o consentimento no navegador. A senha normal do provedor não funciona no SMTP.`
                      : editing
                        ? 'Salvamos as alterações e testamos a conexão com o servidor.'
                        : 'Discamos para o servidor e conferimos suas credenciais — a conta só é criada se o teste passar.'}
                  </p>
                ) : null}
                {testState === 'success' ? (
                  <Alert variant="success" title="Conexão estabelecida">
                    O servidor aceitou as credenciais de {emailAddress.trim().toLowerCase()}.
                  </Alert>
                ) : null}
                {testState === 'failed' ? (
                  <Alert
                    variant="danger"
                    title={
                      testDiagnostics?.stage === 'imap'
                        ? 'Recebimento (IMAP) recusado'
                        : 'Não foi possível conectar'
                    }
                    action={
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => void copyDiagnostic()}
                          title="Copiar diagnóstico (sem a senha) para o suporte"
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          Copiar diagnóstico
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            // Google recusa senha comum por política: a saída é
                            // OAuth2, não uma senha de app (que pode nem existir).
                            if (
                              provider === 'google' &&
                              (testErrorCode === 'app_password_required' ||
                                testErrorCode === 'smtp_auth_failed' ||
                                testErrorCode === 'google_less_secure_blocked' ||
                                testErrorCode === 'smtp_auth_disabled')
                            ) {
                              setAuthKind('oauth2')
                              setOauthError(null)
                              setOauthUrl(null)
                            } else if (testErrorCode === 'app_password_required') {
                              setAuthKind('app_password')
                            }
                            goToStep(stepForError(testErrorCode))
                          }}
                        >
                          Corrigir dados
                        </Button>
                      </div>
                    }
                  >
                    <span className="block">
                      {testDiagnostics?.stage === 'imap' && testDiagnostics.message
                        ? testDiagnostics.message
                        : (testErrorMessage ?? emailErrorLabel(testErrorCode))}
                      {!editing ? (
                        <>
                          {' '}
                          <button
                            type="button"
                            onClick={() => void activate()}
                            className="font-medium text-[var(--pv-accent)] underline-offset-2 hover:underline"
                          >
                            Salvar mesmo assim
                          </button>
                        </>
                      ) : null}
                    </span>
                    {testDiagnostics?.smtpResponse || testDiagnostics?.responseCode != null ? (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-xs font-medium text-[var(--pv-muted)] hover:text-[var(--pv-text)]">
                          Resposta do servidor
                          {testDiagnostics.responseCode != null
                            ? ` (${testDiagnostics.responseCode})`
                            : ''}
                        </summary>
                        <pre className="mt-1.5 overflow-x-auto rounded-[var(--pv-radius-control)] bg-[var(--pv-inset)] px-2.5 py-2 font-mono text-[11px] leading-snug break-words whitespace-pre-wrap text-[var(--pv-muted)]">
                          {testDiagnostics.smtpResponse ??
                            testDiagnostics.message ??
                            'Sem resposta textual do servidor.'}
                        </pre>
                      </details>
                    ) : null}
                  </Alert>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Rodapé do assistente */}
          <div className="-mx-6 -mb-6 flex flex-col-reverse gap-2 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => onOpenChange(false)}
                disabled={busy}
              >
                Cancelar
              </Button>
              {step > 0 ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => goToStep(step - 1)}
                  disabled={busy}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  Voltar
                </Button>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {step === 3 && testState === 'connecting' ? (
                <Button type="submit" disabled>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Conectando…
                </Button>
              ) : step === 3 ? (
                testState === 'success' ? (
                  <Button type="submit">
                    <Check className="h-4 w-4" aria-hidden="true" />
                    {editing ? 'Concluir' : 'Ativar conta'}
                  </Button>
                ) : needsOAuthLogin ? (
                  <Button type="submit" disabled={oauthMutation.isPending}>
                    {oauthMutation.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Globe className="h-4 w-4" aria-hidden="true" />
                    )}
                    {oauthMutation.isPending
                      ? 'Aguardando no navegador…'
                      : `Entrar com ${oauthLabel}`}
                  </Button>
                ) : (
                  <Button type="submit">
                    <PlugZap className="h-4 w-4" aria-hidden="true" />
                    {testState === 'failed' ? 'Tentar de novo' : 'Testar conexão'}
                  </Button>
                )
              ) : (
                <Button type="submit">
                  Continuar
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
